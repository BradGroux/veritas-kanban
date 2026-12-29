import { localDate } from './metrics.js';
import { proofIssue, approvalIssue } from './gates.js';
import { visibleTask } from './links.js';
import { reviewEvidence } from './review.js';
import { productVersion } from './goals.js';

const edit = (accounts, id) =>
  accounts.some((a) => a.id === id && ['owner', 'admin', 'member'].includes(a.role));
const text = (value, max = 2000, optional = false) =>
  typeof value === 'string' && value.length <= max && (optional || !!value.trim());
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const uuid = (value) =>
  typeof value === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
export function readiness(board, t, accounts) {
  if (!visibleTask(board, t) || t.bin || t.s !== 3 || t.block) return 'Finish the task first.';
  if (!productVersion(t)) return 'Add a work product.';
  if (t.checks.some((c) => !c[1])) return 'Finish the checklist.';
  if (t.decision === 'Changes requested' || (t.gate?.approval && t.decision !== 'Approved'))
    return 'Review the latest work.';
  return approvalIssue(t, accounts) || proofIssue(board, t, accounts);
}
// Only the text product goes into a manual delivery. Files stay on the source task.
export function snapshot(t) {
  return {
    id: t.id,
    version: productVersion(t),
    evidence: reviewEvidence(t),
    decision: t.decision ?? '',
    gate: t.gate ?? null,
  };
}
export function validHistory(events) {
  if (events === undefined) return true;
  if (!Array.isArray(events) || events.length > 5000) return false;
  const seen = new Set(),
    states = new Map();
  for (const e of events) {
    if (
      !e ||
      !uuid(e.id) ||
      !uuid(e.delivery) ||
      seen.has(e.id) ||
      typeof e.actor !== 'string' ||
      !Number.isSafeInteger(e.at) ||
      typeof e.kind !== 'string'
    )
      return false;
    if (e.kind === 'preview') {
      if (
        e.id !== e.delivery ||
        !text(e.name, 120) ||
        !text(e.summary, 4000) ||
        (e.intended !== undefined && !text(e.intended, 160)) ||
        (e.channel !== undefined && !text(e.channel, 120)) ||
        !text(e.target, 240, true) ||
        !Array.isArray(e.items) ||
        !e.items.length ||
        e.items.length > 30 ||
        !e.items.every(
          (i) =>
            Number.isSafeInteger(i?.id) &&
            Number.isSafeInteger(i.version) &&
            typeof i.evidence?.output === 'string'
        )
      )
        return false;
    } else if (
      !steps[states.get(e.delivery)]?.includes(e.kind) ||
      !text(e.note) ||
      !text(e.target, 240, true) ||
      !text(e.version, 160, true)
    )
      return false;
    seen.add(e.id);
    states.set(e.delivery, e.kind);
  }
  return true;
}
export function records(board) {
  const rows = new Map();
  for (const e of board.deliveries ?? []) {
    if (e.kind === 'preview') rows.set(e.id, { plan: e, history: [], state: 'preview' });
    const row = rows.get(e.delivery);
    if (!row) continue;
    row.history.push(e);
    row.state = e.kind;
    if (e.kind === 'approve') row.approval = e;
    if (e.kind === 'confirm') row.attempt = e;
  }
  return rows;
}
// Inbox entries are projections of the same append-only delivery history.
// Only task output is rendered. This is a shared board, not a private message.
function recipient(accounts, plan) {
  return accounts.find(a => a.id === plan.inbox && edit(accounts, a.id) &&
    a.role === plan.inboxRole && '@' + a.username === plan.target);
}
export function received(board, account, accounts) {
  if (!account) return [];
  const tasks = new Map(board.tasks.map(t => [t.id, t]));
  return [...records(board).values()].filter(({state, plan}) =>
    state === 'sent' && plan.inbox === account && recipient(accounts, plan) &&
    plan.items.every(item => visibleTask(board, tasks.get(item.id)) && !tasks.get(item.id).bin)
  ).reverse().map(({plan}) => recipientCopy(plan));
}
export function reportInbox() {
  if (session.personal) return '';
  const copies = received(db, db.accounts[me]?.id, db.accounts);
  if (!copies.length) return '';
  return '<section class="stack section"><h2>Approved updates</h2>' +
    copies.map(copy => copy.editions.map(item =>
      '<details><summary>VK-' + item.id + ' · Edition ' + item.version +
      '</summary><p class="delivery-copy" dir="auto">' + esc(item.text) + '</p></details>'
    ).join('')).join('') + '</section>';
}
export function stale(board, plan, accounts) {
  if (plan.inbox !== undefined && (!recipient(accounts, plan) || plan.channel !== 'Team Inbox' ||
      plan.inbox === plan.actor || plan.items.length !== 1))
    return 'Choose one report and an active teammate. Check their current access.';
  if (!plan.channel || !plan.target) return 'Prepare a new preview with the recipient and channel.';
  if (!edit(accounts, plan.actor)) return 'The author no longer has editing access.';
  for (const item of plan.items) {
    const t = board.tasks.find((t) => t.id === item.id);
    if (!t || readiness(board, t, accounts) || !same(item, snapshot(t)))
      return 'Work changed. Preview the current results again.';
  }
}
export const steps = {
  preview: ['approve', 'withdraw'],
  approve: ['confirm', 'sent', 'withdraw'],
  sent: [],
  confirm: ['unknown', 'failed', 'applied'],
  unknown: ['failed', 'applied'],
  failed: ['recover', 'problem'],
  applied: ['verified', 'problem', 'recover'],
  verified: ['problem'],
  problem: ['respond'],
  respond: ['recover', 'respond'],
  recover: ['recovered', 'problem'],
  recovered: ['problem'],
  withdraw: [],
};
// Reject a new entry rather than editing the evidence that someone will approve.
const credential =
  /\b(?:password|passwd|api[_ -]?key|access[_ -]?token|token|secret|authorization)["']?\s*[:=]\s*\S|\bbearer\s+\S|\b(?:sk-|gh[pousr]_|github_pat_)\S{8,}|-----BEGIN [^-]*PRIVATE KEY-----|https?:\/\/[^/\s]+@/i;
function containsCredential(value) {
  const fields = [value];
  while (fields.length) {
    const field = fields.pop();
    if (typeof field === 'string' && credential.test(field)) return true;
    if (field && typeof field === 'object') {
      for (const child of Object.values(field)) fields.push(child);
    }
  }
  return false;
}
export function deliveryError(old, board, accounts, actor) {
  const before = old?.deliveries ?? [],
    after = board.deliveries ?? [];
  if (
    !Array.isArray(after) ||
    after.length < before.length ||
    after.length > before.length + 1 ||
    before.some((e, i) => !same(e, after[i]))
  )
    return 'Keep earlier deliveries unchanged.';
  if (after.length === before.length) return;
  const e = after.at(-1);
  if (
    !old ||
    !e ||
    !uuid(e.id) ||
    !uuid(e.delivery) ||
    e.actor !== actor ||
    !edit(accounts, actor) ||
    before.some((item) => item.id === e.id) ||
    !Number.isSafeInteger(e.at) ||
    e.at <= 0
  )
    return 'Check the delivery author and operation ID.';
  if (typeof e.kind !== 'string') return 'Check the delivery action.';
  const allowed = [
    'id',
    'delivery',
    'actor',
    'at',
    'kind',
    ...(e.kind === 'preview'
      ? ['name', 'summary', 'target', 'second', 'items', 'correction', 'intended', 'channel', 'inbox', 'inboxRole']
      : ['note', 'version', 'target', 'owner', 'task', 'attempt']),
  ];
  if (Object.keys(e).some((k) => !allowed.includes(k))) return 'Unexpected delivery fields.';
  if (after.length > 5000) return 'Delivery history is full.';
  if (containsCredential(e)) return 'Remove credentials before saving this delivery.';
  const prior = records(old);
  if (e.kind === 'preview') {
    if (!text(e.channel, 120) || !text(e.target, 240)) return 'Enter a recipient or destination and a channel.';
    if (
      e.id !== e.delivery ||
      !text(e.name, 120) ||
      !text(e.summary, 4000) ||
      (e.intended !== undefined && !text(e.intended, 160)) ||
      !text(e.target, 240, true) ||
      typeof e.second !== 'boolean' ||
      !Array.isArray(e.items) ||
      !e.items.length ||
      e.items.length > 30 ||
      e.items.some(
        (x) => !Number.isSafeInteger(x?.id) || x.evidence?.project !== e.items[0].evidence?.project
      ) ||
      new Set(e.items.map((x) => x.id)).size !== e.items.length
    )
      return 'Select finished work from one project and review the summary.';
    if (e.correction !== undefined) {
      const previous = prior.get(e.correction);
      if (
        !previous?.attempt ||
        ['confirm', 'unknown'].includes(previous.state) ||
        previous.plan.items[0].evidence.project !== e.items[0].evidence.project
      )
        return 'Resolve the earlier attempt before preparing a correction.';
    }
    if (
      [...prior.values()].some(
        (row) =>
          ['confirm', 'unknown'].includes(row.state) &&
          row.plan.target === e.target &&
          row.plan.items.some((item) => e.items.some((x) => x.id === item.id))
      )
    )
      return 'Check the unresolved delivery at this destination before trying again.';
    if (
      e.items.some((item) =>
        Object.keys(item).some(
          (key) => !['id', 'version', 'evidence', 'decision', 'gate'].includes(key)
        )
      )
    )
      return 'Check the selected versions.';
    if (e.second && !accounts.some((a) => a.id !== actor && edit(accounts, a.id)))
      return 'Choose a workspace with another editor.';
    return stale(old, e, accounts) || stale(board, e, accounts);
  }
  const row = prior.get(e.delivery);
  if (!row || !steps[row.state]?.includes(e.kind) || e.at < row.history.at(-1).at)
    return 'The delivery changed. Check its latest outcome.';
  if ([old, board].some((state) =>
    row.plan.items.some((item) => !visibleTask(state, state.tasks.find((task) => task.id === item.id)))
  )) return 'Restore the source project and tasks before updating this delivery.';
  if (!text(e.note) || !text(e.version, 160, true) || !text(e.target, 240, true))
    return 'Record evidence and check the version and destination.';
  if (e.kind === 'sent' && !row.plan.inbox) return 'Choose a Team Inbox first.';
  if (e.kind === 'confirm' && row.plan.inbox) return 'Use Send to Inbox.';
  if (e.kind === 'approve' || e.kind === 'confirm' || e.kind === 'sent') {
    const issue = stale(old, row.plan, accounts) || stale(board, row.plan, accounts);
    if (issue) return issue;
    if (e.target !== row.plan.target) return 'The destination changed. Create a new preview.';
    if (e.kind === 'approve' && row.plan.second && actor === row.plan.actor)
      return 'A different editor must approve this delivery.';
    if (
      e.kind === 'confirm' &&
      [...prior.values()].some(
        (other) =>
          ['confirm', 'unknown'].includes(other.state) &&
          other.plan.target === e.target &&
          other.plan.items.some((i) => row.plan.items.some((x) => x.id === i.id))
      )
    )
      return 'Check the unresolved delivery at this destination before trying again.';
    if (e.kind === 'sent' && [...prior.values()].some(other =>
      other.state === 'sent' && other.plan.inbox === row.plan.inbox &&
      other.plan.items[0].id === row.plan.items[0].id &&
      other.plan.items[0].version === row.plan.items[0].version))
      return 'This edition is already in that Inbox.';
    if (['sent','confirm'].includes(e.kind) && !edit(accounts, row.approval.actor))
      return 'The reviewer lost access. Request a new review.';
  }
  if (
    e.kind === 'problem' &&
    row.history.some(
      (x) =>
        x.kind === 'problem' &&
        x.note === e.note &&
        x.target === e.target &&
        x.version === e.version
    )
  )
    return 'This problem was already reported. Update its response or describe the new occurrence.';
  if (row.attempt ? e.attempt !== row.attempt.id : e.attempt !== undefined)
    return 'Check the original attempt.';
  if (
    ['applied', 'verified', 'recovered'].includes(e.kind) &&
    (!e.version.trim() || !e.target.trim())
  )
    return 'Record the observed version and destination.';
  if (e.kind === 'verified') {
    const observed = row.history.at(-1);
    if (
      e.version !== observed.version ||
      (row.plan.intended && e.version !== row.plan.intended) ||
      e.target !== observed.target ||
      (row.plan.target && e.target !== row.plan.target)
    )
      return 'The observed delivery differs from the reviewed one. Record a problem.';
  }
  if (['problem', 'respond'].includes(e.kind) && !edit(accounts, e.owner))
    return 'Choose an active editor to follow up.';
  if ((e.owner !== undefined || e.task !== undefined) && !['problem', 'respond'].includes(e.kind))
    return 'Link follow-up work to a problem or response.';
  if (
    e.task !== undefined &&
    !board.tasks.some(
      (t) => t.id === e.task && visibleTask(board, t) && t.p === row.plan.items[0].evidence.project
    )
  )
    return 'Choose a corrective task in the same project.';
}

const states = {
  preview: 'Awaiting review',
  approve: 'Approved',
  sent: 'Sent to Inbox',
  confirm: 'Destination confirmed',
  withdraw: 'Withdrawn',
  unknown: 'Outcome unknown',
  failed: 'Failed',
  applied: 'Delivered, awaiting verification',
  verified: 'Verified',
  problem: 'Problem reported',
  respond: 'Response recorded',
  recover: 'Awaiting recovery check',
  recovered: 'Recovery verified',
};
function itemProgress(row, item) {
  const task = db.tasks.find((t) => t.id === item.id);
  const preserved = !task || !same(snapshot(task), item) ? ' · Original version preserved' : '';
  const outcome = row.history.find((e) => ['withdraw', 'failed', 'applied'].includes(e.kind));
  if (row.state === 'sent') return 'Sent to Inbox' + preserved;
  if (!outcome) return 'Pending' + preserved;
  if (outcome.kind === 'applied') return 'Applied' + preserved;
  return (outcome.kind === 'withdraw' ? 'Skipped · ' : 'Failed · ') + outcome.note + preserved;
}
const labels = {
  preview: 'Preview',
  approve: 'Approve delivery',
  sent: 'Send to Inbox',
  confirm: 'Confirm destination',
  withdraw: 'Withdraw',
  unknown: 'Outcome unknown',
  failed: 'Record failure',
  applied: 'Record delivery',
  verified: 'Verify delivery',
  problem: 'Report problem',
  respond: 'Record response',
  recover: 'Record correction or rollback',
  recovered: 'Verify recovery',
};
const person = (id) => db.accounts.find((a) => a.id === id)?.name || 'Former member';
function mismatch(row) {
  const observed = row.history.at(-1);
  return (
    (row.plan.intended && row.plan.intended !== observed.version) ||
    (row.plan.target && row.plan.target !== observed.target)
  );
}
function actions(row) {
  const issue = stale(db, row.plan, db.accounts);
  return steps[row.state].filter((kind) => {
    if (kind === 'approve')
      return !issue && (!row.plan.second || row.plan.actor !== db.accounts[me].id);
    if (kind === 'verified') return !mismatch(row);
    if (kind === 'sent') return !!row.plan.inbox && !issue && edit(db.accounts, row.approval.actor);
    if (kind === 'confirm') return !row.plan.inbox && !issue && edit(db.accounts, row.approval.actor);
    return true;
  });
}
// Only this projection is shown as the recipient's copy. Keep review records on the board.
export function recipientCopy(plan) {
  return {
    recipient: plan.target,
    channel: plan.channel,
    editions: plan.items.map(({ id, version, evidence }) => ({
      id, version, text: evidence.output
    })),
  };
}
function recipientPreview(plan) {
  const copy = recipientCopy(plan);
  return `<section class="section stack"><h3>Recipient preview</h3>
  <p>To · ${esc(copy.recipient || 'Unspecified')}<br>Channel · ${esc(copy.channel || 'Unspecified')}</p>
  ${copy.editions.map(i => `<div class="stack"><small>VK-${i.id} · Edition ${i.version}</small><p class="delivery-copy" dir="auto">${esc(i.text)}</p></div>`).join('')}</section>`;
}
export function panel(t) {
  const all = records(db);
  const linked = [...all.values()].filter((r) => r.plan.items.some((i) => i.id === t.id)).reverse();
  const enabled = !cannotEditBoard() && edit(db.accounts, db.accounts[me].id) && visibleTask(db, t);
  if (!linked.length && (t.s !== 3 || !enabled)) return '';
  return `<section class="stack"><h2>Deliveries</h2>
 <small>Share an approved update in a teammate’s Inbox or record a delivery you made elsewhere.</small>
 ${enabled && t.s === 3 ? btn('delivery', 'Prepare delivery', '', 'border') : ''}
 ${linked
   .map((row) => {
     const p = row.plan;
     const warning = ['preview', 'approve'].includes(row.state) && stale(db, p, db.accounts);
     return `<details data-delivery="${esc(p.id)}"><summary>${esc(p.name)} · ${esc(states[row.state])}</summary><div class="stack">
 <p>${esc(p.summary)}</p>${p.intended ? '<p>Intended version · ' + esc(p.intended) + '</p>' : ''}${recipientPreview(p)}
 ${row.state === 'applied' && mismatch(row) ? '<p role="alert">The version or destination differs from the preview. Report the problem or record a correction.</p>' : ''}
 ${p.correction ? `<p>Corrects ${esc(all.get(p.correction)?.plan.name)}</p>` : ''}
 ${p.second && row.state === 'preview' ? '<p>Another editor must approve this version.</p>' : ''}
 ${p.items.map((i) => `<details><summary>VK-${i.id} · ${esc(i.evidence.title)} · v${i.version} · ${esc(itemProgress(row, i))}</summary><p>Decision · ${esc(i.decision || 'No separate decision')}</p></details>`).join('')}
 ${warning ? `<p class="danger">${esc(warning)}</p>` : ''}
 ${row.state === 'approve' && !edit(db.accounts, row.approval.actor) ? '<p>Reviewer access changed. Withdraw and prepare a new preview.</p>' : ''}
 ${row.state === 'unknown' || row.state === 'confirm' ? '<p>Check the destination before another attempt. Record what you find here.</p>' : ''}
 <ol>${row.history
   .map(
     (
       e
     ) => `<li>${esc(new Date(e.at).toLocaleString())} · ${esc(person(e.actor))} · ${esc(states[e.kind])}
 ${esc([e.note, e.version, e.target, e.owner && person(e.owner), e.task && 'VK-' + e.task].filter(Boolean).join(' · '))}</li>`
   )
   .join('')}</ol>
 ${
   enabled
     ? `<div class="wrap">${actions(row)
         .map((kind) => btn('delivery:' + kind + ':' + p.id, labels[kind], '', 'border'))
         .join('')}
 ${row.state === 'recovered' ? btn('deliveryLesson:' + p.id, 'Draft Library reference', '', 'border') : ''}
 ${row.attempt && !['confirm', 'unknown'].includes(row.state) ? btn('delivery:preview:' + p.id, 'Prepare correction', '', 'border') : ''}</div>`
     : ''
 }
 </div></details>`;
   })
   .join('')}</section>`;
}

export function source(reference) {
  const match = reference?.body.match(/^Source · VK-(\d+) → Results → [^\n]*\nDelivery · ([0-9a-f-]{36})\n/);
  if (!match) return;
  const task = db.tasks.find((t) => t.id === Number(match[1]));
  const row = records(db).get(match[2]);
  if (!visibleTask(db, task) || task.bin || !row?.history.some((e) => e.kind === 'recovered') ||
      !row.plan.items.some((i) => i.id === task.id)) return;
  return {task: task.id, delivery: row.plan.id};
}
export function lesson(t, ref) {
  const row = records(db).get(ref);
  if (
    cannotEditBoard() ||
    !visibleTask(db, t) ||
    row?.state !== 'recovered' ||
    !row.plan.items.some((item) => item.id === t?.id)
  )
    return;
  const responsible = row.history.findLast((e) => e.owner)?.owner;
  const review = new Date();
  review.setDate(review.getDate() + 30);
  openResource('editReference', undefined, {
    name: ('Recovery · ' + row.plan.name).slice(0, 120),
    summary: 'Applies to ' + db.projects[t.p] + '. Review before reusing.',
    body: [
      'Source · VK-' + t.id + ' → Results → ' + row.plan.name,
      'Delivery · ' + ref,
      'Owner · ' + person(edit(db.accounts, responsible) ? responsible : db.accounts[me].id),
      'Review by · ' + localDate(review),
      '',
      'What happened',
      '',
      'What to check next time',
    ].join('\n'),
  });
}
export function open(t, kind = 'preview', ref) {
  if (!visibleTask(db, t) || cannotEditBoard() || !Object.hasOwn(labels, kind)) return;
  const workspace = session.workspace,
    actor = db.accounts[me].id,
    revision = session.revision;
  const row = records(db).get(ref),
    p = row?.plan;
  if (kind !== 'preview' && (!row || !actions(row).includes(kind))) return;
  const dialog = document.createElement('dialog');
  dialog.className = 'sync-warning compare';
  dialog.setAttribute('aria-labelledby', 'delivery-heading');
  const tasks = db.tasks.filter((x) => x.p === t.p && visibleTask(db, x) && !x.bin);
  const input = (key, label, value = '', max = 240, required = true) =>
    `<label class="field">${label}<input name="${key}" maxlength="${max}" value="${esc(value)}" ${required ? 'required' : ''}></label>`;
  const editors = db.accounts.filter((a) => edit(db.accounts, a.id));
  const previous = row?.history.at(-1);
  const followUp = kind === 'respond' ? previous : undefined;
  const owner = followUp?.owner ?? actor;
  const preview = kind === 'preview';
  dialog.innerHTML = `<form class="stack resource-links"><h2 id="delivery-heading">${preview ? (ref ? 'Prepare correction' : 'Prepare delivery') : labels[kind]}</h2>
 <p>This record stays on the board. Only Send to Inbox delivers a copy. Leave credentials out.</p>
 ${
   preview
     ? `${input('name', 'Delivery name', ref ? 'Correction · ' + p.name : t.title, 120)}
 ${session.personal || editors.length < 2 ? '' : `<label class="field">Delivery method<select name="inbox"><option value="">Record a manual delivery</option>${editors.filter(a=>a.id!==actor).map(a=>'<option value="'+esc(a.id)+'">Team Inbox · @'+esc(a.username)+'</option>').join('')}</select></label>`}
 ${input('target', 'Recipient or destination', p?.target || '')}
 ${input('channel', 'Channel', p?.channel || '', 120)}
 ${input('intended', 'Intended version (optional)', '', 160, false)}
 <fieldset class="delivery-items"><legend>Work products</legend>${tasks
   .map((x) => {
     const why = readiness(db, x, db.accounts);
     return `<label class="check"><input type="checkbox" name="items" value="${x.id}" ${why ? 'disabled' : x.id === t.id ? 'checked' : ''}>${esc(x.title)} · ${esc(why || 'v' + productVersion(x))}</label>`;
   })
   .join('')}</fieldset>
 <label class="field">Internal summary<textarea name="summary" maxlength="4000" required>${esc(t.title)}</textarea></label>
 ${editors.length > 1 ? '<label class="check"><input type="checkbox" name="second">Require another editor to approve</label>' : ''}`
     : `<h3>${esc(p.name)}</h3><p>${esc(p.summary)}</p>${p.intended ? '<p>Intended version · ' + esc(p.intended) + '</p>' : ''}${recipientPreview(p)}
 ${kind === 'sent' ? '<p>The recipient will see this edition in Inbox. The original stays on the shared board.</p>' : ''}
 ${kind === 'confirm' ? '<label class="check"><input type="checkbox" required> I checked the audience and this exact version</label>' : ''}
 ${row.attempt ? input('target', 'Actual audience or destination', previous.target || p.target, 240, ['applied', 'verified', 'recovered'].includes(kind)) + input('version', 'Observed version', previous.version, 160, ['applied', 'verified', 'recovered'].includes(kind)) : ''}
 ${
   ['problem', 'respond'].includes(kind)
     ? `<label class="field">Follow-up owner<select name="owner" required>${editors.some((a) => a.id === owner) ? '' : '<option value="">Choose an active editor</option>'}${editors.map((a) => `<option value="${esc(a.id)}" ${a.id === owner ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</select></label>
 <label class="field">Corrective task<select name="task"><option value="">No linked task</option><option value="create">Create corrective task</option>${tasks.filter((x) => x.id !== t.id).map((x) => `<option value="${x.id}" ${x.id === followUp?.task ? 'selected' : ''}>VK-${x.id} · ${esc(x.title)}</option>`).join('')}</select></label>`
     : ''
 }
 <label class="field">${kind === 'problem' ? 'Impact and what you observed' : kind === 'respond' ? 'Response or reason for taking no action' : kind === 'confirm' ? 'Known good version and recovery plan' : 'Decision and evidence'}<textarea name="note" maxlength="2000" required></textarea></label>`
 }
 <p role="alert" class="danger"></p><div class="wrap"><button class="primary">${preview ? 'Save preview' : labels[kind]}</button><button type="button">Cancel</button></div></form>`;
  const form = dialog.querySelector('form');
  const method = form.querySelector('[name=inbox]');
  if (method) method.onchange = () => {
    for (const name of ['target','channel']) {
      form.elements[name].disabled = !!method.value;
      form.elements[name].closest('label').hidden = !!method.value;
    }
  };
  dialog.onclose = () => dialog.remove();
  form.querySelector('button[type="button"]').onclick = () => dialog.close();
  form.onsubmit = (event) => {
    event.preventDefault();
    const alert = form.querySelector('[role=alert]');
    if (
      workspace !== session.workspace ||
      db.accounts[me]?.id !== actor ||
      session.revision !== revision ||
      cannotEditBoard() ||
      saving ||
      queued ||
      failed
    ) {
      alert.textContent = 'Check your access and save status. Reopen the latest delivery.';
      return;
    }
    const data = new FormData(form),
      get = (k) => String(data.get(k) ?? '').trim();
    const id = crypto.randomUUID();
    const e = { id, kind, actor, at: Date.now(), delivery: preview ? id : ref };
    if (preview) {
      const ids = data.getAll('items').map(Number);
      Object.assign(e, {
        name: get('name'),
        target: get('target'),
        channel: get('channel'),
        summary: get('summary'),
        second: data.has('second'),
        items: tasks.filter((x) => ids.includes(x.id)).map(snapshot),
      });
      if (get('inbox')) {
        const to = editors.find(a => a.id === get('inbox'));
        if (!to) { alert.textContent = 'Choose an active teammate.'; return; }
        Object.assign(e, { inbox: to.id, inboxRole: to.role, target: '@' + to.username, channel: 'Team Inbox' });
      }
      if (get('intended')) e.intended = get('intended');
      if (ref) e.correction = ref;
    } else {
      Object.assign(e, {
        note: get('note'),
        version: get('version'),
        target: row.attempt ? get('target') : p.target,
      });
      if (row.attempt) e.attempt = row.attempt.id;
      if (get('owner')) e.owner = get('owner');
      if (get('task') === 'create') e.task = Math.max(0, ...db.tasks.map((x) => x.id)) + 1;
      else if (get('task')) e.task = Number(get('task'));
    }
    const next = [...(db.deliveries || []), structuredClone(e)];
    const updated = { ...db, deliveries: next };
    if (get('task') === 'create' && ['problem', 'respond'].includes(kind)) {
      updated.tasks = [
        ...db.tasks,
        {
          id: e.task,
          p: p.items[0].evidence.project,
          type: t.type,
          owner: db.accounts.findIndex((a) => a.id === e.owner),
          title: ('Follow up on ' + p.name).slice(0, 120),
          desc: 'Delivery ' + p.id + ' · VK-' + t.id + '\n' + e.note,
          s: 0,
          bin: '',
          date: '',
          reviewer: -1,
          minutes: 0,
          output: '',
          events: [],
          checks: [
            ['Confirm the impact', false],
            ['Record the change', false],
            ['Verify recovery with the reporter', false],
          ],
          links: [{ v: 1, kind: 'related', target: t.id }],
        },
      ];
    }
    const issue = deliveryError(db, updated, db.accounts, actor);
    if (issue) {
      alert.textContent = issue;
      return;
    }
    db.tasks = updated.tasks;
    db.deliveries = next;
    dialog.close();
    commit();
  };
  document.body.append(dialog);
  openReview(dialog);
}

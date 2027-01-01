import {meeting} from './transcript.js';
import { projectGoals } from './goals.js';
import { compareImpact } from './plan-evidence.js';
export { outcomePanel } from './plan-evidence.js';
import {
  options,
  applicationProblem,
  ownsReceipt,
  applySelection,
  linkedDraft,
  undoPreview,
  undoSelection,
  editionChanges,
} from './plan-apply.js';
import { fields, nextDraft, transition, planSummary } from './brief-model.js';
import { visibleTask } from './links.js';
const field = (key, label, value = '', required = false) =>
  `<label class="field">${esc(label)}<input name="${key}" maxlength="2000" value="${esc(value)}" ${required ? 'required' : ''}></label>`;
const group = (label, body, open = false) =>
  `<details class="project-guide" ${open ? 'open' : ''}><summary>${esc(label)} ${I('ChevronDown')}</summary><div class="stack">${body}</div></details>`;
const control = (key, label, cls = 'border') =>
  `<button type="button" class="${cls}" data-brief="${key}">${label}</button>`;
const read = (root, key) => root.querySelector('[name=' + key + ']').value.trim();
function help() {
  show(
    'Planning guide',
    `<div class="library-form">
 <section class="stack"><h2>Preview a plan</h2><p>Open Plan on an existing task and choose Prepare a brief. Describe the result, how to check it and who will check it. Save the edition, then choose Preview work.</p>
 <p>Choose Submit brief. After acceptance or a personal self-check, the task owner can select work to link or create. If the task has no owner, the author can do this. Apply selected work saves the changes together. Running tasks and delivering results are separate steps.</p></section>
 <section class="stack"><h2>Fix a gap</h2><p>Look under Needs a decision. Open the outcome, then choose Edit brief. Clear any incorrect task and select the task that will supply the proof. If no task exists, propose one. Save and check the preview again.</p></section>
 <section class="stack"><h2>Check the result</h2><p>Open Results, then Outcomes. If any checks failed, choose Show failures only to see those outcomes. Clear the filter to see stale or missing results too.</p></section>
 <section class="stack"><h2>Undo an addition</h2><p>Under Applied work, choose Preview undo. Check what will stay, what will be unlinked and what will move to the archive. If someone has started work, check with them before making changes.</p></section>
 <section class="stack"><h2>What the fields mean</h2><p>An outcome is a promise. A check says what would prove it. A verifier checks the proof. Finish the prerequisite before moving dependent work forward. Leave an unknown baseline blank and record who can confirm it.</p></section>
 <section class="stack"><h2>How editions work</h2><p>Each save keeps the earlier text. If the brief differs from a previously accepted or self-checked edition, open Changes since the last decision. On a shared board, the assigned reviewer decides. If there is no reviewer, the task owner decides. The author cannot approve their own edition. A new edition needs a new decision. A personal self-check stays on this board. Approval of a brief does not approve the finished work.</p></section>${btn('close', 'Back to Plan')}</div>`
  );
}
export function openBrief(action, id, saved) {
  if (action === 'briefHelp') return help();
  const tasks = db.tasks.filter((t) => visibleTask(db, t) && !t.bin);
  if (action === 'briefLibrary')
    return show(
      'Prepare a brief',
      '<div class="library-form"><h2>Choose an existing task</h2>' +
        (tasks
          .map(
            (t) =>
              '<div class="wrap">' + btn('brief:' + t.id, esc(t.title) + ' · VK-' + t.id) + '</div>'
          )
          .join('') || '<p>Create a task first.</p>') +
        '</div>'
    );
  const t = tasks.find((x) => x.id === id);
  if (!t) return toast('Task unavailable.');
  const { owner, reviewer } = t;
  const history = structuredClone(t.briefs ?? []),
    draft = linkedDraft(t),
    last = history.at(-1),
    workspace = session.workspace,
    actor = me;
  const assignee = reviewer >= 0 ? reviewer : owner;
  const decisionOwner = session.personal
    ? 'Personal self-check'
    : 'Decision owner · ' + esc(db.people[assignee] || 'Unassigned');
  const edit = action === 'brief';
  if ((edit && cannotEditBoard()) || (!edit && !draft)) return;
  const prior = draft?.values ?? {};
  if (
    saved &&
    (saved.workspace !== workspace ||
      saved.count !== history.length ||
      !Array.isArray(saved.order) ||
      saved.order.length < 1 ||
      saved.order.length > 100 ||
      saved.order.some((k) => k !== '' && !draft?.outcomes.some((o) => o.id === k)))
  )
    return;
  const inputs = (keys) => keys.map((k) => field(k, fields[k], prior[k])).join('');
  const editor = `<section class="stack"><h2>${esc(t.title)}</h2><p>${decisionOwner}</p>${inputs(['audience', 'problem', 'promise', 'exclusions'])}</section>
 <section class="stack"><h2>Outcomes</h2><div class="stack" data-outcomes></div><div class="wrap">${control('add', 'Add outcome')}</div></section>
 ${group('Evidence and limits', inputs(['evidence', 'baseline', 'limits', 'deadline', 'failure']))}
 ${group('Open decisions', inputs(['question', 'answerer']))}
 ${group('Cost, impact and recovery', inputs(['cost', 'impact', 'alternatives', 'recovery']))}
 ${group('Technical details', inputs(['data', 'load', 'dependencies', 'compatibility', 'rollback']))}
 <div class="wrap">${control('save', 'Save edition', 'primary')}${btn('close', 'Cancel')}</div>`;
  const revision = session.revision;
  const restored = draft && draft.workspace !== workspace;
  const problem = !edit && !cannotEditBoard() && last.kind === (session.personal ? 'self' : 'accept')
    ? applicationProblem(db, t, actor, workspace, session.personal, draft.edition)
    : '';
  const choices = problem === null ? options(db,t) : [];
  function review() {
    const differences = editionChanges(t);
    const impact = compareImpact(db, t)
      .map(
        (row) =>
          '<section class="stack"><h3>' +
          esc(row.label) +
          '</h3><p>Expected · ' +
          esc(row.expected) +
          '</p>' +
          (row.actual
            .map(
              (item) =>
                '<section class="stack"><p><b>' +
                esc(item.title) +
                '</b> · ' +
                (item.recorded ? 'Applied' : 'Proposed') +
                '</p><p>Current result · ' +
                esc(item.result) +
                '</p>' +
                (item.documents.length
                  ? '<p>Documents · ' + item.documents.map(esc).join(', ') + '</p>'
                  : '') +
                '<p>' +
                esc(item.decision) +
                ' · ' +
                esc(item.status) +
                '</p></section>'
            )
            .join('') || '<p>No available work linked.</p>') +
          '</section>'
      )
      .join('');
    const summary = planSummary(db, draft);
    const {stages,openDecision} = summary;
    const sections = new Map();
    for (const row of summary.rows) {
      if (!sections.has(row.group)) sections.set(row.group, []);
      sections.get(row.group).push(row);
    }
    const rows = [...sections]
      .map(([name, items]) =>
        !items.length
          ? ''
          : `<section class="stack"><h2>${name}</h2>${items
              .map((o) =>
                group(
                  o.label + ' · ' + o.title,
                  [
                    ['Owner', db.people[o.owner] || 'Unassigned'],
                    ['Result', o.result],
                    ['Dependency', o.reason],
                    ['Proof', o.proof],
                    ['Verifier', o.verifier],
                    ['Recovery', o.recovery || 'Unknown'],
                  ]
                    .map(([k, v]) => '<p><b>' + k + '</b> ' + esc(v) + '</p>')
                    .join('')
                )
              )
              .join('')}</section>`
      )
      .join('');
    const canDecide =
      !session.personal &&
      last.kind === 'submit' &&
      actor !== draft.actor &&
      (t.reviewer >= 0 ? t.reviewer : t.owner) === actor &&
      !viewer();
    const decision = !restored && last.kind === 'submit' && (session.personal || canDecide);
    return `<section class="stack"><h2>${esc(t.title)} · Edition ${draft.edition}</h2><p>${choices.length ? 'Review the work before selecting changes.' : 'No tasks will change when you close this preview.'}</p>
 ${openDecision ? `<section class="stack"><h3>Open decision</h3><p>${esc(openDecision.question)}</p><p><b>Who can answer?</b> ${esc(openDecision.answerer || 'Unassigned')}</p></section>` : ''}
 ${group(
   'Brief and earlier editions',
   history
     .slice()
     .reverse()
     .map(
       (r) =>
         '<h3>Edition ' +
         r.edition +
         ' · ' +
         esc(db.people[r.actor]) +
         '</h3>' +
         (r.kind === 'draft'
           ? Object.entries(r.values)
               .filter(([k, v]) => k !== 'baseline' && v)
               .map(([k, v]) => '<p><b>' + fields[k] + '</b> ' + esc(v) + '</p>')
               .join('') +
             '<p>Baseline · ' +
             esc(r.values.baseline || 'Unknown') +
             '</p>' +
             r.outcomes
               .map(
                 (o) =>
                   '<p>' + esc(o.label) + ' · ' + esc(o.proof) + ' · ' + esc(o.verifier) + '</p>'
               )
               .join('')
           : '<p>' +
             {
               submit: 'Submitted',
               accept: 'Accepted',
               return: 'Changes requested',
               self: 'Personal self-check',
             }[r.kind] +
             ' · ' +
             esc(r.reason || '') +
             (r.correction
               ? '<br>Unexpected change or link correction · ' + esc(r.correction)
               : '') +
             '</p>')
     )
     .join('')
 )}</section>
 ${
   stages.length
     ? group(
         'Work order',
         stages
           .map(
             (tasks, index) =>
               '<section class="stack"><h3>' +
               (index ? 'Stage ' + (index + 1) : 'Can start together') +
               '</h3><ul>' +
               tasks
                 .map(
                   (task) =>
                     '<li>' + esc(task.title) + (task.proposed ? ' · Proposed' : '') + '</li>'
                 )
                 .join('') +
               '</ul></section>'
           )
           .join(''),
         true
       )
     : ''
 }
 ${group('Compare expected and actual work', '<p>Only directly linked tasks you can open appear here. Check other projects and external documents separately.</p>' + impact)}
 ${differences.length ? group('Changes since the last decision', differences.map((d) =>
   'from' in d
     ? `<section class="stack"><h3>${d.state} · ${esc(d.label)}</h3>
        <p><b>Earlier</b> ${esc(d.from || 'None')}</p>
        <p><b>Now</b> ${esc(d.to || 'None')}</p></section>`
     : '<p>' + d.state + ' · ' + esc(d.label) + '</p>').join('')) : ''}
 ${rows}
 ${
   t.planReceipts
     ?.map((r) => {
       const undone = t.planUndos?.some((u) => u.receipt === r.id);
       if (undone) return '<p>Undo recorded · Edition ' + r.edition + '</p>';
       const report = undoPreview(db, t, r);
       const allowed = !cannotEditBoard() && ownsReceipt(db,t,r,actor,workspace);
       const changes = report.some((row) => row.action !== 'Keep');
       return group(
         'Applied work · Edition ' + r.edition,
         report.map((row) => '<p>' + esc(row.title) + '</p>').join('') +
           (allowed
             ? group(
                 'Preview undo',
                 report
                   .map((row) => '<p>' + row.action + ' · ' + esc(row.title) + '</p>')
                   .join('') +
                   (changes
                     ? '<div class="wrap">' +
                       control('undo:' + r.id, 'Undo selected work', 'border') +
                       '</div>'
                     : '<p>No unchanged additions can be undone.</p>')
               )
             : '')
       );
     })
     .join('') ?? ''
 }
 ${
   choices.length
     ? '<section class="stack"><h2>Choose work</h2>' +
       choices
         .map(
           (c, i) =>
             '<label class="check"><input type="checkbox" data-plan-row="' +
             i +
             '"><span>' +
             esc(c.label) +
             ' · ' +
             (c.task === null ? 'Create ' : 'Link VK-' + c.task + ' · ') +
             esc(c.title) +
             (c.add ? ' · Add check · ' + esc(c.add) : '') +
             '</span></label>'
         )
         .join('') +
       '<div class="wrap">' +
       control('apply', 'Apply selected work', 'primary') +
       '</div></section>'
     : ''
 }
 <section class="stack"><h2>Brief review</h2>
 ${problem ? '<p role="status">' + esc(problem) + '</p>' : ''}
 <p>${decisionOwner}</p>
 ${restored ? '<p>This decision history belongs to the original board. Edit the brief and save a new edition before reviewing or applying work here.</p>' : ''}
 ${!session.personal && ['draft', 'submit'].includes(last.kind) && (assignee < 0 || assignee === draft.actor) ? '<p>Choose a reviewer other than the author in task Properties. No one can approve this edition until you do.</p>' : ''}<p>${{ draft: 'Draft', submit: 'Awaiting review', accept: 'Accepted', return: 'Changes requested', self: 'Personal self-check' }[last.kind]}${last.reason ? ' · ' + esc(last.reason) : ''}</p>
 ${decision ? field('reason', 'Reason', '', true) + field('correction', 'Unexpected change or link correction (optional)') : ''}
 <div class="wrap">${!restored && last.kind === 'draft' && actor === draft.actor && !cannotEditBoard() ? control('submit', 'Submit brief', 'primary') : ''}
 ${decision ? (session.personal ? control('self', 'Record personal self-check') : control('accept', 'Accept edition', 'primary') + control('return', 'Request changes')) : ''}
 ${cannotEditBoard() ? '' : btn('brief:' + id, 'Edit brief')}${btn('close', 'Close preview')}</div></section>`;
  }
  show(
    edit ? 'Prepare a brief' : 'Preview work',
    (edit
      ? '<form data-form="briefDraft" class="library-form brief-form">' + editor
      : '<div class="library-form brief-form">' + review()) +
      '<p role="status"></p>' +
      (edit ? '</form>' : '</div>')
  );
  if (saved) screens.at(-1).focus = page === 'task' ? 'brief:' + id : 'briefLibrary';
  const root = screens.at(-1).content,
    list = root.querySelector('[data-outcomes]'),
    status = root.querySelector('[role=status]');
  const visible = new Set(tasks.map((task) => task.id));
  const checkOptions = edit
    ? [...projectGoals(db.goalEvents).values()]
        .filter((g) => [...g.tasks].some((id) => visible.has(id)))
        .flatMap((g) =>
          [...g.checks.values()].map((c) => ({ id: c.id, label: g.title + ' · ' + c.title }))
        )
    : [];
  function add(o = {}) {
    const row = document.createElement('div');
    row.className = 'stack resource-links';
    row.dataset.outcome = o.id || '';
    row.innerHTML =
      field('label', 'Outcome', o.label, true) +
      field('proof', 'How to check it', o.proof, true) +
      field('verifier', 'Who will verify it?', o.verifier, true) +
      group(
        'Link or propose work',
        tasks
          .map(
            (x) =>
              `<label class="check"><input type="checkbox" name="target-${x.id}" value="${x.id}" ${o.targets?.includes(x.id) ? 'checked' : ''}><span>${esc(x.title)} · VK-${x.id}</span></label>`
          )
          .join('') +
          (checkOptions.length || o.goalCheck
            ? '<label class="field">Evidence check<select name="goalCheck"><option value="">No check linked</option>' +
              (o.goalCheck && !checkOptions.some((c) => c.id === o.goalCheck)
                ? '<option selected value="unavailable">Choose an available check</option>'
                : '') +
              checkOptions
                .map(
                  (c) =>
                    '<option value="' +
                    esc(c.id) +
                    '" ' +
                    (o.goalCheck === c.id ? 'selected' : '') +
                    '>' +
                    esc(c.label) +
                    '</option>'
                )
                .join('') +
              '</select><small>Choose a check shared by all selected tasks. Record a new result after saving the link.</small></label>'
            : '') +
          field('proposal', 'Proposed task', o.proposal) +
          field('change', 'Change to linked tasks', o.change)
      ) +
      '<div class="wrap">' +
      control('up', 'Move up', '') +
      control('remove', 'Remove', '') +
      '</div>';
    list.append(row);
    refresh();
    return row;
  }
  function refresh() {
    for (const r of list.children) {
      r.querySelector('[data-brief=up]').hidden = !r.previousElementSibling;
      r.querySelector('[data-brief=remove]').hidden = list.children.length === 1;
    }
  }
  const form = root.querySelector('form');
  function markEdited() {
    form.querySelector('input').dispatchEvent(new Event('input', { bubbles: true }));
  }
  if (edit) {
    const items = saved
      ? saved.order.map((k) => draft?.outcomes.find((o) => o.id === k) ?? {})
      : (draft?.outcomes ?? [{}]);
    for (const o of items) add(o);
    meeting(form,list,add,markEdited);
    form.briefSnapshot = () => ({
      workspace,
      task: id,
      count: history.length,
      order: [...list.children].map((r) => r.dataset.outcome),
    });
    form.onsubmit = (e) => {
      e.preventDefault();
      e.stopPropagation();
    };
  }
  if (!session.personal) for (const button of root.querySelectorAll('[data-brief^="undo:"]')) {
    const details = button.closest('details');
    const message = document.createElement('p');
    message.setAttribute('role','status');
    button.parentElement.before(message);
    let attempt = 0;
    button.disabled = true;
    details.addEventListener('toggle', async () => {
      const turn = ++attempt;
      button.disabled = true;
      if (!details.open) return;
      message.textContent = 'Checking for changes…';
      try {
        const state = await api('workspace',{workspace,task:id,action:'preview-plan'});
        if (!button.isConnected || turn !== attempt) return;
        const receipt = state.applied?.find(r => r.id === button.dataset.brief.slice(5));
        if (revision !== state.revision || workspace !== state.workspace || !receipt?.canUndo) {
          message.textContent = receipt?.reason || 'Open a fresh preview in the current workspace before undoing work.';
          return;
        }
        message.textContent = '';
        button.disabled = false;
      } catch {
        if (turn === attempt) message.textContent = 'Could not check the task. Reconnect and reopen Preview undo.';
      }
    });
  }
  root.addEventListener('click', (event) => {
    const button = event.target.closest('[data-brief]');
    if (!button) return;
    const key = button.dataset.brief,
      r = button.closest('[data-outcome]');
    if (key === 'add') {
      if (list.children.length >= 100) {
        status.textContent = 'Keep each edition to 100 outcomes.';
        return;
      }
      add().querySelector('input').focus();
      markEdited();
      return;
    }
    if (key === 'remove' || key === 'up') {
      if (key === 'remove') r.remove();
      else list.insertBefore(r, r.previousElementSibling);
      refresh();
      markEdited();
      return;
    }
    const live = db.tasks.find((x) => x.id === id);
    if (
      !live ||
      live.bin ||
      session.workspace !== workspace ||
      actor !== me ||
      JSON.stringify(live.briefs ?? []) !== JSON.stringify(history) ||
      live.owner !== owner ||
      live.reviewer !== reviewer
    ) {
      status.textContent =
        'This task changed. Keep your edits and compare the latest edition before saving.';
      return;
    }
    if (key === 'apply' || key.startsWith('undo:')) {
      if (revision !== session.revision || cannotEditBoard()) {
        status.textContent = 'The workspace changed. Open a fresh preview.';
        return;
      }
      try {
        const selected = [...root.querySelectorAll('[data-plan-row]:checked')].map(
          (el) => choices[Number(el.dataset.planRow)].key
        );
        const result = key.startsWith('undo:')
          ? undoSelection(db, id, key.slice(5), actor, workspace)
          : applySelection(
              db,
              { source: id, edition: draft.edition, id: crypto.randomUUID(), selected },
              actor,
              workspace,
              session.personal
            );
        db.tasks = result.tasks;
        button.disabled = true;
        save(false, undefined, () => toast(result.undo ? 'Undo saved.' : 'Selected work saved.'));
        returnFromScreen();
      } catch (error) {
        status.textContent = error.message;
      }
      return;
    }
    for (const el of root.querySelectorAll('[required]')) {
      el.setCustomValidity(el.value.trim() ? '' : 'Enter a value.');
      if (!el.reportValidity()) return;
    }
    const entry = edit
      ? nextDraft(
          history,
          Object.fromEntries(Object.keys(fields).map((k) => [k, read(root, k)])),
          [...list.children].map((node) => ({
            id: node.dataset.outcome,
            label: read(node, 'label'),
            proof: read(node, 'proof'),
            verifier: read(node, 'verifier'),
            proposal: read(node, 'proposal'),
            change: read(node, 'change'),
            ...(node.querySelector('[name=goalCheck]')?.value
              ? { goalCheck: read(node, 'goalCheck') }
              : {}),
            targets: [...node.querySelectorAll('input:checked')].map((c) => Number(c.value)),
          })),
          actor,
          workspace,
          db.goalEvents?.length ?? 0
        )
      : {
          kind: key,
          actor,
          workspace,
          edition: draft.edition,
          ...(key === 'submit'
            ? {}
            : {
                reason: read(root, 'reason'),
                ...(read(root, 'correction') ? { correction: read(root, 'correction') } : {}),
              }),
        };
    const briefs = [...history, entry];
    if (!transition(live, { ...live, briefs }, actor, workspace, session.personal, !viewer(), db)) {
      status.textContent = 'Check your assignment and the linked tasks before saving.';
      return;
    }
    if (edit) form.requestSubmit();
    live.briefs = briefs;
    if (!reviewerOnly())
      log(
        live,
        'Brief edition ' +
          entry.edition +
          ' · ' +
          {
            draft: 'Saved',
            submit: 'Submitted',
            accept: 'Accepted',
            return: 'Changes requested',
            self: 'Personal self-check',
          }[entry.kind]
      );
    const pageBefore = page;
    save(
      false,
      undefined,
      edit
        ? undefined
        : () => {
            if (
              session.workspace === workspace &&
              actor === me &&
              page === pageBefore &&
              !screens.length
            )
              openBrief('briefPreview', id);
          }
    );
    if (edit && screens.at(-2)?.title === 'Preview work') screens.splice(-2, 1);
    returnFromScreen();
  });
  return form;
}

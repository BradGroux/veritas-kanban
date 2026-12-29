import { eligible } from './assignments.js';
const opinions = {
  recommendation: 'What do you recommend?',
  alternative: 'What else could work?',
  evidence: 'Supporting evidence',
  reconsider: 'What would change your mind?',
};
const field = (key, label, value = '', type = 'textarea') =>
  `<label class="field">${esc(label)}${type === 'textarea' ? `<textarea name="${key}" maxlength="2000" required>${esc(value)}</textarea>` : `<input name="${key}" type="${type}" required maxlength="2000" value="${esc(value)}">`}</label>`;
const action = (op, title, cls = 'border') =>
  `<button type="button" class="${cls}" data-review="${op}">${esc(title)}</button>`;
const row = (...items) => `<div class="wrap">${items.join('')}</div>`;
const option = (value, label) => `<option value="${esc(value)}">${esc(label)}</option>`;
const fields = (labels, prior = {}) =>
  Object.entries(labels)
    .map(([name, label]) => field(name, label, prior[name]))
    .join('');
const details = (label, html) =>
  `<details class="project-guide"><summary>${esc(label)} ${I('ChevronDown')}</summary><div class="stack">${html}</div></details>`;
function unavailableReviewers(round) {
  const ids = round.unverifiedReviewers || [];
  if (!ids.length) return '';
  const rows = ids.map(id => {
    const label = Object.hasOwn(round.unverifiedLabels || {}, id) ? round.unverifiedLabels[id] + ' · ' + id : id;
    return '<li class="delivery-copy">' + esc(label) + '</li>';
  });
  return details('Unverified reviewers · ' + ids.length,
    '<p>These reviewers cannot receive invitations or submit replies.</p><ul>' + rows.join('') + '</ul>');
}
function panelFields(profiles){
 const picks=profiles.map(p=>{
 return '<label class="field">'+reviewerLabel(p,profiles)+'<select name="agent-'+esc(p.id)+'"><option value="">Skip</option><option value="optional">Invite</option><option value="required">Require response</option></select></label>';
 }).join('');
 return '<p>Choose each identity once. An agent’s operator cannot also take a human seat.</p>'+picks+'<label class="field">Minimum agent replies<input type="number" name="minimum" min="1" max="'+profiles.length+'" value="1"></label><label class="field">Require different<select name="diversity"><option value="identity">Identities</option><option value="model">Models</option><option value="operator">Operators</option><option value="both">Models and operators</option></select></label>';
}
function reviewerLabel(p, profiles, status = '') {
  const shared = key => p[key] && profiles.some(other =>
    other.id !== p.id && other[key]?.toLowerCase() === p[key].toLowerCase());
  const identity = (shared('identity') ? 'Shared identity ' : 'Identity ') + p.identity;
  const model = !p.model ? 'Model unknown' : (shared('model') ? 'Shared model ' : 'Model ') + p.model;
  const operator = !p.operator ? 'Unknown operator' : (shared('operator') ? 'Shared operator ' : 'Operator ') + p.operator;
  const cost = p.estimateCents == null ? 'Estimate unknown' : 'Estimate ' + p.estimateCents + ' cents';
  return '<span class="delivery-copy"><strong>' + esc(p.provider + ' · Version ' + p.version) + '</strong>' +
    esc(status) + '<br>' + esc(identity + ' · Via ' + p.path) + '<br>' +
    esc(model + ' · ' + operator + ' · ' + cost) + '</span>';
}
function replyMinimum(panel) {
  return Math.max(panel.minimum, panel.required.length);
}
function reviewerStatus(r,p) {
  const reply = Object.hasOwn(r.agentReplies || {}, p.id) && r.agentReplies[p.id];
  if (reply) return reply.body.some(item=>item.finding==='abstain') ? ' · Abstained' : ' · Responded';
  if (r.agentReplies) return ' · No reply received · Reported cost unknown';
  return r.agentProgress.missing.includes(p.id) ? ' · Required response missing' : '';
}
function invitation(preview, request) {
  const { required, diversity } = request.panel;
  const minimum = replyMinimum(request.panel);
  const names = preview.profiles.map(p => {
    const role = required.includes(p.id) || minimum === preview.profiles.length ? 'Required reply' : 'Invited';
    return '<li>' + reviewerLabel(p, preview.profiles, ' · ' + role) + '</li>';
  }).join('');
  const people = request.seats.map(id => db.accounts.find(a => a.id === id));
  if (people.some(a => !a)) throw Error('The reviewer list changed. Check the people and try again.');
  const person = a => esc(a.name + ' · ' + a.username);
  const rule = {
    identity: 'Each agent needs a different identity.',
    model: 'Each agent needs a different identity and model.',
    operator: 'Each agent needs a different identity and operator.',
    both: 'Each agent needs a different identity, model and operator.',
  }[diversity];
  return '<section class="section stack" data-invitation><h3>Review the invitation</h3>' +
    '<p class="delivery-copy">Decision owner · ' + person(db.accounts[me]) + '</p>' +
    (people.length ? '<h3>Required reviewers</h3><ul>' + people.map(a => '<li class="delivery-copy">' + person(a) + '</li>').join('') + '</ul>' : '') +
    '<h3>Agent reviewers</h3><p>Minimum agent replies · ' + minimum + (preview.profiles.length > 1 ? '<br>' + rule : '') + '</p>' +
    '<ul class="stack">'+names+'</ul>'+
    '<p>These reviewers can read only the material shown below. Each can reply once. They cannot change the task or approve it.</p>'+
    '<p>Reply by '+esc(new Date(preview.deadline).toLocaleString())+'. Access may expire sooner.</p>'+
    '<p>VERITAS makes no paid call. Check the cost with the reviewer before inviting them.</p>'+
    '<h3>Question</h3><p>'+esc(preview.question)+'</p><h3>Checks</h3><ul>'+
    preview.checks.map(c=>'<li>'+esc(c.title)+'</li>').join('')+
    '</ul>'+(preview.output ? '<h3>Result</h3><p class="delivery-copy">'+esc(preview.output)+'</p>' : '<p>The work product is excluded.</p>')+
    row(action('confirmInvitation','Start round','primary'),action('editInvitation','Edit invitation',''),action('read','Cancel',''))+'</section>';
}
export const replyDeadline = () => field('deadline', 'Reply by', '', 'datetime-local');
export function humanSeats(people, roles = ['First reviewer', 'Second reviewer']) {
  const choices = people.map((a) => option(a.id, a.name + ' · ' + a.username))
    .join('');
  return roles.map((role, i) => `<label class="field">${role}<select name="seat${i}" required><option value="">Choose a person</option>${choices}</select></label>`).join('');
}

function form(mode, t, round) {
  const { profiles = [], resultReady } = round;
  const choice = mode === 'choice';
  const roles = mode==='advice'?[]:choice
    ? ['Customer impact', 'Delivery feasibility', 'Weakest assumption']
    : ['First reviewer', 'Second reviewer'];
  const people = db.accounts
    .filter(
      (a, i) =>
        eligible(a, 'reviewer') &&
        i !== t.owner &&
        i !== t.briefs?.findLast((b) => b.kind === 'draft')?.actor &&
        (!choice || i !== me)
    );
  const requirements = [];
  if (people.length < roles.length) {
    const missing = roles.length - people.length;
    requirements.push('Ask the workspace owner to add ' + missing +
      (missing === 1 ? ' more eligible reviewer.' : ' more eligible reviewers.') +
      ' Task owners and brief authors cannot review their own work.');
  }
  if (!choice && resultReady === false)
    requirements.push('Add a result and 1 to 200 checks before starting this round.');
  return `<form class="stack"><h3>${mode==='advice'?'Ask agents for advice':choice ? 'Compare three opinions' : 'Check a result'}</h3>
 <p>${mode==='advice'?'Only agents respond. Advice cannot approve the result.':choice ? 'Record your view first. Three other people respond independently.' : 'Two people check every item. You can take one seat.'} You make the final decision. Starting a new round closes the previous one.</p>
 ${requirements.length ? requirements.map(message => '<p>' + message + '</p>').join('') +
   row(action('read', 'Back to rounds')) : `
 ${mode === 'result' && !profiles.length ? '<p>No read-only agent is available. Choose two people to review the result.</p>' : ''}
 ${field('question', 'Question', '', 'text')}
 ${humanSeats(people, roles)}
 ${!choice ? unavailableReviewers(round) : ''}
 ${!choice&&profiles.length ? (mode==='advice'?panelFields(profiles):details('Invite agents',panelFields(profiles))) : ''}
 ${mode==='advice' ? '<label class="check"><input type="checkbox" name="shareResult"><span>Include the work product</span></label>' : ''}
 ${replyDeadline()}
 ${choice ? '<h3>Your starting view</h3>' + fields(opinions) : ''}
 ${row(action('open-'+mode,mode==='advice'?'Preview invitation':'Start round','primary'), action('read', 'Cancel', ''))}`}</form>`;
}
function answer(r) {
  let draft = {};
  try {
    draft = JSON.parse(r.draft?.text) || {};
  } catch {}
  const body =
    r.mode === 'choice'
      ? fields(opinions, draft)
      : r.edition.checks
          .map(
            (c, i) =>
              `<section class="stack"><h3>${esc(c.title)}</h3>${c.proof ? `<p>${esc(c.proof)}</p>` : ''}
 <label class="field">Conclusion<select name="finding${i}" required><option value="">Choose a conclusion</option>${['supported', 'concern'].map((f) => `<option value="${f}" ${draft['finding' + i] === f ? 'selected' : ''}>${f === 'supported' ? 'Supported' : 'Concern'}</option>`).join('')}</select></label>
 ${['location', 'observation', 'evidence'].map((k, j) => field(k + i, ['Where did you check?', 'What did you find?', 'Evidence'][j], draft[k + i])).join('')}</section>`
          )
          .join('');
  return `<form class="stack">${body}<small>Only you can see your draft. Once submitted, your answer is final. Participants can compare answers when collection closes.</small>${row(action('submit', 'Submit response', 'primary'), action('draft', 'Save private draft'), action('withdraw', 'Withdraw', ''))}</form>`;
}
function recoveredNote(r) {
 if(!r.draft || (!r.closed && !r.stale && !r.historical))return '';
 let lines=[r.draft.text];
 try{
   const data=JSON.parse(r.draft.text);
   if(data && typeof data==='object') lines=Object.values(data).filter(x=>typeof x==='string'&&x.trim());
 }catch{}
 return details('Your earlier private draft','<p>Copy any notes you still need. Check the new edition before submitting a response.</p>'+lines.map(line=>'<p class="delivery-copy">'+esc(line)+'</p>').join(''));
}
function manualCopy(r, includeResult = false) {
  return JSON.stringify({
    round: r.id,
    revision: r.adviceEdition,
    question: r.question,
    checks: r.edition.checks.map(c => c.title),
    ...(includeResult ? { result: r.edition.work.output } : {}),
  }, null, 2);
}
function advisory(r) {
  const saved=(r.advisories||[]).map(a=>details('Unverified advice · '+a.source,
    '<p class="delivery-copy">'+esc(a.body)+'</p><small>Imported by the decision owner · '+esc(new Date(a.at).toLocaleString())+'</small>')).join('');
  if(!r.adviceEdition)return saved;
  return saved+details('Get advice manually',`
    <p>Only share material you have permission to send. A separate assistant may charge for use. Pasted advice stays private and never counts as a vote.</p>
    <p>Meta Muse and Grok Bot have no verified way to collect invitations and return signed-in replies here. Check the source and version before using their advice.</p>
    <label class="check"><input type="checkbox" data-include-result><span>Include the work product</span></label>
    <label class="field">Copy for review<textarea data-manual-copy readonly rows="6">${esc(manualCopy(r))}</textarea></label>
    <form class="stack">${field('source','Assistant and version','','text')}${field('body','Returned advice')}
    ${row(action('previewAdvice','Preview advice'))}<div class="stack" data-import></div></form>`);
}
function roundStatus(state) {
  return ({
    collected: 'Responses collected',
    deadline: 'Deadline passed',
    approve: 'Result approved',
    choose: 'Decision recorded',
    return: 'Returned for changes',
    budget: 'Stopped at the budget limit',
    cancel: 'Cancelled',
    changed: 'Review out of date',
    superseded: 'Replaced by a new round',
  })[state] || 'Collecting responses';
}
function show(r, user, workspace, task) {
  const name = (id) => id.startsWith('agent:') ? r.panel.profiles.find(p=>p.id===id.slice(6))?.identity : db.accounts.find((a) => a.id === id)?.name || 'Former member';
  const choices =
    r.canOwn && !r.historical
      ? row(action('choice', 'Compare three opinions'), action('result', 'Check a result'),r.profiles?.length?action('advice','Ask agents for advice'):'') + unavailableReviewers(r)
      : '';
  if (!r.id)
    return (
      (r.canOwn
        ? '<p>Compare three opinions before a decision, or have two people check a result. Ordinary reviews stay available for routine work.</p>'
        : '<p>No round is available to you. The assigned reviewer can start one.</p>') + choices
    );
  const own = r.canOwn && !r.historical && !r.stale && !r.decision;
  const view = (o) =>
    Object.entries(opinions)
      .map(([k, title]) => `<p><strong>${title}</strong> ${esc(o[k])}</p>`)
      .join('');
  const response = (o) =>
    Array.isArray(o)
      ? o
          .map(
            (f) =>
              `<p><strong>${esc(r.edition.checks.find((c) => c.key === f.check)?.title || 'Check')} · ${esc(f.finding)}</strong><br>${esc(f.location)} · ${esc(f.observation)}<br>${esc(f.evidence)}${f.uncertainty?'<br>Uncertainty · '+esc(f.uncertainty)+'<br>Suggested change · '+esc(f.suggestion):''}</p>`
          )
          .join('')
      : view(o);
  const missing = r.roles.filter((_, i) => r.missing.includes(r.seats[i]));
  const work = r.edition.work;
  const canDecide =
    own && r.mode!=='advice' && r.closed === 'collected' && !missing.length && !r.concerns.some((c) => c.open);
  const humans = r.seats.length ? r.received+' of '+r.seats.length+' responses from people · ' : '';
  const invitation = own && r.panel && !r.closed
    ? details('Reviewer connection details',
        '<p>Give the invited reviewer these IDs. Keep their key private.</p>'+
        '<p>Workspace · '+esc(workspace)+'<br>Task · '+task+'<br>Round · '+esc(r.id)+'</p>')
    : '';
  const count = r.concerns.filter(c => c.open).length;
  const findings = r.mode !== 'choice' && ['collected','deadline','approve','return'].includes(r.closed)
    ? count + (count === 1 ? ' open concern · ' : ' open concerns · ')
    : '';
  return `<h3>${esc(r.question)}</h3><p>${humans}${findings}${roundStatus(r.closed)}</p>
 ${r.withdrawn.length?'<p>People who withdrew or lost access · '+r.withdrawn.length+'</p>':''}
 ${r.panel?'<p>Minimum agent replies · '+replyMinimum(r.panel)+'<br>Replies that count · '+r.agentProgress.received+'<br>Abstentions · '+r.agentProgress.abstentions+'</p>'+r.panel.profiles.map(p=>'<p>'+reviewerLabel(p,r.panel.profiles,reviewerStatus(r,p))+'</p>').join(''):''}
 ${invitation}
 ${Object.entries(r.agentReplies||{}).map(([id,a])=>details(name('agent:'+id),response(a.body)+'<small class="delivery-copy">'+esc(a.elapsedMs+' ms · Usage '+(a.usage??'unknown')+' · Reported cost '+(a.actualCents===null?'unknown':a.actualCents+' cents')+' · Attempt '+a.attempt+' · Review revision '+a.revision)+'</small>')).join('')}
 ${r.escalation ? `<section class="section stack" role="status"><h3>Owner decision needed</h3><p>${esc(r.escalation)} Revise the work, defer it or stop. A new round cannot settle this unchanged question.</p></section>` : ''}
 <p>Decision owner · ${esc(name(r.owner))}<br>Reply by ${esc(new Date(r.deadline).toLocaleString())}</p>
 ${missing.length ? '<p>' + (r.closed ? 'Missing responses · ' : 'Waiting for ') + esc(missing.join(', ')) + '</p>' : ''}
 ${r.accessChanged ? '<p>Reviewer access changed. Start a new round.</p>' : r.reviewerChanged ? '<p>An agent changed or is unavailable. Start a new round with people or choose another available agent. Your saved notes stay in this round.</p>' : r.stale ? '<p>The work changed. Start a new round.</p>' : ''}
 ${details('Work under review', `<h3>${esc(work.title)}</h3><p>${esc(work.description)}</p><p>${esc(work.output)}</p>${r.edition.checks.map((c) => '<p>' + esc(c.title) + '</p>').join('')}${r.edition.procedure ? '<p>' + esc(work.procedure) + ' · Edition ' + work.version + '</p>' : ''}${r.edition.references.map((ref) => '<p>' + esc(ref.name) + ' · ' + esc(ref.body || '') + '</p>').join('')}`)}
 ${recoveredNote(r)}
 ${r.adviceEdition||r.advisories?.length?'<div class="stack" data-advice>'+advisory(r)+'</div>':''}
 ${r.starting ? details('Starting view', view(r.starting)) : ''}
 ${r.seats.map((id, i) => (r.replies[id] ? details(r.roles[i] + ' · ' + name(id), response(r.replies[id].body)) : '')).join('')}
 ${!r.closed && !r.stale && !r.historical && r.seats.includes(user) && !r.replies[user] && !r.withdrawn.includes(user) ? answer(r) : ''}
 ${r.concerns.map((c, i) => {
   const title = r.edition.checks.find(k => k.key === c.check).title;
   const history = c.history.map(h => `<div class="stack">
     <strong>${esc({resolved:'Resolved',inconclusive:'Inconclusive',reopened:'Reopened'}[h.outcome])} · ${esc(name(h.actor))}</strong>
     <small>${esc(new Date(h.at).toLocaleString())}</small>
     <p class="delivery-copy">${esc(h.reason)}</p>
     <p class="delivery-copy">Evidence · ${esc(h.evidence)}</p>
   </div>`).join('');
   const controls = c.open
     ? row(action('resolved-' + i, 'Resolve'), action('inconclusive-' + i, 'Inconclusive'))
     : row(action('reopened-' + i, 'Reopen concern'));
   const form = `<form class="stack">${field('reason', 'What changed?')}${field('evidence', 'Retest evidence')}${controls}</form>`;
   return `<section class="stack">
     <h3>${esc(title)} · ${c.open ? 'Open' : 'Resolved'}</h3>
     <p class="delivery-copy">${esc(c.location)} · ${esc(c.observation)}</p>
     <small>${esc(c.contributors.map(name).join(', '))}</small>
     ${history}${own ? (c.open ? form : details('Reopen with evidence', form)) : ''}
   </section>`;
 }).join('')}
 ${r.decision ? `<p class="delivery-copy">${esc(r.decision.reason)}</p><small>${esc(name(r.decision.actor))} · ${esc(new Date(r.decision.at).toLocaleString())}</small><small>Delivery is separate.</small>` : ''}
 ${own ? `<form class="stack">${field('reason', r.mode === 'choice' ? 'Decision and tradeoff' : 'Reason for your decision')}${row(canDecide ? (r.mode === 'choice' ? action('choose', 'Record decision', 'primary') : action('approve', 'Approve result', 'primary')) : '', action('return', 'Return for changes'), action('cancel', 'Cancel round', ''), action('budget', 'Stop for budget', ''))}</form>` : ''}
 ${choices}`;
}
customElements.define('vk-review-inbox', class extends HTMLElement {
  connectedCallback() {
    const workspace = session.workspace, user = db.accounts[me].id;
    const active = () => this.isConnected && workspace === session.workspace &&
      db.accounts[me]?.id === user && eligible(db.accounts[me], 'reviewer');
    const list = document.createElement('section');
    list.className = 'stack section';
    list.innerHTML = '<h2>Independent reviews</h2>';
    this.replaceChildren();
    const load = async (before, button) => {
      if (button) button.disabled = true;
      try {
        const { entries, next } = await api('reviews', {workspace, apiVersion:1, command:'inbox', before});
        if (!active()) return;
        button?.parentElement?.remove();
        for (const entry of entries) {
          const task = db.tasks.find(t => t.id === entry.task);
          if (!taskLinks.visibleTask(db, task)) continue;
          const item = document.createElement('div');
          item.className = 'wrap';
          const link = document.createElement('button');
          link.className = 'border';
          link.type = 'button';
          link.textContent = entry.action + ' · VK-' + task.id;
          link.onclick = () => {
            if (!active() || !taskLinks.visibleTask(db, db.tasks.find(t => t.id === entry.task))) return;
            openTask(entry.task);
            switchSection('Results');
            const read = document.querySelector('vk-rounds[data-task="' + entry.task + '"] [data-review="read"]');
            read?.focus();
            read?.click();
          };
          const title = document.createElement('span');
          title.textContent = task.title;
          const date = document.createElement('small');
          date.textContent = new Date(entry.deadline).toLocaleString();
          item.append(link, title, date);
          list.append(item);
        }
        if (next) {
          const more = document.createElement('button');
          more.type = 'button';
          more.textContent = 'Older reviews';
          more.onclick = () => load(next, more);
          list.append(rowElement(more));
        }
        if (list.childElementCount > 1) this.replaceChildren(list);
        else this.replaceChildren();
      } catch (error) {
        if (!active()) return;
        button?.parentElement?.remove();
        if (error?.unsupportedReview) {
          const notice = document.createElement('p');
          notice.setAttribute('role', 'status');
          notice.textContent = error.message;
          list.append(notice);
          this.replaceChildren(list);
          return;
        }
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.textContent = 'Retry loading reviews';
        retry.onclick = () => load(before, retry);
        list.append(rowElement(retry));
        this.replaceChildren(list);
      }
    };
    function rowElement(button) {
      const wrap = document.createElement('div');
      wrap.className = 'wrap';
      wrap.append(button);
      return wrap;
    }
    load();
  }
});

customElements.define(
  'vk-rounds',
  class extends HTMLElement {
    connectedCallback() {
      const task = Number(this.dataset.task),
        workspace = session.workspace,
        user = db.accounts[me].id;
      this.innerHTML = `<section class="stack section"><h2>Independent review</h2>${row(action('read', 'Review rounds'), action('history', 'Earlier rounds', ''))}<div class="stack" data-round></div><p role="status"></p></section>`;
      const area = this.querySelector('[data-round]'),
        status = this.querySelector('[role=status]');
      const send = (command, body = {}) =>
        api('reviews', { apiVersion: 1, workspace, task, command, ...body });
      let pending, r,
        busy = false,
        history = [];
      this.onsubmit = (e) => e.preventDefault();
      this.onchange = (e) => {
        if (!e.target.matches('[data-include-result]')) return;
        const copy = area.querySelector('[data-manual-copy]');
        copy.value = manualCopy(r, e.target.checked);
        copy.setSelectionRange(0, 0);
      };
      this.onclick = async (e) => {
        const b = e.target.closest('[data-review]');
        if (!b || busy || workspace !== session.workspace || db.accounts[me]?.id !== user) return;
        const op = b.dataset.review;
        const f = b.closest('form'),
          d = f ? Object.fromEntries(new FormData(f)) : {};
        if (f && !['draft', 'read', 'withdraw'].includes(op) && !f.reportValidity()) return;
        busy = true;
        this.setAttribute('aria-busy', 'true');
        status.textContent = '';
        try {
          if (['choice', 'result', 'advice'].includes(op)) {
            area.innerHTML = form(
              op,
              db.tasks.find((t) => t.id === task), r
            );
            const formNode = area.querySelector('form');
            const start = formNode.querySelector('[data-review^="open-"]');
            if (!start) {
              formNode.querySelector('button').focus();
              return;
            }
            const seats = [...formNode.querySelectorAll('[name^="seat"]')];
            const updateSeats = () => {
              for (const seat of seats)
                for (const option of seat.options)
                  option.disabled = !!option.value && seats.some(other =>
                    other !== seat && other.value === option.value);
              const agents = op === 'advice' ||
                [...formNode.querySelectorAll('[name^="agent-"]')].some(el => el.value);
              for (const field of formNode.querySelectorAll('[name=minimum],[name=diversity]'))
                field.disabled = !agents;
              start.textContent = agents ? 'Preview invitation' : 'Start round';
            };
            formNode.onchange = updateSeats;
            updateSeats();
            formNode.querySelector('textarea,input').focus();
            return;
          }
          if (op === 'history' || op === 'older') {
            history = await send('history', op === 'older' ? { before: history.at(-1).seq } : {});
            area.innerHTML = history.length
              ? history
                  .map((item, i) =>
                    row(
                      action(
                        'past-' + i,
                        item.question + ' · ' + roundStatus(item.closed),
                        ''
                      )
                    )
                  )
                  .join('') + (history.length === 20 ? row(action('older', 'Older rounds')) : '')
              : '<p>No earlier rounds.</p>';
            return;
          }
          const id = r?.id;
          if(op==='previewAdvice'){
            const target=f.querySelector('[data-import]');
            target.innerHTML='<h3>Unverified advice · '+esc(d.source)+'</h3><p class="delivery-copy">'+esc(d.body)+'</p><small>Only the decision owner sees this note. It does not count toward the review.</small>'+row(action('saveAdvice','Save advice','primary'));
            f.oninput=()=>target.replaceChildren();
            target.querySelector('button').focus();
            return;
          }
          if(op==='saveAdvice'){
            r=await send('advice',{id,revision:r.adviceEdition,...d});
            area.querySelector('[data-advice]').innerHTML=advisory(r);
            status.textContent='Advice saved. Review counts are unchanged.';
            return;
          }
          if (op==='editInvitation') {
            area.querySelector('[data-invitation]').remove();
            const original=area.querySelector('form');
            original.hidden=false;
            original.querySelector('[name=question]').focus();
            pending=null;
            return;
          }
          if (op==='confirmInvitation') {
            if (!pending) return;
            r=await send('open',pending);
          } else if (op.startsWith('open-')) {
            const mode = op.slice(5);
            const ids = (r.profiles||[]).map(p=>p.id).filter(id=>d['agent-'+id]);
            const request = {
              panel:ids.length?{ids,...(mode==='advice'&&!d.shareResult ? {omitResult:true} : {}),required:ids.filter(id=>d['agent-'+id]==='required'),minimum:Number(d.minimum),diversity:d.diversity}:undefined,
              mode,
              question: d.question,
              deadline: new Date(d.deadline).getTime(),
              previous: r.current,
              revision: session.revision,
              seats: [d.seat0, d.seat1, d.seat2].filter(Boolean),
              starting: Object.fromEntries(Object.keys(opinions).map((k) => [k, d[k]])),
            };
            if (ids.length) {
              const preview=await send('preview',request);
              if (!f.isConnected || workspace!==session.workspace || db.accounts[me]?.id!==user) return;
              if (JSON.stringify(d)!==JSON.stringify(Object.fromEntries(new FormData(f)))) throw Error('The form changed. Preview it again.');
              const confirmation = invitation(preview, request);
              pending={...request,consent:preview.consent};
              f.hidden=true;
              area.insertAdjacentHTML('beforeend',confirmation);
              area.querySelector('[data-review="confirmInvitation"]').focus();
              return;
            }
            r=await send('open',request);
          } else if (op === 'read' || op.startsWith('past-'))
            r = await send('read', op === 'read' ? {} : { id: history[Number(op.slice(5))].id });
          else if (op === 'submit') {
            const body =
              r.mode === 'choice'
                ? d
                : r.edition.checks.map((c, i) => ({
                    check: c.key,
                    ...Object.fromEntries(
                      ['finding', 'location', 'observation', 'evidence'].map((k) => [k, d[k + i]])
                    ),
                  }));
            await send('submit', { id, body });
            r = await send('read', { id });
            status.textContent = 'Response recorded.';
          } else if (op === 'draft') {
            r = await send('draft', {
              id,
              text: JSON.stringify(d),
              version: r.draft?.version || 0,
            });
            status.textContent = 'Private draft saved.';
            return;
          } else if (op.includes('-')) {
            const [outcome, i] = op.split('-'),
              c = r.concerns[i];
            r = await send('resolve', { id, key: c.key, version: c.history.length, outcome, ...d });
          } else r = await send(op, { id, ...d });
          pending=null;
          area.innerHTML = show(r, user, workspace, task);
        } catch (err) {
          status.textContent = err.message;
          if (op === 'confirmInvitation' && err.status === 409 && b.isConnected) {
            pending = null;
            b.disabled = true;
            area.querySelector('[data-review=editInvitation]').focus();
            return;
          }
          if (!err.unsupportedReview && (op === 'confirmInvitation' || op === 'open-advice' ||
              (op === 'open-result' && f?.querySelector('[name^="agent-"]')))) {
            status.textContent += ' Check Review rounds before trying again. Choose Check a result to review with people.';
          }
        } finally {
          busy = false;
          this.removeAttribute('aria-busy');
        }
      };
    }
  }
);

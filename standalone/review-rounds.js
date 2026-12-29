import { candidates,createPanel,currentPanel,validPanel,progress } from './review-panel.js';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';
import { z } from 'zod';
import { visibleTask } from './public/links.js';
import { eligible } from './public/assignments.js';
import { reviewEvidence } from './public/review.js';
import { projectGoals } from './public/goals.js';
import { proofIssue } from './public/gates.js';

const text = z.string().trim().min(1).max(2000);
const opinion = z.strictObject({
  recommendation: text,
  alternative: text,
  evidence: text,
  reconsider: text,
});
const answer = z.strictObject({
  check: z.string().max(128),
  finding: z.enum(['supported', 'concern']),
  evidence: text,
  location: text,
  observation: text,
});
const review = z.array(answer).min(1).max(200);
const agentBody = z.array(answer.extend({finding:z.enum(['supported','concern','abstain']), uncertainty:text, suggestion:text})).min(1).max(200);
const returned = z.strictObject({
  revision:z.string().length(64), attempt:z.uuid(), body:agentBody,
  elapsedMs:z.int().nonnegative(), usage:z.int().nonnegative().nullable(),
  actualCents:z.int().nonnegative().nullable()
});
const sealed = returned.extend({receipt:z.uuid(), at:z.int().nonnegative()});
function independentSeats(panel, seats) {
  if (!panel) return true;
  const people = new Set(seats);
  return !panel.profiles.some(p => people.has(p.identity) || people.has(p.operator));
}
function revision(r){return hash([r.id,r.edition,r.question,r.deadline,r.panel]);}
function complete(r,reply){
 return reply.revision===revision(r)&&reply.body.length===r.edition.checks.length&&
 r.edition.checks.every(c=>reply.body.some(f=>f.check===c.key));
}
const manualAdvice=z.strictObject({source:text,body:text,revision:z.string().length(64),at:z.int().positive()});
const roles = {
  advice: [],
  choice: ['Customer impact', 'Delivery feasibility', 'Weakest assumption'],
  result: ['First reviewer', 'Second reviewer'],
};
function need(condition, message, status = 409) {
  if (!condition) throw Object.assign(Error(message), { status });
}
const hash = (data) => createHash('sha256').update(JSON.stringify(data)).digest('hex');

export function material(board, t) {
  const index = t.procedure?.libraryIndex;
  const checks = t.checks.map(([title], i) => ({ key: 'task-' + i, title }));
  const goals = [];
  for (const g of projectGoals(board.goalEvents).values()) {
    if (!g.tasks.has(t.id)) continue;
    for (const [id, c] of g.checks) {
      checks.push({ key: 'goal-' + id, title: c.title });
      goals.push({ id, results: c.results.filter((r) => r.task === t.id) });
    }
  }
  const brief = t.briefs?.findLast((b) => b.kind === 'draft');
  for (const o of brief?.outcomes ?? [])
    checks.push({ key: 'brief-' + o.id, title: o.label, proof: o.proof });
  return JSON.parse(
    JSON.stringify({
      policy: 1,
      work: reviewEvidence(t),
      checks,
      goals,
      brief,
      procedure: t.procedure,
      references:
        index == null
          ? []
          : (board.resources ?? []).filter((r) => r.kind === 'Reference' && r.sops.includes(index)),
      sources: t.sources ?? [],
      versions: t.versions ?? [],
      rules: t.gate,
      executor: t.executor,

      events: board.goalEvents?.filter((e) => e.task === t.id),
    })
  );
}
function concerns(r, active) {
  const groups = new Map();
  if (r.mode !== 'choice')
    for (const [id,reply] of [...active.map(id=>[id,r.seals[id]]),
      ...Object.entries(r.agentReplies||{}).map(([id,reply])=>['agent:'+id,reply])]) {
      for (const f of reply.body)
        if (f.finding === 'concern') {
          const key = hash([f.check, f.location, f.observation]);
          if (!groups.has(key))
            groups.set(key, {
              key,
              check: f.check,
              location: f.location,
              observation: f.observation,
              contributors: [],
              history: r.resolutions.filter((a) => a.key === key),
            });
          groups.get(key).contributors.push(id);
        }
    }
  return [...groups.values()].map((c) => ({
    ...c,
    open: c.history.at(-1)?.outcome !== 'resolved',
  }));
}
const normalized = value => value.trim().replace(/\s+/g,' ').toLowerCase();
function disputes(r, ids) {
  if (!['collected','deadline','return'].includes(r.closed)) return [];
  if (r.mode !== 'choice') return concerns(r, ids).filter(c => c.open).map(c => c.key);
  const positions = [...new Set([r.starting,...ids.map(id => r.seals[id].body)].map(o => normalized(o.recommendation)))];
  return positions.length > 1 ? [hash(positions.sort())] : [];
}
function escalation(r, ids) {
  if (r.closed === 'budget') return 'The review reached its budget.';
  if (['approve','choose'].includes(r.closed)) return;
  if (disputes(r,ids).some(key => r.previousDisputes?.includes(key))) return 'The same disagreement came up twice.';
  if (r.attempts >= 3 && ['deadline','return','cancel'].includes(r.closed)) return 'Three rounds ended without a decision.';
}
export function reviewRounds(dir, workspace, clock = Date.now, registry = () => []) {
  const sql = new DatabaseSync(join(dir, 'private-reviews.sqlite'));
  sql.exec(
    'PRAGMA busy_timeout=1500; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS rounds(seq INTEGER PRIMARY KEY, workspace TEXT, task INTEGER, id TEXT UNIQUE, data TEXT); CREATE INDEX IF NOT EXISTS round_history ON rounds(workspace,task,seq)'
  );
  // This entry point is private to the authenticated host. Never dispatch it from a user command.
  function exchange(state,principal,task,id,body){
    need(state.workspace===workspace&&principal?.role==='reviewer'&&principal.workspace===workspace,'Review unavailable.',403);
    const row=sql.prepare('SELECT data FROM rounds WHERE workspace=? AND task=? ORDER BY seq DESC LIMIT 1').get(workspace,task);
    const r=row&&JSON.parse(row.data);
    const profile=r?.panel?.profiles.find(p=>p.identity===principal.identity&&p.id===principal.id);
    const t=state.shared.tasks.find(t=>t.id===task);
    need(profile&&!r.accessChanged&&independentSeats(r.panel,r.seats)&&r.id===id&&t&&principal.round===id&&principal.task===task,'Review unavailable.',403);
    if(principal.registered){
      need(same(principal.registered,profile)&&Object.hasOwn(r.invitations??{},profile.id),'Review unavailable.',403);
      principal={...principal,attempt:r.invitations[profile.id]};
    }
    const owner=state.accounts[t.reviewer];
    const edition=material(state.shared,t);
    need(owner?.id===r.owner&&eligible(owner,'reviewer')&&state.accounts[t.owner]?.id===r.author&&
      same(r.edition,edition)&&currentPanel(r.panel,candidates(registry(workspace),new Set([r.author,r.owner,state.accounts[edition.brief?.actor]?.id]))),'Review changed.');
    const now=clock();
    if(body!==undefined){
      const reply=returned.parse(body);
      need(complete(r,reply)&&principal.attempt===reply.attempt,'Check the invitation and answer every check once.');
      const prior=Object.hasOwn(r.agentReplies,profile.id)&&r.agentReplies[profile.id];
      if(prior){
        const {at,receipt,...previous}=prior;
        need(same(previous,reply),'A different response is already sealed.');
        return {receipt};
      }
      need(!r.closed&&!r.decision&&now<r.deadline&&now<principal.expires,'Review closed.');
      need(!Object.values(r.agentReplies).some(x=>x.attempt===reply.attempt),'Duplicate attempt.');
      const receipt=randomUUID();
      r.agentReplies[profile.id]={...reply,receipt,at:now};
      sql.prepare('UPDATE rounds SET data=? WHERE workspace=? AND task=? AND id=?').run(JSON.stringify(r),workspace,task,id);
      run(state,r.owner,{task,command:'read'});
      return {receipt};
    }
    need(!r.closed&&!r.decision&&now<r.deadline&&now<principal.expires,'Review closed.');
    return {...(principal.registered?{attempt:principal.attempt}:{}),round:id,revision:revision(r),deadline:Math.min(r.deadline,principal.expires),question:r.question,
      checks:r.edition.checks.map(({key,title})=>({key,title})),output:r.panel.omitResult ? '' : r.edition.work.output};
  }
  function transaction(fn){
    try {
      sql.exec('BEGIN IMMEDIATE');
    } catch (error) {
      // The write has not started. Never report this safe retry after a possible commit.
      if (error.code === 'ERR_SQLITE_ERROR' && [5, 6].includes(error.errcode & 255))
        need(false, 'Reviews are busy. Keep this page open and try again in a moment.', 503);
      throw error;
    }
    try{const result=fn();sql.exec('COMMIT');return result;}
    catch(error){sql.exec('ROLLBACK');throw error;}
  }
  function run(state, actor, input, connection) {
    const now = clock(),
      accounts = state.accounts,
      board = state.shared;
    if (input.command === 'inbox') {
      need(state.workspace === workspace && eligible(accounts.find(a => a.id === actor), 'reviewer'),
        'Review unavailable.', 403);
      const before = z.int().positive().default(Number.MAX_SAFE_INTEGER).parse(input.before);
      // Select latest first. Paging must never bring a superseded round back.
      const rows = sql.prepare(`
        SELECT seq,task FROM rounds AS r WHERE workspace=? AND seq<? AND
        seq=(SELECT MAX(seq) FROM rounds WHERE workspace=r.workspace AND task=r.task)
        AND json_extract(data,'$.decision') IS NULL
        AND (json_extract(data,'$.owner')=? OR EXISTS
          (SELECT 1 FROM json_each(r.data,'$.seats') WHERE value=?))
        ORDER BY seq DESC LIMIT 26`).all(workspace,before,actor,actor);
      const entries = [];
      for (const item of rows.slice(0,25)) {
        const task = board.tasks.find(t => t.id === item.task);
        if (!visibleTask(board,task)) continue;
        // Use the same access, expiry and edition rules as Results. Return no votes.
        const review = run(state,actor,{command:'read',task:task.id});
        if (!review.id || review.stale || review.withdrawn.includes(actor)) continue;
        const reply = !review.closed && review.seats.includes(actor) && !review.replies[actor];
        const decide = review.owner === actor && review.canOwn && review.mode !== 'advice' &&
          ['collected','deadline'].includes(review.closed);
        if (reply || decide) entries.push({task:task.id,deadline:review.deadline,
          action:reply ? 'Respond' : review.closed === 'deadline' ? 'Check missed deadline' : 'Review responses'});
      }
      return {entries,...(rows.length > 25 ? {next:rows[24].seq} : {})};
    }
    const task = z.int().nonnegative().parse(input.task);
    const t = board.tasks.find((t) => t.id === task);
    const account = (id) => accounts.find((a) => a.id === id);
    const valid = (id) => eligible(account(id), 'reviewer');
    need(state.workspace === workspace && t && valid(actor), 'Review unavailable.', 403);
    const edition = material(board, t);
    const assigned = accounts[t.reviewer]?.id,
      author = accounts[t.owner]?.id;
    const authors = new Set([author, accounts[edition.brief?.actor]?.id]);
    const canOwn = assigned === actor && !!author && !authors.has(actor);
    // A single registry snapshot keeps the invitation list and unavailable list consistent.
    let roster;
    const profiles = () => roster ??= registry(workspace);
    const available = () => candidates(profiles(),new Set([...authors,assigned]));
    const options = () => canOwn ? available() : undefined;
    const resultReady = edition.checks.length > 0 && edition.checks.length <= 200 &&
      !!edition.work.output.trim();
    const setup = canOwn ? { resultReady } : {};
    if (canOwn) {
      const pending = profiles().filter(p => p.qualified === false && p.role === 'reviewer');
      if (pending.length) {
        // Existing clients use IDs. Keep operator notes and access details out of this list.
        setup.unverifiedReviewers = pending.map(p => p.id);
        setup.unverifiedLabels = Object.fromEntries(pending.map(p => [p.id, p.provider + ' · ' + p.version]));
      }
    }
    const args = [workspace, task];
    const latest = sql
      .prepare('SELECT data FROM rounds WHERE workspace=? AND task=? ORDER BY seq DESC LIMIT 1')
      .get(...args);
    let r = latest && JSON.parse(latest.data);
    const { command } = input;
    const save = () =>
      sql
        .prepare('UPDATE rounds SET data=? WHERE workspace=? AND task=? AND id=?')
        .run(JSON.stringify(r), ...args, r.id);
    const current = r?.id ?? null;
    if (command === 'history') {
      const before = z.int().positive().default(Number.MAX_SAFE_INTEGER).parse(input.before);
      return sql
        .prepare(
          "SELECT seq,id,json_extract(data,'$.question') question,json_extract(data,'$.closed') closed FROM rounds WHERE workspace=? AND task=? AND seq<? AND (json_extract(data,'$.owner')=? OR EXISTS(SELECT 1 FROM json_each(rounds.data,'$.seats') WHERE value=?)) ORDER BY seq DESC LIMIT 20"
        )
        .all(...args, before, actor, actor);
    }
    if (command === 'open' || command === 'preview') {
      need(
        canOwn,
        'Only the assigned reviewer can open a round. Choose someone other than the author.',
        403
      );
      need(
        input.previous === current && input.revision === state.revision,
        'Review the current task and round again.'
      );
      const mode = z.enum(['choice', 'result', 'advice']).parse(input.mode);
      const panel = input.panel ? createPanel(input.panel,available()) : undefined;
      need(!panel?.omitResult || mode === 'advice','A result review needs the work product.');
      need(mode !== 'advice' || panel,'Choose at least one agent.');
      need(mode !== 'choice' || !panel,'Use a result round for agent findings.');
      const seats = z.array(z.uuid()).length(roles[mode].length).parse(input.seats);
      need(
        new Set(seats).size === seats.length &&
          seats.every((id) => valid(id) && !authors.has(id) && (mode !== 'choice' || id !== actor)),
        'Choose different active people for each independent role.'
      );
      need(independentSeats(panel, seats),
        'An agent or its operator also has a human seat. Choose a different reviewer.');
      const question = text.parse(input.question),
        deadline = z.int().positive().parse(input.deadline);
      need(deadline > now, 'Choose a future deadline.');
      const starting = mode === 'choice' ? opinion.parse(input.starting) : null;
      need(
        mode === 'choice' || resultReady,
        'Add a result and 1 to 200 checks first.'
      );
      const repeat = r && same(r.edition, edition) && normalized(r.question) === normalized(question);
      const priorIds = repeat ? r.seats.filter(id => valid(id) && !r.withdrawn.includes(id) && r.seals[id]) : [];
      const previousDisputes = repeat && r.mode === mode ? disputes(r,priorIds) : [];
      const attempts = repeat ? r.attempts + 1 : 1;
      need(
        attempts <= 3 && !(repeat && escalation(r,priorIds)),
        'Ask the owner to revise, defer or stop this work.'
      );
      if (panel) {
        const consent = hash([workspace,task,actor,author,current,state.revision,mode,seats,panel,question,deadline,edition]);
        if (command === 'preview') return {
          consent, profiles:panel.profiles, question, deadline,
          checks:edition.checks.map(({key,title})=>({key,title})),
          output:panel.omitResult ? '' : edition.work.output
        };
        need(input.consent === consent,'The review changed. Preview the recipients and work again.');
      } else need(command !== 'preview' && input.consent === undefined,'Choose the reviewers again.');
      if (r && !r.closed) {
        r.closed = 'superseded';
        save();
      }
      r = {
        // Only the host can bind an opening to a connection receipt. A caller
        // cannot choose the ID through the ordinary review command.
        id: connection?.job ?? randomUUID(),
        mode,
        seats,
        ...(panel ? {panel, agentReplies:{},invitations:Object.fromEntries(panel.profiles.map(p=>[p.id,randomUUID()]))} : {}),
        owner: actor,
        author,
        question,
        starting,
        deadline,
        edition,
        started: now,
        attempts,
        previousDisputes,
        closed: null,
        drafts: {},
        seals: {},
        withdrawn: [],
        resolutions: [],
      };
      sql
        .prepare('INSERT INTO rounds(workspace,task,id,data) VALUES(?,?,?,?)')
        .run(...args, r.id, JSON.stringify(r));
    } else if (command === 'read' && input.id && input.id !== current) {
      const row = sql
        .prepare('SELECT data FROM rounds WHERE workspace=? AND task=? AND id=?')
        .get(...args, z.uuid().parse(input.id));
      need(row, 'Round unavailable.', 404);
      r = JSON.parse(row.data);
    } else if (command !== 'read') need(r && input.id === current, 'Open the latest round.');
    if (!r || (!r.seats.includes(actor) && actor !== r.owner)) {
      need(command === 'read', 'Review unavailable.', 403);
      return { ...setup, canOwn, profiles:options(), current: canOwn ? current : null };
    }
    const owner = actor === r.owner && canOwn;
    const reviewerChanged = !r.decision && !!r.panel && !currentPanel(r.panel,available());
    const stale = r.accessChanged === true || !independentSeats(r.panel,r.seats) ||
      reviewerChanged || !same(edition, r.edition) || assigned !== r.owner || author !== r.author;
    if (!r.decision && r.id === current) {
      for (const id of r.seats)
        if (!valid(id) && !r.withdrawn.includes(id)) {
          r.withdrawn.push(id);
          save();
        }
    }
    const eligibleSeat = (id) => valid(id) && !authors.has(id) && !r.withdrawn.includes(id);
    const active = () => r.seats.filter((id) => eligibleSeat(id) && r.seals[id]);
    const close = () => {
      if (!r.closed) {
        if (stale) r.closed = 'changed';
        else if (now >= r.deadline) r.closed = 'deadline';
        else if (active().length === r.seats.length && (!r.panel || progress(r).met)) r.closed = 'collected';
        if (r.closed) save();
      }
    };
    close();
    const sealed = r.seals[actor];
    if (command === 'submit' && sealed) {
      need(
        same(sealed.body, (r.mode === 'choice' ? opinion : review).parse(input.body)),
        'Your answer is sealed. Keep your new note separately.'
      );
      return { receipt: sealed.receipt };
    }
    if(command==='advice'){
      need(owner && !stale && !r.decision && !r.closed && r.mode==='result' &&
        (!r.seats.includes(actor)||sealed) && input.revision===revision(r),'Reopen the current review before saving advice.');
      const entry=manualAdvice.parse({source:input.source,body:input.body,revision:input.revision,at:now});
      const notes=r.advisories??=[];
      if(!notes.some(x=>x.source===entry.source&&x.body===entry.body)){
        need(notes.length<10,'This round already has ten advice notes.');
        notes.push(entry);
        save();
      }
    } else if (command === 'draft' || command === 'submit' || command === 'withdraw') {
      need(!r.closed && r.seats.includes(actor) && eligibleSeat(actor), 'This seat is closed.');
      if (command === 'withdraw') r.withdrawn.push(actor);
      else {
        need(!sealed, 'This seat already answered.');
        if (command === 'draft') {
          const prior = r.drafts[actor];
          need(
            (prior?.version ?? 0) === input.version,
            'Your draft changed. Copy your note before refreshing.'
          );
          r.drafts[actor] = {
            version: input.version + 1,
            text: z.string().max(60000).parse(input.text),
          };
        } else {
          const body = (r.mode === 'choice' ? opinion : review).parse(input.body);
          if (r.mode === 'result')
            need(
              body.length === r.edition.checks.length &&
                r.edition.checks.every((c) => body.some((f) => f.check === c.key)),
              'Review every check once.'
            );
          r.seals[actor] = { receipt: randomUUID(), at: now, body };
          delete r.drafts[actor];
        }
      }
      save();
      close();
      if (command === 'submit') return { receipt: r.seals[actor].receipt };
    } else if (['cancel', 'budget', 'resolve', 'approve', 'return', 'choose'].includes(command)) {
      need(
        owner && !stale && !r.decision && [null, 'collected', 'deadline'].includes(r.closed),
        'This round cannot accept a decision.'
      );
      const note = { actor, at: now, reason: text.parse(input.reason) };
      if (command === 'resolve') {
        const group = concerns(r, active()).find((g) => g.key === input.key);
        need(
          r.closed && group && group.history.length === input.version,
          'Review the latest concern first.'
        );
        r.resolutions.push({
          ...note,
          key: group.key,
          outcome: z.enum(['resolved', 'inconclusive', 'reopened']).parse(input.outcome),
          evidence: text.parse(input.evidence),
        });
      } else {
        if (['approve', 'choose'].includes(command)) {
          need(
            r.mode !== 'advice' && (!r.panel || progress(r).met) && (command === 'choose') === (r.mode === 'choice') &&
              r.closed === 'collected' &&
              active().length === r.seats.length,
            'Complete the required independent responses first.'
          );
          need(!concerns(r, active()).some((c) => c.open), 'Resolve each material concern first.');
          if (command === 'approve') {
            const issue = proofIssue(board, t, accounts);
            need(!issue, issue);
            need(
              t.checks.every((c) => c[1]),
              'Complete the outstanding checks.'
            );
          }
        }
        r.decision = { ...note, action: command };
        r.closed = command;
      }
      save();
    } else need(['read', 'open'].includes(command), 'Unknown review action.', 400);
    // A later role change must not rewrite the evidence behind a final decision.
    // Current access, approval and completion still require live eligibility.
    const ids = r.decision
      ? r.seats.filter(id => r.seals[id] && !r.withdrawn.includes(id))
      : active();
    const reveal = ['collected', 'deadline', 'approve', 'choose', 'return'].includes(r.closed);
    const { drafts, seals, invitations, agentReplies, advisories, starting, previousDisputes, ...shared } = r;
    return {
      ...shared,
      advisories:actor===r.owner?advisories:undefined,
      adviceEdition:owner&&!stale&&!r.closed&&r.mode==='result'&&(!r.seats.includes(actor)||r.seals[actor])?revision(r):undefined,
      ...setup,
      profiles:options(),
      reviewerChanged,
      agentProgress:progress(r),
      agentReplies:reveal ? agentReplies : undefined,
      escalation: owner && !stale ? escalation(r,ids) : undefined,
      canOwn,
      current: canOwn ? (command==='open'?r.id:current) : null,
      historical: command!=='open' && r.id !== current,
      stale,
      roles: roles[r.mode],
      received: ids.length,
      missing: r.seats.filter((id) => !ids.includes(id)),
      draft: drafts[actor],
      starting: reveal || r.owner === actor ? starting : undefined,
      replies: Object.fromEntries(
        Object.entries(seals).filter(([id]) => id === actor || (reveal && ids.includes(id)))
      ),
      concerns: reveal ? concerns(r, ids) : [],
    };
  }
  return {
    // The account may regain access before the next read. Retain the
    // historical decision, but never count it as a fresh authorization.
    withdrawAccount(id) {
      transaction(() => {
        const rows = sql.prepare(`SELECT seq,data FROM rounds WHERE seq IN (
          SELECT max(seq) FROM rounds WHERE workspace=? GROUP BY task,json_extract(data,'$.mode')
        )`).all(workspace);
        const write = sql.prepare('UPDATE rounds SET data=? WHERE seq=? AND workspace=?');
        for (const row of rows) {
          const r = JSON.parse(row.data);
          if (r.owner !== id && !r.seats.includes(id)) continue;
          if (r.decision || r.owner === id) {
            r.accessChanged = true;
            if (!r.decision) r.closed = 'changed';
          }
          if (!r.decision && r.seats.includes(id) && !r.withdrawn.includes(id))
            r.withdrawn.push(id);
          write.run(JSON.stringify(r), row.seq, workspace);
        }
      });
    },
    checkCompletion(board, t, accounts) {
      const row = sql
        .prepare(
          "SELECT data FROM rounds WHERE workspace=? AND task=? AND json_extract(data,'$.mode')='result' ORDER BY seq DESC LIMIT 1"
        )
        .get(workspace, t.id);
      if (!row) return;
      const r = JSON.parse(row.data);
      need(
        r.closed === 'approve' && !r.accessChanged &&
          independentSeats(r.panel, r.seats) &&
          r.owner === accounts[t.reviewer]?.id &&
          [r.owner, ...r.seats].every((id) =>
            eligible(
              accounts.find((a) => a.id === id),
              'reviewer'
            )
          ) &&
          same(r.edition, material(board, t)),
        'Complete an independent review of the current result before approval or delivery.'
      );
      const issue = proofIssue(board, t, accounts);
      need(!issue, issue);
    },
    exchange:(...args)=>transaction(()=>exchange(...args)),
    handle: (state, actor, input, connection) => transaction(() => {
      const response = run(state, actor, input, connection);
      // A failed owner decision rolls back the invitation. If the host stops
      // after the commit, reconciliation reads the same round by receipt ID.
      connection?.beforeCommit();
      return response;
    }),
    close: () => sql.close(),
  };
}

export function validRound(row,people){
 const r=JSON.parse(row.data);
 if(r.accessChanged!==undefined && r.accessChanged!==true)return false;
 if(r.advisories!==undefined&&(!z.array(manualAdvice).max(10).safeParse(r.advisories).success||
 r.mode!=='result'||r.advisories.some(a=>a.revision!==revision(r)||a.at<r.started||a.at>=r.deadline)))return false;
 if(r.panel?.omitResult && r.mode!=='advice')return false;
 if(r.invitations!==undefined){
   const invitations=z.record(z.string(),z.uuid()).safeParse(r.invitations);
   if(!invitations.success||!Array.isArray(r.panel?.profiles)||
     Object.keys(r.invitations).length!==r.panel.profiles.length||
     new Set(Object.values(r.invitations)).size!==r.panel.profiles.length||
     !r.panel.profiles.every(p=>Object.hasOwn(r.invitations,p.id)))return false;
 }
 if(r.panel!==undefined||r.mode==='advice'||r.agentReplies!==undefined){
 if(!r.panel||r.mode==='choice'||!validPanel(r.panel,new Set([r.owner,r.author]))||!r.agentReplies||Array.isArray(r.agentReplies)||typeof r.agentReplies!=='object')return false;
 const attempts=new Set();
 for(const [id,reply] of Object.entries(r.agentReplies)){
 if(!r.panel.profiles.some(p=>p.id===id)||!sealed.safeParse(reply).success||!complete(r,reply)||
 reply.at<r.started||reply.at>=r.deadline||attempts.has(reply.attempt))return false;
 attempts.add(reply.attempt);
 }
 if(['approve','choose','collected'].includes(r.closed)&&!progress(r).met)return false;
 if(r.mode==='advice'&&['approve','choose'].includes(r.closed))return false;
 }
 if(r.id!==row.id||!people.has(r.owner)||!people.has(r.author)||!Object.hasOwn(roles,r.mode)||
 !Array.isArray(r.seats)||new Set(r.seats).size!==roles[r.mode].length||r.seats.length!==roles[r.mode].length||
 !r.seats.every(id=>people.has(id)&&id!==r.author&&(r.mode!=='choice'||id!==r.owner))||
 !r.withdrawn.every(id=>r.seats.includes(id))||!Number.isSafeInteger(r.deadline)||!Number.isSafeInteger(r.started)||
 r.started>=r.deadline||!text.safeParse(r.question).success||!Array.isArray(r.edition.checks)||!Array.isArray(r.resolutions)||
 ![null,'approve','choose','changed','superseded','collected','deadline','cancel','budget','return'].includes(r.closed)||
 (r.mode==='choice'&&!opinion.safeParse(r.starting).success))return false;
 for(const [id,draft] of Object.entries(r.drafts))if(!r.seats.includes(id)||typeof draft.text!=='string'||!Number.isSafeInteger(draft.version))return false;
 for(const [id,seal] of Object.entries(r.seals)){
 if(!r.seats.includes(id)||!z.uuid().safeParse(seal.receipt).success||!Number.isSafeInteger(seal.at)||seal.at>=r.deadline||
 !(r.mode==='choice'?opinion:review).safeParse(seal.body).success)return false;
 if(r.mode==='result'&&(seal.body.length!==r.edition.checks.length||!r.edition.checks.every(c=>seal.body.some(f=>f.check===c.key))))return false;
 }
 if(['approve','choose'].includes(r.closed)){
 if(r.decision?.actor!==r.owner||r.decision.action!==r.closed||r.withdrawn.length||!r.seats.every(id=>r.seals[id])||
 (r.closed==='approve')!==(r.mode==='result')||concerns(r,r.seats).some(c=>c.open))return false;
 }
 return true;
}

// Exercise two enrolled, disposable loopback workspaces. The HTTPS-facing
// policy receives synthetic private-proxy headers over local TCP. Generated
// identities and credentials stay in memory. Compare identity equality at the
// observation boundary, and keep HTTP status, close code and outcome counts.
import assert from 'node:assert/strict';
import { realpath, mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { expect, privateKey, withDeadline, workspaceFixture } from './identity-support.mjs';

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const participants = ['member', 'reviewer', 'admin', 'viewer'];
const teammate = {
  username: 'fixture-participant', name: 'Fictional participant', password: 'Fictional participant phrase 42',
};
const revisedPassword = 'Fictional replacement phrase 43';
const rootPath = fileURLToPath(new URL('../../', import.meta.url));
const trace = (source, scenario, events) => ({ source: 'issue:' + source, surface: 'identity', scenario, events });

async function call(events, label, client, route, body, status = 200, options) {
  const reply = await client.call(route, body, options);
  events.push({ operation: label, status: reply.status });
  return expect(reply, status, label);
}

function confirmStatus(events, label, result, status, code = 0) {
  events.push({ operation: label, status: result.code, ...(result.body?.status ? { phase: result.body.status } : {}) });
  assert.equal(result.code, code, label);
  if (status) assert.equal(result.body?.status, status, label);
  return result.body;
}

async function closeCode(live, code, label) {
  const closed = await withDeadline(live.closed, label);
  assert.equal(closed.code, code, label);
  return closed;
}

async function observeLive(events, client, ws, label) {
  const live = client.live(ws);
  const first = await live.first;
  assert.ok(Number.isSafeInteger(first.revision) && Number.isSafeInteger(first.version), label);
  events.push({ operation: label, status: await live.handshake });
  return live;
}

function board(tag) {
  return {
    projects: ['Fictional project ' + tag], types: ['Writing'], templates: [], messages: [],
    tasks: [{
      id: 1, p: 0, type: 0, s: 0, priority: 2, owner: -1, reviewer: -1, bin: '',
      title: 'Review the launch note ' + tag, date: '', desc: '', checks: [],
      output: '', events: [], minutes: 0,
    }],
  };
}

async function auditHistory(events, label, client) {
  const rows = [];
  const visited = new Set();
  let before;
  do {
    const page = await call(events, label, client, 'audit', { category: 'access', ...(before ? { before } : {}) });
    assert.ok(Array.isArray(page.items), 'Expected an access audit page');
    rows.push(...page.items);
    before = page.before;
    if (before) {
      const cursor = JSON.stringify(before);
      assert.ok(!visited.has(cursor) && visited.size < 10, 'Access audit must advance');
      visited.add(cursor);
    }
  } while (before);
  return rows;
}

async function save(events, label, client, state, update, status = 200) {
  return call(events, label, client, 'save', {
    name: state.accounts[state.slot].name, revision: state.revision, version: state.version,
    mutation: crypto.randomUUID(), data: { ...state.shared, ...state.prefs, ...update },
  }, status, { headers: { 'x-veritas-workspace': state.workspace } });
}

async function enroll(workspace, interrupt) {
  const events = [];
  const { invoke, planArgs } = workspace;
  const { workspace: ws } = confirmStatus(events, 'plan team', await invoke('plan-team', planArgs).done, 'awaiting confirmation');
  assert.match(ws, uuid, 'Plan exports a stable workspace ID');
  const repeated = confirmStatus(events, 'repeat plan', await invoke('plan-team', planArgs).done, 'awaiting confirmation');
  assert.equal(repeated.workspace, ws, 'Plan retry preserves workspace identity');
  confirmStatus(events, 'deny mismatched workspace', await invoke('enroll-team', [...planArgs, crypto.randomUUID()]).done, null, 1);
  assert.equal((await readdir(workspace.dir)).filter(name => name.endsWith('.key')).length, 0);
  if (interrupt) {
    // An independent connection prevents enrollment from writing. The killed
    // process is disposable, and the lock changes no database bytes.
    const file = join(workspace.dir, workspace.binary ? 'veritas-rust.sqlite' : 'veritas.sqlite');
    const connection = new DatabaseSync(file);
    try {
      connection.exec('BEGIN EXCLUSIVE');
      const pending = invoke('enroll-team', [...planArgs, ws]);
      await pause(45);
      const interrupted = pending.p.kill('SIGKILL');
      assert.ok(interrupted, 'Enrollment fixture was still blocked at interruption');
      const result = await pending.done;
      assert.equal(result.signal, 'SIGKILL', 'Stopped before enrollment could commit');
      events.push({ operation: 'interrupt blocked enrollment', status: result.signal });
    } finally {
      connection.exec('ROLLBACK');
      connection.close();
    }
    assert.equal((await readdir(workspace.dir)).filter(name => name.endsWith('.key')).length, 0);
    const same = confirmStatus(events, 'reopen interrupted plan', await invoke('plan-team', planArgs).done, 'awaiting confirmation');
    assert.equal(same.workspace, ws);
  }

  // SQLite serializes confirmations. The CLI may return "already enrolled" or
  // a bounded lock failure for a losing process. The following retry must read
  // the same durable registration.
  const pair = await Promise.all([
    invoke('enroll-team', [...planArgs, ws]).done,
    invoke('enroll-team', [...planArgs, ws]).done,
  ]);
  const confirmed = pair.filter(result => result.body?.status === 'enrolled');
  assert.equal(confirmed.length, 1, 'Exactly one confirmation publishes the owner');
  const result = confirmStatus(events, 'enrollment winner', confirmed[0], 'enrolled');
  const other = pair.find(entry => entry !== confirmed[0]);
  assert.ok(other.code !== 0 || other.body?.status === 'already enrolled', 'Enrollment loser must not publish a second key');
  events.push({ operation: 'enrollment loser', status: other.code, phase: other.body?.status ?? 'blocked' });
  assert.equal(result.workspace, ws);
  const enrollmentKey = await privateKey(workspace, result.keyFile);
  assert.equal((await readdir(workspace.dir)).filter(name => name.endsWith('.key')).length, 1);
  assert.ok((await stat(result.backup)).size > 0, 'Enrollment wrote its backup');
  const after = confirmStatus(events, 'confirm again after race', await invoke('enroll-team', [...planArgs, ws]).done, 'already enrolled');
  assert.equal(after.workspace, ws);
  assert.ok(!after.keyFile, 'Repeated confirmation cannot return a key');
  events.push({ operation: 'inspect enrollment boundary', status: 'private', oneKey: true, backupPresent: true });
  return { evidence: trace(1880, 'identity-enrollment-' + workspace.tag, events), ws, enrollmentKey };
}

async function onboard(workspace, ws, enrollmentKey) {
  const events = [];
  const owner = workspace.client();
  const peer = workspace.client();
  const anonymous = workspace.client();
  const gate = await call(events, 'private sign-in gate', anonymous, 'state');
  assert.equal(gate.login, true);
  assert.equal(gate.setup, false);
  assert.equal(gate.teamInvite, true);
  assert.equal(gate.personalAvailable, false);
  await call(events, 'deny personal mode on team host', anonymous, 'personal', undefined, 403);
  await call(events, 'deny untrusted origin', anonymous, 'state', undefined, 403, {
    headers: { origin: 'https://other.fixture.ts.net' },
  });
  await call(events, 'deny insecure proxy', anonymous, 'state', undefined, 403, {
    headers: { 'x-forwarded-proto': 'http' },
  });
  await call(events, 'deny proxy headers on loopback policy', anonymous, 'state', undefined, 403, {
    remote: false, headers: { 'x-forwarded-proto': 'https' },
  });
  await call(events, 'deny team owner setup over HTTP', anonymous, 'setup', workspace.login, 403);
  const recovery = await owner.call('recover', { ...workspace.login, code: enrollmentKey });
  events.push({ operation: 'claim reserved owner', status: recovery.status });
  expect(recovery, 200, 'claim reserved owner');
  assert.ok(recovery.headers['set-cookie']?.some(cookie => /; *Secure\b/i.test(cookie) && /; *HttpOnly\b/i.test(cookie)),
    'Private team credentials must use a Secure, HttpOnly cookie');
  const ownerId = owner.session.actor;
  assert.match(ownerId, uuid);
  const renewed = recovery.body.recovery;
  assert.ok(typeof renewed === 'string' && renewed !== enrollmentKey, 'Activation rotates the recovery code');
  await call(events, 'deny reused owner enrollment', anonymous, 'recover', { ...workspace.login, code: enrollmentKey }, 403);
  const state = await call(events, 'read owner state', owner, 'state');
  assert.equal(state.workspace, ws);
  assert.equal(state.accounts[0].id, ownerId);
  assert.equal(state.accounts[0].role, 'owner');
  assert.equal(state.accounts.length, 1);
  await save(events, 'initialize board', owner, state, board(workspace.tag));

  await call(events, 'deny invitation without verification', owner, 'invite', {
    label: teammate.name, username: teammate.username, role: 'member',
  }, 400);
  const first = await call(events, 'issue verified invitation', owner, 'invite', {
    label: teammate.name, username: teammate.username, role: 'member', verified: true,
  });
  assert.ok(first.code, 'Invitation reply carries a one-time code');
  const pending = (await owner.call('state')).body.invites.find(row => row.username === teammate.username);
  assert.ok(pending && !JSON.stringify(pending).includes(first.code), 'The state projection cannot disclose the invitation code');
  const next = await call(events, 'rotate pending invitation', owner, 'invite', { resend: pending.id, label: teammate.name });
  assert.ok(next.code && next.code !== first.code, 'Resend invalidates the previously issued code');
  await call(events, 'deny prior invitation', peer, 'join', { ...teammate, code: first.code }, 403);
  await call(events, 'deny unrelated recipient', peer, 'join', { ...teammate, username: 'wrong-recipient', code: next.code }, 403);
  const joined = await call(events, 'accept exact recipient once', peer, 'join', { ...teammate, code: next.code });
  assert.equal(joined.accepted, true);
  assert.ok(!peer.session.cookie, 'Joining a team is separate from browser login');
  await call(events, 'deny reused invitation', anonymous, 'join', { ...teammate, code: next.code }, 403);
  await call(events, 'sign in after acceptance', peer, 'login', teammate);
  assert.equal(peer.session.actor, joined.actor);
  const peerState = await call(events, 'read participant state', peer, 'state');
  assert.equal(peerState.accounts[peerState.slot].role, 'member');
  assert.deepEqual(peerState.invites, []);
  assert.equal(peerState.workspace, ws);
  await call(events, 'deny actor header for another account', peer, 'audit', {}, 409, {
    headers: { 'x-veritas-user': ownerId },
  });
  const membership = { id: peer.session.actor, previous: 'member', role: 'owner' };
  await call(events, 'deny participant changing ownership', peer, 'role', membership, 403);

  return { owner, peer, renewed, evidence: trace(1883, 'identity-private-invitation-' + workspace.tag, events) };
}

async function roleMatrix(workspace, ws, { owner, peer }) {
  const events = [];
  const id = peer.session.actor;
  const ownerId = owner.session.actor;
  const changes = new Set();
  let submittedWhileAdmin;
  async function move(previous, role) {
    const label = previous + ' to ' + role;
    const live = await observeLive(events, peer, ws, 'subscribe ' + label);
    try {
      await call(events, label, owner, 'role', { id, previous, role });
      const closed = await closeCode(live, 4403, 'close on ' + label);
      events.push({ operation: 'close on ' + label, status: closed.code });
      const state = await call(events, 'read ' + role + ' authority', peer, 'state');
      assert.equal(state.accounts[0].id, ownerId);
      assert.equal(state.accounts[0].role, 'owner');
      assert.equal(state.accounts[state.slot].id, id);
      assert.equal(state.accounts[state.slot].role, role);
      changes.add(previous + '/' + role);
      return state;
    } finally {
      live.close();
    }
  }

  const checked = new Set();
  async function verifyRole(role, state) {
    if (checked.has(role)) return;
    checked.add(role);
    await call(events, role + ' audit access', peer, 'audit', { category: 'access' }, role === 'admin' ? 200 : 403);
    const changed = structuredClone(state.shared.tasks);
    changed[0].title = 'Board edit by ' + role;
    await save(events, role + ' shared edit', peer, state, { tasks: changed },
      ['admin', 'member'].includes(role) ? 200 : 403);
    if (role === 'viewer') {
      const after = await call(events, 'read before viewer preferences edit', peer, 'state');
      await save(events, 'allow viewer preferences', peer, after, { dark: !after.prefs.dark });
    }
    if (role === 'admin') {
      // Retain the exact request and authenticated session while permission is
      // available. Deliver it after the owner demotes this session's account.
      submittedWhileAdmin = { label: 'Queued invitation', username: 'queued-fixture', role: 'member', verified: true };
    }
  }

  await verifyRole('member', await call(events, 'read member authority', peer, 'state'));
  for (let index = 0; index < participants.length; index++) {
    const current = participants[index];
    for (const next of participants.slice(index + 2)) {
      await verifyRole(next, await move(current, next));
      if (current !== 'admin' && next === 'admin') {
        await move(next, current);
        await call(events, 'deny request queued before demotion', peer, 'invite', submittedWhileAdmin, 403);
      } else await move(next, current);
    }
    if (index + 1 < participants.length) {
      const next = participants[index + 1];
      await verifyRole(next, await move(current, next));
    }
  }
  for (let index = participants.length - 1; index > 0; index--) {
    await move(participants[index], participants[index - 1]);
  }
  assert.equal(changes.size, 12, 'All directed role pairs were exercised');
  assert.equal(checked.size, 4, 'All non-owner role permission levels were exercised');
  await call(events, 'deny stale role transition', owner, 'role', { id, previous: 'viewer', role: 'reviewer' }, 409);
  await call(events, 'deny owner demotion', owner, 'role', { id: ownerId, role: 'member' }, 400);
  await call(events, 'deny owner removal', owner, 'remove', { id: ownerId }, 400);
  const audit = await auditHistory(events, 'read owner role audit', owner);
  const rows = audit.filter(row => row.action === 'role' && row.actor === ownerId && row.target === id);
  assert.equal(rows.length, 12, 'Each accepted role change has one attributable audit event');
  return trace(1866, 'identity-role-matrix-' + workspace.tag, events);
}

async function isolate(first, second) {
  const events = [];
  assert.notEqual(first.ws, second.ws, 'Workspaces have separate IDs');
  const guest = second.host.client(first.owner.session);
  const wrong = await call(events, 'deny sibling cookie on state', guest, 'state');
  assert.equal(wrong.login, true);
  assert.equal(wrong.shared, undefined);
  await call(events, 'deny sibling cookie on write', guest, 'save', {}, 401);
  const own = await call(events, 'read actual second workspace', second.owner, 'state');
  assert.equal(own.shared.projects[0], 'Fictional project right');
  const otherScope = await second.owner.call('state', undefined, { headers: { 'x-veritas-workspace': first.ws } });
  assert.ok([400, 403, 404].includes(otherScope.status), 'Wrong workspace cannot read any state');
  events.push({ operation: 'deny wrong workspace header', status: otherScope.status });
  const attempted = second.owner.live(first.ws);
  try {
    const status = await withDeadline(attempted.handshake, 'wrong workspace live handshake');
    assert.equal(status, 403);
    events.push({ operation: 'deny sibling live path', status });
  } finally {
    attempted.close();
  }
  const sibling = guest.live(second.ws);
  try {
    const status = await withDeadline(sibling.handshake, 'wrong workspace live credential');
    assert.equal(status, 403);
    events.push({ operation: 'deny sibling live credential', status });
  } finally {
    sibling.close();
  }
  await call(events, 'deny left recipient using right identity', first.owner, 'role', {
    id: second.peer.session.actor, role: 'viewer',
  }, 400);
  return trace(1864, 'identity-two-workspaces', events);
}

async function summaryTokens(workspace, sibling, ws, { owner, peer }) {
  const events = [];
  const id = peer.session.actor;
  const client = workspace.client();
  const headers = code => ({ authorization: 'Bearer ' + code });
  const issue = async (actor, label) => {
    const state = await call(events, 'read current revision for ' + label, actor, 'state');
    const token = await call(events, 'issue token ' + label, actor, 'issueToken', { revision: state.revision, label });
    assert.ok(typeof token.code === 'string' && token.code.length >= 32, 'Token is returned exactly once');
    return token.code;
  };
  const code = await issue(owner, 'Explicit revoke');
  const summary = await call(events, 'read aggregate board counts', client, 'agent/summary', undefined, 200, { headers: headers(code) });
  assert.deepEqual(Object.keys(summary).sort(), ['agent', 'counts'], 'The summary exposes only agent ID and counts');
  assert.match(summary.agent, uuid);
  assert.deepEqual(summary.counts, [1, 0, 0, 0], 'Counts include one visible to-do task');
  events.push({ operation: 'verify aggregate only', status: 'verified', counts: summary.counts });
  await call(events, 'deny token as only write credential', client, 'save', {}, 403, { headers: headers(code) });
  await call(events, 'deny token mixed with browser write authority', owner, 'save', {}, 403, { headers: headers(code) });
  await call(events, 'deny token for non-aggregate read', client, 'state', undefined, 403, { headers: headers(code) });
  await call(events, 'deny token on sibling workspace', sibling.client(), 'agent/summary', undefined, 401, { headers: headers(code) });
  const read = await call(events, 'read issued token summary', owner, 'state');
  assert.ok(!JSON.stringify(read.agentTokens).includes(code), 'Token listing never returns the raw token');
  const token = read.agentTokens.find(row => row.id === summary.agent);
  assert.ok(token, 'Owner can identify the issued token without its secret');
  await call(events, 'revoke aggregate token', owner, 'revokeToken', { id: token.id, revision: read.revision });
  await call(events, 'deny explicitly revoked aggregate token', client, 'agent/summary', undefined, 401, { headers: headers(code) });

  await call(events, 'promote separate issuer', owner, 'role', { id, previous: 'member', role: 'admin' });
  const adminCode = await issue(peer, 'Demoted issuer');
  await call(events, 'read active issuer totals', client, 'agent/summary', undefined, 200, { headers: headers(adminCode) });
  const agentSocket = client.live(ws, { headers: headers(adminCode) });
  try {
    const status = await withDeadline(agentSocket.handshake, 'token live scope');
    assert.equal(status, 403, 'Agent totals credentials are HTTP-only');
    events.push({ operation: 'deny token on live subscription', status });
  } finally {
    agentSocket.close();
  }

  const second = workspace.client();
  await call(events, 'sign into second issuer browser', second, 'login', teammate);
  const subscribed = [
    await observeLive(events, peer, ws, 'subscribe first issuer browser'),
    await observeLive(events, second, ws, 'subscribe second issuer browser'),
  ];
  try {
    await call(events, 'demote active issuer', owner, 'role', { id, previous: 'admin', role: 'viewer' });
    for (const [index, live] of subscribed.entries()) {
      const closed = await closeCode(live, 4403, 'close demoted issuer browser');
      assert.equal(closed.frames, 1, 'Demoted sessions received no frames beyond initial state');
      events.push({ operation: 'close issuer browser ' + (index + 1), status: closed.code, frames: closed.frames });
    }
  } finally {
    for (const live of subscribed) live.close();
  }
  await call(events, 'deny token after issuer demotion', client, 'agent/summary', undefined, 401, { headers: headers(adminCode) });
  const viewer = await call(events, 'read demoted issuer scope', peer, 'state');
  assert.equal(viewer.agentTokens, undefined, 'Read-only role does not list tokens');
  await call(events, 'deny viewer issuing aggregate token', peer, 'issueToken', { revision: viewer.revision, label: 'Viewer' }, 403);
  await call(events, 'promote issuer again', owner, 'role', { id, previous: 'viewer', role: 'admin' });
  await call(events, 'deny token after issuer regained role', client, 'agent/summary', undefined, 401, { headers: headers(adminCode) });
  return trace(1865, 'identity-aggregate-token-authority', events);
}

async function revokeAndRecover(workspace, ws, { owner, peer, renewed }) {
  const events = [];
  const peerId = peer.session.actor;
  const otherBrowser = workspace.client();
  await call(events, 'open second participant browser', otherBrowser, 'login', teammate);
  const oldPeer = workspace.client(otherBrowser.session);
  const viewing = await observeLive(events, otherBrowser, ws, 'open revoked-browser subscription');
  const browsers = await call(events, 'list owner-manageable browsers', owner, 'browsers', {});
  const targeted = browsers.find(row => row.user === peerId && !row.current);
  assert.ok(targeted, 'Owner can find participant browser');
  // Ask the participant second browser for its exact record. The owner is the
  // actor on the revoke, which leaves the participant first browser in place.
  const self = await call(events, 'locate exact browser', otherBrowser, 'browsers', {});
  const id = self.find(row => row.current)?.id;
  assert.ok(id, 'A current browser has its own target ID');
  await call(events, 'revoke selected browser', owner, 'revoke-browser', { id });
  events.push({ operation: 'close revoked subscription', status: (await closeCode(viewing, 4401, 'browser revocation')).code });
  assert.equal((await oldPeer.call('state')).body.login, true);
  assert.equal((await peer.call('state')).body.workspace, ws, 'Other participant browser stays signed in');

  const oldOwner = workspace.client(owner.session);
  const priorOwner = await observeLive(events, oldOwner, ws, 'subscribe before recovery');
  const recovered = await call(events, 'recover with current key', workspace.client(), 'recover', {
    ...workspace.login, password: revisedPassword, code: renewed,
  }, 200, { remember: false });
  assert.equal(recovered.actor, oldOwner.session.actor);
  assert.ok(recovered.recovery && recovered.recovery !== renewed);
  events.push({ operation: 'close old owner after recovery', status: (await closeCode(priorOwner, 4401, 'owner recovery')).code });
  // Drop the newly issued credentials before restarting. Login and audit must
  // reconstruct the committed result without replaying the one-use recovery.
  const interrupted = await workspace.stop('SIGKILL');
  assert.equal(interrupted.signal, 'SIGKILL');
  events.push({ operation: 'interrupt after recovery commit', status: interrupted.signal });
  await workspace.start();
  assert.equal((await oldOwner.call('state')).body.login, true);
  assert.equal((await oldPeer.call('state')).body.login, true);
  await call(events, 'deny reused recovery after restart', workspace.client(), 'recover', {
    ...workspace.login, password: revisedPassword, code: renewed,
  }, 403);
  await call(events, 'deny old password after restart', workspace.client(), 'login', workspace.login, 403);
  const replacement = workspace.client();
  await call(events, 'login with recovered password', replacement, 'login', { ...workspace.login, password: revisedPassword });
  const state = await call(events, 'read recovered owner identity', replacement, 'state');
  assert.equal(state.accounts.filter(account => account.role === 'owner').length, 1);
  assert.equal(state.accounts[0].id, recovered.actor);
  const audit = await auditHistory(events, 'read durable access decisions', replacement);
  const recoveries = audit.filter(row => row.action === 'recover' && row.actor === recovered.actor);
  const revocations = audit.filter(row => row.action === 'revoke-browser' && row.target === peerId);
  assert.equal(recoveries.length, 2, 'One owner activation and one later recovery were recorded');
  assert.equal(revocations.length, 1, 'One chosen-browser revocation was recorded');
  events.push({ operation: 'verify durable access decisions', status: 'verified', recoveries: recoveries.length,
    revocations: revocations.length, owners: state.accounts.filter(account => account.role === 'owner').length });

  await workspace.stop();
  const reset = confirmStatus(events, 'operator resets stopped account', await workspace.invoke('reset', [workspace.login.username]).done);
  const recoveryKey = await privateKey(workspace, reset.keyFile);
  await workspace.start();
  const anonymous = workspace.client();
  assert.equal((await replacement.call('state')).body.login, true);
  await call(events, 'deny pre-reset recovery code', anonymous, 'recover', {
    ...workspace.login, password: revisedPassword, code: recovered.recovery,
  }, 403);
  const resetActor = await call(events, 'claim operator reset code once', anonymous, 'recover', {
    ...workspace.login, password: revisedPassword, code: recoveryKey,
  });
  assert.equal(resetActor.actor, recovered.actor);
  await call(events, 'deny reused operator reset code', workspace.client(), 'recover', {
    ...workspace.login, password: revisedPassword, code: recoveryKey,
  }, 403);
  return trace(1867, 'identity-recovery-interruption-and-revocation', events);
}

export async function capture(binary) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'veritas-identity-')));
  const hosts = [];
  try {
    for (const tag of ['left', 'right']) hosts.push(await workspaceFixture(root, tag, binary));
    async function stage(run) {
      const settled = await Promise.allSettled(hosts.map(run));
      for (const result of settled) {
        if (result.status === 'rejected') throw result.reason;
      }
      return settled.map(result => result.value);
    }
    const registrations = await stage((host, index) => enroll(host, index === 0));
    await stage(host => host.start());
    const members = await stage((host, index) => {
      const { ws, enrollmentKey } = registrations[index];
      return onboard(host, ws, enrollmentKey);
    });
    const matrices = await stage((host, index) => roleMatrix(host, registrations[index].ws, members[index]));
    const scopes = await isolate(...hosts.map((host, index) => ({ host, ws: registrations[index].ws, ...members[index] })));
    const tokens = await summaryTokens(hosts[1], hosts[0], registrations[1].ws, members[1]);
    const restart = await revokeAndRecover(hosts[0], registrations[0].ws, members[0]);
    return [...registrations.map(row => row.evidence), ...members.map(row => row.evidence), ...matrices, scopes, tokens, restart];
  } finally {
    await Promise.allSettled(hosts.map(host => host.stop()));
    await rm(root, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [mode, binary = join(rootPath, 'target/debug/vk')] = process.argv.slice(2);
  if (!['reference', 'native'].includes(mode)) throw Error('Use identity.mjs reference or identity.mjs native [absolute vk path]');
  console.log(JSON.stringify(await capture(mode === 'native' ? resolve(binary) : undefined), null, 2));
}

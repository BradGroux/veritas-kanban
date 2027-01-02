// Project the existing invitation sequence from a disposable native workspace.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function scenario(traces, issue, surface, name) {
  const events = [];
  traces.push({ source: 'issue:' + issue, surface, scenario: name, events });
  return {
    record(step, reply, fields = {}) {
      const error = reply.body?.error;
      events.push({ step, status: reply.status, ...(error ? { error } : {}), ...fields });
    },
  };
}

export async function invitation(host, owner, editor) {
  const anonymous = host.client();
  const ownerClient = host.client();
  const memberClient = host.client();
  const traces = [];
  const { record } = scenario(traces, 1902, 'http', 'workspace-invitation');
  const local = { remote: false };
  record('anonymous-save', await anonymous.call('save', {}, local));
  record('foreign-origin-setup', await anonymous.call('setup', owner, {
    ...local, headers: { origin: 'https://fixture.invalid' },
  }));
  const setup = await ownerClient.call('setup', owner, local);
  assert.ok(ownerClient.session.cookie && ownerClient.session.actor && setup.body.recovery, 'Owner fixture setup failed');
  record('setup-owner', setup, {
    issuedSession: Boolean(ownerClient.session.cookie), issuedRecovery: Boolean(setup.body.recovery),
  });
  record('repeat-setup', await anonymous.call('setup', owner, local));
  const sent = await ownerClient.call('invite', { label: editor.name }, local);
  assert.ok(sent.body.code, 'Invitation fixture setup failed');
  record('invite-member', sent);
  const request = { ...editor, code: sent.body.code };
  const joined = await memberClient.call('join', request, local);
  assert.ok(memberClient.session.cookie && memberClient.session.actor, 'Member fixture setup failed');
  record('join-member', joined, {
    issuedSession: Boolean(memberClient.session.cookie), distinctActor: memberClient.session.actor !== ownerClient.session.actor,
  });
  record('reuse-invitation', await anonymous.call('join', { ...request, username: 'reference-other' }, local));
  return { trace: traces[0], ownerClient, memberClient, anonymous };
}

export async function projectInvitation(host) {
  const { trace } = await invitation(host, host.login, {
    ...host.login, username: 'fixture-editor', name: 'Fixture editor',
  });
  return trace;
}

export async function captureWorkspace(binary, name, project) {
  const { workspaceFixture } = await import('./identity-support.mjs');
  const root = await mkdtemp(join(tmpdir(), 'vk-candidate-'));
  try {
    const host = await workspaceFixture(root, name, binary);
    try {
      await host.start({ teamMode: false });
      return await project(host);
    } finally {
      await host.stop();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

export async function captureInvitation(binary) {
  return captureWorkspace(binary, 'invitation', projectInvitation);
}

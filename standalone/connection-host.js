import { z } from 'zod';
import { check, token, digest } from './store.js';
import { connectionRuns } from './connection-runs.js';
import { connectionTasks } from './connection-tasks.js';

const request = z.strictObject({
  action: z.literal('task.create'),
  edition: z.literal('1'),
  key: z.string().trim().min(1).max(128),
  project: z.string().regex(/^(0|[1-9]\d*)$/),
  fields: z.strictObject({
    revision: z.string().regex(/^(0|[1-9]\d*)$/),
    title: z.string().trim().min(1).max(500),
    desc: z.string().max(12000).optional(),
  }),
});

// Local shared host only. Credentials last at most as long as the issuing session.
export function connectionHost(dir, store) {
  const codes = new Map();
  const runs = connectionRuns(dir, store.workspace, (u) => u?.role === 'owner');
  const tasks = connectionTasks(store, runs);
  function owner(u, key, data) {
    check(u.role === 'owner', 'Owner required.', 403);
    const { command, grantId, job } = data;
    runs.expire();
    if (command === 'list') return runs.list(u, data.before);
    if (command === 'requests') return runs.requests(u, grantId, data.before);
    if (command === 'preview') return tasks.preview(u, grantId, job);
    if (command === 'accept') return tasks.accept(u, grantId, job, data.revision);
    if (command === 'reconcile') return tasks.reconcile(u, grantId, job);
    if (command === 'cancel') return runs.advance(grantId, job, 'cancel', u);
    if (command === 'create') {
      const rules = data.policy;
      check(
        rules?.action === 'task.create' &&
          rules.edition === '1' &&
          rules.approval === true &&
          rules.maxCents === 0 &&
          rules.expires <= Date.now() + 900000 &&
          Array.isArray(rules.fields) &&
          rules.fields.includes('title') &&
          rules.fields.includes('revision') &&
          rules.fields.every((f) => ['title', 'desc', 'revision'].includes(f)),
        'Allow only reviewed task proposals for up to 15 minutes.'
      );
      const board = store.read(u).shared;
      const p = Number(rules.project);
      check(
        Number.isSafeInteger(p) &&
          p >= 0 &&
          String(p) === rules.project &&
          board?.projects[p] &&
          !board.archived?.includes(p),
        'Select an active project.'
      );
    }
    for (const [hash, entry] of codes) if (entry.expires <= Date.now()) codes.delete(hash);
    const issuing = command === 'create' || command === 'rotate';
    if (issuing)
      check(
        codes.size < 32 ||
          [...codes.values()].some((c) => command === 'rotate' && c.grantId === grantId),
        'Disconnect an unused caller.',
        429
      );
    const result = runs.manage(u, command, command === 'create' ? data.policy : grantId);
    if (command === 'revoke' || command === 'rotate')
      for (const [hash, entry] of codes) if (entry.grantId === grantId) codes.delete(hash);
    if (!issuing) return result;
    const code = token();
    codes.set(digest(code), { ...result, session: digest(key), issuer: u.id });
    return { ...result, code };
  }
  function caller(code, data) {
    const identity = codes.get(digest(code));
    check(identity && identity.expires > Date.now(), 'Reconnect the caller.', 401);
    const u = store.sessionByHash(identity.session);
    check(u?.role === 'owner' && u.id === identity.issuer, 'Reconnect the caller.', 401);
    const active = runs.manage(u, 'inspect', identity.grantId);
    check(
      active.state === 'active' && !active.pausedAll && active.generation === identity.generation,
      'Caller paused or revoked.',
      403
    );
    const board = store.read(u);
    const p = Number(active.project);
    check(
      board.shared?.projects[p] && !board.shared.archived?.includes(p),
      'Project unavailable.',
      403
    );
    if (data.command === 'discover')
      return {
        version: 1,
        project: active.project,
        revision: board.revision,
        caller: [active.action],
        fields: active.fields,
        approval: true,
        subscriber: [],
        worker: [],
        reviewer: [],
      };
    if (data.command === 'submit') return runs.submit(identity, request.parse(data.request), 0);
    if (data.command === 'history')
      return { receipts: runs.history(identity, data.before, data.limit) };
    check(data.command === 'status' && typeof data.job === 'string');
    const result = runs.status(identity, data.job);
    check(result, 'Receipt unavailable.', 404);
    return result;
  }
  return { owner, caller, close: runs.close };
}

import { readConfig } from './regular-file.js';
import { isAbsolute } from 'node:path';
import { z } from 'zod';
import { check, digest } from './store.js';
import { localWorker, stdioWorker, performWork, previewWorker } from './worker-adapter.js';

// Only the host operator can install a second reader. No request chooses a program.
export function workerOwner(runs, store, file = process.env.VERITAS_CHECKLIST_PY) {
  const workers = new Map([['Open items', localWorker]]);
  if (file && isAbsolute(file)) {
    // Keep the reviewed script fixed across discovery and execution, even if the file changes.
    try {
      const script = readConfig(file, 16000);
      if (digest(script) === '970f6eb8d4cb06f97ea14007acf6d56583529c59c141956242e2cbf5a8e0870b')
        workers.set(
          'Checklist reader',
          stdioWorker('python3', ['-I', '-c', script.toString('utf8')])
        );
    } catch {
      /* The optional worker is unavailable. Keep the built-in reader independent. */
    }
  }
  const pending = new Map();
  const active = new Map();
  function stop(grantId) {
    for (const [id, controller] of active) if (!grantId || grantId === id) controller.abort();
  }
  async function handle(user, key, data) {
    const { command, grantId } = data;
    const session = digest(key);
    function authorize() {
      const current = store.sessionByHash(session);
      check(
        current?.role === 'owner' && current.id === user.id,
        'Connect as the current owner.',
        403
      );
      return store.read(current);
    }
    const state = authorize();
    const availableAction = (board, slot) => {
      const action = board?.actions?.[slot];
      if (action?.runner === 'checklist.open' && action.effect === 'Read only' && !board.removedActions?.includes(slot))
        return action;
    };
    if (command === 'workers') return {
      names: [...workers.keys()],
      actions: (state.shared?.actions ?? []).flatMap((action, slot) =>
        availableAction(state.shared, slot) ? [{ slot, name: action.name }] : []),
    };
    const adding = command === 'addWorker';
    const inspect = () => runs.manage(user, 'inspect', grantId);
    const policy = adding ? null : inspect();
    const name = adding ? data.worker : policy.caller;
    const adapter = workers.get(name);
    check(
      adapter && (adding || policy.action === 'work.run'),
      'Choose an installed checklist worker.',
      409
    );
    const project = adding ? String(z.int().nonnegative().parse(data.project)) : policy.project;
    function destination(board) {
      const label = board?.projects[Number(project)];
      check(label && !board.archived?.includes(Number(project)), 'Choose an active project.', 409);
      return label;
    }
    const label = destination(state.shared);
    const actionSlot = adding && data.libraryAction !== undefined ? z.int().nonnegative().parse(data.libraryAction) : policy?.libraryAction;
    function checkLibraryAction(board) {
      if (actionSlot === undefined) return;
      const action = availableAction(board, actionSlot);
      check(action, 'This Library action changed or was removed. Connect its current edition.', 409);
      return action.name;
    }
    const actionName = checkLibraryAction(state.shared);
    if (adding) {
      check(label === data.label, 'Check the project name again.', 409);
      return runs.manage(user, 'create', {
        caller: name,
        project,
        action: 'work.run',
        edition: '1',
        fields: ['text', 'consent'],
        expires: Date.now() + 900000,
        maxRequests: 10,
        maxConcurrent: 1,
        maxMillis: 5000,
        maxCents: 0,
        approval: false,
        ...(actionSlot !== undefined ? { libraryAction: actionSlot } : {}),
      });
    }
    const grant = () => {
      const current = authorize();
      check(destination(current.shared) === label, 'Check the destination again.', 409);
      checkLibraryAction(current.shared);
      return inspect();
    };
    for (const [id, p] of pending) if (p.until <= Date.now()) pending.delete(id);
    try {
      if (command === 'previewWorker') {
        check(
          policy.state === 'active' &&
            !policy.pausedAll &&
            !active.has(grantId) &&
            !policy.active &&
            policy.used < policy.maxRequests &&
            policy.expires > Date.now(),
          'Check the worker limit and earlier requests.',
          409
        );
        const token = { until: Date.now() + 60000 };
        pending.set(grantId, token);
        const preview = await previewWorker(adapter, data.input, policy).catch((e) => {
          if (pending.get(grantId) === token) pending.delete(grantId);
          throw e;
        });
        check(pending.get(grantId) === token, 'Preview the current checklist again.', 409);
        const current = grant();
        check(
          current.state === 'active' && !current.pausedAll && current.expires > Date.now(),
          'Resume an active connection.',
          409
        );
        const id = crypto.randomUUID();
        pending.set(grantId, {
          id,
          label,
          session,
          consent: preview.consent,
          until: Math.min(policy.expires, Date.now() + 60000),
        });
        return { ...preview, label, id, until: pending.get(grantId).until, ...(actionName ? { actionName } : {}) };
      }
      const saved = pending.get(grantId);
      check(
        saved &&
          saved.id === data.id &&
          saved.label === label &&
          saved.session === session &&
          !active.has(grantId),
        'Preview the current checklist again.',
        409
      );
      pending.delete(grantId);
      const controller = new AbortController();
      active.set(grantId, controller);
      try {
        return await performWork(
          runs,
          adapter,
          grant,
          data.input,
          saved.id,
          saved.consent,
          controller.signal
        );
      } finally {
        active.delete(grantId);
      }
    } catch (error) {
      if (error.status) throw error;
      check(false, 'Check the worker and its requests. Preview the current checklist again.', 409);
    }
  }
  return {
    handle,
    stop(grantId) {
      if (grantId) pending.delete(grantId);
      else pending.clear();
      stop(grantId);
    },
  };
}

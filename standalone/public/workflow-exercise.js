import { previewKey, simulate } from './automation.js';
import { openItems } from './checklist-worker.js';

export const finished = (state) =>
  ['complete', 'cancelled', 'expired', 'rejected'].includes(state.status);
function requireState(ok, message = 'The run changed. Reopen it to see the latest step.') {
  if (!ok) throw Error(message);
}
export function beginExercise(def, event, access, preview, now, id) {
  requireState(
    preview?.key === previewKey(def, event, access),
    'Preview these steps and inputs again.'
  );
  const expected = simulate(def, event, access, preview.commands);
  requireState(expected.status === 'complete', 'Finish the preview first.');
  return startWorkflowRun(def, event, access, now, id, {
    expected: expected.trace.map((t) => t.step),
    expectedResult: expected.result,
    expectedSeconds: expected.seconds,
  });
}

export function startWorkflowRun(def, event, access, now, id, expected = {}) {
  simulate(def, event, access);
  const run = structuredClone({
    id, def, event, access, ...expected,
    started: now,
    updated: now,
    revision: 1,
    trace: [],
    step: 0,
    status: 'running',
  });
  run.values = { ...event };
  return advance(run, now);
}
function record(run, now, detail) {
  run.trace.push({ step: run.step, at: now, detail });
}
function advance(run, now) {
  while (run.status === 'running') {
    const s = run.def.steps[run.step];
    if (s.kind === 'condition') {
      const yes = run.values[s.field] === s.equals;
      record(run, now, yes ? 'Yes' : 'No');
      run.step = yes ? s.yes : s.no;
    } else if (s.kind === 'result') {
      run.result = run.values[s.field];
      record(run, now, s.label + ' · ' + run.result);
      run.status = 'complete';
    } else {
      run.status = s.kind;
      if (s.kind === 'wait') run.due = now + s.seconds * 1000;
      record(
        run,
        now,
        s.kind === 'agent'
          ? 'Agent input · ' + s.field + ' · ' + run.values[s.field]
          : s.kind === 'approval'
            ? 'Local decision for ' + s.label
            : 'Wait until ' + new Date(run.due).toISOString()
      );
    }
  }
  return run;
}
export function actOnExercise(previous, access, command, now, providerReply) {
  requireState(!finished(previous));
  const run = structuredClone(previous);
  run.revision++;
  if (command === 'cancel') {
    run.status = 'cancelled';
    return run;
  }
  requireState(
    JSON.stringify(run.access) === JSON.stringify(access),
    'Access changed. Cancel this run and preview again.'
  );
  if (now < run.updated || now - run.started >= 3600000) {
    run.status = 'expired';
    return run;
  }
  run.updated = now;
  if (command === 'pause' && run.status !== 'paused') {
    run.resume = run.status;
    run.status = 'paused';
    return run;
  }
  if (run.status === 'paused') {
    requireState(command === 'resume');
    run.status = run.resume;
    delete run.resume;
    return run;
  }
  const step = run.def.steps[run.step];
  if (run.status === 'wait') {
    requireState(command === 'continue');
    requireState(now >= run.due, 'The wait has not ended yet.');
    delete run.due;
  } else if (run.status === 'agent') {
    requireState(command === 'run');
    const output = providerReply ?? (openItems(String(run.values[step.field])) || 'No open checklist items');
    run.values['reply' + (run.step + 1)] = output;
    record(run, now, (providerReply === undefined ? 'Open items returned ' : 'Workspace model returned ') + output);
  } else {
    requireState(run.status === 'approval' && ['approve', 'reject'].includes(command));
    record(run, now, command === 'approve' ? 'Approved locally' : 'Rejected locally');
    if (command === 'reject') {
      run.status = 'rejected';
      return run;
    }
  }
  run.step = step.next;
  run.status = 'running';
  return advance(run, now);
}
export function compareSteps(run) {
  const observed = run.trace.map((t) => t.step);
  const difference = observed.findIndex((step, i) => run.expected[i] !== step);
  if (difference >= 0) {
    const expected = run.expected[difference];
    return 'Path changed. Expected ' + (expected === undefined ? 'the end' : 'step ' + (expected + 1)) +
      ' and reached step ' + (observed[difference] + 1) + '.';
  }
  if (run.status === 'complete') {
    if (observed.length !== run.expected.length) return 'The run ended before the preview did.';
    if (!Object.hasOwn(run, 'expectedResult')) return 'Steps matched. This earlier preview has no saved result to compare.';
    if (run.result !== run.expectedResult) return 'Steps matched. The result differs from the preview.';
    return 'Steps and result matched the preview.';
  }
  return 'Matched ' + observed.length + ' of ' + run.expected.length + ' preview entries.';
}
// Check and write in one transaction. The worker is pure and has no external effects.
export async function exerciseStore(key, prior, update) {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('veritas-local-exercises', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('runs');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('runs', update ? 'readwrite' : 'readonly');
      const store = tx.objectStore('runs');
      const query = store.get(key);
      let next, problem;
      tx.oncomplete = () => resolve(next);
      tx.onabort = () => reject(problem || tx.error);
      query.onsuccess = () => {
        try {
          next = query.result;
          if (!update) return;
          requireState(next?.id === prior?.id && next?.revision === prior?.revision);
          next = update(next);
          if (next) store.put(next, key);
          else store.delete(key);
        } catch (error) {
          problem = error;
          tx.abort();
        }
      };
    });
  } finally {
    db.close();
  }
}

export function exercisePanel(panel, scope, current) {
  let saved,
    loading = false;
  const note = document.createElement('p');
  note.setAttribute('role', 'status');
  const body = document.createElement('div');
  body.className = 'stack';
  panel.append(note, body);
  const add = (el, tag, message) => {
    const item = document.createElement(tag);
    item.textContent = message;
    el.append(item);
    return item;
  };
  async function execute(command) {
    if (loading) return;
    loading = true;
    panel.setAttribute('aria-busy','true');
    for(const button of body.querySelectorAll('button')) button.disabled=true;
    try {
      const read = () => {
        const context = current();
        requireState(context.access[0] === scope, 'Reopen this workspace.');
        return context;
      };
      const initial = read();
      const source = initial.selected;
      if (command === 'start' && source) {
        requireState(await source.check(), 'The event or your access changed. Select the task and preview again.');
      }
      saved = await exerciseStore(
        scope,
        saved,
        command
          ? (prior) => {
              const { def, event, access, preview } = read();
              if (command === 'start') {
                requireState(!prior && panel.isConnected && read().selected === source && preview === initial.preview);
                const next = beginExercise(def, event, access, preview, Date.now(), crypto.randomUUID());
                if (source) next.source = { task: source.task, trigger: source.trigger };
                return next;
              }
              if (command === 'clear') {
                requireState(finished(prior));
                return;
              }
              return actOnExercise(prior, access, command, Date.now());
            }
          : undefined
      );
      read();
      note.textContent = '';
      render();
      if (command) (body.querySelector('button') || note).focus();
    } catch (error) {
      panel.hidden = false;
      note.textContent =
        error?.message || 'Local storage unavailable. Reopen the workflow to try again.';
      body.replaceChildren();
      add(body, 'button', 'Reload local run').onclick = () => execute();
    } finally {
      loading = false;
      panel.removeAttribute('aria-busy');
    }
  }
  function render() {
    body.replaceChildren();
    const { preview, selected, def, access } = current();
    const manual = (saved?.def ?? def).trigger === 'manual';
    panel.hidden = !saved && preview?.state.status !== 'complete';
    if (panel.hidden) return;
    add(body, 'h2', 'Local run');
    const controls = document.createElement('div');
    controls.className = 'wrap';
    function action(command, title) {
      const b = add(controls, 'button', title);
      b.type = 'button';
      b.className = 'border';
      b.onclick = () => execute(command);
    }
    if (saved && JSON.stringify(saved.access) !== JSON.stringify(access)) {
      add(body, 'p', 'Access changed. Clear the saved run before starting another.');
      if (finished(saved)) action('clear', 'Clear local run');
      else action('cancel', 'Cancel local run');
    } else if (!saved) {
      add(
        body,
        'p',
        selected
          ? 'Run once from VK-' + selected.task + '. VERITAS checks the inputs again before starting. Open items handles agent steps on this device. Decisions stay in this run. The task stays unchanged.'
          : manual
          ? 'Run once with the values above. Open items checks the text on this device. Your decisions apply only to this run.'
          : 'Run this example on this device. Open items checks for unchecked lines such as “- [ ] Check stock” in place of each agent. Decisions apply only to this example. No project changes or charges.'
      );
      add(
        body,
        'small',
        'This browser keeps one run with its inputs until you clear it. Runs expire after one hour.'
      );
      action('start', selected ? 'Run from VK-' + selected.task : manual ? 'Run once locally' : 'Run example locally');
    } else {
      add(body, 'p', saved.def.name + ' · Edition ' + saved.def.edition + ' · ' + saved.status);
      if (manual) add(body, 'small', 'Source · Manual');
      if (saved.source) add(body, 'small', 'Source · VK-' + saved.source.task + ' · ' + saved.source.trigger);
      for (const line of saved.trace) add(body, 'p', line.step + 1 + '. ' + line.detail);
      add(body, 'small', compareSteps(saved));
      if (saved.status === 'complete' && Object.hasOwn(saved, 'expectedResult')) {
        if (saved.result !== saved.expectedResult) {
          add(body, 'p', 'Preview result · ' + saved.expectedResult);
          add(body, 'p', 'Local result · ' + saved.result);
        }
        add(body, 'small', 'Test clock · ' + saved.expectedSeconds + ' s. Local time including pauses · ' +
          Math.ceil((saved.updated - saved.started) / 1000) + ' s.');
      }
      if (finished(saved)) action('clear', 'Clear local run');
      else {
        if (saved.status === 'approval') {
          action('approve', saved.source || manual ? 'Approve local step' : 'Approve example');
          action('reject', saved.source || manual ? 'Reject local step' : 'Reject example');
        }
        if (saved.status === 'agent') action('run', 'Check open items');
        if (saved.status === 'wait') action('continue', 'Continue after wait');
        if (saved.status === 'paused') action('resume', 'Resume local run');
        else action('pause', 'Pause local run');
        action('cancel', 'Cancel local run');
      }
    }
    body.append(controls);
  }
  note.tabIndex = -1;
  execute();
  return () => { if (!loading) render(); };
}

// The simulator consumes a definition and explicit commands only. It has no dispatcher.
export const triggers = {
  manual: 'Manual',
  webhook: 'Webhook received',
  task: 'Task changed',
  agent: 'Agent finished',
};
export const kinds = {
  condition: 'Condition',
  agent: 'Ask an agent',
  approval: 'Human approval',
  wait: 'Wait',
  result: 'Result',
};
const initial = { title: 'text', units: 'number', ready: 'boolean' };
const allowed = (x, obj) => typeof x === 'string' && Object.hasOwn(obj, x);
const insist = (ok, message) => {
  if (!ok) throw Error(message);
};
const integer = (x, min, max) => Number.isSafeInteger(x) && x >= min && x <= max;
const label = (x) => typeof x === 'string' && x.trim() && x.length <= 120 && !/[\r\n]/.test(x);
const exact = (item, keys) =>
  item &&
  typeof item === 'object' &&
  !Array.isArray(item) &&
  Object.keys(item).sort().join() === keys.split(' ').sort().join();
function checkValue(type, value) {
  return type === 'text'
    ? label(value)
    : type === 'number'
      ? Number.isFinite(value)
      : type === 'boolean' && typeof value === 'boolean';
}
export function compile(def) {
  insist(
    exact(def, 'name edition trigger steps') &&
      label(def.name) &&
      integer(def.edition, 1, 1000000) &&
      allowed(def.trigger, triggers),
    'Name the workflow and choose a trigger.'
  );
  const steps = def.steps;
  insist(Array.isArray(steps) && integer(steps.length, 1, 40), 'Use 1 to 40 steps.');
  const incoming = [new Map(Object.entries(initial))],
    fields = [];
  // Every edge points forward. A merged path may use only values present on all its incoming paths.
  function route(from, to, values) {
    insist(
      integer(to, from + 1, steps.length - 1),
      'Step ' + (from + 1) + ' needs a later destination.'
    );
    const shared = incoming[to];
    if (!shared) incoming[to] = new Map(values);
    else for (const [key, type] of shared) if (values.get(key) !== type) shared.delete(key);
  }
  for (const [i, s] of steps.entries()) {
    const where = 'Step ' + (i + 1);
    insist(incoming[i], where + ' is unreachable.');
    const keys = {
      condition: 'kind field equals yes no',
      approval: 'kind label next',
      agent: 'kind label field next retries',
      wait: 'kind seconds next',
      result: 'kind label field',
    };
    insist(s && allowed(s.kind, kinds) && exact(s, keys[s.kind]), where + ' needs a valid action.');
    const values = new Map(incoming[i]);
    fields.push(Object.fromEntries(values));
    if ('field' in s)
      insist(values.has(s.field), where + ' needs a value from every incoming path.');
    if ('label' in s) insist(label(s.label), where + ' needs a name.');
    if (s.kind === 'condition') {
      insist(
        checkValue(values.get(s.field), s.equals) && s.yes !== s.no,
        where + ' needs a matching value and two different paths.'
      );
      route(i, s.yes, values);
      route(i, s.no, values);
      continue;
    }
    if (s.kind === 'result') continue;
    if (s.kind === 'wait')
      insist(integer(s.seconds, 1, 3600), where + ' must wait between 1 and 3600 seconds.');
    if (s.kind === 'agent') {
      insist(integer(s.retries, 0, 3), where + ' allows up to three retries.');
      values.set('reply' + (i + 1), 'text');
    }
    route(i, s.next, values);
  }
  return fields;
}
export function validWorkflowRecord(record) {
  if (!exact(record, 'id archived editions') || typeof record.id !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(record.id) ||
      typeof record.archived !== 'boolean' || !Array.isArray(record.editions) ||
      record.editions.length < 1 || record.editions.length > 50) return false;
  try {
    return record.editions.every((definition, index) => {
      compile(definition);
      return definition.edition === index + 1;
    });
  } catch {
    return false;
  }
}

export function simulate(def, event, access, commands = []) {
  return walk(def, event, commands, false);
}

// Walk the same branches once with example answers. No approval is recorded.
export function previewImpact(def, event) {
  const state = walk(def, event, [], true);
  const steps = [...new Set(state.trace.map(line => line.step))];
  const agents = [], reviewers = [];
  for (const i of steps) {
    const step = def.steps[i];
    if (step.kind === 'agent') agents.push({ step: i, label: step.label, field: step.field });
    if (step.kind === 'approval') reviewers.push({ step: i, label: step.label });
  }
  return { steps, agents, reviewers, seconds: state.seconds, expired: state.status === 'expired' };
}

function walk(def, event, commands, forecast) {
  compile(def);
  insist(
    exact(event, 'title units ready') &&
      Object.entries(initial).every(([k, type]) => checkValue(type, event[k])),
    'Enter an example title, number and readiness.'
  );
  insist(Array.isArray(commands) && commands.length <= 240, 'Start a new preview.');
  const values = { ...event },
    trace = [];
  let cursor = 0,
    seconds = 0,
    i = 0,
    paused = false,
    waiting = '',
    status = 'running';
  const finish = (status, extra = {}) => ({
    status,
    trace,
    seconds,
    step: i,
    waiting,
    paused,
    ...extra,
  });
  const record = (summary, extra = {}) => trace.push({ step: i, seconds, summary, ...extra });
  while (status === 'running') {
    const s = def.steps[i];
    if (seconds >= 3600) return finish('expired');
    if (paused || waiting) {
      if (!forecast && cursor === commands.length) return finish(paused ? 'paused' : waiting);
      const command = forecast
        ? { approval: 'approve', agent: 'answer', wait: 'advance' }[waiting]
        : commands[cursor++];
      if (command === 'cancel') return finish('cancelled');
      if (paused) {
        insist(command === 'resume', 'Resume the preview first.');
        paused = false;
        continue;
      }
      if (command === 'pause') {
        paused = true;
        continue;
      }
      if (waiting === 'approval') {
        insist(['approve', 'reject'].includes(command), 'Choose a review decision.');
        record(command === 'approve' ? 'Approved' : 'Rejected');
        if (command === 'reject') return finish('rejected');
      } else if (waiting === 'wait') {
        insist(command === 'advance', 'Advance the simulated clock.');
        seconds += s.seconds;
      } else {
        insist(['answer', 'fail'].includes(command), 'Choose an example reply or a failure.');
        if (command === 'fail') {
          const attempt = trace.filter((t) => t.step === i && t.failure).length + 1;
          record('Agent unavailable', { failure: true });
          if (attempt > s.retries) return finish('failed');
          seconds += 2 ** attempt;
          continue;
        }
        values['reply' + (i + 1)] = 'Example reply from ' + s.label;
        record('Received an example reply');
      }
      waiting = '';
      i = s.next;
      continue;
    }
    if (s.kind === 'condition') {
      const yes = values[s.field] === s.equals;
      record(s.field + ' · ' + (yes ? 'Yes' : 'No'));
      i = yes ? s.yes : s.no;
      continue;
    }
    if (s.kind === 'result') {
      record(s.label + ' · ' + values[s.field]);
      insist(cursor === commands.length, 'Start a new preview after changing the path.');
      return finish('complete', { result: values[s.field] });
    }
    if (s.kind === 'agent')
      record(
        s.label +
          ' would receive ' +
          s.field +
          ' · ' +
          values[s.field] +
          '. Requires agent access. Live cost unknown.'
      );
    if (s.kind === 'approval') record('Decision required from ' + s.label);
    if (s.kind === 'wait') record('Wait ' + s.seconds + ' seconds');
    waiting = s.kind;
  }
}
// Keep the simulated input and action journal together. Replaying it cannot repeat real work.
export function previewKey(def, event, access) {
  return JSON.stringify([def, event, access]);
}
export function advancePreview(previous, def, event, access, command) {
  const key = previewKey(def, event, access);
  insist(!previous || previous.key === key, 'Access, inputs or workflow changed. Preview again.');
  const commands = previous ? [...previous.commands, command] : [];
  if (previous) {
    const state = simulate(def, event, access, previous.commands);
    insist(
      ['approval', 'wait', 'agent', 'paused'].includes(state.status),
      'This preview has ended.'
    );
  }
  return { key, commands, state: simulate(def, event, access, commands) };
}

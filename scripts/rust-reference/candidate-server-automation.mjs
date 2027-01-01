import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { captureWorkspace } from './candidate-invitation.mjs';

const require = createRequire(new URL('../../standalone/package.json', import.meta.url));
const flow = {
  name: 'Review stock', edition: 1, trigger: 'task',
  steps: [
    { kind: 'condition', field: 'units', equals: 0, yes: 1, no: 5 },
    { kind: 'agent', label: 'Stock checker', field: 'title', next: 2, retries: 1 },
    { kind: 'wait', seconds: 10, next: 3 },
    { kind: 'approval', label: 'Sales lead', next: 4 },
    { kind: 'result', field: 'reply2', label: 'Plan' },
    { kind: 'result', field: 'units', label: 'Available' },
  ],
};
const sample = { title: 'Desk', units: 0, ready: true };

export async function captureAutomation(binary) {
  return captureWorkspace(binary, 'automation', async (host) => {
    const browser = await require('playwright').chromium.launch({
      channel: 'chrome', args: ['--disable-background-networking'],
    });
    try {
      const context = await browser.newContext();
      await context.route('**/*', route => new URL(route.request().url()).origin === host.origin
        ? route.continue() : route.abort());
      const page = await context.newPage();
      await page.goto(host.origin + '/personal/');
      const events = await page.evaluate(async ({ flow, sample }) => {
        const { advancePreview } = await import('/automation.js');
        const { loadPersonalCore, previewPersonalWorkflow } = await import('/personal-core.js');
        if (!await loadPersonalCore()) throw Error('Native workflow bridge unavailable');
        const events = [];
        const select = (operation, { state }) => events.push({
          operation, status: state.status, simulatedSeconds: state.seconds,
          ...('result' in state ? { result: state.result } : {}), trace: state.trace,
        });
        // This is the shipped preview boundary: the browser validates a resumed
        // session, then renders the compiled Rust result for the accepted command.
        async function apply(previous, input, definition, role, command) {
          const next = advancePreview(previous, definition, input, role, command);
          const state = await previewPersonalWorkflow(definition, input, role, next.commands);
          if (!state) throw Error('Native workflow result unavailable');
          return { ...next, state };
        }
        const start = (input = sample, definition = flow) => apply(null, input, definition, 'owner');
        const step = (state, command, role = 'owner', definition = flow) =>
          apply(state, sample, definition, role, command);
        async function deny(operation, action) {
          try {
            await action();
            events.push({ operation, status: 'accepted' });
          } catch (error) {
            events.push({ operation, status: error.name, error: error.message });
          }
        }
        select('nonzero branch', await start({ ...sample, units: 1 }));
        let state = await start();
        select('zero branch', state);
        for (const command of ['fail', 'answer', 'advance', 'pause']) {
          state = await step(state, command);
          select(command, state);
        }
        const { key, commands } = JSON.parse(JSON.stringify(state));
        let resumed = { key, commands };
        for (const command of ['resume', 'approve']) {
          resumed = await step(resumed, command);
          select(command, resumed);
        }
        await deny('deny changed role', () => step(state, 'resume', 'reader'));
        await deny('deny second approval', () => step(resumed, 'approve'));
        select('exhaust retry', await step(await step(await start(), 'fail'), 'fail'));
        const delay = structuredClone(flow);
        delay.steps[2].seconds = 3600;
        let expired = await start(sample, delay);
        for (const command of ['fail', 'answer', 'advance']) expired = await step(expired, command, 'owner', delay);
        select('expire after one-hour boundary', expired);
        return events;
      }, { flow, sample });
      return { source: 'issue:2476', surface: 'automation', scenario: 'workflow-preview-pause-and-resume', events };
    } finally {
      await browser.close();
    }
  });
}

// The original queue-only fixture reserves paid work. The native local protocol
// rejects a paid policy, so there is no native receipt for the downstream steps.
export async function captureReconciliationBoundary(binary) {
  return captureWorkspace(binary, 'reconciliation', async (host) => {
    const actor = host.client();
    const call = (route, input) => actor.call(route, input, { remote: false });
    assert.equal((await call('setup', host.login)).status, 200);
    const { workspace, revision, version } = (await call('state')).body;
    assert.equal((await call('workspace', {
      workspace, revision, version, mutation: randomUUID(),
      action: 'initialize', project: 'Fixture launch',
    })).status, 200);
    const policy = {
      caller: 'External reference', project: '0', action: 'task.create', edition: '1',
      fields: ['title', 'revision'], expires: Date.now() + 120000, approval: true,
      maxRequests: 2, maxConcurrent: 1, maxMillis: 15000, maxCents: 5,
    };
    const manage = (command, fields = {}) => call('connections/owner', { workspace, version: 1, command, ...fields });
    const result = await manage('create', { policy });
    const listed = await manage('list');
    assert.equal(listed.status, 200);
    const allowed = await manage('create', { policy: { ...policy, maxCents: 0 } });
    const afterControl = await manage('list');
    assert.equal(afterControl.status, 200);
    return {
      status: result.status, error: result.body.error, grantsAfter: listed.body.entries.length,
      control: { status: allowed.status, grantsAfter: afterControl.body.entries.length },
    };
  });
}

import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

const ui = readFileSync(new URL('../../standalone/public/attempts.js', import.meta.url), 'utf8');

function board() {
  const result = Promise.withResolvers();
  const task = { id: 7, title: 'Update price', output: 'original' };
  const ctx = createContext({
    HTMLElement: class {},
    customElements: { define() {} },
    me: 0,
    session: { workspace: 'personal', accounts: [{id: 'first', role: 'owner'}] },
    browserBoard: true,
    db: { tasks: [task] },
    task: () => ctx.db.tasks[0],
    window: { webkit: { messageHandlers: { codingTask: { postMessage: () => result.promise } } } },
    document: {
      querySelector: (id) =>
        id === '.screen,dialog[open]' || id === '[data-a=cancelCoding]'
          ? null
          : { value: id === '#coding-provider' ? 'copilot' : 'node' },
    },
    saving: false,
    failed: false,
    queued: false,
    savingDone: Promise.resolve(),
    sessionBusy: () => false,
    workflow: { stop: () => false },
    cannotEditBoard: () => false,
    render() {
      ctx.message = '';
    },
    page: 'task',
    taskSection: 'Run',
    log() {},
    changeWork() {},
    save() {
      ctx.saves++;
    },
    saves: 0,
    toast(message) {
      ctx.message = message;
    },
    TextEncoder,
    btoa,
    crypto,
  });
  runInContext(ui, ctx);
  const finished = ctx.assignCoding(task);
  const complete = async (data = {}) => {
    result.resolve({
      profile: 'copilot',
      command: 'node --test',
      revision: 'a'.repeat(40),
      diff: 'diff --git a/price b/price',
      exit: 0,
      log: 'two tests',
      ...data,
    });
    await finished;
  };
  return { task, ctx, complete };
}
for (const [name, change] of Object.entries({
  'task edited': ({ task }) => (task.title = 'new title'),
  'task deleted': ({ ctx }) => (ctx.db.tasks = []),
  'workspace changed': ({ ctx }) => (ctx.session.workspace = 'other'),
  'owner replaced': ({ ctx }) => (ctx.session.accounts[0].id = 'other'),
  'role changed': ({ ctx }) => (ctx.session.accounts[0].role = 'viewer'),
  cancelled: ({ ctx }) => runInContext('codingJob.cancelled=true', ctx),
  'lost edit rights': ({ ctx }) => (ctx.cannotEditBoard = () => true),
})) {
  test(name + ' while the provider was working', async () => {
    const b = board();
    change(b);
    await b.complete();
    assert.equal(b.ctx.saves, 0);
    assert.equal(b.task.output, 'original');
    assert.equal(b.task.sources, undefined);
    if (['workspace changed','owner replaced','role changed','lost edit rights'].includes(name)) {
      assert.equal(b.ctx.message, '', 'Never expose an old result in a different access context');
    } else if (name === 'cancelled') {
      assert.match(b.ctx.message, /Cancellation unconfirmed/);
    } else if (name === 'task deleted') {
      assert.equal(b.ctx.message, 'The task was removed. Check the agent’s history for any work.');
    } else {
      assert.match(b.ctx.message, /No work was overwritten/);
    }
  });
}
test('wrong provider cannot attach work', async () => {
  const b = board();
  await b.complete({ profile: 'codex-cli' });
  assert.equal(b.ctx.saves, 0);
  assert.match(b.ctx.message, /Invalid run evidence/);
});
test('failed checks preserve previous output and include a log', async () => {
  const b = board();
  await b.complete({ exit: 1 });
  assert.equal(b.ctx.saves, 1);
  assert.equal(b.task.versions[0], 'original');
  assert.equal(b.task.sources.length, 2);
  assert.match(atob(b.task.sources[1].bytes), /exit 1/);
  assert.match(b.ctx.message, /Tests failed/);
});

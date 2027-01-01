import test from 'node:test';
import assert from 'node:assert/strict';
import { launch, start, synced } from './support.js';

for (const dark of [false, true])
  test('Local assignment recovery, simulated Mac bridge, dark=' + dark, async (t) => {
    const host = await start();
    t.after(() => host.close());
    const browser = await launch();
    t.after(() => browser.close());
    const page = await browser.newPage();
    page.setDefaultTimeout(4000);
    await page.addInitScript(() => {
      window.webkit = { messageHandlers: { codingTask: {} } };
    });
    await page.goto(host.url + '/?personal');
    await page.waitForSelector('header');
    await synced(page);
    const button = (name) => page.getByRole('button', { name, exact: true }).first().click();
    await button('New task');
    await page.fill('.screen [name=title]', 'Fix input validation');
    await page.click('.screen .primary');
    await synced(page);
    if (!(await page.getByRole('button', { name: 'Run options' }).count()))
      await page
        .getByRole('button', { name: /Fix input validation/ })
        .first()
        .click();
    await page.evaluate(() => {
      db.automation = true;
      render();
    });
    await page.evaluate((dark) => {
      if (isDark(db) !== dark) action('theme');
    }, dark);
    await synced(page);
    await page.waitForSelector(dark ? 'body.dark' : 'body:not(.dark)');
    await button('Run options');
    const scenarios = [
      'cancel-check',
      'unknown-check',
      'cancel',
      'unknown',
      'navigate',
      'changed',
      'large',
      'full',
      'failed',
      'passed',
      'unsaved',
    ];
    for (const scenario of scenarios) {
      const result = await page.evaluate(async (scenario) => {
        const ok = (x, label) => {
          if (!x) throw Error(scenario + ' ' + label);
        };
        let finish,
          request,
          cancels = 0;
        const wait = new Promise((r) => (finish = r));
        window.webkit.messageHandlers.codingTask.postMessage = async (payload) => {
          if (payload.action === 'cancel') {
            cancels++;
            if (scenario.startsWith('unknown') || scenario === 'navigate')
              throw Error('Adapter closed');
            return true;
          }
          request = payload;
          await wait;
          return {
            profile: payload.profile,
            command: 'node --test',
            diff: 'diff --git a/a b/a',
            revision: 'a'.repeat(40),
            exit: scenario === 'failed' ? 1 : 0,
            log: scenario === 'large' ? 'a'.repeat(262145) : 'finished',
          };
        };
        const check = scenario.endsWith('-check');
        const current = task();
        if (scenario === 'full')
          current.sources = [{ name: 'fixture', bytes: 'A'.repeat(2796204) }];
        const original = JSON.stringify(current);
        const pending = check ? checkCoding(current) : assignCoding(current);
        const id = request.attempt;
        if (!check) {
          ok(beginCodingReview('other') === null, 'invalid attempt');
          ok(beginCodingReview(id) === true, 'begin');
          if (scenario === 'navigate') {
            taskSection = 'Plan';
            render();
            ok(!finishCodingReview(id), 'stale confirmation');
            taskSection = 'Run';
            render();
          } else {
            ok(finishCodingReview(id), 'finish');
            for (const [status, stage] of [
              ['Preparing repo', 'checkout'],
              ['Running', 'agent'],
              ['Checking results', 'test'],
            ]) {
              codingProgress(status, id);
              ok(codingEntries(codingJob.scope)[0].stage === stage, status);
            }
          }
        }
        if (/^(cancel|unknown)/.test(scenario)) await cancelCoding(codingJob);
        if (scenario === 'changed') current.title = 'New title';
        if (scenario === 'unsaved') {
          ok(
            codingControls({ ...current, id: current.id + 1 }, false).includes(
              'Go to VK-' + current.id
            ),
            'remote task progress'
          );
          const oldApi = api;
          api = async (path, data) => {
            if (path === 'save') throw Error('Offline');
            return oldApi(path, data);
          };
        }
        finish();
        await pending;
        const message = check ? codingSelection.report : codingOutcome || document.body.innerText;
        const expected = {
          'cancel-check': 'Setup cancelled',
          'unknown-check': 'Setup cancellation unconfirmed',
          cancel: 'Run cancelled',
          unknown: 'Cancellation unconfirmed',
          navigate: 'Cancellation unconfirmed',
          changed: 'Task changed',
          large: 'Run evidence exceeds',
          full: 'Make room',
          failed: 'Tests failed',
          unsaved: 'Run finished. Retry saving',
          passed: 'Patch and test output ready',
        };
        ok(
          message.includes(expected[scenario]) ||
            document.body.innerText.includes(expected[scenario]),
          message.slice(-140)
        );
        ok(!codingJob, 'job released');
        if (check || ['cancel', 'unknown', 'navigate'].includes(scenario))
          ok(cancels === 1, 'one cancel');
        if (scenario === 'changed') {
          ok(current.title === 'New title', 'preserved title');
          current.title = 'Fix input validation';
        }
        if (scenario === 'unsaved') {
          ok(
            current.sources.length === 6 && !document.querySelector('[data-a=cancelCoding]'),
            'patch retained and cancellation removed'
          );
          const scope = codingScope(current.id);
          localStorage.setItem(scope, '{');
          ok(!codingEntries(scope).length, 'corrupt history');
          Storage.prototype.setItem = () => {
            throw Error('quota');
          };
          recordCoding({ scope, id: current.id, attempt: id }, 'saved');
          ok(!codingEntries(scope).length, 'no false history');
        } else if (['failed', 'passed'].includes(scenario)) {
          const saved = (await api('state')).shared.tasks.find((t) => t.id === current.id);
          ok(saved.sources.length === (scenario === 'failed' ? 2 : 4), 'persisted attachments');
          ok(saved.output.includes('exit ' + (scenario === 'failed' ? 1 : 0)), 'test exit');
        } else ok(original === JSON.stringify(current), 'unexpected mutation');
        if (scenario === 'full') delete current.sources;
        return true;
      }, scenario);
      assert.equal(result, true);
    }
  });

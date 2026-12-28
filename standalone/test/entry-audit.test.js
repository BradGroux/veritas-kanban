import test from 'node:test';
import assert from 'node:assert/strict';
import { start, launch, credentials, synced } from './support.js';
for (const dark of [false, true])
  test('Disposable onboarding and SOP errors dark=' + dark, async (t) => {
    const s = await start();
    t.after(() => s.close());
    const b = await launch();
    t.after(() => b.close());
    const p = await b.newPage({ colorScheme: dark ? 'dark' : 'light' });
    p.setDefaultTimeout(6000);
    await p.addInitScript(() => (window.veritasServerWindow = true));
    await p.goto(s.url);
    assert.equal(
      await p.getAttribute('.mac-personal', 'href'),
      'https://personal.veritas.invalid/?personal'
    );
    const fill = async (fields) => {
      for (const [k, v] of Object.entries(fields)) await p.fill('.gate [name=' + k + ']', v);
    };
    await fill({ ...credentials, confirm: 'mismatched passphrase' });
    await p.click('.gate .primary');
    await p.getByText('Passwords do not match.').waitFor();
    await fill({ confirm: credentials.password });
    await p.click('.gate .primary');
    assert.ok((await p.innerText('.gate code')).length > 10);
    await p.click('.gate .primary');
    await p.waitForSelector('header');
    await synced(p);
    await p.context().clearCookies();
    await p.goto(s.url);
    for (const mode of ['recover', 'join']) {
      await p.click('[data-mode=' + mode + ']');
      await p.waitForSelector('.gate input[name=code]');
      await p.click('[data-mode=login]');
    }
    await fill({ username: credentials.username, password: credentials.password });
    await p.click('.gate .primary');
    await p.waitForSelector('header');
    await synced(p);
    await p.evaluate((d) => {
      if (isDark(db) !== d) action('theme');
      go('library', 1);
    }, dark);
    await p.waitForSelector(dark ? 'body.dark' : 'body:not(.dark)');
    const result = await p.evaluate(async () => {
      const outcomes = [];
      const file = document.createElement('input');
      document.body.append(file);
      const upload = async (data, size = 100) => {
        Object.defineProperty(file, 'files', {
          configurable: true,
          value: [{ size, text: async () => JSON.stringify(data) }],
        });
        await importSop(file);
      };
      const data = {
        format: 'veritas-playbook',
        version: 1,
        procedure: {
          name: 'Check deployment',
          steps: ['Check logs'],
          allowed: [{ name: 'Unavailable tool', usage: 'logs' }],
        },
      };
      const old = toast;
      toast = (msg) => outcomes.push(msg);
      try {
        await upload({}, 1048577);
        await upload({ ...data, version: 2 });
        await upload({ ...data, procedure: { ...data.procedure, allowed: [{}] } });
        file.remove();
        await upload(data);
        outcomes.push(!document.querySelector('.screen form')?.starterSource);
        document.body.append(file);
        await upload(data);
        const f = document.querySelector('.screen form');
        outcomes.push(
          f.starterSource.tools.length,
          document.querySelector('.screen [role=alert]').innerText
        );
        const fields = () => Array.from(f.querySelector('fieldset:not([hidden])').elements);
        const fill = () => {
          for (const el of fields()) if (el.required && !el.value.trim()) el.value = 'Check';
        };
        const blank = fields().find((el) => el.required);
        blank.value = ' ';
        saveProcedure(f, {}, null, false);
        outcomes.push(blank.validationMessage);
        fill();
        saveProcedure(f, { effective: '2026-12-05', reviewDate: '2026-12-04' }, null, false);
        outcomes.push(fields().find((e) => e.name === 'reviewDate').validationMessage);
        f.innerHTML = sopForm();
        switchFormat(f, 'agent');
        fill();
        saveProcedure(f, { format: 'agent', schema: '[]' }, null, false);
        outcomes.push(fields().find((e) => e.name === 'schema').validationMessage);
      } finally {
        toast = old;
      }
      return outcomes;
    });
    assert.deepEqual(
      result.slice(0, 3),
      Array(3).fill('Choose a valid Veritas playbook JSON file up to 1 MB.')
    );
    assert.deepEqual(result.slice(3, 5), [true, 0]);
    assert.match(result[5], /Unavailable actions omitted · Unavailable tool/);
    assert.match(result[6], /Enter a value/);
    assert.match(result[7], /review date/);
    assert.match(result[8], /JSON object/);
    await p.route('**/api/personal', (r) => r.fulfill({ status: 404 }));
    await p.goto(s.url + '/?personal');
    await p.getByText('Return to sign in').click();
    await p.waitForSelector('header');
  });

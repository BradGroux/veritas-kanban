import test from 'node:test';
import assert from 'node:assert/strict';
import { launch, start, signup, synced } from './support.js';
for (const dark of [false, true])
  for (const condition of ['chat', 'hidden', 'visible']) {
    test('Recurring work refresh · ' + condition + ' · ' + (dark ? 'dark' : 'light'), async (t) => {
      const host = await start(),
        browser = await launch();
      t.after(async () => {
        await browser.close();
        await host.close();
      });
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      await signup(page, host.url);
      await page.evaluate((dark) => {
        if (isDark(db) !== dark) action('theme');
      }, dark);
      await synced(page);
      await page.evaluate(() => visitSettings('scheduler', ''));
      if (condition === 'chat') {
        await page.evaluate(() => openChat(false));
        await page.fill('.chat-panel textarea', 'Preserve this draft');
      }
      await page.click('.schedule-editor > summary');
      await page.fill('.schedule-editor [name=title]', 'Daily review');
      await page.fill(
        '.schedule-editor [name=first]',
        new Date(Date.now() + 86400000).toISOString().slice(0, 16)
      );
      if (condition === 'hidden')
        await page.evaluate(() =>
          Object.defineProperty(document, 'hidden', { configurable: true, value: true })
        );
      await page.getByRole('button', { name: 'Add schedule' }).click();
      await page.waitForFunction(() => !document.querySelector('.schedule-editor').open);
      await page.getByRole('switch', { name: 'Run Daily review' }).waitFor({ timeout: 5000 });
      const state = await page.evaluate(async () => ({
        displayed: db.recurring?.length ?? 0,
        saved: (await api('state')).shared.recurring?.length ?? 0,
        visible: !!document.querySelector('[data-change^="schedule:"]'),
      }));
      assert.deepEqual(state, { displayed: 1, saved: 1, visible: true });
      if (condition === 'chat')
        assert.equal(await page.inputValue('.chat-panel textarea'), 'Preserve this draft');
    });
  }

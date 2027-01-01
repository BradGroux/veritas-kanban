import test from 'node:test';
import assert from 'node:assert/strict';
import { start, launch, synced } from './support.js';
for (const dark of [false, true])
  test('Narrow navigation, checklist drag and sharing, dark=' + dark, async (t) => {
    const host = await start();
    t.after(() => host.close());
    const b = await launch();
    t.after(() => b.close());
    const p = await b.newPage({
      viewport: { width: 390, height: 920 },
      colorScheme: dark ? 'dark' : 'light',
    });
    p.setDefaultTimeout(7000);
    await p.goto(host.url + '/?personal');
    await p.waitForSelector('header');
    await p.evaluate((d) => {
      if (isDark(db) !== d) action('theme');
    }, dark);
    await synced(p);
    await p.waitForSelector(dark ? 'body.dark' : 'body:not(.dark)');
    const menu = p.locator('header [data-a="menu"]');
    await menu.click();
    await p.evaluate(() => render());
    await p.waitForSelector('.scrim');
    await p.keyboard.press('Escape');
    await p.waitForSelector('.scrim', { state: 'detached' });
    assert.ok(await menu.evaluate((x) => x === document.activeElement));
    await p.setViewportSize({ width: 1360, height: 960 });
    await p.keyboard.press('n');
    await p.fill('.compose-title', 'Check cart');
    const rows = p.locator('.step-value'),
      handles = p.locator('.step-grip');
    await rows.first().fill('Open');
    await rows.first().press('Enter');
    await rows.last().fill('Close');
    const order = () => rows.evaluateAll((xs) => xs.map((x) => x.value));
    await handles.first().click();
    await p.locator('.step-list select').press('Escape');
    assert.deepEqual(await order(), ['Open', 'Close']);
    await handles.first().click({ button: 'right' });
    assert.equal(await p.locator('.step-list select').count(), 0);
    const x = await handles.first().boundingBox(),
      y = await handles.last().boundingBox();
    await p.mouse.move(x.x + 5, x.y + 5);
    await p.mouse.down();
    await p.mouse.move(y.x + 5, y.y + y.height - 2, { steps: 4 });
    await handles.first().evaluate((el) => el.releasePointerCapture(1));
    await p.mouse.move(x.x + 6, x.y + 5);
    await p.mouse.up();
    assert.deepEqual(await order(), ['Open', 'Close']);
    await handles.first().dragTo(handles.last(), { targetPosition: { x: 12, y: 31 } });
    assert.deepEqual(await order(), ['Close', 'Open']);
    await p.click('[data-adapt] summary');
    const share = p.locator('[data-share]');
    assert.equal(await share.isVisible(), false);
    await p.click('[data-private]');
    await synced(p);
    await share.waitFor();
    const before = await p.evaluate(() => db.templates.length);
    await rows.first().fill('Edited');
    assert.equal(await share.isVisible(), false);
    await share.evaluate((b) => b.click());
    await synced(p);
    assert.equal(await p.evaluate(() => db.templates.length), before);
  });

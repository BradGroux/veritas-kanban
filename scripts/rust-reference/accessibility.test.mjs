import assert from 'node:assert/strict';
import { isAbsolute } from 'node:path';
import { test } from 'node:test';
import { launch, openBoard, start, synced, watchPage } from '../../standalone/test/support.js';

const headline = 'Fictional keyboard task';
const revised = 'Fictional keyboard task revised';
const notes = 'Check the notes';
const result = 'Record the result';
const binary = process.env.VERITAS_TEST_NATIVE;
if (binary) assert.ok(isAbsolute(binary), 'Choose an absolute path to the native preview.');

const button = (page, name) => page.getByRole('button', { name, exact: true });
const focused = locator => locator.evaluate(element => element === document.activeElement);
const property = (node, name) => node.properties?.find(item => item.name === name)?.value.value;

async function exposed(session, selector) {
  const { root } = await session.send('DOM.getDocument');
  const { nodeId } = await session.send('DOM.querySelector', { nodeId: root.nodeId, selector });
  assert.ok(nodeId, selector);
  const { node } = await session.send('DOM.describeNode', { nodeId });
  const { nodes } = await session.send('Accessibility.getFullAXTree');
  const target = nodes.find(item => item.backendDOMNodeId === node.backendNodeId && !item.ignored);
  assert.ok(target, `Chrome exposes ${selector} in the accessibility tree.`);
  const byId = new Map(nodes.map(item => [item.nodeId, item]));
  function text(item) {
    if (!item) return [];
    if (item.role.value === 'StaticText') return [item.name.value];
    return (item.childIds ?? []).flatMap(id => text(byId.get(id)));
  }
  return { node: target, text: text(target).join(' ') };
}

async function announcement(session, message) {
  const status = await exposed(session, '.screen .step-status');
  assert.equal(status.node.role.value, 'status');
  assert.equal(property(status.node, 'live'), 'polite');
  assert.equal(property(status.node, 'atomic'), true);
  assert.equal(status.text, message);
}

async function journey(t, browser, personal, width, theme) {
  const host = await start();
  const context = await browser.newContext({ viewport: { width, height: 850 }, colorScheme: theme, reducedMotion: 'reduce' });
  t.after(async () => {
    try { await context.close(); }
    finally { await host.close(); }
  });
  const outside = [];
  const writes = [];
  const personalAssets = [];
  const page = await context.newPage();
  watchPage(t, page);
  page.setDefaultTimeout(8000);
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === host.url) return route.continue();
    outside.push(url.origin);
    return route.abort();
  });
  context.on('request', request => {
    const url = new URL(request.url());
    if (request.method() !== 'GET') writes.push(url.pathname);
    if (url.pathname.startsWith('/personal-core.')) personalAssets.push(url.pathname);
  });
  await openBoard(page, host.url, personal);
  await page.evaluate(dark => {
    if (isDark(db) !== dark) action('theme');
  }, theme === 'dark');
  await synced(page);
  writes.length = 0;
  if (personal) {
    await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
    await context.setOffline(true);
    await host.stop();
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('header');
    await synced(page);
    assert.equal(await page.locator('html').getAttribute('data-personal-offline'), '');
    if (binary) {
      const receipt = await page.evaluate(async () => {
        const { loadPersonalCore } = await import('/personal-core.js');
        return (await loadPersonalCore())?.({ action: 'ping' });
      });
      assert.equal(receipt?.ok, true, 'The native Personal check requires a cached Rust WASM build.');
    }
  }
  await page.locator(theme === 'dark' ? 'body.dark' : 'body:not(.dark)').waitFor();
  const session = await context.newCDPSession(page);
  await session.send('Accessibility.enable');

  const opener = page.locator('main > header').getByRole('button', { name: 'New task', exact: true });
  const title = page.locator('.screen input[name=title]');
  await opener.press('Enter');
  assert.ok(await focused(title), 'Opening the composer focuses Task title.');
  await page.keyboard.press('Escape');
  assert.ok(await focused(opener), 'Escape returns to the New task button.');
  await page.keyboard.press('n');
  assert.ok(await focused(title), 'The N shortcut focuses Task title.');
  const field = (await exposed(session, '.screen input[name=title]')).node;
  assert.equal(field.role.value, 'textbox');
  assert.equal(field.name.value, 'Task title');
  assert.equal(property(field, 'required'), true);
  await button(page, 'Create task').press('Enter');
  assert.ok(await focused(title), 'A missing title returns focus to the required field.');
  assert.ok(await title.evaluate(element => element.validity.valueMissing));
  assert.equal(await page.evaluate(async () => (await api('state')).shared.tasks.length), 0);
  await page.keyboard.insertText(headline);
  await page.keyboard.press('Tab');
  assert.ok(await page.locator('.screen').evaluate(panel => panel.contains(document.activeElement)));
  assert.ok(await page.evaluate(() => document.activeElement.matches(':focus-visible')));
  assert.ok(await page.locator('.screen').evaluate(panel => panel.scrollWidth <= panel.clientWidth + 2));
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2));

  const item = index => page.getByRole('textbox', { name: `Checklist item ${index}`, exact: true });
  await item(1).press('End');
  await page.keyboard.insertText(notes);
  await page.keyboard.press('Enter');
  assert.ok(await focused(item(2)));
  await announcement(session, 'Added item');
  await page.keyboard.insertText(result);
  await page.keyboard.press('Alt+ArrowUp');
  assert.ok(await focused(item(1)));
  assert.equal(await item(1).inputValue(), result);
  await announcement(session, 'Moved to position 1 of 2');
  await page.keyboard.press('Enter');
  assert.ok(await focused(item(2)));
  await page.keyboard.press('Backspace');
  assert.ok(await focused(item(1)));
  await announcement(session, 'Removed item');
  await button(page, 'Create task').press('Enter');
  await synced(page);
  const heading = page.locator('.detail h1');
  assert.ok(await focused(heading), 'Creating the task focuses its heading.');
  const taskNode = (await exposed(session, '.detail h1')).node;
  assert.equal(taskNode.role.value, 'heading');
  assert.equal(taskNode.name.value, headline);

  const edit = page.locator('.detail [data-a=edit]');
  await heading.press('F2');
  const rename = page.getByRole('form', { name: 'Edit title' }).getByRole('textbox', { name: 'Task title' });
  assert.ok(await focused(rename));
  await page.keyboard.press('Escape');
  assert.ok(await focused(edit), 'Cancelling the rename restores focus to the title control.');
  await edit.press('F2');
  assert.ok(await focused(rename));
  await page.keyboard.insertText(revised);
  await page.keyboard.press('Enter');
  await synced(page);
  assert.equal(await heading.innerText(), revised);
  if (binary) {
    await page.waitForFunction(() => document.activeElement.matches('.detail [data-a=edit]'));
  } else if (!await focused(edit)) {
    assert.equal(await page.evaluate(() => document.activeElement.tagName), 'BODY');
    t.diagnostic('Frozen reference loses focus to the document body after saving a title edit.');
  }
  await page.keyboard.press('Escape');
  const taskCard = page.locator('[data-a="open:1"]:visible').first();
  assert.ok(await focused(taskCard), 'Back restores focus to the represented task.');
  await taskCard.press('Enter');
  assert.ok(await focused(heading));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('header');
  await synced(page);
  const saved = await page.evaluate(async () => (await api('state')).shared.tasks.map(({ title, checks }) => ({ title, checks })));
  assert.deepEqual(saved, [{ title: revised, checks: [[result, false], [notes, false]] }]);
  assert.deepEqual(outside, []);
  if (personal) assert.deepEqual(writes, [], 'Personal made no browser HTTP writes.');
  else {
    assert.ok(writes.includes('/api/save'), 'Shared saves reached the fixture host.');
    assert.deepEqual(personalAssets, [], 'The shared workspace never requested Personal rules.');
  }
}

test(`Keyboard task workflow and announcements on ${binary ? 'native' : 'reference'}`, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  t.diagnostic(`Chrome ${browser.version()}`);
  for (const personal of [false, true]) {
    for (const width of [390, 1280]) {
      for (const theme of ['light', 'dark']) {
        await t.test(`${personal ? 'Personal offline' : 'shared'} · ${width} px · ${theme}`,
          child => journey(child, browser, personal, width, theme));
      }
    }
  }
});

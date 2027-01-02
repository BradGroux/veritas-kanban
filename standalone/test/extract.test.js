import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { start, launch } from './support.js';
const read = (file) => {
  const native = process.env.VERITAS_TEST_CLI;
  const argv = ['extract', file];
  return JSON.parse(
    execFileSync(native || process.execPath, native ? argv : ['vk.js', ...argv], {
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  );
};
test('extract preserves positions and skips hidden data and formulas', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'vk-files-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const at = (file) => join(dir, file);
  officeFiles(dir);
  const sheet = read(at('a.xlsx'));
  assert.deepEqual(sheet.parts, [{ location: 'Sheet Price · A1:A1', text: 'A1 = 8' }]);
  assert.match(sheet.warnings[0], /hidden/);
  assert.deepEqual(read(at('a.pptx')).parts, [{ location: 'Slide 1', text: 'Price list' }]);
  for (const ext of ['md', 'txt', 'csv']) {
    writeFileSync(at('a.' + ext), 'One\n\nTwo');
    assert.equal(read(at('a.' + ext)).parts[1].location, ext === 'csv' ? 'Record 3' : 'Line 3');
  }
  writeFileSync(at('bad.xlsx'), 'unsupported');
  assert.throws(() => read(at('bad.xlsx')));
  writeFileSync(at('a.txt'), Buffer.alloc(8388609));
  assert.throws(() => read(at('a.txt')));
});
test('PDF page citations, scan warning and a local reference draft in both themes', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'vk-pages-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const server = await start(),
    browser = await launch();
  t.after(async () => {
    await browser.close();
    await server.close();
  });
  const p = await browser.newPage({ viewport: { width: 390, height: 800 } });
  p.setDefaultTimeout(4000);
  await p.setContent(
    '<p style="break-after:page">Price list</p><canvas width="60" height="60"></canvas>'
  );
  const path = join(dir, 'offers.pdf');
  await p.pdf({ path });
  const data = read(path);
  assert.equal(data.parts[0].location, 'Page 1');
  assert.match(data.warnings[0], /Page 2/);
  await p.goto(server.url + '/?personal');
  await p.waitForSelector('header');
  for (const dark of [false, true]) {
    await p.evaluate((d) => {
      if (isDark(db) !== d) action('theme');
      go('library', 4);
    }, dark);
    await p.getByRole('button', { name: 'New reference' }).click();
    await p.getByText('Add source excerpts').click();
    await p.getByLabel('Source preview').setInputFiles({
      name: 'preview.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(data)),
    });
    await p.getByRole('checkbox', { name: /Price list/ }).check();
    await p.getByText('Add selected excerpts').click();
    await p.getByText('Add selected excerpts').click();
    await p.getByText('These excerpts are already in the draft.').waitFor();
    await p.getByText('Clear preview').click();
    assert.equal(
      await p.getByLabel('Reference material').inputValue(),
      'offers.pdf · Page 1\nSHA-256 ' + data.edition + '\nPrice list'
    );
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await p.locator('.screen [name=body]').fill('');
    await p.getByRole('button', { name: 'Cancel', exact: true }).click();
  }
});

function officeFiles(dir) {
  execFileSync(
    'python3',
    [
      '-I',
      '-c',
      `
from zipfile import ZipFile
for folder,name,part,kind,tag,content in [
 ('xl','workbook','worksheets/sheet1','xlsx','<sheet name="Price" r:id="src"/>','<sheetData><row><c r="A1"><v>8</v></c><c r="B1"><f>2+3</f><v>5</v></c></row><row hidden="1"><c r="C2"><v>private</v></c></row></sheetData>'),
 ('ppt','presentation','slides/slide2','pptx','<sldId r:id="src"/>','<p><t>Price</t><t> list</t></p>')]:
 with ZipFile('a.'+kind,'w') as z:
  z.writestr(folder+'/'+name+'.xml','<root xmlns:r="urn:rel">'+tag+'</root>')
  z.writestr(folder+'/_rels/'+name+'.xml.rels','<rels><rel Id="src" Target="'+part+'.xml"/></rels>')
  z.writestr(folder+'/'+part+'.xml','<root>'+content+'</root>')
`,
    ],
    { cwd: dir }
  );
}

test('each local preview can be replaced and cleared and disappears on role loss', async (t) => {
  const { credentials } = await import('./support.js');
  const { client } = await import('./round-client.js');
  const server = await start();
  t.after(() => server.close());
  const owner = client(server);
  await owner('setup', credentials);
  const { code } = await owner('invite', { label: 'Editor' });
  const editor = client(server);
  await editor('join', { ...credentials, code, name: 'Eli', username: 'eli' });
  const state = await owner('state');
  const id = state.accounts[1].id;
  await owner('save', {
    ...state,
    name: credentials.name,
    data: {
      ...state.prefs,
      projects: ['Launch'],
      types: ['Writing'],
      tasks: [],
      messages: [],
      templates: [],
    },
  });
  const browser = await launch();
  t.after(() => browser.close());
  const dir = mkdtempSync(join(tmpdir(), 'vk-sources-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  officeFiles(dir);
  const p = await browser.newPage();
  await p.setContent('<p>Draft price</p>');
  await p.pdf({ path: join(dir, 'a.pdf') });
  for (const ext of ['txt', 'md', 'csv']) writeFileSync(join(dir, 'a.' + ext), 'Fictional claim');
  await p.close();
  for (const ext of ['pdf', 'txt', 'md', 'csv', 'xlsx', 'pptx']) {
    const data = read(join(dir, 'a.' + ext));
    assert.ok(data.parts.length, ext);
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    await page.goto(server.url);
    await page.fill('[name=username]', 'eli');
    await page.fill('[name=password]', credentials.password);
    await page.click('.gate .primary');
    await page.waitForSelector('header');
    await page.evaluate(() => go('library', 4));
    await page.getByRole('button', { name: 'New reference' }).click();
    await page.getByText('Add source excerpts').click();
    const file = page.getByLabel('Source preview');
    const preview = page.locator('[data-parts]');
    const load = async () => {
      await file.setInputFiles({
        name: 'preview.json',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(data)),
      });
      await preview.getByText(data.edition, { exact: false }).waitFor();
    };
    await load();
    await file.setInputFiles({
      name: 'replacement.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('Replacement material'),
    });
    await preview.getByText('Replacement material', { exact: false }).waitFor();
    assert.ok(!(await preview.innerText()).includes(data.edition));
    await page.getByText('Clear preview').click();
    const material = page.getByLabel('Reference material');
    const prior = [
      data.name + ' · ' + data.parts[0].location,
      'SHA-256 ' + data.edition,
      data.parts[0].text,
    ].join('\n');
    await material.fill('Introduction\n\n' + prior + '\n\nHandwritten example');
    await load();
    await page.getByText('Choose replacement').click();
    await page
      .getByLabel('Replacement preview')
      .setInputFiles({
        name: 'new.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('New figure'),
      });
    const replace = page.getByText('Replace in draft', { exact: true });
    await replace.waitFor();
    await material.fill('New introduction\n\n' + prior + '\n\nHandwritten example');
    await replace.click();
    await page.getByText(/The draft changed/).waitFor();
    assert.ok((await material.inputValue()).includes(prior));
    await load();
    await page.getByText('Choose replacement').click();
    const replacement = {
      name: 'new.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('New figure'),
    };
    await page.getByLabel('Replacement preview').setInputFiles(replacement);
    await replace.click();
    assert.match(
      await material.inputValue(),
      /^New introduction\n\nnew.txt · Line 1\nSHA-256 [0-9a-f]{64}\nNew figure\n\nHandwritten example$/
    );
    await file.setInputFiles(replacement);
    await page.getByText('Remove from draft').click();
    assert.equal(await material.inputValue(), 'New introduction\n\nHandwritten example');
    await material.fill('');
    await page.getByText('Clear preview').click();
    assert.equal(await preview.innerText(), '');
    await load();
    await owner('role', { id, role: 'viewer', previous: 'member' });
    await preview.waitFor({ state: 'detached' });
    assert.ok(
      !JSON.stringify(await page.context().storageState({ indexedDB: true })).includes(data.edition)
    );
    assert.ok(
      !(await page.evaluate((hash) => JSON.stringify(sessionStorage).includes(hash), data.edition))
    );
    assert.ok(!JSON.stringify(await owner('state')).includes(data.edition));
    await page.close();
    await owner('role', { id, role: 'member', previous: 'viewer' });
    t.diagnostic(ext + ' preview replaced, cleared and revoked');
  }
});

test('cancel a stalled file read and retry without changing existing reference text', async t => {
  const host = await start();
  const browser = await launch();
  t.after(async () => { await browser.close(); await host.close(); });
  const p = await browser.newPage();
  p.setDefaultTimeout(3500);
  await p.goto(host.url + '/?personal');
  await p.waitForSelector('header');
  await p.evaluate(() => go('library', 4));
  await p.getByRole('button', {name:'New reference'}).click();
  const body = p.getByLabel('Reference material');
  await body.fill('Preserve this.');
  await p.getByText('Add source excerpts').click();
  const input = p.getByLabel('Source preview');
  const source = { name:'check.txt', mimeType:'text/plain', buffer:Buffer.from('\r\n\n<button>Click me</button>') };
  await p.evaluate(() => {
    const Original = window.FileReader;
    const timer = window.setTimeout;
    window.aborts = 0;
    window.FileReader = class {
      readAsArrayBuffer() {}
      abort() { window.aborts++; this.onabort(); }
    };
    window.setTimeout = (fn, ms, ...args) => {
      if (ms === 10000) window.expireRead = fn;
      return timer(fn, ms, ...args);
    };
    window.restoreRead = () => { window.FileReader = Original; window.setTimeout = timer; };
  });
  await input.setInputFiles(source);
  await p.getByText('Cancel reading').click();
  await input.setInputFiles(source);
  await p.evaluate(() => window.expireRead());
  await p.getByText(/Reading took too long/).waitFor();
  assert.equal(await p.evaluate(() => window.aborts), 2);
  await p.evaluate(() => window.restoreRead());
  assert.equal(await body.inputValue(), 'Preserve this.');
  await input.setInputFiles({...source,buffer:Buffer.from('line\n'.repeat(1001))});
  await p.getByText(/at most 1,000 excerpts/).waitFor();
  await input.setInputFiles(source);
  await p.getByRole('checkbox', {name:/Line 3/}).check();
  assert.equal(await p.getByRole('button', {name:'Click me'}).count(), 0);
  await p.getByText('Add selected excerpts').click();
  const saved = await body.inputValue();
  assert.match(saved, /^Preserve this\.\n\ncheck.txt · Line 3/);
  await p.getByText('Add selected excerpts').click();
  assert.equal(await body.inputValue(), saved);
});

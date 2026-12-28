import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { start, launch } from './support.js';
const read = (file) =>
  JSON.parse(
    execFileSync(process.execPath, ['vk.js', 'extract', file], {
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  );
test('extract preserves positions and skips hidden data and formulas', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'vk-files-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const at = (file) => join(dir, file);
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
    await p
      .getByLabel('Source preview')
      .setInputFiles({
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

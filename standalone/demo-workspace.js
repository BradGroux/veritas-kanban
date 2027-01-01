import { readdir, readFile } from 'node:fs/promises';
export async function workspace(values = {}, theme = 'light', start = 'project') {
  const root = new URL('./public/', import.meta.url);
  const files = new Map();
  for (const f of await readdir(root, { withFileTypes: true })) {
    if (f.isFile() && /\.(js|css|html|png|svg|woff2)$/.test(f.name))
      files.set('/' + f.name, await readFile(new URL(f.name, root)));
  }
  files.set(
    '/',
    files.get('/index.html').toString().replace('<html lang=', '<html data-personal-offline lang=')
  );
  return {
    files,
    values,
    theme,
    version: 'personal-1',
    entry: '/?personal',
    start,
    async prepare(page) {
      await page.waitForSelector('header');
      if (start === 'library') {
        if (await page.locator('header [data-a=menu]').isVisible())
          await page.click('header [data-a=menu]');
        await page.getByRole('button', { name: 'Library', exact: true }).click();
      } else if (start === 'task') {
        await page.click('header [data-a=new]');
        await page.fill('.screen [name=title]', 'Check launch pricing');
        await page.click('.screen .primary');
        await page.getByRole('button', { name: 'Task actions', exact: true }).waitFor();
      } else if (start !== 'project')
        throw Error('Choose project, task or library as the starting page.');
    },
    environment: 'local',
    fixture: 'example',
  };
}

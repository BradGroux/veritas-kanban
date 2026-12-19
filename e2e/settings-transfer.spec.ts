import { test, expect } from '@playwright/test';
import { bypassAuth, cleanupRoutes } from './helpers/auth';

test('Transfer preferences previews changes and writes only confirmed differences', async ({
  page,
}) => {
  await bypassAuth(page);
  try {
    await page.goto('/#settings/general');
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export settings as JSON file' }).click();
    const chunks: Buffer[] = [];
    for await (const part of await (await download).createReadStream()) chunks.push(part);
    const file = JSON.parse(Buffer.concat(chunks).toString());
    expect(Object.keys(file.settings).sort()).toEqual(['board', 'markdown', 'tasks']);
    const initial = file.settings.tasks.autoSaveDelayMs;
    file.settings.tasks.autoSaveDelayMs = initial === 900 ? 1100 : 900;
    const writes: unknown[] = [];
    page.on('request', (request) => {
      if (request.method() === 'PATCH' && request.url().endsWith('/settings/features'))
        writes.push(request.postDataJSON());
    });
    const choose = () =>
      page
        .getByLabel('Import settings file')
        .setInputFiles({
          name: 'preferences.json',
          mimeType: 'application/json',
          buffer: Buffer.from(JSON.stringify(file)),
        });
    await choose();
    const preview = page.getByRole('dialog', { name: 'Import shared preferences?' });
    await expect(preview).toContainText(
      String(initial) + ' → ' + file.settings.tasks.autoSaveDelayMs
    );
    await preview.getByRole('button', { name: 'Cancel' }).click();
    await expect(preview).toBeHidden();
    expect(writes).toEqual([]);
    await choose();
    await preview.getByRole('button', { name: 'Confirm import' }).click();
    await expect(preview).toBeHidden();
    expect(writes).toEqual([{ tasks: { autoSaveDelayMs: file.settings.tasks.autoSaveDelayMs } }]);
    await page.getByRole('button', { name: 'Reset preferences', exact: true }).click();
    const reset = page.getByRole('dialog', { name: 'Reset shared preferences?' });
    await reset.getByRole('button', { name: 'Confirm reset' }).click();
    await expect(reset).toBeHidden();
    expect(writes[1]).toEqual({ tasks: { autoSaveDelayMs: initial } });
  } finally {
    await cleanupRoutes(page);
  }
});

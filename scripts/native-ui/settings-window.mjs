/* global window */
import assert from 'node:assert/strict';
import { expect } from '@playwright/test';

export async function nativeSettingsPage(app) {
  const page = await app.firstWindow();
  await expect(
    page.locator('[data-workspace-page][data-overlay-active] .settings-dialog')
  ).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  assert.equal(app.windows().length, 1, 'Settings must stay in the main window');
  return page;
}

export async function closeNativeSettings(app, page) {
  assert.equal(await app.firstWindow(), page);
  await page
    .locator('[data-workspace-page][data-overlay-active]')
    .getByRole('button', { name: 'Back', exact: true })
    .click();
  await expect(page.locator('.settings-dialog')).toBeHidden();
}

export async function verifyNativeSettingsWindow(app, board) {
  const request = { command: 'open-settings', source: 'shortcut', payload: { section: 'general' } };
  const results = await board.evaluate(
    async (request) =>
      Promise.all([
        window.veritasDesktop.dispatchCommand(request),
        window.veritasDesktop.dispatchCommand(request),
      ]),
    request
  );
  assert(
    results.every((result) => result.accepted),
    'Settings dispatch was not acknowledged'
  );
  const settings = await nativeSettingsPage(app);
  await expect(board.getByRole('dialog')).toHaveCount(0);
  await board.getByRole('button', { name: 'New Task', exact: true }).click();
  await expect(board.getByRole('region', { name: 'Create New Task' })).toBeVisible();
  await expect(board.getByRole('dialog')).toHaveCount(0);
  await board.keyboard.press('Escape');
  const input = settings.getByRole('textbox', { name: 'Display Name (Squad Chat)', exact: true });
  await expect(input).toBeVisible();
  const changed = 'Native Settings fixture';
  await input.fill(changed);
  await closeNativeSettings(app, settings);
  await expect
    .poll(async () =>
      board.evaluate(async () => {
        const response = await fetch('/api/settings/features');
        const body = await response.json();
        return (body.data ?? body).general.humanDisplayName;
      })
    )
    .toBe(changed);
  const result = await board.evaluate(
    (request) => window.veritasDesktop.dispatchCommand(request),
    request
  );
  assert(result.accepted);
  assert.equal(
    await nativeSettingsPage(app),
    settings,
    'Close/reopen replaced the editing renderer'
  );
  await expect(input).toHaveValue(changed);
  const frames = await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().map((window) => ({
      settings: new URL(window.webContents.getURL()).searchParams.get('desktop-settings') === '1',
      visible: window.isVisible(),
      preferences: window.webContents.getLastWebPreferences(),
    }))
  );
  assert.equal(frames.length, 1);
  assert.equal(frames[0].settings, false);
  const preferences = frames[0].preferences;
  assert.equal(preferences.nodeIntegration, false);
  assert.equal(preferences.contextIsolation, true);
  assert.equal(preferences.sandbox, true);
  await closeNativeSettings(app, settings);
  return { reusedWindow: true, boardUsable: true, retainedEdit: true, sandboxed: true };
}

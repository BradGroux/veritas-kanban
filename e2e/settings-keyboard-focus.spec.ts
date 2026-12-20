import { expect, test } from '@playwright/test';
import { bypassAuth, cleanupRoutes } from './helpers/auth';

test.afterEach(async ({ page }) => cleanupRoutes(page));

test('Settings retains keyboard focus while switching sections and resizing', async ({ page }) => {
  await bypassAuth(page);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/');
  const opener = page.getByRole('button', { name: 'Settings', exact: true });
  await opener.click();
  const settings = page.getByRole('region', { name: /^Settings(?: Board Only)?$/ });
  await settings.getByRole('tab', { name: 'Board', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(settings.getByLabel('Select settings section')).toHaveCount(0);
  await expect(settings.getByLabel('Card Density', { exact: true })).toBeVisible();
  const close = settings.getByRole('button', { name: 'Back', exact: true });
  await close.focus();
  for (let step = 0; step < 12; step++) {
    await page.keyboard.press('Tab');
    expect(
      await settings.evaluate((el) => el.contains(document.activeElement)),
      `Tab ${step + 1}`
    ).toBe(true);
  }
  await expect(settings.getByLabel('Card Density', { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(settings).toBeHidden();
  await expect(opener).toBeFocused();
  await opener.click();
  await page.setViewportSize({ width: 620, height: 650 });
  await expect(settings.getByRole('tablist')).toHaveCount(0);
  await expect(settings.getByLabel('Select settings section')).toHaveValue('Board');
  await expect(settings.getByRole('tabpanel', { name: 'Board', exact: true })).toBeVisible();
  await close.focus();
  await page.keyboard.press('Shift+Tab');
  // An in-window page allows returning to the shell without closing Settings.
  await expect(
    page.locator('.desktop-app-header :focus, .desktop-left-sidebar :focus')
  ).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(close).toBeFocused();
  await close.focus();
  for (let step = 0; step < 8; step++) {
    await page.keyboard.press('Tab');
    expect(await settings.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  }
  const chooser = page.waitForEvent('filechooser');
  await settings.getByRole('button', { name: 'Settings actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Import Settings', exact: true }).click();
  expect((await chooser).isMultiple()).toBe(false);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await expect(settings.getByRole('tab', { name: 'Board', exact: true })).toHaveAttribute(
    'aria-selected',
    'true'
  );
  await expect(settings.getByLabel('Select settings section')).toHaveCount(0);
  await close.focus();
  await page.keyboard.press('Shift+Tab');
  // An in-window page allows returning to the shell without closing Settings.
  await expect(
    page.locator('.desktop-app-header :focus, .desktop-left-sidebar :focus')
  ).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(close).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(settings).toBeHidden();
  await expect(opener).toBeFocused();
});

test('Settings preserves the previous section and search without putting search text in a link', async ({
  page,
}) => {
  await bypassAuth(page);
  await page.goto('/#settings/board');
  const search = page.getByLabel('Search settings', { exact: true });
  await expect(page.getByRole('combobox', { name: 'Card Density', exact: true })).toBeVisible();
  await search.fill('scheduled reports');
  await page.getByRole('option', { name: /Recurring work/ }).click();
  await expect(page.locator('#scheduler-recurring')).toBeFocused();
  await expect(page).toHaveURL(/#settings\/scheduler\/scheduler-recurring$/);
  await page.goBack();
  await expect(page.getByRole('tab', { name: 'Board', exact: true })).toHaveAttribute(
    'aria-selected',
    'true'
  );
  await expect(search).toHaveValue('scheduled reports');
  await expect(search).toBeFocused();
  await search.fill('troubleshooting');
  await page.getByRole('option', { name: /Connection diagnostics/ }).click();
  await expect(page.locator('#general-diagnostics summary')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Check health' })).toBeVisible();
});

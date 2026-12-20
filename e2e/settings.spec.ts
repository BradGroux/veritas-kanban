import { test, expect } from '@playwright/test';
import { bypassAuth, cleanupRoutes } from './helpers/auth';
import { openSettings } from './helpers/open-settings';

test.describe('Settings', () => {
  test.beforeEach(async ({ page }) => {
    await bypassAuth(page);
  });

  test.afterEach(async ({ page }) => {
    await cleanupRoutes(page);
  });

  test('Settings opens from the sidebar', async ({ page }) => {
    const settings = await openSettings(page);
    await expect(settings.getByRole('heading', { level: 1 })).toHaveText(
      /^Settings(?: Board Only)?$/
    );
  });

  test('Settings shows tab navigation', async ({ page }) => {
    const settings = await openSettings(page);

    // Verify tab buttons are present (they're in a sidebar nav with role="tab")
    await expect(settings.getByRole('tab', { name: 'General' })).toBeVisible();
    await expect(settings.getByRole('tab', { name: 'Board' })).toBeVisible();
    await expect(settings.getByRole('tab', { name: 'Tasks' })).toBeVisible();
    await expect(settings.getByRole('tab', { name: 'Agents' })).toBeVisible();
    await expect(settings.getByRole('tab', { name: 'Maintenance' })).toBeVisible();
  });

  test('maintenance tab renders live maintenance state', async ({ page }) => {
    const settings = await openSettings(page);

    await settings.getByRole('tab', { name: 'Maintenance' }).click();

    await expect(settings.getByRole('heading', { name: 'Maintenance', exact: true })).toBeVisible({
      timeout: 5_000,
    });
    await expect(settings.getByText('Health', { exact: true })).toBeVisible();
    await expect(settings.getByText('Storage Usage', { exact: true })).toBeVisible();
    await expect(settings.getByText('Cleanup Preview', { exact: true })).toBeVisible();
    await expect(settings.getByRole('heading', { name: 'Backup and Restore' })).toBeVisible();
    await expect(settings.getByLabel('Redacted log tail')).toBeVisible();
  });

  test('switch to Board tab and toggle a setting', async ({ page }) => {
    const settings = await openSettings(page);

    // Click on the Board tab
    await settings.getByRole('tab', { name: 'Board' }).click();

    // The Board tab should show display options
    await expect(settings.getByRole('heading', { name: 'Board and display' })).toBeVisible({
      timeout: 3_000,
    });

    // Verify a setting exists — "Show Dashboard" toggle
    await expect(settings.getByText('Show Dashboard').first()).toBeVisible();

    // Find the "Show Dashboard" toggle switch (Switch component with aria-label)
    const toggle = settings.getByRole('switch', { name: 'Show Dashboard' });

    // Get the current state
    const initialState = await toggle.isChecked();

    // Toggle by keyboard because Mantine's visual track can intercept pointer events.
    await toggle.focus();
    await page.keyboard.press('Space');

    // Wait for the state to change (may be debounced)
    if (initialState) {
      await expect(toggle).not.toBeChecked({ timeout: 3_000 });
    } else {
      await expect(toggle).toBeChecked({ timeout: 3_000 });
    }
  });

  test('Settings closes on escape', async ({ page }) => {
    const settings = await openSettings(page);

    // Press Escape to close
    await page.keyboard.press('Escape');
    await expect(settings).not.toBeVisible({ timeout: 3_000 });
  });

  test('card density setting has expected options', async ({ page }) => {
    const settings = await openSettings(page);

    await settings.getByRole('tab', { name: 'Board' }).click();
    await expect(settings.getByText('Card Density').first()).toBeVisible({ timeout: 3_000 });

    const cardDensityTrigger = settings.getByRole('combobox', { name: 'Card Density' });
    await cardDensityTrigger.click();

    await expect(page.getByRole('option', { name: 'Normal' })).toBeVisible({ timeout: 3_000 });
    await expect(page.getByRole('option', { name: 'Compact' })).toBeVisible();
  });
});

import { expect, test } from '@playwright/test';
import { bypassAuth, cleanupRoutes, deleteTask, seedTestTask } from './helpers/auth';

test.use({ viewport: { width: 320, height: 844 }, isMobile: true, hasTouch: true });
test.beforeEach(async ({ page }) => bypassAuth(page));
test.afterEach(async ({ page }) => cleanupRoutes(page));

test('mobile chat entry does not cover task content', async ({ page }, testInfo) => {
  const task = await seedTestTask(page, { title: 'Mobile chat entry fixture', type: 'code' });
  try {
    await page.goto('/');
    await page.addStyleTag({ content: ':root { font-size: 20px !important; }' });
    const title = page.getByRole('heading', { name: 'Mobile chat entry fixture', exact: true });
    await expect(title).toBeVisible();
    const trigger = page.getByRole('button', { name: 'Open chat', exact: true });
    await expect(trigger).toBeVisible();
    const overlaps = await title.evaluate((el) => {
      const titleBox = el.getBoundingClientRect();
      const chatBox = document.querySelector('[aria-label="Open chat"]')!.getBoundingClientRect();
      return (
        Math.min(titleBox.right, chatBox.right) > Math.max(titleBox.left, chatBox.left) &&
        Math.min(titleBox.bottom, chatBox.bottom) > Math.max(titleBox.top, chatBox.top)
      );
    });
    expect(overlaps).toBe(false);
    const surface = page.locator('[data-mobile-navigation-surface]');
    for (const top of [0, 180, 450, 800]) {
      await page.evaluate((y) => window.scrollTo(0, y), top);
      expect(
        await trigger.evaluate((el) => {
          const rect = el.getBoundingClientRect();
          const bar = el.closest('[data-mobile-navigation-surface]')!.getBoundingClientRect();
          return (
            rect.top >= bar.top &&
            rect.bottom <= bar.bottom &&
            rect.right <= innerWidth &&
            rect.width >= 44 &&
            rect.height >= 44 &&
            el.contains(
              document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
            )
          );
        })
      ).toBe(true);
    }
    const status = page.getByRole('combobox', {
      name: 'Change status for Mobile chat entry fixture',
      exact: true,
    });
    await status.evaluate((el) => {
      const bar = document
        .querySelector('[data-mobile-navigation-surface]')!
        .getBoundingClientRect();
      window.scrollBy(0, el.getBoundingClientRect().bottom - bar.top + 16);
    });
    expect((await status.boundingBox())!.y + (await status.boundingBox())!.height).toBeLessThan(
      (await surface.boundingBox())!.y
    );
    await status.click();
    await expect(page.getByRole('option', { name: 'Blocked', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await testInfo.attach('mobile-chat-entry', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
    await trigger.click();
    const composer = page.getByRole('textbox', { name: 'Message Board Chat', exact: true });
    await expect(composer).toBeVisible();
    const writes: string[] = [];
    page.on('request', (request) => {
      if (request.method() === 'POST' && new URL(request.url()).pathname.includes('chat'))
        writes.push(request.method());
    });
    await composer.fill('Unsent mobile draft');
    await page.context().setOffline(true);
    await testInfo.attach('mobile-chat-open', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
    await page.getByRole('button', { name: 'Close Board Chat panel', exact: true }).click();
    await expect(composer).not.toBeVisible();
    await expect(trigger).toBeVisible();
    await trigger.click();
    await expect(composer).toHaveValue('Unsent mobile draft');
    await page.context().setOffline(false);
    await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(true);
    await expect(composer).toHaveValue('Unsent mobile draft');
    expect(writes).toEqual([]);
    await page.getByRole('button', { name: 'Close Board Chat panel', exact: true }).click();
  } finally {
    await page.context().setOffline(false);
    await deleteTask(page, task.id as string);
  }
});

test.describe('wide browser chat entry', () => {
  test.use({ viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false });
  test('retains drafts and actionable controls through narrow-wide-narrow window resizing', async ({
    page,
  }) => {
    // Desktop window resizing must not retain a phone-emulation pinch-zoom viewport.
    await page.setViewportSize({ width: 320, height: 844 });
    await page.goto('/');
    await page.addStyleTag({ content: ':root { font-size: 20px !important; }' });
    const trigger = page.getByRole('button', { name: 'Open chat', exact: true });
    await trigger.click();
    const composer = page.getByRole('textbox', { name: 'Message Board Chat', exact: true });
    await composer.fill('Unsent resizing draft');
    await page.setViewportSize({ width: 1440, height: 900 });
    const sidebar = page.getByRole('button', { name: 'Board Chat', exact: true });
    await expect(sidebar).toBeVisible();
    await expect(
      page
        .getByRole('region', { name: 'Workbench right dock' })
        .getByRole('textbox', { name: 'Message Board Chat' })
    ).toHaveValue('Unsent resizing draft');
    await page.getByRole('button', { name: 'Close Board Chat panel', exact: true }).click();
    await expect(composer).not.toBeVisible();
    await expect(sidebar).toBeFocused();
    await expect(trigger).toHaveCount(0);
    await sidebar.click();
    await expect(composer).toHaveValue('Unsent resizing draft');
    await page.setViewportSize({ width: 320, height: 844 });
    await expect(sidebar).toHaveCount(0);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(composer).toHaveValue('Unsent resizing draft');
    await page.getByRole('button', { name: 'Close Board Chat panel', exact: true }).click();
    await expect(composer).not.toBeVisible();
    await expect(trigger).toBeFocused();
  });

  test('uses only the sidebar for wide browser chat', async ({ page }) => {
    await page.goto('/');
    const trigger = page.getByRole('button', { name: 'Board Chat', exact: true });
    await expect(trigger).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Mobile navigation' })).not.toBeVisible();
    await expect(page.getByRole('button', { name: 'Open chat', exact: true })).toHaveCount(0);
    await trigger.click();
    await expect(
      page.getByRole('textbox', { name: 'Message Board Chat', exact: true })
    ).toBeVisible();
    await page.getByRole('button', { name: 'Close Board Chat panel', exact: true }).click();
    await expect(trigger).toBeVisible();
  });
});

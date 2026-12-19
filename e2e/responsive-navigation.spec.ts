import { expect, test } from '@playwright/test';
import { bypassAuth, cleanupRoutes } from './helpers/auth';

test.beforeEach(async ({ page }) => bypassAuth(page));
test.afterEach(async ({ page }) => cleanupRoutes(page));

for (const width of [320, 390, 640, 768, 1040, 1440]) {
  test(`Navigation at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 844 });
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    await page.addInitScript(() => {
      if (!localStorage.getItem('veritas-kanban-theme'))
        localStorage.setItem('veritas-kanban-theme', 'auto');
    });
    await page.goto('/');
    const trigger = page.getByRole('button', { name: 'More views' });
    await expect(trigger).toBeVisible();
    const root = page.locator('html');
    await expect(root).toHaveAttribute('data-mantine-color-scheme', 'light');
    await expect(root).not.toHaveClass(/dark/);
    const header = page.getByRole('navigation', { name: 'Main navigation' });
    await expect
      .poll(() =>
        header.evaluate((element) =>
          Array.from(element.querySelectorAll('button'))
            .filter((b) => {
              const r = b.getBoundingClientRect();
              return (
                r.width &&
                (r.right > innerWidth ||
                  r.left < 0 ||
                  !b.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)))
              );
            })
            .map((b) => b.getAttribute('aria-label'))
        )
      )
      .toEqual([]);
    await trigger.focus();
    await page.keyboard.press('Enter');
    if (width < 768) {
      const drawer = page.getByRole('navigation', { name: 'Workspace navigation' });
      await expect(drawer.getByRole('button', { name: 'Board', exact: true })).toHaveAttribute(
        'aria-current',
        'page'
      );
      await expect(page.getByRole('img', { name: 'VERITAS from Digital Meld' })).toBeVisible();
      for (const label of ['Board Chat', 'Squad Chat', 'Settings'])
        await expect(drawer.getByRole('button', { name: label })).toBeVisible();
      await expect(drawer.getByRole('button', { name: 'Switch to dark mode' })).toBeVisible();
      await page.screenshot({ path: testInfo.outputPath('light.png') });
      await drawer.getByRole('button', { name: 'Switch to dark mode' }).click();
      await expect(root).toHaveClass(/dark/);
      await page.screenshot({ path: testInfo.outputPath('dark.png') });
      await page.keyboard.press('Escape');
      await expect(trigger).toBeFocused();
      await page.reload();
      await expect(trigger).toBeVisible();
      await expect(root).toHaveClass(/dark/);
    } else {
      await expect(page.getByRole('menuitem', { name: 'Activity', exact: true })).toBeVisible();
      await page.keyboard.press('Escape');
      await page.emulateMedia({ colorScheme: 'dark' });
      await expect(root).toHaveClass(/dark/);
    }
  });
}

test('Desktop rail preserves the current page and keyboard shortcuts in both themes', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => {
    localStorage.setItem('veritas.desktop.leftRailOpen', 'true');
    Object.defineProperty(window, 'veritasDesktop', {
      configurable: true,
      value: { onMenuCommand: () => () => undefined },
    });
  });
  await page.goto('/activity');
  const rail = page.getByRole('complementary', { name: 'Desktop navigation' });
  const active = rail.getByRole('button', { name: 'Activity', exact: true });
  const toggle = page.getByRole('button', { name: 'Collapse left sidebar' });
  for (const scheme of ['dark', 'light']) {
    await expect(toggle).toBeVisible();
    await expect(rail.getByText('Digital Meld')).toBeVisible();
    await toggle.focus();
    await page.keyboard.press('Enter');
    await expect(rail).toHaveCSS('width', '66px');
    await expect(rail.getByText('Digital Meld')).toHaveCount(0);
    await expect(active).toHaveAttribute('aria-current', 'page');
    await expect(rail.getByRole('button', { name: 'Settings' })).toBeVisible();
    const quick = rail.getByRole('button', { name: 'Quick find' });
    await quick.focus();
    await expect(page.getByRole('tooltip', { name: 'Quick find' })).toBeVisible();
    await expect(page).toHaveURL(/\/activity/);
    await page.screenshot({ path: testInfo.outputPath(scheme + '-rail.png') });
    await page.getByRole('button', { name: 'Expand left sidebar' }).click();
    await expect(active).toHaveAttribute('aria-current', 'page');
    if (scheme === 'dark') await page.getByRole('button', { name: 'Toggle theme' }).click();
  }
});

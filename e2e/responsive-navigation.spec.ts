import { expect, test, type Locator } from '@playwright/test';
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
    await page.emulateMedia({ colorScheme: 'dark' });
    await expect(root).toHaveClass(/dark/);
    await page.emulateMedia({ colorScheme: 'light' });
    await expect(root).not.toHaveClass(/dark/);
    await trigger.focus();
    await page.keyboard.press('Enter');
    const drawer = page.getByRole('navigation', { name: 'Workspace navigation' });
    await expect(drawer.getByRole('button', { name: 'Board', exact: true })).toHaveAttribute(
      'aria-current',
      'page'
    );
    await expect(page.getByRole('img', { name: 'VERITAS from Digital Meld' })).toBeVisible();
    for (const label of ['Board Chat', 'Squad Chat', 'Settings'])
      await expect(drawer.getByRole('button', { name: label })).toBeVisible();
    for (const label of [
      'Workspace',
      'Team',
      'More',
      'Reports',
      'Keyboard shortcuts',
      'Getting started',
      'Commands',
    ])
      await expect(drawer.getByRole('button', { name: label, exact: true })).toBeVisible();
    await expect(
      page.getByRole('dialog').getByRole('button', { name: 'Switch to dark mode' })
    ).toBeVisible();
    await checkContrast(drawer);
    await page.screenshot({ path: testInfo.outputPath('light.png') });
    await page.getByRole('dialog').getByRole('button', { name: 'Switch to dark mode' }).click();
    await expect(root).toHaveClass(/dark/);
    await checkContrast(drawer);
    await page.screenshot({ path: testInfo.outputPath('dark.png') });
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
    await page.reload();
    await expect(trigger).toBeVisible();
    await expect(root).toHaveClass(/dark/);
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

test('Board Only keeps team tools folded at the 200% reflow width', async ({ page }) => {
  await page.setViewportSize({ width: 720, height: 450 });
  await page.route('**/settings/features', async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    const settings = json.data ?? json;
    settings.productMode = { ...settings.productMode, selectedMode: 'board-only' };
    await route.fulfill({ response, json });
  });
  await page.goto('/');
  const trigger = page.getByRole('button', { name: 'More views' });
  await trigger.click();
  const drawer = page.getByRole('navigation', { name: 'Workspace navigation' });
  const team = drawer.getByRole('button', { name: 'Team', exact: true });
  await expect(team).toHaveAttribute('aria-expanded', 'false');
  await team.focus();
  await page.keyboard.press('Space');
  await expect(drawer.getByRole('button', { name: 'Squad Chat' })).toBeVisible();
  await drawer.getByRole('button', { name: 'Getting started' }).click();
  await expect(page.getByRole('dialog', { name: 'Getting started' })).toBeVisible();
  await page.keyboard.press('Escape');
  await trigger.click();
  await drawer.getByRole('button', { name: 'Keyboard shortcuts' }).click();
  await expect(page.getByRole('dialog', { name: 'Keyboard Shortcuts' })).toBeVisible();
});

test('Commands keeps legacy views reachable from the drawer', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.getByRole('button', { name: 'More views' }).click();
  await page.getByRole('button', { name: 'Commands', exact: true }).click();
  const search = page.getByRole('textbox', { name: 'Search commands' });
  await search.fill('Go to Templates');
  await search.press('Enter');
  await expect(page).toHaveURL(/\/templates$/);
});

// Resolve modern CSS colors through Chromium, including translucent ancestor backgrounds.
async function checkContrast(container: Locator) {
  const low = await container.getByRole('button').evaluateAll((buttons) => {
    const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
    const luminance = () => {
      const channels = Array.from(
        ctx.getImageData(0, 0, 1, 1).data.slice(0, 3),
        (v) => v / 255
      ).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
      return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
    };
    const paint = (color: string) => {
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
    };
    return buttons.flatMap((button) => {
      const layers: string[] = [];
      for (let element: Element | null = button; element; element = element.parentElement)
        layers.unshift(getComputedStyle(element).backgroundColor);
      paint('white');
      layers.forEach(paint);
      const bg = luminance();
      paint(getComputedStyle(button).color);
      const fg = luminance();
      const ratio = (Math.max(bg, fg) + 0.05) / (Math.min(bg, fg) + 0.05);
      return ratio < 4.5 ? [{ button: button.textContent, ratio }] : [];
    });
  });
  expect(low).toEqual([]);
}

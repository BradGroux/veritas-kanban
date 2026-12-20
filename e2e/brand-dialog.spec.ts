import { expect, test, type Locator } from '@playwright/test';
import { bypassAuth, cleanupRoutes } from './helpers/auth';

const name = 'VERITAS from Digital Meld';
const links = [
  'https://digitalmeld.io/',
  'https://x.com/BradGroux',
  'https://github.com/BradGroux',
  'https://www.youtube.com/@BradGroux',
  'https://www.linkedin.com/in/bradgroux',
  'https://buymeacoffee.com/bradgroux',
];

async function checkBrand(container: Locator) {
  const mark = container.getByRole('img', { name, exact: true });
  await expect(mark).toBeVisible();
  await expect
    .poll(() =>
      mark.evaluate((element) => {
        const [wordmark, credit] = Array.from(element.lastElementChild!.children);
        const edges = (row: Element) => [
          row.firstElementChild!.getBoundingClientRect().left,
          row.lastElementChild!.getBoundingClientRect().right,
        ];
        const [left, right] = edges(wordmark);
        const [start, end] = edges(credit);
        return right > left ? Math.max(Math.abs(left - start), Math.abs(right - end)) : Infinity;
      })
    )
    .toBeLessThanOrEqual(1);
}

test.beforeEach(async ({ page }) => bypassAuth(page));
test.afterEach(async ({ page }) => cleanupRoutes(page));
for (const mode of ['dark', 'light'] as const)
  for (const width of [320, 1440]) {
    test(mode + ' brand and offline help at ' + width, async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height: 800 });
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.addInitScript(
        ({ mode, desktop }) => {
          localStorage.setItem('veritas-kanban-theme', mode);
          if (desktop) {
            localStorage.setItem('veritas.desktop.leftRailOpen', 'true');
            Object.defineProperty(window, 'veritasDesktop', {
              value: { onMenuCommand: () => () => undefined },
            });
          }
        },
        { mode, desktop: width === 1440 }
      );
      const requested: string[] = [];
      page.on('request', (request) => {
        if (links.some((url) => request.url().startsWith(url))) requested.push(request.url());
      });
      await page.goto('/');
      const board = page.locator('#mobile-board-columns');
      await expect(board).toBeVisible();
      const brand = page.getByRole('button', { name: 'About ' + name });
      await expect(brand).toBeVisible();
      if (width === 1440)
        await checkBrand(page.getByRole('complementary', { name: 'Desktop navigation' }));
      await page.context().setOffline(true);
      await brand.focus();
      await page.keyboard.press('Enter');
      const about = page.getByRole('region', { name: 'About VERITAS' });
      await checkBrand(about);
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(about).toContainText('Created by Brad Groux');
      await expect(about).toContainText(
        'Verifiable Execution, Reasoning, Intelligence, Task Automation & Strategy'
      );
      await expect(about).toContainText('Veritas in actis. Truth in action.');
      await page.screenshot({ path: testInfo.outputPath('about.png') });
      const anchors = about.getByRole('link');
      await expect(anchors).toHaveCount(6);
      for (const [index, url] of links.entries()) {
        const link = anchors.nth(index);
        await expect(link).toHaveAttribute('href', url);
        await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
        await link.focus();
        await expect(link).toBeFocused();
      }
      await about.getByRole('button', { name: 'Getting started' }).click();
      const guide = page.getByRole('region', { name: 'Getting started' });
      await checkBrand(guide);
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(guide.getByRole('button', { name: 'Browse templates' })).toBeVisible();
      await guide.getByRole('button', { name: 'Open Board' }).click();
      await expect(guide).toHaveCount(0);
      await expect(page).toHaveURL(/\/$/);
      await expect(board).toBeVisible();
      expect(requested).toEqual([]);
    });
  }

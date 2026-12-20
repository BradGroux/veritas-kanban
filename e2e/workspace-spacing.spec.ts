import { test, expect } from '@playwright/test';
import { bypassAuth, cleanupRoutes } from './helpers/auth';

test.beforeEach(async ({ page }) => {
  await bypassAuth(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
});
test.afterEach(async ({ page }) => cleanupRoutes(page));

for (const [route, selector] of [
  ['team', '#multi-user-workspace'],
  ['scoring', '[data-testid="scoring-profile-list"]'],
  ['reports', '.report-grid'],
  ['playbooks', 'main .workspace-sheet'],
]) {
  test('Workspace spacing on ' + route, async ({ page }, info) => {
    await page.goto('/' + route);
    const content = page.locator(selector).first();
    await expect(content).toBeVisible();
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate((w) => {
        document.documentElement.dataset.mantineColorScheme = w === 1440 ? 'dark' : 'light';
        document.documentElement.classList.toggle('dark', w === 1440);
      }, width);
      const card =
        route === 'reports'
          ? content.locator('.workspace-sheet').first()
          : route === 'scoring'
            ? content.locator('.panel-heading').first()
            : content;
      const inset = width === 1440 ? '20px' : '16px';
      for (const edge of ['top', 'bottom', 'left', 'right'])
        await expect(card).toHaveCSS('padding-' + edge, inset);
      await page.screenshot({ path: info.outputPath(route + width + '.png') });
      const metrics = await content.evaluate((el) => {
        const box = el.getBoundingClientRect();
        const tabs = el.closest('[role=tabpanel]')?.parentElement?.querySelector('[role=tablist]');
        return {
          overflow: el.scrollWidth - el.clientWidth,
          tabGap: tabs ? box.top - tabs.getBoundingClientRect().bottom : null,
        };
      });
      expect(metrics.overflow).toBeLessThanOrEqual(1);
      if (route === 'team' || route === 'scoring') expect(metrics.tabGap).toBeCloseTo(16, 0);
      if (route === 'team') {
        const field = page.getByLabel('Team server address');
        const input = await field.boundingBox();
        const label = await content.getByText('Team server address', { exact: true }).boundingBox();
        const action = await content
          .getByRole('button', { name: /Open team server/ })
          .boundingBox();
        expect(input!.y - label!.y - label!.height).toBeCloseTo(8, 0);
        if (width === 1440) expect(input!.y).toBeCloseTo(action!.y, 0);
        else {
          expect(input!.x).toBeCloseTo(action!.x, 0);
          expect(input!.width).toBeCloseTo(action!.width, 0);
        }
      }
    }
  });
}

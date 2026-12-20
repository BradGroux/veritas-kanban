import { expect, type Locator, type Page } from '@playwright/test';

export async function installDiscoveryFixtures(page: Page) {
  const writes: string[] = [];
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    if (new URL(request.url()).pathname === '/api/search' && request.method() === 'POST') {
      const input = request.postDataJSON();
      expect(input.query).toBe('fixture');
      expect(input.backend).toBe('keyword');
      await route.fulfill({
        json: {
          query: input.query,
          backend: 'keyword',
          degraded: false,
          elapsedMs: 1,
          results: Array.from({ length: 20 }, (_, index) => ({
            id: `fixture-${index}`,
            title: `Fixture result ${index + 1}`,
            collection: 'policies',
            path: `policies/fixture-${index}`,
            snippet: 'Deterministic search evidence with a readable description.',
            score: 20 - index,
            metadata: {
              target:
                index === 0
                  ? { type: 'settings', section: 'tasks' }
                  : { type: 'view', view: 'policies' },
            },
          })),
        },
      });
    } else if (!['GET', 'HEAD'].includes(request.method())) {
      writes.push(`${request.method()} ${new URL(request.url()).pathname}`);
      await route.abort();
    } else await route.fallback();
  });
  return writes;
}

async function contained(workspace: Locator) {
  const heading = workspace.getByRole('heading', { level: 1 });
  await expect(heading).toHaveCSS('font-size', '24px');
  await expect(heading).toHaveCSS('font-weight', '600');
  await expect(heading).toBeInViewport();
  await expect(workspace.page().getByRole('dialog')).toHaveCount(0);
  const geometry = await workspace.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const active = document.activeElement?.getBoundingClientRect();
    return {
      left: rect.left,
      right: rect.right,
      top: rect.top,
      bottom: rect.bottom,
      width: innerWidth,
      height: innerHeight,
      overflow: element.scrollWidth - element.clientWidth,
      focusVisible: !!active && active.top >= rect.top && active.bottom <= rect.bottom,
    };
  });
  expect(geometry.left).toBeGreaterThanOrEqual(0);
  expect(geometry.top).toBeGreaterThanOrEqual(0);
  expect(geometry.right).toBeLessThanOrEqual(geometry.width);
  expect(geometry.bottom).toBeLessThanOrEqual(geometry.height);
  expect(geometry.overflow).toBeLessThanOrEqual(1);
  expect(geometry.focusVisible).toBe(true);
}

export async function exerciseDiscoveryPopouts(
  page: Page,
  capture: (name: string) => Promise<void>
) {
  const opener = page.getByRole('button', { name: 'Quick find', exact: true });
  const openPalette = async () => {
    await expect(opener).toHaveCount(1);
    await opener.click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  };
  const palette = page.getByRole('region', { name: 'Quick find', exact: true });
  const input = palette.getByRole('textbox', { name: 'Search commands' });
  await openPalette();
  await expect(input).toBeFocused();
  await contained(palette);
  const scroll = palette.getByLabel('Available commands');
  const footer = palette.locator('.vk-overlay-footer');
  const footerBefore = await footer.boundingBox();
  for (let i = 0; i < 18; i++) await input.press('ArrowDown');
  await expect.poll(() => scroll.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  expect(await footer.boundingBox()).toEqual(footerBefore);
  await expect(palette.locator('[data-selected]')).toBeInViewport();
  await input.fill('restart local');
  await expect(palette.getByRole('button', { name: /Restart Local Server/ })).toHaveAttribute(
    'aria-disabled',
    'true'
  );
  await input.press('Enter');
  await expect(palette).toBeVisible();
  await input.fill('Universal Search');
  await expect(palette.locator('[data-selected]')).toBeInViewport({ ratio: 0.99 });
  await capture('palette');
  await input.press('Enter');
  const search = page.getByRole('region', { name: 'Advanced search', exact: true });
  const query = search.getByRole('textbox', { name: 'Search Veritas' });
  await expect(query).toBeFocused();
  await expect(palette).toBeHidden();
  await contained(search);
  await query.fill('fixture');
  const filters = search.locator('summary').filter({ hasText: 'Filters' });
  await filters.click();
  const backend = search.getByRole('combobox', { name: 'Search backend' });
  await backend.click();
  await page.getByRole('option', { name: 'Keyword', exact: true }).click();
  await backend.click();
  await backend.press('Escape');
  await expect(search).toBeVisible();
  await expect(backend).toBeFocused();
  await query.press('Enter');
  await expect(search.getByText('20 results from keyword')).toBeVisible();
  expect(await search.locator('.mantine-ScrollArea-root').count()).toBe(0);
  const last = search.getByRole('button', { name: /Fixture result 20/ });
  await last.focus();
  await expect(last).toBeInViewport();
  await contained(search);
  await expect(search.getByRole('heading', { name: 'Advanced search' })).toBeInViewport();
  await capture('search');
  await last.press('Enter');
  await expect(search).toBeHidden();
  await expect(page).toHaveURL(/\/policies$/);

  await openPalette();
  await input.fill('Universal Search');
  await input.press('Enter');
  await expect(query).toBeFocused();
  await query.fill('fixture');
  if (!(await backend.isVisible())) await filters.click();
  if ((await backend.inputValue()) !== 'Keyword') {
    await backend.click();
    await page.getByRole('option', { name: 'Keyword', exact: true }).click();
  }
  await query.press('Enter');
  await search.getByRole('button', { name: /Fixture result 1\b/ }).press('Enter');
  // Packaged Board Only mode adds its badge to the accessible page title.
  const settingsName = /^Settings(?: Board Only)?$/;
  const settingsFromSearch = page.getByRole('region', { name: settingsName });
  await expect(settingsFromSearch).toBeVisible();
  await expect
    .poll(() => settingsFromSearch.evaluate((element) => element.contains(document.activeElement)))
    .toBe(true);
  await page.keyboard.press('Escape');
  await expect(settingsFromSearch).toBeHidden();
  await expect(opener).toBeFocused();

  // Handoff to Settings and Create Task must not lose focus to the closing palette.
  for (const [command, destination] of [
    ['Open Settings', 'Settings'],
    ['New Task', 'Create New Task'],
  ]) {
    await openPalette();
    await input.fill(command);
    await input.press('Enter');
    const target = page.getByRole('region', {
      name: destination === 'Settings' ? settingsName : destination,
      exact: true,
    });
    await expect(target).toBeVisible();
    await expect
      .poll(() => target.evaluate((element) => element.contains(document.activeElement)))
      .toBe(true);
    await page.keyboard.press('Escape');
    await expect(target).toBeHidden();
    await expect(opener).toBeFocused();
  }

  await openPalette();
  await input.press('Escape');
  await expect(palette).toBeHidden();
  await expect(opener).toBeFocused();
  // '?' is a board shortcut: use a non-editable focus target after returning to Board.
  await page.getByRole('button', { name: 'Board', exact: true }).click();
  await page.locator('main').focus();
  await page.keyboard.press('?');
  const help = page.getByRole('region', { name: 'Keyboard Shortcuts', exact: true });
  await expect(help).toBeVisible();
  await expect(help).toBeFocused();
  await expect(help.getByRole('button', { name: 'Back', exact: true })).toBeVisible();
  await contained(help);
  await help.getByRole('region', { name: 'General shortcuts' }).scrollIntoViewIfNeeded();
  await capture('shortcuts');
  await page.keyboard.press('Escape');
  await expect(help).toBeHidden();
  await expect(page.locator('main')).toBeFocused();
}

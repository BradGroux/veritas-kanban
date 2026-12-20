import { expect, test } from '@playwright/test';
import { bypassAuth, cleanupRoutes } from './helpers/auth';

for (const theme of ['light', 'dark']) {
  test(`Create Task uses bounded shared form geometry in ${theme}`, async ({ page }) => {
    await bypassAuth(page);
    await page.addInitScript((theme) => {
      localStorage.setItem('veritas-kanban-theme', theme);
      Object.defineProperty(window, 'veritasDesktop', {
        configurable: true,
        value: { onMenuCommand: () => () => undefined },
      });
    }, theme);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 900, height: 480 });
    await page.goto('/');
    await expect(page.locator('html')).toHaveAttribute('data-client', 'desktop');
    await page.evaluate(() => (document.documentElement.style.fontSize = '20px'));
    const opener = page.getByRole('button', { name: 'New Task', exact: true });
    await opener.click();
    const creationPage = page.getByRole('region', { name: 'Create New Task', exact: true });
    await expect(creationPage).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const title = creationPage.getByRole('textbox', { name: 'Title', exact: true });
    await expect(title).toBeFocused();
    const duplicateSearch = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === '/api/search' &&
        response.request().method() === 'POST' &&
        response.request().postDataJSON().query === 'Synthetic task draft A retained description'
    );
    await title.fill('Synthetic task draft');
    await creationPage.getByLabel('Description', { exact: true }).fill('A retained description');
    await duplicateSearch;
    await expect(creationPage.getByLabel('Checking duplicates')).toBeHidden();
    const scroll = creationPage.getByTestId('create-task-scroll-region');
    const footer = creationPage.locator('.vk-overlay-footer');
    await expect(footer.getByRole('button', { name: 'Cancel', exact: true })).toBeInViewport();
    await expect(footer.getByRole('button', { name: 'Create Task', exact: true })).toBeInViewport();
    const type = creationPage.getByLabel('Type', { exact: true });
    const priority = creationPage.getByLabel('Priority', { exact: true });
    const typeBox = await type.boundingBox();
    const priorityBox = await priority.boundingBox();
    expect(Math.abs(typeBox!.width - priorityBox!.width)).toBeLessThanOrEqual(1);
    await priority.click();
    await page.getByRole('option', { name: 'Critical', exact: true }).click();
    await priority.click();
    await priority.press('Escape');
    await expect(page.getByRole('listbox')).toBeHidden();
    await expect(creationPage).toBeVisible();
    await expect(priority).toBeFocused();
    const project = creationPage.getByLabel('Project (optional)', { exact: true });
    await project.click();
    await page.getByRole('option', { name: '+ New Project', exact: true }).click();
    const newProject = creationPage.getByRole('textbox', { name: 'New project', exact: true });
    await expect(newProject).toBeFocused();
    await newProject.fill('Synthetic project');
    await newProject.press('Escape');
    await expect(newProject).toBeHidden();
    await expect(project).toBeFocused();
    await expect(creationPage).toBeVisible();
    await expect(title).toHaveValue('Synthetic task draft');
    await expect(priority).toHaveValue('Critical');
    await scroll.evaluate((element) => (element.scrollTop = 0));
    const footerBefore = await footer.boundingBox();
    await scroll.evaluate((element) => (element.scrollTop = element.scrollHeight));
    expect(await scroll.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    expect(await footer.boundingBox()).toEqual(footerBefore);
    const geometry = await creationPage.evaluate((element) => {
      const content = element.getBoundingClientRect();
      const body = element.querySelector('.vk-overlay-scroll')!.getBoundingClientRect();
      const footer = element.querySelector('.vk-overlay-footer')!.getBoundingClientRect();
      return {
        bottom: content.bottom,
        bodyBottom: body.bottom,
        footerTop: footer.top,
        horizontalOverflow: element.scrollWidth - element.clientWidth,
      };
    });
    expect(geometry.bottom).toBeLessThanOrEqual(480);
    expect(geometry.bodyBottom).toBeLessThanOrEqual(geometry.footerTop + 1);
    expect(geometry.horizontalOverflow).toBe(0);
    expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(480);
    await footer.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(creationPage).toBeHidden();
    await expect(opener).toBeFocused();
    await opener.click();
    await expect(title).toHaveValue('');
    await expect(priority).toHaveValue('Medium');
    await page.keyboard.press('Escape');
    await expect(creationPage).toBeHidden();
    await expect(opener).toBeFocused();
    await cleanupRoutes(page);
  });
}

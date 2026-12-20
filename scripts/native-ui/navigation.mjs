import { expect } from '@playwright/test';

export const settingsButton = (page) =>
  page
    .getByRole('complementary', { name: 'Desktop navigation' })
    .getByRole('button', { name: 'Settings', exact: true });
export const headerButton = (page, name) =>
  page
    .getByRole('navigation', { name: 'Main navigation', exact: true })
    .getByRole('button', { name, exact: true });

export async function openRoute(page, id, title) {
  const rail = page.getByRole('complementary', { name: 'Desktop navigation' });
  const nav = (name) => rail.getByRole('button', { name, exact: true });
  const primary = page.locator('[data-page-shell="primary"]');
  const action = (name) => primary.getByRole('button', { name, exact: true });
  if (['backlog', 'archive'].includes(id)) {
    await page
      .getByRole('search', { name: 'Filter tasks' })
      .getByRole('button', { name: id === 'archive' ? /^Archive$/ : /^Backlog(?: \(\d+\))?$/ })
      .click();
  } else if (id === 'policies') {
    const expand = headerButton(page, 'Expand right sidebar');
    if (await expand.isVisible()) await expand.click();
    await page.getByRole('button', { name: /Manage guard policies/ }).click();
  } else {
    const more = nav('More');
    if ((await more.isVisible()) && (await more.getAttribute('aria-expanded')) === 'false')
      await more.click();
    if (['templates', 'workflows'].includes(id)) {
      await nav('Playbooks').click();
      if (id === 'workflows') await primary.getByText('Automation', { exact: true }).click();
      await action(id === 'workflows' ? 'Open workflows' : 'Task templates').click();
      return '/playbooks';
    }
    if (['evidence', 'decisions'].includes(id)) {
      await nav('Activity').click();
      await action(id === 'evidence' ? 'Evidence' : 'Decisions').click();
      return '/activity';
    }
    const name = { drift: 'Drift Monitor', scoring: 'Scoring' }[id] ?? title;
    if (id !== 'activity' && !(await nav(name).isVisible())) await nav('Reports').click();
    await nav(name).click();
  }
  return '/';
}

export async function verifyPicker(page, control, name) {
  await control.click();
  const popup =
    name === 'Notifications'
      ? page.getByRole('region', { name: 'Notifications' })
      : page.getByRole('menu');
  await expect(popup).toBeVisible();
  if (name !== 'Notifications')
    await expect(popup.getByRole('menuitem', { name: 'All projects', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(popup).toBeHidden();
}

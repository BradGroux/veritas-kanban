import { test, expect } from '@playwright/test';
import { bypassAuth, cleanupRoutes } from './helpers/auth';

test('finds a guide and saves a private draft without launching a run', async ({ page }) => {
  await bypassAuth(page);
  const writes: string[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && new URL(r.url()).pathname.startsWith('/api/workflows'))
      writes.push(new URL(r.url()).pathname);
  });
  try {
    await page.goto('/workflows');
    await page.getByRole('tab', { name: 'Guides' }).click();
    await page.getByLabel('Search guides').fill('security');
    await expect(page.getByRole('link', { name: /Security and agent rules/ })).toHaveAttribute(
      'href',
      /SOP-agent-policy-engine\.md$/
    );
    await page.locator('summary').filter({ hasText: 'Review a release' }).click();
    const response = page.waitForResponse((r) => r.url().endsWith('/playbooks/drafts'));
    await page.getByRole('button', { name: 'Save private draft' }).click();
    expect((await response).status()).toBe(201);
    await expect(page.getByText('Saved in Browse. No work started.')).toBeVisible();
    await page.getByRole('tab', { name: 'Browse' }).click();
    await expect(
      page.getByRole('button', { name: 'View Review a release', exact: true })
    ).toBeVisible();
    await expect(page.getByText('Manual playbook', { exact: true })).toBeVisible();
    await expect(page.getByText('Draft', { exact: true })).toBeVisible();
    expect(writes).toEqual(['/api/workflows/playbooks/drafts']);
  } finally {
    await cleanupRoutes(page);
  }
});

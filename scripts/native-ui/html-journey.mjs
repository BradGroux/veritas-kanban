import { expect } from '@playwright/test';
import { installPreviewFixture } from './preview-fixture.mjs';

// Use the real authenticated shell, production headers and preview renderer.
// Only the read-only work product and audit responses come from a fixture.
export async function verifyHtmlJourney(page, taskId) {
  const release = await installPreviewFixture(page, taskId, true);
  try {
    const response = await page.reload();
    const policy = response.headers()['content-security-policy'];
    if (!policy?.includes("frame-src 'none'") || !policy.includes("script-src 'self' 'nonce-"))
      throw Error('Expected enforced production headers');
    await page.locator(`[data-task-id="${taskId}"]`).first().click();
    const panel = page.getByTestId('task-detail-panel');
    await panel
      .getByRole('navigation', { name: 'Task workspace modes' })
      .getByRole('button', { name: 'Results', exact: true })
      .click();
    const preview = panel.getByRole('button', { name: 'Preview review.html', exact: true });
    await preview.click();
    const dialog = page.getByRole('dialog', {
      name: 'Preview: Native acceptance artifact',
      exact: true,
    });
    const iframe = dialog.locator('iframe[title="review.html HTML preview"]');
    await expect(iframe).toHaveAttribute('sandbox', '');
    await expect(iframe).toHaveAttribute('referrerpolicy', 'no-referrer');
    const frame = iframe.contentFrame();
    await expect(frame.getByRole('heading', { name: 'Weekly review' })).toBeVisible();
    await expect(frame.locator('meta[http-equiv="Content-Security-Policy"]')).toHaveAttribute(
      'content',
      /default-src 'none'/
    );
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(preview).toBeFocused();
    await panel.getByRole('button', { name: 'Close task workspace', exact: true }).click();
    await expect(panel).toBeHidden();
  } finally {
    await release();
  }
}

import { expect, it, vi } from 'vitest';
import { handleNotificationTool } from '../tools/notifications.js';
import { api } from '../utils/api.js';
vi.mock('../utils/api.js', () => ({ api: vi.fn() }));
it('accepts counts alone and preserves optional titles', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ checked: 0, created: 0 })
    .mockResolvedValueOnce({ checked: 2, created: 1, notifications: [{ title: 'Review' }] });
  const check = async () =>
    (await handleNotificationTool('check_notifications', {})).content[0].text;
  expect(await check()).toContain('No tasks scanned');
  expect(api).toHaveBeenCalledWith('/api/notifications/check', { method: 'POST' });
  expect(await check()).toContain('- Review');
});

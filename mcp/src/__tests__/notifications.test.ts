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

it('renders pending messages in API order and handles an empty queue', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ count: 2, messages: [{ text: 'First' }, { text: 'Second' }] })
    .mockResolvedValueOnce({ count: 0, messages: [] });
  const pending = async () =>
    (await handleNotificationTool('get_pending_notifications', {})).content[0].text;

  expect(await pending()).toBe('First\n\n---\n\nSecond');
  expect(api).toHaveBeenLastCalledWith('/api/notifications/pending');
  expect(await pending()).toBe('No pending notifications');
});

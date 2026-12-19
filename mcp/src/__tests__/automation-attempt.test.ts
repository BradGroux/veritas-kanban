import { afterEach, expect, it, vi } from 'vitest';
import { automationTools, handleAutomationTool } from '../tools/automation.js';
const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../utils/api.js', () => ({ api }));
vi.mock('../utils/find.js', () => ({
  findTask: async () => ({ id: 'full', attempt: { id: 'newer' } }),
}));
afterEach(() => api.mockReset());
it.each(['original', undefined])(
  'forwards the supplied attempt %s without adopting newer work',
  async (attemptId) => {
    expect(
      automationTools.find((t) => t.name === 'complete_automation')?.inputSchema.properties
    ).toHaveProperty('attemptId');
    api.mockResolvedValue({ taskId: 'full', status: 'complete', attemptId });
    await handleAutomationTool('complete_automation', { id: 'ful', result: 'ready', attemptId });
    expect(api).toHaveBeenCalledTimes(1);
    expect(api.mock.calls[0][0]).toBe('/api/automation/full/complete');
    expect(JSON.parse(api.mock.calls[0][1].body)).toStrictEqual({
      status: 'complete',
      result: 'ready',
      ...(attemptId ? { attemptId } : {}),
    });
  }
);

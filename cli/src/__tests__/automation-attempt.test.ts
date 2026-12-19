import { Command } from 'commander';
import { afterEach, expect, it, vi } from 'vitest';
import { registerAutomationCommands } from '../commands/automation.js';
const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../utils/api.js', () => ({ api }));
vi.mock('../utils/find.js', () => ({
  findTask: async () => ({ id: 'full', attempt: { id: 'newer' } }),
}));
afterEach(() => {
  vi.restoreAllMocks();
  api.mockReset();
});
it.each(['original', undefined])(
  'forwards the supplied attempt %s without inferring current ownership',
  async (attemptId) => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const program = new Command();
    registerAutomationCommands(program);
    api.mockResolvedValue({ taskId: 'full', status: 'failed', attemptId });
    await program.parseAsync(
      [
        'automation:complete',
        'ful',
        '--failed',
        '--result',
        'timeout',
        '--json',
        ...(attemptId ? ['--attempt', attemptId] : []),
      ],
      { from: 'user' }
    );
    expect(api).toHaveBeenCalledTimes(1);
    expect(api.mock.calls[0][0]).toBe('/api/automation/full/complete');
    expect(JSON.parse(api.mock.calls[0][1].body)).toStrictEqual({
      status: 'failed',
      result: 'timeout',
      ...(attemptId ? { attemptId } : {}),
    });
    expect(JSON.parse(vi.mocked(console.log).mock.calls[0][0])).toEqual({
      taskId: 'full',
      status: 'failed',
      attemptId,
    });
  }
);

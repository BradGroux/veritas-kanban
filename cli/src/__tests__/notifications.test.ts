import { Command } from 'commander';
import { expect, it, vi } from 'vitest';
import { registerNotificationCommands } from '../commands/notifications.js';
import { api } from '../utils/api.js';

vi.mock('../utils/api.js', () => ({ api: vi.fn() }));

it('formats current and legacy records and preserves JSON', async () => {
  const rows = [
    { type: 'info', content: 'visible', delivered: true },
    { type: 'error', title: 'Legacy', message: 'old', sent: false },
  ];
  const output = vi.spyOn(console, 'log').mockImplementation(() => {});
  try {
    async function run(data: unknown, ...args: string[]) {
      vi.mocked(api).mockResolvedValueOnce(data);
      const command = new Command();
      registerNotificationCommands(command);
      await command.parseAsync(args, { from: 'user' });
    }
    await run(rows, 'notify:list', '--unsent');
    expect(api).toHaveBeenCalledWith('/api/notifications?unsent=true');
    expect(output.mock.calls.flat().join(' ')).toMatch(/info.*sent.*visible.*Legacy.*pending.*old/);
    await run(rows, 'notify:list', '--json');
    expect(output).toHaveBeenLastCalledWith(JSON.stringify(rows, null, 2));
    await run([], 'notify:list');
    expect(output).toHaveBeenLastCalledWith(expect.stringContaining('No notifications'));
    await run({ checked: 0, created: 0 }, 'notify:check');
    expect(output).toHaveBeenCalledWith(expect.stringContaining('No tasks scanned'));
  } finally {
    output.mockRestore();
  }
});

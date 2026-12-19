import { describe, it, expect } from 'vitest';
import { mkdtemp, writeFile, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDefaultConfig, normalizeAppConfig } from '../services/config-service.js';
import { probePi, readPiCapabilities } from '../services/pi-readiness.js';

const model = { id: 'example', provider: 'local' };
const responses = [
  ['get_state', { sessionId: 'sample', isStreaming: false, isCompacting: false, model }],
  ['get_available_models', { models: [model] }],
  ['get_session_stats', { sessionId: 'sample', userMessages: 0, toolCalls: 0 }],
]
  .map(([command, data]) =>
    JSON.stringify({ type: 'response', success: true, id: command, command, data })
  )
  .join('\n');

describe('Pi readiness', () => {
  it('keeps new boards independent and preserves the existing route', () => {
    const config = createDefaultConfig();
    expect(config.defaultAgent).toBe('codex');
    expect(config.agents.find((a) => a.type === 'pi-rpc')).toMatchObject({
      enabled: false,
      supportProfile: { supportTier: 'unsupported', executable: { versionArgs: [] } },
    });
    const builtin = config.agents.find((a) => a.type === 'pi-rpc')!;
    expect(
      normalizeAppConfig({ ...config, agents: [{ ...builtin, enabled: true }] }).agents[0]?.enabled
    ).toBe(false);
    const legacy = { type: 'pi-rpc', name: 'Personal Pi', command: 'pi', args: [], enabled: true };
    expect(normalizeAppConfig({ ...config, agents: [legacy] }).agents[0]).toMatchObject(legacy);
    const custom = {
      type: 'pi-rpc',
      name: 'Custom',
      command: 'my-wrapper',
      provider: 'acp-stdio' as const,
      args: [],
      enabled: true,
    };
    const saved = normalizeAppConfig({ ...config, agents: [custom], defaultAgent: custom.type });
    expect(saved.defaultAgent).toBe(custom.type);
    expect(saved.agents.filter((a) => a.type === custom.type)).toEqual([
      expect.objectContaining({
        ...custom,
        supportProfile: expect.objectContaining({ adapterId: 'acp-stdio' }),
      }),
    ]);
  });
  it('refuses missing, mismatched or stale replies', async () => {
    expect((await probePi([])).executable).toBe('missing');
    expect(readPiCapabilities(responses)).toBe(true);
    expect(
      readPiCapabilities(responses.replace('[{"id":"example","provider":"local"}]', '[]'))
    ).toBe(false);
    for (const bad of [
      responses.replace('sample', 'different'),
      responses.replace('get_state', 'stale'),
      responses + '\n{}',
      'bad',
    ])
      expect(() => readPiCapabilities(bad)).toThrow();
  });
  it('probes 1.8 offline, removes private state and checks for drift again', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pi-test-'));
    try {
      const file = join(dir, 'pi');
      await writeFile(
        file,
        `#!/bin/sh
if [ "$1" = "--version" ]; then echo 1.8.0; exit; fi
test "$HOME" = "$TMPDIR" && test "$PI_CODING_AGENT_DIR" = "$HOME/agent" && test "$PI_OFFLINE" = 1 && test -z "$USER" || exit 1
test "$*" = "--mode rpc --no-session --no-tools --no-extensions --no-mcp --no-skills --no-themes --no-prompt-templates --no-context-files --offline" || exit 1
test "$(wc -l | tr -d ' ')" = 3 || exit 1
echo "$HOME" > "$0.dir"
echo '${responses}'
`,
        { mode: 0o700 }
      );
      expect(await probePi([file])).toMatchObject({
        version: '1.8.0',
        model: 'available',
        protocol: 'compatible',
        policy: 'dispatch disabled',
      });
      const { readFile } = await import('node:fs/promises');
      await expect(access((await readFile(file + '.dir', 'utf8')).trim())).rejects.toMatchObject({
        code: 'ENOENT',
      });
      await writeFile(file, '#!/bin/sh\necho 1.8.0\n');
      expect((await probePi([file])).protocol).toBe('incompatible');
      await writeFile(file, '#!/bin/sh\necho 2.0.0\n');
      expect((await probePi([file])).version).toBe('unsupported');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

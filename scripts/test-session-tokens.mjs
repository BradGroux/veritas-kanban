import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./get-session-tokens.sh', import.meta.url));

for (const [name, session, expected] of [
  ['unknown model', { model: 'unpriced' }, { costSource: 'unknown' }],
  [
    'explicit cache tokens without a price',
    { model: 'unpriced', cacheTokens: 750 },
    { costSource: 'unknown' },
  ],
  ['unknown suffix', { model: 'claude-sonnet-4-preview' }, { costSource: 'unknown' }],
  ['missing model', {}, { costSource: 'unknown' }],
  [
    'missing usage on a known model',
    { model: 'claude-sonnet-4', inputTokens: undefined, outputTokens: undefined },
    { costSource: 'unknown', inputTokens: 0, outputTokens: 0 },
  ],
  [
    'keeps known input when output is malformed',
    { model: 'claude-sonnet-4', outputTokens: 'invalid' },
    { costSource: 'unknown', outputTokens: 0 },
  ],
  [
    'explicit zero usage',
    { model: 'claude-sonnet-4', inputTokens: 0, outputTokens: 0 },
    { costSource: 'estimated', cost: 0, inputTokens: 0 },
  ],
  [
    'reported zero without counts',
    { model: 'claude-sonnet-4', inputTokens: undefined, outputTokens: undefined, cost: 0 },
    { costSource: 'reported', cost: 0, inputTokens: 0, outputTokens: 0 },
  ],
  ['known rate', { model: 'claude-sonnet-4' }, { costSource: 'estimated', cost: 0.3 }],
  [
    'dated model with cache',
    { model: 'claude-sonnet-4-20250514', outputTokens: 1000, totalTokens: 111000 },
    { costSource: 'estimated', cost: 0.318 },
  ],
  [
    'explicit zero overrides rate',
    { model: 'claude-sonnet-4', cost: 0 },
    { costSource: 'reported', cost: 0 },
  ],
  [
    'reported cost without pricing',
    { model: 'unpriced', cost: 1.25 },
    { costSource: 'reported', cost: 1.25 },
  ],
  ['missing session', null, { costSource: 'unknown', error: 'session_not_found' }],
]) {
  test(name, (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'vk-cost-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const capture = join(dir, 'event.json');
    writeFileSync(join(dir, 'clawdbot'), '#!/bin/sh\nprintf "%s\\n" "$FIXTURE"\n', { mode: 0o700 });
    writeFileSync(
      join(dir, 'curl'),
      '#!/bin/sh\nwhile [ "$1" != "-d" ]; do shift || exit 1; done\nprintf "%s" "$2" > "$CAPTURE"\nprintf "\\n201"\n',
      { mode: 0o700 }
    );
    const row = { key: 'test', inputTokens: 100000, outputTokens: 0, ...session };
    const result = JSON.parse(
      execFileSync(script, ['--quiet', '--emit', 'test', 'task_fixture', 'agent'], {
        encoding: 'utf8',
        env: {
          PATH: dir + ':' + process.env.PATH,
          FIXTURE: JSON.stringify({ sessions: session ? [row] : [] }),
          CAPTURE: capture,
        },
      })
    );
    assert.deepEqual(result, {
      taskId: 'task_fixture',
      agent: 'agent',
      inputTokens: session ? 100000 : 0,
      outputTokens: row.outputTokens,
      cacheTokens: row.cacheTokens ?? (row.totalTokens ? 10000 : 0),
      model: row.model ?? 'unknown',
      ...expected,
    });
    if (!session) assert.equal(existsSync(capture), false);
    else
      assert.deepEqual(JSON.parse(readFileSync(capture, 'utf8')), {
        type: 'run.tokens',
        ...result,
      });
  });
}

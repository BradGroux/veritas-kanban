// Capture the integrated client behavior using fictional data and real local
// product operations. Browser records project only stable UI and state fields.
// Generated workspace IDs become an identity comparison. The localized backup
// creation clock becomes a named placeholder. Other clocks, generated actors,
// and backup digests are omitted. No other captured value is normalized.
// Native receipts come from the existing debug checks (nonpersistent WebKit).
// They do not certify Developer ID, TestFlight, signing, or real providers.
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { captureBrowser } from './client-browser.mjs';
import { captureMac } from './client-mac.mjs';

export async function capture() {
  const work = await mkdtemp(join(tmpdir(), 'veritas-client-reference-'));
  try {
    const jobs = [
      ['browser', directory => captureBrowser(directory, 'browser')],
      ['webkit', directory => captureBrowser(directory, 'webkit')],
      ['mac', captureMac],
    ];
    const results = await Promise.allSettled(jobs.map(async ([surface, run]) => {
      const directory = join(work, surface);
      await mkdir(directory);
      return run(directory);
    }));
    const errors = results.filter(result => result.status === 'rejected').map(result => result.reason);
    if (errors.length) throw new AggregateError(errors, 'Client reference capture failed');
    return results.flatMap(result => result.value);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

import { fixture } from './fixture.mjs';
import { execute } from './run.mjs';
import { rm } from 'node:fs/promises';
import assert from 'node:assert/strict';
const profile = process.argv[2];
const job = { ...fixture(), profile };
try {
  const r = await execute(job, console.log, AbortSignal.timeout(120000));
  assert.equal(r.exit, 0);
  assert.match(r.diff, /\+module.exports.*\*/);
  assert.doesNotMatch(r.diff, /price\.test\.cjs/);
  console.log(profile, r.command, 'passed', r.revision, r.log.slice(-155));
} finally {
  await rm(job.repository, { recursive: true, force: true });
}

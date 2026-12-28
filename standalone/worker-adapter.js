import { openItems } from './public/checklist-worker.js';
import { z } from 'zod';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';

const hash = (data) => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const fields = z.strictObject({
  action: z.literal('checklist.open'),
  text: z.string().min(1).max(8000),
});
const capabilities = z.strictObject({
  name: z.string().min(1).max(100),
  version: z.literal(1),
  actions: z.array(z.literal('checklist.open')).length(1),
  cancel: z.literal(true),
  maxBytes: z.int().positive().max(16000),
  cents: z.literal(0),
});
const result = z.strictObject({ attempt: z.uuid(), output: z.string().max(16000) });
export const localWorker = {
  async discover() {
    return {
      name: 'Open items',
      version: 1,
      actions: ['checklist.open'],
      cancel: true,
      maxBytes: 16000,
      cents: 0,
    };
  },
  async execute({ attempt, input }, signal) {
    signal.throwIfAborted();
    const { text } = fields.parse(input);
    return {
      attempt,
      output: openItems(text),
    };
  },
};
// The host operator supplies a trusted executable. Requests contain no program or arguments.
export function stdioWorker(program, args) {
  const fixed = [...args];
  async function call(data, signal) {
    const process = promisify(execFile)(program, fixed, {
      timeout: 5000,
      maxBuffer: 100000,
      encoding: 'utf8',
      env: { LANG: 'en_US.UTF-8' },
      signal,
    });
    process.child.stdin.on('error', () => {});
    process.child.stdin.end(JSON.stringify(data));
    try {
      return JSON.parse((await process).stdout);
    } catch {
      throw Error('Worker unavailable. Check the receipt before retrying.');
    }
  }
  return {
    discover: () => call({ command: 'discover' }),
    execute: (data, signal) => call({ command: 'execute', ...data }, signal),
  };
}
export async function previewWorker(adapter, source, grant) {
  const input = fields.parse(source),
    profile = capabilities.parse(await adapter.discover());
  if (
    grant.action !== 'work.run' ||
    grant.state !== 'active' ||
    grant.pausedAll ||
    grant.approval ||
    grant.maxConcurrent !== 1 ||
    grant.caller !== profile.name
  )
    throw Error('Check the selected worker grant.');
  const identity = {
    grantId: grant.grantId,
    caller: grant.caller,
    generation: grant.generation,
    project: grant.project,
  };
  const details = {
    input,
    identity,
    profile,
    edition: grant.edition,
    expires: grant.expires,
    limit: grant.maxMillis,
  };
  return { ...details, consent: hash(details) };
}
export async function performWork(
  queue,
  adapter,
  grant,
  source,
  key,
  consent,
  signal,
  progress = () => {}
) {
  const preview = await previewWorker(adapter, source, grant());
  const before = grant();
  if (
    before.grantId !== preview.identity.grantId ||
    before.generation !== preview.identity.generation ||
    before.pausedAll ||
    before.state !== 'active' ||
    before.expires <= Date.now()
  )
    throw Error('Worker changed.');
  if (consent !== preview.consent) throw Error('Confirm the current work and destination.');
  const { profile, identity, edition, input } = preview;
  signal.throwIfAborted();
  const job = queue.submit(
    identity,
    {
      key,
      project: identity.project,
      action: 'work.run',
      edition,
      fields: { text: hash(input.text), consent },
    },
    profile.cents
  );
  if (job.status !== 'queued') return { job };
  const started = queue.advance(identity.grantId, job.id, 'start');
  const abort = AbortSignal.any([
    signal,
    AbortSignal.timeout(Math.max(1, started.deadline - Date.now())),
  ]);
  const attempt = job.id;
  let answer, interrupt;
  try {
    progress({ attempt, status: 'running' });
    abort.throwIfAborted();
    // Listen before dispatch. An adapter can cancel synchronously at startup.
    const interrupted = new Promise((_, reject) => {
      interrupt = () => reject(Error('Interrupted'));
      abort.addEventListener('abort', interrupt, { once: true });
    });
    const pending = Promise.resolve().then(() => {
      abort.throwIfAborted();
      return adapter.execute({ attempt, input }, abort);
    });
    answer = result.parse(await Promise.race([pending, interrupted]));
    abort.throwIfAborted();
    if (answer.attempt !== attempt || Buffer.byteLength(answer.output) > profile.maxBytes)
      throw Error('Check the returned result.');
    const current = grant();
    if (
      current.state !== 'active' ||
      current.pausedAll ||
      current.generation !== identity.generation ||
      current.grantId !== identity.grantId ||
      current.expires <= Date.now()
    )
      throw Error('Worker changed.');
  } catch {
    const job = queue.advance(identity.grantId, attempt, 'uncertain');
    progress({ attempt, status: job.status });
    return { job };
  } finally {
    if (interrupt) abort.removeEventListener('abort', interrupt);
  }
  const done = queue.advance(identity.grantId, attempt, 'succeeded', null, hash(answer));
  progress({ attempt, status: done.status });
  return done.status === 'succeeded' ? { job: done, output: answer.output } : { job: done };
}

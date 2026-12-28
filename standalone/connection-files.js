import { isDeepStrictEqual } from 'node:util';
import { reviewEvidence } from './public/review.js';
import { check, digest } from './store.js';

// Keep only a fingerprint in the issuing session. Never copy bytes into jobs or backups.
export function connectionFiles(identity, board, policy, receipt, command, selection, previous) {
  const match = /^VK-(\d+)@(\d+)$/.exec(receipt?.result);
  const task = match && board.shared?.tasks.find((t) => t.id === Number(match[1]));
  check(
    receipt?.status === 'succeeded' &&
      task &&
      !task.bin &&
      String(task.p) === policy.project &&
      !board.shared.archived?.includes(task.p),
    'Open an active task from this connection.',
    409
  );
  const files = (task.sources || []).map(({ name, bytes }, index) => ({
    name,
    index,
    size: Buffer.byteLength(bytes, 'base64'),
    fingerprint: digest(JSON.stringify([task.id, index, name, bytes])),
  }));
  // Approval covers one edition. A later decision requires a fresh sharing choice.
  const index = task.events?.findLastIndex(event => event[3] === 'decision');
  const decision = task.events?.[index];
  if (task.s === 3 && task.decision === 'Approved' && task.output?.trim() &&
      /^Approved(?: ·|$)/.test(decision?.[1]) && isDeepStrictEqual(decision[4], reviewEvidence(task))) {
    files.unshift({
      output: true,
      name: 'VK-' + task.id + '-approved.txt',
      size: Buffer.byteLength(task.output),
      fingerprint: digest(JSON.stringify(['approved', task.id, index, decision])),
    });
  }
  const key = receipt.id;
  identity.files ??= new Map();
  const allowed = identity.files.get(key);
  const current = files.find((f) => f.fingerprint === allowed);
  if (command === 'attachment') {
    check(current, 'No current file shared for this receipt.', 403);
    const bytes = current.output ? Buffer.from(task.output).toString('base64') : task.sources[current.index].bytes;
    return { attachment: { name: current.name, bytes } };
  }
  if (command === 'shareFile') {
    check(previous === (allowed ?? null), 'File access changed. Open this request again.', 409);
    check(
      files.some((f) => f.fingerprint === selection),
      'Files changed. Choose the file again.',
      409
    );
    identity.files.set(key, selection);
  }
  return { caller: policy.caller, task: task.id, files, shared: identity.files.get(key) ?? null };
}

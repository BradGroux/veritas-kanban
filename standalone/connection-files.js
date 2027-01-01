import { randomUUID } from 'node:crypto';
import { prefix } from './caller-actions.js';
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
  if (['attachment', 'attachment.link', 'attachment.download'].includes(command)) {
    check(current, 'No current file shared for this receipt.', 403);
    if (command !== 'attachment') {
      const now = Date.now();
      identity.links ??= new Map();
      let link = identity.links.get(key);
      if (command === 'attachment.link') {
        // A lost reply must not invalidate another download of this edition.
        if (!link || link.expires <= now || link.fingerprint !== allowed) {
          link = { id: randomUUID(), fingerprint: allowed, expires: Math.min(identity.expires, now + 60000) };
          identity.links.set(key, link);
        }
        return { url: prefix + 'attachment.download/' + link.id, expires: link.expires };
      }
      check(link && link.id === selection && link.expires > now && link.fingerprint === allowed,
        'Request a new download link for this receipt.', 410);
    }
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
    if (selection !== allowed) identity.links?.delete(key);
    identity.files.set(key, selection);
  }
  return { caller: policy.caller, task: task.id, files, shared: identity.files.get(key) ?? null };
}

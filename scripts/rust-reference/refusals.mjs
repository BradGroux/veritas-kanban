// Check the Rust server's refusal fields, then compare the sentence with Node.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const guide = readFileSync(new URL('../../docs/v7/rust/ERRORS.md', import.meta.url), 'utf8');
const codes = new Map(
  [...guide.matchAll(/^\| `(\w+)` \| (Yes|No) \|/gm)].map(([, code, retry]) => [code, retry === 'Yes'])
);

export function sentence(status, body) {
  if (status < 400 || typeof body?.error !== 'string' || !('code' in body)) return body;
  const { code, retryable, request, ...plain } = body;
  assert.ok(codes.has(code), 'The server returned an undocumented refusal code.');
  assert.equal(retryable, codes.get(code));
  assert.equal(status >= 500, request !== undefined, 'Only server failures include a log reference.');
  return plain;
}

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { capture, fixtureFetch, supports } from './authorized-chat.mjs';

test('private Chat cases have narrow actor and route bindings', async () => {
  for (const slug of ['POST /api/chat/oauth|member|valid', 'POST /api/chat/oauth|reviewer|scoped-denied',
    'GET /chat/oauth/google|team-member|linked-provider', 'GET /chat/oauth/google|team-member|method-head',
    'POST /api/chat/connection|team-member|unavailable-dependency', 'POST /api/chat/workspace-models|owner|valid']) {
    assert.ok(supports(slug));
  }
  for (const slug of ['POST /api/chat/oauth|guest|valid', 'POST /api/agent/launch|owner|valid',
    'GET /chat/oauth/google|anonymous|invalid-state', 'POST /api/chat/oauth|admin|valid|extra']) {
    assert.equal(supports(slug), false);
    await assert.rejects(capture('/unused', [slug]), /Unknown private Chat fixture case/);
  }
});

test('the reference issuer accepts only the fictional token exchange and records the challenge', async () => {
  const root = await mkdtemp(join(tmpdir(), 'vk-chat-issuer-test-'));
  const previous = globalThis.fetch;
  const forwarded = [];
  globalThis.fetch = async url => { forwarded.push(url); return new Response('loopback fixture'); };
  try {
    const journal = join(root, 'exchange');
    await writeFile(journal, '');
    await import('data:text/javascript,' + encodeURIComponent(fixtureFetch(journal)));
    const verifier = 'V'.repeat(43);
    const redirect = 'https://test.fixture.ts.net/chat/oauth/google';
    const request = {
      method: 'POST', redirect: 'error', body: new URLSearchParams({
        code: 'fictional-reference-oauth-code', grant_type: 'authorization_code', code_verifier: verifier,
        client_id: 'fictional-chat-fixture.apps.googleusercontent.com',
        client_secret: 'fictional-chat-fixture-google-secret', redirect_uri: redirect,
      }),
    };
    await assert.rejects(fetch('https://outside.invalid/token', request), /Outside chat fixture/);
    const bad = await fetch('https://oauth2.googleapis.com/token', { ...request, method: 'GET' });
    assert.equal(bad.status, 400);
    assert.equal(await readFile(journal, 'utf8'), '');
    const result = await fetch('https://oauth2.googleapis.com/token', request);
    assert.equal(result.status, 200);
    assert.equal((await result.json()).token_type, 'Bearer');
    assert.deepEqual(JSON.parse(await readFile(journal, 'utf8')), {
      challenge: createHash('sha256').update(verifier).digest('base64url'), redirect,
    });
    await fetch('http://127.0.0.1:34790/model');
    assert.deepEqual(forwarded, ['http://127.0.0.1:34790/model']);
  } finally {
    globalThis.fetch = previous;
    await rm(root, { recursive: true, force: true });
  }
});

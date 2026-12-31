import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { googleChatOAuth } from '../chat-oauth.js';

test('Google authorization is session-bound, expiring and single use', async () => {
  let now = 1000;
  let request;
  const config = {
    origin: 'https://board.test.ts.net', client: 'fixture-client',
    secret: 'fixture-client-secret', project: 'fixture-project', model: 'gemini-fixture',
  };
  const oauth = googleChatOAuth(config, async (url, options) => {
    request = { url, options };
    return { ok: true, json: async () => ({
      token_type: 'Bearer', expires_in: 7200, access_token: 'fixture-not-a-real-token',
      scope: 'https://www.googleapis.com/auth/cloud-platform https://www.googleapis.com/auth/generative-language.retriever',
    }) };
  }, () => now);
  const grant = new URL(oauth.begin('first-session'));
  assert.equal(grant.origin, 'https://accounts.google.com');
  assert.equal(grant.searchParams.get('redirect_uri'), config.origin + '/chat/oauth/google');
  assert.equal(grant.searchParams.get('access_type'), 'online');
  assert.ok(!grant.href.includes(config.secret));
  const query = new URLSearchParams({ state: grant.searchParams.get('state'), code: 'fixture-code' });
  await assert.rejects(oauth.finish('other-session', query), /expired/);
  assert.equal(request, undefined);
  const provider = await oauth.finish('first-session', query);
  assert.equal(provider.project, config.project);
  assert.equal(provider.expires, now + 3600000);
  assert.equal(request.url, 'https://oauth2.googleapis.com/token');
  assert.equal(request.options.redirect, 'error');
  assert.equal(createHash('sha256').update(request.options.body.get('code_verifier')).digest('base64url'),
    grant.searchParams.get('code_challenge'));
  await assert.rejects(oauth.finish('first-session', query), /expired/);
  const another = new URL(oauth.begin('first-session'));
  now += 300000;
  await assert.rejects(oauth.finish('first-session', new URLSearchParams({ state: another.searchParams.get('state'), code: 'fixture' })), /expired/);
});

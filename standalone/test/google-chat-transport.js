// Only loaded by the local team Chat test through Node's --import flag.
import assert from 'node:assert/strict';

const actualFetch = globalThis.fetch;
const accessToken = 'fixture-only-google-access-token';
globalThis.fetch = async (resource, options) => {
  const url = new URL(resource);
  if (url.href === 'https://oauth2.googleapis.com/token') {
    assert.equal(options.method, 'POST');
    assert.equal(options.body.get('client_id'), 'fixture-google-client');
    assert.equal(options.body.get('client_secret'), 'fixture-google-client-secret');
    assert.equal(options.body.get('redirect_uri'), 'https://board.test.ts.net/chat/oauth/google');
    assert.match(options.body.get('code_verifier'), /^[A-Za-z0-9_-]{43}$/);
    if (options.body.get('code') !== 'approved-fixture-code') return Response.json({}, { status: 400 });
    return Response.json({
      access_token: accessToken, token_type: 'Bearer', expires_in: 120,
      scope: 'https://www.googleapis.com/auth/cloud-platform https://www.googleapis.com/auth/generative-language.retriever',
    });
  }
  if (options?.headers?.['x-goog-api-key']) {
    const target = url.origin === 'https://aiplatform.googleapis.com'
      ? '/v1/projects/fixture-project/locations/global/publishers/google/models/gemini-3.8-flash:generateContent'
      : '/v1beta/models/gemini-3.8-flash:generateContent';
    assert.equal(url.pathname, target);
    assert.equal(url.search, '');
    assert.equal(options.headers['x-goog-api-key'], 'fixture-only-gemini-api-key-abcdef01234567');
    assert.equal(options.headers.authorization, undefined);
    assert.equal(options.headers['x-goog-user-project'], undefined);
    assert.equal(options.redirect, 'error');
    assert.deepEqual(JSON.parse(options.body), {
      contents: [{ role: 'user', parts: [{ text: 'Check launch checklist.' }] }],
      generationConfig: { maxOutputTokens: 1024 },
    });
    return Response.json({ candidates: [{ content: { parts: [{ text: 'Checklist verified using the API key.' }] } }] });
  }
  if (url.origin === 'https://generativelanguage.googleapis.com') {
    assert.equal(url.pathname, '/v1beta/models/gemini-3.5-flash-lite:generateContent');
    assert.equal(options.headers.authorization, 'Bearer ' + accessToken);
    assert.equal(options.headers['x-goog-user-project'], 'fixture-project');
    const body = JSON.parse(options.body);
    if (body.contents.at(-1).parts[0].text === 'Check the quota fixture.')
      return Response.json({ error: { message: 'Private diagnostic fixture' } }, { status: 402 });
    assert.deepEqual(body, {
      contents: [
        { role: 'user', parts: [{ text: 'Check the launch.' }] },
        { role: 'model', parts: [{ text: 'Which part?' }] },
        { role: 'user', parts: [{ text: 'The checklist.' }] },
      ],
      generationConfig: { maxOutputTokens: 1024 },
    });
    return Response.json({ candidates: [{ content: { parts: [
      { thought: true, text: 'Private reasoning fixture' }, { text: 'Checklist verified.' },
    ] } }] });
  }
  return actualFetch(resource, options);
};

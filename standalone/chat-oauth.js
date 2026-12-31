import { createHash, randomBytes } from 'node:crypto';

const authorizationEndpoint = 'https://accounts.google.com/o/oauth2/v2/auth';
const tokenEndpoint = 'https://oauth2.googleapis.com/token';
const callbackPath = '/chat/oauth/google';
const scopes = [
  'https://www.googleapis.com/auth/cloud-platform',
  'https://www.googleapis.com/auth/generative-language.retriever',
];

export function googleChatOAuth({ origin, client, secret, project, model }, request = fetch, now = Date.now) {
  const redirect = origin + callbackPath;
  const pending = new Map();
  const exchanging = new Map();
  function sweep() {
    for (const [state, attempt] of pending) if (attempt.expires <= now()) pending.delete(state);
  }
  function cancel(binding) {
    for (const [state, attempt] of pending) if (attempt.binding === binding) pending.delete(state);
    exchanging.delete(binding);
  }
  return {
    sweep, cancel,
    begin(binding) {
      sweep();
      cancel(binding);
      if (pending.size >= 1000) throw Error('Too many sign-in attempts. Try again later.');
      const state = randomBytes(32).toString('base64url');
      const verifier = randomBytes(32).toString('base64url');
      pending.set(state, { binding, verifier, expires: now() + 300000 });
      const url = new URL(authorizationEndpoint);
      url.search = new URLSearchParams({
        client_id: client,
        redirect_uri: redirect,
        response_type: 'code',
        scope: scopes.join(' '),
        access_type: 'online',
        prompt: 'select_account',
        code_challenge: createHash('sha256').update(verifier).digest('base64url'),
        code_challenge_method: 'S256',
        state,
      });
      return url.href;
    },
    async finish(binding, query) {
      sweep();
      const state = query.get('state');
      const attempt = pending.get(state);
      if (!attempt || attempt.binding !== binding) throw Error('Sign-in expired. Start again from Chat.');
      pending.delete(state);
      const code = query.get('code');
      if (query.has('error') || !code || code.length > 2048) throw Error('Google sign-in was cancelled.');
      exchanging.set(binding, attempt);
      try {
        const response = await request(tokenEndpoint, {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(10000),
          body: new URLSearchParams({
            client_id: client, client_secret: secret, code,
            code_verifier: attempt.verifier, redirect_uri: redirect, grant_type: 'authorization_code',
          }),
        });
        if (!response.ok) throw Error('Google could not complete sign-in.');
        const result = await response.json();
        if (exchanging.get(binding) !== attempt) throw Error('This sign-in was cancelled.');
        const grantedScopes = new Set((typeof result.scope === 'string' ? result.scope : '').split(/\s+/));
        if (!scopes.every(scope => grantedScopes.has(scope)) ||
            typeof result.token_type !== 'string' || result.token_type.toLowerCase() !== 'bearer' ||
            typeof result.access_token !== 'string' || !/^[\x21-\x7e]{16,4096}$/.test(result.access_token) ||
            !Number.isFinite(result.expires_in) || result.expires_in <= 0)
          throw Error('Google did not grant the permissions required for Gemini.');
        return {
          target: new URL('https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent'),
          model, project, format: 'gemini',
          secret: result.access_token,
          generation: randomBytes(16).toString('hex'),
          expires: now() + Math.min(result.expires_in, 3600) * 1000,
        };
      } finally {
        if (exchanging.get(binding) === attempt) exchanging.delete(binding);
      }
    },
  };
}

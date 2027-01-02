// Requests to the hosted address, as the owner's HTTPS proxy would pass them on.
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { createServer } from 'node:net';

export const HOST = 'apps.fixture.example';
export const port = await new Promise((done) => {
  const probe = createServer().listen(0, '127.0.0.1', () => {
    const { port } = probe.address();
    probe.close(() => done(port));
  });
});
export const ask = (path, key, body, extra = {}) => new Promise((done, fail) => {
  const sent = request({
    hostname: '127.0.0.1', port, path, method: 'POST', timeout: 8000,
    headers: { host: HOST, 'x-forwarded-proto': 'https', 'content-type': 'application/json',
      ...(key ? { 'x-veritas-caller': key } : {}), ...extra },
  }, (reply) => {
    let text = '';
    reply.setEncoding('utf8').on('data', (part) => { text += part; });
    reply.on('end', () => done({ status: reply.statusCode, body: JSON.parse(text) }));
  });
  sent.on('error', fail);
  sent.end(JSON.stringify(body));
});

/** Talk to the assistant endpoint with nothing but its address and the key. */
export function assistant(address, key) {
  let id = 0;
  const say = async (method, params = {}) => {
    const reply = await ask(new URL(address).pathname, null, { jsonrpc: '2.0', id: ++id, method, params },
      { authorization: 'Bearer ' + key, accept: 'application/json, text/event-stream' });
    assert.equal(reply.status, 200, method);
    assert.equal(reply.body.id, id);
    return reply.body.result;
  };
  return { say, use: async (name, args = {}) => {
    const result = await say('tools/call', { name, arguments: args });
    const [{ text }] = result.content;
    return result.isError ? { error: text } : JSON.parse(text);
  } };
}

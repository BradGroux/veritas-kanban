// Loaded only in verify-team's disposable child server.
import { subscribe } from 'node:diagnostics_channel';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const marker = join(process.env.VERITAS_DATA, 'interrupt-signout');
let until;
subscribe('http.server.request.start', ({ request }) => {
  if (request.method !== 'GET' || request.url.split('?')[0] !== '/' || !existsSync(marker)) return;
  if (!until) {
    until = Date.now() + 800;
    writeFileSync(marker + '.observed', 'dropped');
  }
  if (Date.now() < until) request.socket.destroy();
});

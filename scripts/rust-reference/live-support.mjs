import { createRequire } from 'node:module';
import { withDeadline } from './identity-support.mjs';

const require = createRequire(new URL('../../standalone/package.json', import.meta.url));
const WebSocket = require('ws');

export function openLive(origin, workspace, headers, options = {}) {
  const socket = new WebSocket(origin.replace(/^http/, 'ws') + '/live/' + workspace, {
    headers: Object.fromEntries(Object.entries(headers).filter(([, value]) => value !== undefined)),
    handshakeTimeout: 8_000,
    ...options,
  });
  const frames = [];
  const result = new Promise((resolve, reject) => {
    socket.once('open', () => resolve(101));
    socket.once('unexpected-response', (_request, response) => {
      response.resume();
      socket.terminate();
      resolve(response.statusCode);
    });
    socket.once('error', (error) => {
      if (socket.readyState !== WebSocket.CLOSING) reject(error);
    });
  });
  // A rejected handshake can emit an error after its HTTP response is read.
  socket.on('error', () => {});
  socket.on('message', (bytes) => frames.push(JSON.parse(bytes.toString())));
  const closed = new Promise((resolve) =>
    socket.once('close', (code, reason) => resolve({ code, reason: reason.toString() }))
  );
  const frame = async (match, start = 0) => {
    const existing = frames.slice(start).find(match);
    if (existing) return existing;
    let observe;
    try {
      return await withDeadline(
        new Promise((resolve) => {
          observe = () => {
            const received = frames.slice(start).find(match);
            if (received) resolve(received);
          };
          socket.on('message', observe);
        }),
        'authorized live frame'
      );
    } finally {
      socket.off('message', observe);
    }
  };
  return { socket, frames, result, closed, frame };
}

// A ledger observation is emitted only after the complete scenario has passed.
// The HTTP status is the actual upgrade. Role changes and recovery also check
// subsequent frames, close codes and HTTP cursor responses in the caller.
export function liveObservations(selected, reports, fixture) {
  return Object.entries(reports).flatMap(([engine, results]) =>
    selected.map((slug) => {
      const [route, actor, scenario, extra] = slug.split('|');
      const httpStatus = results[actor + '|' + scenario];
      if (extra !== undefined || route !== 'WS /live/{workspace}' || httpStatus !== 101)
        throw Error('No successful live subscription for this case');
      return { case: slug, method: 'WS', engine, httpStatus, contract: true, fixture };
    })
  );
}

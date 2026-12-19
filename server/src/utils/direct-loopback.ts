import type { IncomingMessage } from 'node:http';
import type { Request } from 'express';

export function isDirectLoopbackRequest(req: IncomingMessage): boolean {
  // A local proxy can omit forwarding metadata and rewrite the authority. In proxy or
  // remote deployments a loopback peer cannot establish a local-owner identity.
  const configuredProxy = process.env.TRUST_PROXY?.trim();
  if (
    process.env.VERITAS_REMOTE_MODE?.trim().toLowerCase() === 'true' ||
    (configuredProxy && configuredProxy !== 'false' && Number(configuredProxy) !== 0) ||
    (req as Partial<Request>).app?.get('trust proxy')
  )
    return false;

  const peer = req.socket?.remoteAddress;
  if (peer !== '127.0.0.1' && peer !== '::1' && peer !== '::ffff:127.0.0.1') return false;

  // Proxy metadata can disqualify a direct connection. Only the socket supplies the peer.
  return !Object.keys(req.headers).some(
    (name) =>
      name === 'forwarded' ||
      name.startsWith('x-forwarded-') ||
      name === 'x-real-ip' ||
      name === 'via'
  );
}

function isLoopbackUrl(url: URL): boolean {
  return (
    (url.protocol === 'http:' || url.protocol === 'https:') &&
    !url.username &&
    !url.password &&
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  );
}

export function isDirectLocalOwnerRequest(req: IncomingMessage): boolean {
  if (!isDirectLoopbackRequest(req)) return false;
  const { host, origin, referer } = req.headers;
  // Host is an authority. Origin and Referer are absolute browser URLs.
  if (!host || !/^(?:localhost|127\.0\.0\.1|\[::1\])(?::[0-9]+)?$/i.test(host)) return false;
  try {
    return (
      isLoopbackUrl(new URL('http://' + host)) &&
      [origin, referer].every(
        (value) =>
          value === undefined || (typeof value === 'string' && isLoopbackUrl(new URL(value)))
      )
    );
  } catch {
    return false;
  }
}

/** A remote federated session must never open a personal file store. */
export function allowsFederatedStore(req: IncomingMessage): boolean {
  return process.env.VERITAS_STORAGE?.trim() === 'sqlite' || isDirectLocalOwnerRequest(req);
}

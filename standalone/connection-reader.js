// The host owns authentication. Never hand the client a cookie or a general fetch function.
export function openReader(origin, workspace, member, authenticatedFetch) {
  const controller = new AbortController();
  const headers = {
    'x-veritas-workspace': workspace,
    'x-veritas-user': member,
    'x-veritas-connection-version': '1',
  };
  const read = async (path, query = {}) => {
    controller.signal.throwIfAborted();
    const params = new URLSearchParams(query);
    if (
      !(path === '/api/connections/capabilities' && !params.size) &&
      !(path === '/api/changes' && [...params.keys()].every((k) => ['limit', 'cursor'].includes(k)))
    )
      throw Error('Unsupported read.');
    const url = new URL(path, origin);
    url.search = params;
    return authenticatedFetch(url, {
      headers: { ...headers },
      method: 'GET',
      redirect: 'error',
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
    });
  };
  return { read, disconnect: () => controller.abort() };
}

// Bind to an existing service. Do not start polling or fetch new credentials.
export function legacyReader(service, kind) {
  const method = { tracker: 'listAudits', github: 'getSyncState' }[kind];
  if (!['tracker', 'github'].includes(kind) || typeof service?.[method] !== 'function')
    throw Error('Unsupported service.');
  const controller = new AbortController();
  let pending;
  async function read() {
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]);
    signal.throwIfAborted();
    // The service owns the underlying read. Never start a second one on a timeout.
    pending ??= Promise.resolve().then(() => {
      controller.signal.throwIfAborted();
      return service[method]();
    }).finally(() => { pending = undefined; });
    let stop;
    const cancelled = new Promise((_, reject) => {
      stop = () => reject(signal.reason);
      signal.addEventListener('abort', stop, {once: true});
    });
    try {
      const value = await Promise.race([pending, cancelled]);
      signal.throwIfAborted();
      // listAudits returns a shallow slice of mutable entries.
      return structuredClone(value);
    } finally {
      signal.removeEventListener('abort', stop);
    }
  }
  return { read, direction: 'read', qualified: false, disconnect: () => controller.abort() };
}

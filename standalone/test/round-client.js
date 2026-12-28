import assert from 'node:assert/strict';
export function client(server) {
  let cookie = '',
    actor = '';
  return async (action, data, status = 200, origin = server.url) => {
    const response = await fetch(server.url + '/api/' + action, {
      method: data ? 'POST' : 'GET',
      headers: {
        origin,
        cookie,
        'x-veritas-user': actor,
        'content-type': 'application/json',
      },
      body: data ? JSON.stringify(data) : undefined,
    });
    const result = await response.json();
    if (result.actor) actor = result.actor;
    if (Array.isArray(status)) {
      assert.ok(status.includes(response.status), action + ' ' + response.status);
      return response.status;
    }
    assert.equal(response.status, status, action + ' ' + (result.error ?? ''));
    if (response.headers.get('set-cookie'))
      cookie = response.headers.get('set-cookie').split(';')[0];
    return result;
  };
}

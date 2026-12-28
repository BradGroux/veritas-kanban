// Independent client. Only the public JSON contract is needed.
export async function nextPage(
  read,
  checkpoint,
  limit = 50,
  pause = (ms) => new Promise((r) => setTimeout(r, ms))
) {
  async function get(path, params) {
    for (let n = 0; n < 3; n++) {
      const response = await read(path, params);
      if (response.status === 200) return response.json();
      if (![429, 503].includes(response.status) || n === 2)
        throw Object.assign(Error('Read failed: ' + response.status), { status: response.status });
      const delay = response.headers.get('retry-after');
      if (delay !== null && (!/^\d+$/.test(delay) || Number(delay) > 10))
        throw Error('Retry later.');
      await pause(Math.max(250 * 2 ** n, Number(delay) * 1000));
    }
  }
  const caps = await get('/api/connections/capabilities');
  if (
    caps.version !== 1 ||
    caps.direction !== 'read' ||
    typeof caps.workspace !== 'string' ||
    !caps.workspace ||
    !Array.isArray(caps.caller) ||
    !caps.caller.includes('changes.read') ||
    caps.changes?.path !== '/api/changes' ||
    caps.changes.maxPage !== 200
  )
    throw Error('Unsupported connection.');
  if (
    checkpoint &&
    (checkpoint.workspace !== caps.workspace ||
      !checkpoint.cursor ||
      typeof checkpoint.cursor !== 'string' ||
      !Number.isSafeInteger(checkpoint.seq) ||
      checkpoint.seq < 0)
  )
    throw Error('Invalid checkpoint.');
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw Error('Invalid page size.');
  const page = await get(
    caps.changes.path,
    checkpoint ? { limit, cursor: checkpoint.cursor } : { limit }
  );
  if (
    page.workspace !== caps.workspace ||
    typeof page.cursor !== 'string' ||
    !page.cursor ||
    !Array.isArray(page.events) ||
    page.events.length > limit ||
    typeof page.more !== 'boolean'
  )
    throw Error('Invalid page.');
  let seq = checkpoint?.seq ?? 0;
  const records = [];
  for (const event of page.events) {
    if (
      !Number.isSafeInteger(event.seq) ||
      event.seq <= 0 ||
      !Number.isSafeInteger(event.task) ||
      event.task < 0 ||
      !Number.isSafeInteger(event.revision) ||
      event.revision < 0 ||
      !['created', 'updated'].includes(event.kind) ||
      !Array.isArray(event.fields) ||
      event.fields.some((f) => typeof f !== 'string' || !f) ||
      !Number.isSafeInteger(event.at) ||
      event.at < 0 ||
      typeof event.actor !== 'string' ||
      !event.actor
    )
      throw Error('Invalid event.');
    if (event.seq <= (checkpoint?.seq ?? 0)) continue;
    if (event.seq !== seq + 1) throw Error('Unexpected sequence.');
    seq = event.seq;
    records.push({ ...event, id: caps.workspace + '/' + event.task });
  }
  if (!records.length && (page.more || (checkpoint && page.cursor !== checkpoint.cursor)))
    throw Error('No progress.');
  if (records.length && page.cursor === checkpoint?.cursor) throw Error('Cursor stalled.');
  return {
    records,
    more: page.more,
    checkpoint: { workspace: caps.workspace, cursor: page.cursor, seq },
  };
}

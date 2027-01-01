// Independent client. Only the public JSON contract is needed.
// Retries can cover a temporary delay. If the read budget runs out,
// the workspace owner must reconnect the reader.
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
    !caps ||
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
    !page ||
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
  const seen = new Map();
  for (const event of page.events) {
    if (
      !event ||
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
    const signature = JSON.stringify([
      event.task,
      event.revision,
      event.kind,
      event.actor,
      event.at,
      event.fields,
    ]);
    if (seen.has(event.seq)) {
      if (seen.get(event.seq) !== signature) throw Error('Conflicting copies of one event.');
      continue;
    }
    seen.set(event.seq, signature);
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

// Use a caller-owned SQLite database dedicated to this example. No remote writes.
export async function importPage(db, read, workspace, limit = 50) {
  db.exec(`CREATE TABLE IF NOT EXISTS checkpoints(workspace TEXT PRIMARY KEY, cursor TEXT NOT NULL, seq INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS records(workspace TEXT NOT NULL, task INTEGER NOT NULL, seq INTEGER NOT NULL, revision INTEGER NOT NULL, PRIMARY KEY(workspace,task));`);
  const position = db.prepare('SELECT workspace,cursor,seq FROM checkpoints WHERE workspace=?');
  const previous = position.get(workspace);
  const page = await nextPage(read, previous, limit);
  if (page.checkpoint.workspace !== workspace) throw Error('Choose the original workspace.');
  db.exec('BEGIN IMMEDIATE');
  try {
    const live = position.get(workspace);
    if (previous?.cursor !== live?.cursor || previous?.seq !== live?.seq)
      throw Error('Checkpoint changed. Read again.');
    const put = db.prepare(`INSERT INTO records VALUES(?,?,?,?) ON CONFLICT(workspace,task)
      DO UPDATE SET seq=excluded.seq, revision=excluded.revision WHERE excluded.seq>records.seq`);
    const prior = db.prepare('SELECT revision FROM records WHERE workspace=? AND task=?');
    for (const event of page.records) {
      if ((prior.get(workspace, event.task)?.revision ?? -1) > event.revision)
        throw Error('The task revision moved backwards.');
      put.run(workspace, event.task, event.seq, event.revision);
    }
    db.prepare('INSERT OR REPLACE INTO checkpoints VALUES(?,?,?)').run(
      workspace,
      page.checkpoint.cursor,
      page.checkpoint.seq
    );
    db.exec('COMMIT');
    return { count: page.records.length, more: page.more };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

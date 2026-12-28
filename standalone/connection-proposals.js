import { createHash } from 'node:crypto';
import { z } from 'zod';
const key = z.string().trim().min(1).max(128);
const row = z.strictObject({
  id: key,
  version: key,
  fields: z.strictObject({
    title: z.string().max(240).optional(),
    description: z.string().max(12000).optional(),
    owner: key.nullable().optional(),
    reviewer: key.nullable().optional(),
    approval: key.nullable().optional(),
    label: key.nullable().optional(),
  }),
});
const request = z.strictObject({
  workspace: key,
  connection: key,
  project: key,
  direction: z.enum(['import', 'export']),
  base: row.nullable(),
  incoming: row,
  current: row.nullable(),
});
function fingerprint(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
// A proposal is a comparison, never permission. Do not open a transaction or call a provider here.
export function previewChange(input) {
  const data = request.parse(input);
  const { workspace, connection, project, direction, base, incoming, current } = data;
  for (const other of [base, current])
    if (other && other.id !== incoming.id) throw Error('Choose the same linked record.');
  const changes = [];
  for (const [field, proposed] of Object.entries(incoming.fields)) {
    const before = base?.fields[field],
      local = current?.fields[field];
    if (proposed === local || (base && proposed === before)) continue;
    const sensitive = ['owner', 'reviewer', 'approval'].includes(field);
    const conflict = current ? !base || before !== local : !!base;
    changes.push({ field, before, local, proposed, sensitive, conflict });
  }
  const status = !changes.length
    ? 'skip'
    : changes.some((c) => c.conflict)
      ? 'conflict'
      : current
        ? 'edit'
        : 'create';
  const ends = [connection, workspace];
  if (direction === 'export') ends.reverse();
  return {
    key: fingerprint(data),
    workspace,
    connection,
    project,
    direction,
    source: ends[0],
    destination: ends[1],
    record: incoming.id,
    version: incoming.version,
    currentVersion: current?.version ?? null,
    baseVersion: base?.version ?? null,
    status,
    changes,
  };
}
// The host supplies authenticated rights and a synchronous local commit or outbox writer.
// The writer must use this database and must not send to the network inside the transaction.
export function openProposals(db, workspace, authorize, readCurrent, write, readSource) {
  db.exec(`CREATE TABLE IF NOT EXISTS connection_proposals (
 workspace TEXT NOT NULL, id TEXT NOT NULL, request TEXT NOT NULL,
 state TEXT NOT NULL, receipt TEXT, PRIMARY KEY(workspace,id));
 CREATE TABLE IF NOT EXISTS connection_limits (
 workspace TEXT NOT NULL, grantId TEXT NOT NULL, scope TEXT NOT NULL, used INTEGER NOT NULL,
 PRIMARY KEY(workspace,grantId))`);
  const get = (id) =>
    db.prepare('SELECT * FROM connection_proposals WHERE workspace=? AND id=?').get(workspace, id);
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  function check(proposal, action) {
    const rights = authorize(structuredClone(proposal), action);
    if (
      !rights ||
      rights.workspace !== workspace ||
      proposal.workspace !== workspace ||
      rights.connection !== proposal.connection ||
      rights.project !== proposal.project ||
      rights.direction !== proposal.direction ||
      !Number.isSafeInteger(rights.expires) ||
      rights.expires <= Date.now() ||
      rights.paused !== false ||
      rights[action] !== true
    )
      throw Error('Check the connection and permissions.');
    return rights;
  }
  // Bind the scope when a person saves consent, before any worker can spend it.
  function permission(scope, grant) {
    const filter = request
      .pick({ workspace: true, connection: true, project: true, direction: true })
      .parse(scope);
    const saved = z
      .strictObject({
        id: key,
        action: z.literal('label.update'),
        limit: z.number().int().positive(),
        expires: z.number().int().positive(),
      })
      .parse(grant);
    return {
      filter,
      saved,
      hash: fingerprint([
        'human-consent-v1',
        filter.connection,
        filter.project,
        filter.direction,
        saved.action,
        saved.limit,
        saved.expires,
      ]),
    };
  }
  function setConsent(scope, grant, revoke = false) {
    const { filter, saved, hash } = permission(scope, grant);
    return transaction(() => {
      check(filter, 'read');
      const access = check(filter, 'write');
      if (access.human !== true) throw Error('A person must review saved permissions.');
      if (revoke) {
        const result = db
          .prepare(
            'UPDATE connection_limits SET used=-1 WHERE workspace=? AND grantId=? AND scope=?'
          )
          .run(workspace, saved.id, hash);
        if (!result.changes) throw Error('Check the saved permission.');
        return;
      }
      if (saved.expires <= Date.now() || saved.expires > access.expires)
        throw Error('Choose a time within the connection lifetime.');
      db.prepare('INSERT OR IGNORE INTO connection_limits VALUES(?,?,?,0)').run(
        workspace,
        saved.id,
        hash
      );
      const row = db
        .prepare('SELECT scope,used FROM connection_limits WHERE workspace=? AND grantId=?')
        .get(workspace, saved.id);
      if (row.scope !== hash || row.used < 0) throw Error('Review and save a new permission.');
      return saved.limit - row.used;
    });
  }
  function preview(input) {
    const proposal = previewChange(input);
    check(proposal, 'read');
    db.prepare("INSERT OR IGNORE INTO connection_proposals VALUES(?,?,?,'pending',NULL)").run(
      workspace,
      proposal.key,
      JSON.stringify(request.parse(input))
    );
    return { ...proposal, state: get(proposal.key).state };
  }
  // Recover each version independently. Never collapse competing edits by record ID.
  function pending(scope, after = '', limit = 50) {
    const filter = request
      .pick({ workspace: true, connection: true, project: true, direction: true })
      .parse(scope);
    check(filter, 'read');
    z.number().int().min(1).max(200).parse(limit);
    z.string()
      .regex(/^(?:[a-f0-9]{64})?$/)
      .parse(after);
    // Use the retained proposal as the cursor, even after a decision.
    // A new fingerprint can sort before any previously displayed fingerprint.
    const scopeSQL = `workspace=? AND json_extract(request,'$.connection')=?
      AND json_extract(request,'$.project')=? AND json_extract(request,'$.direction')=?`;
    const bindings = [workspace, filter.connection, filter.project, filter.direction];
    const anchor = after
      ? db
          .prepare(`SELECT rowid AS position FROM connection_proposals WHERE ${scopeSQL} AND id=?`)
          .get(...bindings, after)
      : { position: 0 };
    if (!anchor) throw Error('Refresh the list of proposals for this connection.');
    const rows = db
      .prepare(
        `SELECT id, request FROM connection_proposals
        WHERE ${scopeSQL} AND state='pending' AND rowid>? ORDER BY rowid LIMIT ?`
      )
      .all(...bindings, anchor.position, limit);
    return rows.map(({ id, request }) => {
      const item = previewChange(JSON.parse(request));
      if (item.key !== id) throw Error('Review the proposal again.');
      check(item, 'read');
      return { ...item, state: 'pending' };
    });
  }
  function decide(id, decision) {
    return transaction(() => {
      const saved = get(id);
      if (!saved) throw Error('Proposal unavailable.');
      const input = JSON.parse(saved.request);
      const proposal = previewChange(input);
      if (proposal.key !== id) throw Error('Review the proposal again.');
      check(proposal, 'read');
      if (saved.state !== 'pending') return JSON.parse(saved.receipt);
      const finish = (state, receipt) => {
        db.prepare(
          'UPDATE connection_proposals SET state=?,receipt=? WHERE workspace=? AND id=?'
        ).run(state, JSON.stringify(receipt), workspace, id);
        return receipt;
      };
      if (decision === 'cancel') {
        if (check(proposal, 'write').human !== true)
          throw Error('A person must cancel this change.');
        return finish('cancelled', { id, state: 'cancelled' });
      }
      if (proposal.status === 'skip') return finish('skipped', { id, state: 'skipped' });
      const source = readSource(structuredClone(proposal));
      if (fingerprint(row.nullable().parse(source)) !== fingerprint(input.incoming))
        throw Error('Source changed. Compare both versions again.');
      const current = readCurrent(structuredClone(proposal));
      if (fingerprint(row.nullable().parse(current)) !== fingerprint(input.current))
        throw Error('Destination changed. Compare both versions again.');
      const access = check(proposal, 'write');
      if (decision === 'standing') {
        const grant = access.grant;
        if (
          !grant ||
          !Number.isSafeInteger(grant.limit) ||
          grant.limit < 1 ||
          grant.action !== 'label.update' ||
          proposal.status !== 'edit' ||
          proposal.changes.some((c) => c.field !== 'label') ||
          !Number.isSafeInteger(grant.expires) ||
          grant.expires <= Date.now()
        )
          throw Error('A person must review this change.');
        const { hash: scope, saved } = permission(
          {
            workspace,
            connection: proposal.connection,
            project: proposal.project,
            direction: proposal.direction,
          },
          grant
        );
        const grantId = saved.id;
        const result = db
          .prepare(
            'UPDATE connection_limits SET used=used+1 WHERE workspace=? AND grantId=? AND scope=? AND used>=0 AND used<?'
          )
          .run(workspace, grantId, scope, grant.limit);
        if (!result.changes) throw Error('Review the saved permission and limit.');
      } else if (decision !== 'accept' || access.human !== true)
        throw Error('A person must review this change.');
      // Approval metadata is evidence only. A connector cannot approve a VERITAS task.
      if (proposal.changes.some((c) => c.field === 'approval'))
        throw Error('Use the human review process for approval.');
      const result = write(db, proposal);
      if (typeof result !== 'string' || !result)
        throw Error('Commit the change and receipt together.');
      return finish('applied', { id, state: 'applied', result });
    });
  }
  return { preview, pending, decide, setConsent };
}

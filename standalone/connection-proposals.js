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
export function openProposals(db, workspace, authorize, readCurrent, write) {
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
      if (decision === 'cancel') return finish('cancelled', { id, state: 'cancelled' });
      if (proposal.status === 'skip') return finish('skipped', { id, state: 'skipped' });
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
        const scope = fingerprint([
          proposal.connection,
          proposal.project,
          proposal.direction,
          grant.action,
          grant.limit,
          grant.expires,
        ]);
        const grantId = key.parse(grant.id);
        db.prepare('INSERT OR IGNORE INTO connection_limits VALUES(?,?,?,0)').run(
          workspace,
          grantId,
          scope
        );
        const result = db
          .prepare(
            'UPDATE connection_limits SET used=used+1 WHERE workspace=? AND grantId=? AND scope=? AND used<?'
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
  return { preview, decide };
}

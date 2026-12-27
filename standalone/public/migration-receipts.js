// The journal is separate from shared data, support exports and the original backup.
// Store source IDs and dispositions, never file contents, task text or credentials.
async function journal(mode, operation) {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('veritas-upgrade-receipts', 1);
    request.onupgradeneeded = () =>
      request.result.createObjectStore('operations', {
        keyPath: ['destination', 'owner', 'mutation'],
      });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('operations', mode);
      const request = operation(tx.objectStore('operations'));
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error || Error('Could not save the private migration record.'));
    });
  } finally {
    db.close();
  }
}
export const saveRecord = (record) => journal('readwrite', (store) => store.put(record));
export const readRecords = (destination, owner) =>
  journal('readonly', (store) =>
    store.getAll(IDBKeyRange.bound([destination, owner, ''], [destination, owner, '~']))
  );
export async function digest(value) {
  const bytes = new TextEncoder().encode(value);
  const result = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(result)].map((n) => n.toString(16).padStart(2, '0')).join('');
}
// Reload and schema validation can change object insertion order. Preserve all
// values and array positions, including the original export and attachment digests.
function orderedFields(_, value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, value[key]])
  );
}
export async function prepareRecord(plan, request, raw, owner, report) {
  const inventory = await digest(raw);
  const selection = await digest(
    JSON.stringify(
      [
        inventory,
        plan.workspace,
        plan.destination,
        owner,
        request.revision,
        request.version,
        request.name,
        request.data,
      ],
      orderedFields
    )
  );
  return {
    owner,
    source: plan.workspace,
    destination: plan.destination,
    mutation: request.mutation,
    inventory,
    selection,
    baseRevision: request.revision,
    accountVersion: request.version,
    created: Date.now(),
    phase: 'unconfirmed',
    backup: 'Owner confirmed backup check. Restore unverified.',
    preserved: ['Accounts', 'Access', 'Preferences', '6.4 originals'],
    pending: ['Compare imported rows and files', 'Verify a separate restore'],
    rows: report.rows.map((r) => ({
      source: r.source,
      target: r.target,
      disposition: r.target ? 'pending' : r.disposition,
      backupFields: r.backupFields,
      files: r.attachments?.map((a) => ({ sha256: a.sha256, disposition: a.disposition })),
    })),
  };
}
export function observed(record, state, receipt) {
  if (
    record.destination !== state.workspace ||
    record.owner !== state.accounts[state.slot]?.id ||
    state.accounts[state.slot]?.role !== 'owner'
  )
    return 'review';
  if (receipt?.revision === record.baseRevision + 1 && receipt.revision <= state.revision) {
    const tasks = new Map(state.shared.tasks.map((t) => [t.legacyId, 'VK-' + t.id]));
    if (record.rows.every((r) => !r.target || tasks.get(r.source) === r.target)) return 'committed';
  }
  if (
    !receipt &&
    record.phase === 'unconfirmed' &&
    record.baseRevision === state.revision &&
    record.accountVersion === state.version &&
    !record.rows.some(
      (r) =>
        r.target &&
        state.shared.tasks.some((t) => t.legacyId === r.source || 'VK-' + t.id === r.target)
    )
  )
    return 'retry';
  return 'review';
}
export function committed(record, revision) {
  return {
    ...record,
    phase: 'committed',
    committedRevision: revision,
    rows: record.rows.map((r) => (r.target ? { ...r, disposition: 'imported' } : r)),
  };
}

// A new preview must not silently replace an unresolved import of the same rows.
export function retryRecord(entries, candidate) {
  const ids = new Set(candidate.rows.filter((r) => r.target).map((r) => r.source));
  const pending = entries.filter(
    (entry) =>
      entry.phase === 'unconfirmed' &&
      entry.owner === candidate.owner &&
      entry.destination === candidate.destination &&
      entry.source === candidate.source &&
      entry.rows.some((r) => ids.has(r.source))
  );
  if (!pending.length) return;
  if (
    pending.length !== 1 ||
    pending[0].inventory !== candidate.inventory ||
    pending[0].selection !== candidate.selection
  )
    throw Error(
      'An earlier import covers these tasks. Check its receipt and compare the original files and destination before starting again.'
    );
  return pending[0];
}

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
  const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : value;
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
  if (!/^[0-9a-f]{64}$/.test(plan.backupId || '')) throw Error('Check the original backup before continuing.');
  const inventory = await digest(raw);
  const selection = await digest(
    JSON.stringify(
      [
        inventory,
        plan.backupId,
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
    backupId: plan.backupId,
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
    record.accountVersion === state.version
  ) {
    const sources = new Set();
    const targets = new Set();
    for (const task of state.shared.tasks) {
      sources.add(task.legacyId);
      targets.add('VK-' + task.id);
    }
    for (const row of record.rows) {
      if (row.target && (sources.has(row.source) || targets.has(row.target))) return 'review';
    }
    return 'retry';
  }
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
    pending[0].backupId !== candidate.backupId ||
    pending[0].inventory !== candidate.inventory ||
    pending[0].selection !== candidate.selection
  )
    throw Error(
      'An earlier import covers these tasks. Check its receipt and compare the original files and destination before starting again.'
    );
  return pending[0];
}

export const tables = [
  "workspaces",
  "users",
  "workspace_memberships",
  "workspace_invitations",
  "app_config_documents",
  "tasks",
  "task_attachments",
  "task_deliverables",
  "managed_list_items",
  "task_templates",
  "prompt_templates",
  "prompt_versions",
  "prompt_usage",
  "activity_events",
  "status_history",
  "telemetry_events",
  "decision_records",
  "governance_decision_traces",
  "feedback_records",
  "scoring_profiles",
  "scoring_evaluations",
  "drift_alerts",
  "drift_baselines",
  "audit_entries",
  "agent_policies",
  "tool_policies",
  "workflow_definitions",
  "workflow_acls",
  "workflow_audit_events",
  "workflow_runs",
  "chat_sessions",
  "chat_messages",
  "squad_messages",
  "notifications",
  "thread_subscriptions",
  "scheduled_deliverables",
  "scheduled_deliverable_runs",
  "work_products",
  "work_product_versions",
  "work_product_artifacts",
];

// Fingerprint the checked export, independent of report formatting and table order.
export async function backupIdentity(report, workspace, taskHash, taskCount) {
  const inventory = report?.inventory;
  if (!inventory || Object.keys(inventory).length !== tables.length)
    throw Error('Choose the complete rehearsal.json report from the 6.4 backup check.');
  const entries = tables.map((name) => {
    const row = inventory[name];
    if (!Number.isSafeInteger(row?.rows) || row.rows < 0 ||
        typeof row.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(row.sha256))
      throw Error('Run the 6.4 backup check again. The table inventory is incomplete.');
    return [name, row.rows, row.sha256];
  });
  if (report.workspace !== workspace || inventory.tasks.sha256 !== taskHash ||
      inventory.tasks.rows !== taskCount)
    throw Error('Choose tasks.json and rehearsal.json from the same 6.4 export.');
  return digest(JSON.stringify(entries));
}

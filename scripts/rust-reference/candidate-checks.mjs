// Anchor each frozen scenario to candidate checks. Related checks are scope
// evidence, not substitutes for an ordered trace from a registered projector.
const reference = 'scripts/rust-reference/';
const browser = 'standalone/test/';
const api = 'crates/veritas-api/src/task/providers/';
const mac = 'mac/script/';

const providerProjection = (name, checks) => ({
  producer: reference + 'candidate-provider-' + name + '.mjs',
  checks: name === 'pi' ? [
    [reference + 'candidate-pi-contract.mjs', 'Check native pin selection and the durable event journal.'],
    [api + 'pi_adapter/inert-peer.rs', 'Build the fictional RPC peer locally.'],
    ...checks,
  ] : checks,
});
const invitation = reference + 'candidate-invitation.mjs';

const board = reference + 'candidate-board.mjs';
const macProjector = reference + 'candidate-mac.mjs';
const macProjection = (checks) => ({
  producer: macProjector, checks: [[macProjector, 'Observe the matching frozen lines from an isolated Rust-enabled debug app.'], ...checks],
});
const boardProjection = (checks) => ({
  producer: board, checks: [[board, 'Observe the frozen sequence on a disposable native host.'], ...checks],
});

const productProjection = (checks) => ({
  producer: reference + 'candidate-products.mjs',
  checks: [[reference + 'products.mjs', 'Observe the shared product fixtures with the modules loaded from the native service.'], ...checks],
});

const browserProjection = (checks) => ({
  producer: reference + 'candidate-browser.mjs',
  checks: [[reference + 'client-library.mjs', 'Check the visible editor and saved references through offline recovery.'], ...checks],
});

const serverProjection = (checks) => ({
  producer: reference + 'candidate-server.mjs',
  checks: [
    [reference + 'candidate-board.mjs', 'Export after the same role changes, restart and feed history as the original board.'],
    [reference + 'candidate-invitation.mjs', 'Use the same disposable owner and request boundary.'],
    [reference + 'candidate-server-automation.mjs', 'Bind the native automation and caller boundary fixtures.'],
    [reference + 'network.mjs', 'Bind the local proxy and test certificate helpers.'],
    ...checks,
  ],
});

const domainProjection = (test, checks) => ({
  producer: reference + 'candidate-domain.mjs',
  checks: [[test, 'Compare every observed domain event with the frozen sequence.'], ...checks],
});
const codingProjection = checks => ({
  producer: reference + 'candidate-provider-coding.mjs',
  checks: [
    [reference + 'worker-providers.mjs', 'Bind the inert coding fixture.'],
    ['mac/runner/fixture.mjs', 'Bind the local action fixture verification.'],
    ['mac/runner/run.mjs', 'Run the optional action in isolation.'],
    ['mac/runner/providers.mjs', 'Use the selected local coding adapter.'],
    ...checks,
  ],
});

export const candidateChecks = {
  'issue:1902/http/workspace-invitation': {
    producer: invitation,
    checks: [[invitation, 'Observe all seven invitation events on a disposable native host.']],
  },
  'issue:1908/http/independent-clients-revision-conflict': boardProjection([
    [reference + 'task-edit.mjs', 'Race Chrome edits and verify the winner, conflict and recovered draft.'],
    [reference + 'standalone-guide.test.mjs', 'Reject a stale decision and keep the changed current revision.'],
  ]),
  'issue:1891/storage/durable-board-receipt-and-history': boardProjection([
    [reference + 'task-edit.mjs', 'Kill after commit, resend the identical body and count history.'],
    [reference + 'board.mjs', 'Reconcile native board mutation receipts and history across actors.'],
  ]),
  'issue:1907/websocket/presence-revision-and-role-change': boardProjection([
    [reference + 'presence.mjs', 'Check edit presence, demotion, stalled tabs and reconnect.'],
    [reference + 'live-wire.mjs', 'Observe authorized and denied upgrades and committed revision frames.'],
  ]),
  'issue:1901/http/role-write-denial-and-workspace-boundary': boardProjection([
    [reference + 'identity.mjs', 'Exercise all directed role changes across two disposable workspaces.'],
    [reference + 'authorized-roles.py', 'Verify scoped denials on real fictional records.'],
  ]),
  'issue:1939/http/change-feed-bounds-and-cursor-retry': boardProjection([
    [reference + 'authorized-feed.py', 'Check signed-in reader pages, limits, cursor and conditional reads.'],
    [reference + 'live-recovery.mjs', 'Observe ordered replay and the expired cursor after restore.'],
  ]),
  'issue:1867/storage/backup-restore-without-old-access': serverProjection([
    [reference + 'recovery.mjs', 'Restore a private copy and verify prior credentials, workspace and records.'],
    [reference + 'identity.mjs', 'Reapply durable identity and revocation state.'],
  ]),
  'issue:2439/http/dispatcher-interruption-and-queue-retry': serverProjection([
    [reference + 'owner-queue.mjs', 'Preserve local queue identity across restart, quota and approval.'],
    [reference + 'authorized-agents.mjs', 'Check running, lost and stopped synthetic turns and ticket scope.'],
  ]),
  'issue:2571/http/saved-workflow-edition-and-durable-approval': serverProjection([
    [reference + 'workflows.mjs', 'Verify committed schedules, edition changes, restarts and stale approval denial.'],
  ]),
  'issue:1864/http/private-https-proxy-and-workspace-scope': serverProjection([
    [reference + 'authorized-team.mjs', 'Exercise isolated private HTTPS, secure cookies and workspace denial.'],
    [reference + 'identity.mjs', 'Exercise private-proxy authorization and local-only commands.'],
  ]),
  'issue:1866/websocket/private-wss-role-and-session-revocation': serverProjection([
    [reference + 'identity.mjs', 'Verify private team identity, socket closure, demotion and removal.'],
    [reference + 'live-wire.mjs', 'Check precise upgrade and close behavior.'],
  ]),
  'issue:2469/http/registered-webhook-validates-maps-and-deduplicates': serverProjection([
    [reference + 'connections.mjs', 'Review caller webhook proposals and prove replay cannot create a second task.'],
    [reference + 'authorized-grants.py', 'Check authorized machine scope, rejection and lack of side effects.'],
  ]),
  'issue:2470/http/paired-loopback-notification-delivery-and-retry': serverProjection([
    [reference + 'connections.mjs', 'Exercise subscriber confirmations, signed notifications, attempts and retry.'],
  ]),
  'issue:2444/cli/vk-workspace-restart-and-replay': serverProjection([
    [reference + 'cli.mjs', 'Compare CLI workspace reads, writes, session and protocol behavior.'],
    [reference + 'cli-workspace.mjs', 'Rehearse the documented workspace commands with isolated session files.'],
  ]),
  'issue:2476/automation/workflow-preview-pause-and-resume': serverProjection([
    [reference + 'personal-rules.mjs', 'Exercise native offline workflow simulation and approval.'],
    [reference + 'workflows.mjs', 'Compare saved-run pause, resume and access behavior in Chrome.'],
  ]),
  'issue:2479/connection/local-caller-approval-and-restart': serverProjection([
    ['docs/v7/examples/task-caller.py', 'Bind the independent Caller client used after restart.'],
    [reference + 'caller-examples.mjs', 'Run the local approval client with a saved retry file and reconnect.'],
    [reference + 'connections.mjs', 'Verify proposal, approval, replay, revision, quota and revocation.'],
  ]),
  'issue:2467/connection/durable-request-reconciliation': domainProjection('crates/veritas-storage/src/task/connections/reservation_test.rs', [
    [reference + 'candidate-server-automation.mjs', 'Check rejection of a paid reservation and acceptance of the zero-cost control.'],
    [reference + 'worker-capacity.test.mjs', 'Prove started effects reconcile once and unstarted leases can retry.'],
    [reference + 'connections.mjs', 'Check native Caller request persistence and grant lifecycle.'],
  ]),
  'issue:2482/worker/worker-builtin': domainProjection('crates/veritas-worker/src/candidate_checklist.rs', [
    [reference + 'jobs.mjs', 'Run the native fixed checklist operation under owner-approved consent.'],
    [reference + 'connections.mjs', 'Check the built-in worker receipt and replay.'],
  ]),
  'issue:2482/worker/worker-independent-stdio': domainProjection('crates/veritas-worker/src/candidate_checklist.rs', [
    [reference + 'worker-capacity.test.mjs', 'Run an independent fixed worker process and verify its durable outcome.'],
    [reference + 'jobs.mjs', 'Exercise supported native worker protocol.'],
  ]),
  'issue:2482/worker/worker-cancel': domainProjection('crates/veritas-worker/src/candidate_checklist.rs', [
    [reference + 'candidate-worker.mjs', 'Fence the cancelled lease and compare the uncertain receipt on replay.'],
    [reference + 'jobs.mjs', 'Cancel an isolated worker and reject late completion.'],
    [reference + 'worker-capacity.test.mjs', 'Verify uncertain attempt fencing and zero duplicate effects.'],
  ]),
  'issue:2482/worker/worker-oversize': domainProjection('crates/veritas-worker/src/candidate_checklist.rs', [
    [reference + 'candidate-worker.mjs', 'Check running and uncertain progress, exact attempt and receipt, one dispatch and no output for 16,002 bytes over enrolled native HTTP.'],
    ['crates/veritas-worker/tests/queue.rs', 'Enforce protocol and transport output limits with local fixture evidence.'],
  ]),
  'issue:2439/provider/mac-action-isolated-assignment': codingProjection([
    [reference + 'candidate-provider-coding.mjs', 'Compare isolated staged patches, approval and the unchanged source.'],
    ['mac/runner/rust-handoff.test.mjs', 'Verify patch and reviewed result boundaries with an inert SDK.'],
    ['mac/runner/rust-operator-action.test.mjs', 'Exercise an approved local child, interruption and reconciliation.'],
    [mac + 'verify-chat-coding.mjs', 'Use an isolated debug app for exact task/attempt handoff.'],
  ]),
  'issue:1913/provider/pi-offline-discovery-and-retry': providerProjection('pi', [
    [reference + 'candidate-provider-pi.mjs', 'Observe concurrent discovery and pinned executable changes.'],
    [api + 'pi_adapter/verify-pi-executable.mjs', 'Run the checked inert executable through Pi discovery and launch.'],
    [reference + 'authorized-monitor.mjs', 'Check local Pi readiness and explicit denial branches.'],
  ]),
  'issue:1919/provider/rex-sanitized-status': domainProjection('crates/veritas-worker/tests/providers.rs', [
    [reference + 'candidate-provider-rex.mjs', 'Observe native status labels and refusal of an unknown state.'],
    [api + 'rex_adapter/verify-rex-executable.mjs', 'Read sanitized status through a local viewer fixture.'],
    [reference + 'authorized-monitor.mjs', 'Verify viewer status and authorization.'],
  ]),
  'issue:1916/provider/pi-stream-cancel-and-reattach': providerProjection('pi', [
    [reference + 'candidate-provider-pi.mjs', 'Observe the native Pi journal, cancellation and retry.'],
    [api + 'pi_adapter/verify-pi-executable.mjs', 'Use the in-process fictional responder and check cancellation/attachment boundaries.'],
  ]),
  'issue:1920/provider/rex-terminal-disconnect-and-reattach': providerProjection('rex', [
    [reference + 'candidate-provider-rex.mjs', 'Check terminal state and clear frames at disconnection.'],
    [api + 'rex_adapter/verify-rex-executable.mjs', 'Reattach the viewer after disconnect and check current authority.'],
    [reference + 'authorized-monitor.mjs', 'Check read-only viewer launch and status without an external program session.'],
  ]),
  'issue:2168/migration/legacy-preview-reconciliation': productProjection([
    [browser + 'installed-64.js', 'Use the installed legacy exporter modules with fictional native import data.'],
    [reference + 'installed-64-native.mjs', 'Compare isolated legacy import and native recovery.'],
  ]),
  'issue:2451/guide/recovery-guide-source-lifecycle': productProjection([
    [reference + 'project-examples.test.mjs', 'Edit the published local guide with its pinned original source and an explicit update.'],
    [browser + 'guide-draft.test.js', 'Preserve authored text across changed, retired and reappearing sources.'],
  ]),
  'issue:2455/recording/local-clip-cancel-and-recover': productProjection([
    [browser + 'recording-recovery.test.js', 'Preserve the existing board through interrupted clip and backup transfers.'],
    [browser + 'demo-attachments.test.js', 'Exercise canceled recording changes and archived tasks.'],
  ]),
  'issue:1885/browser/browser-account-free-title-only': browserProjection([
    [reference + 'board-browser.mjs', 'Cover native browser keyboard title and draft behavior.'],
    [reference + 'personal-core.mjs', 'Open account-free Personal Board, including native embedded assets.'],
  ]),
  'issue:1900/browser/browser-offline-reopen-and-profile-isolation': browserProjection([
    [reference + 'personal-recovery-faults.mjs', 'Restart the host and verify the Chromium draft and persistent shell boundaries.'],
    [browser + 'drafts.test.js', 'Check cursor, focus and scoped editor recovery.'],
  ]),
  'issue:1889/browser/browser-indexeddb-quota-failure-and-visible-retry': browserProjection([
    [reference + 'personal-recovery-faults.mjs', 'Exercise authorized Chromium quota and recovery transitions.'],
    [browser + 'prefs-audit.test.js', 'Exercise local storage failure and recover without silently committing.'],
  ]),
  'issue:2566/browser/browser-offline-backup-denial-and-recovery': browserProjection([
    [reference + 'personal-recovery-faults.mjs', 'Prove Chromium recovery after native shell and storage interruption.'],
    [browser + 'personal-backup.test.js', 'Verify backup integrity, rejection of a populated board and isolated recovery.'],
  ]),
  'issue:2570/browser/browser-offline-library-and-reference-recovery': browserProjection([
    [reference + 'library-editors.test.mjs', 'Open native Library editors and verify permissions, focus and draft behavior.'],
    [reference + 'library-restore.test.mjs', 'Validate native restoration and preserved Library references.'],
  ]),
  'issue:2571/browser/browser-offline-workflow-editions': browserProjection([
    [reference + 'personal-rules.mjs', 'Simulate a saved workflow offline against native browser rules.'],
    [browser + 'library-workflows.test.js', 'Review editions and reopen the pinned procedure.'],
  ]),
  'issue:1885/webkit/webkit-account-free-title-only': browserProjection([
    [reference + 'personal-core.mjs', 'Open the native Personal Board via the WebKit profile, where selected.'],
    [reference + 'client-cases-run.mjs', 'Select the existing WebKit profile instead of silently using Chromium.'],
  ]),
  'issue:1900/webkit/webkit-offline-reopen-and-profile-isolation': browserProjection([
    [reference + 'personal-recovery-faults.mjs', 'Run its explicit WebKit offline and recovery path.'],
  ]),
  'issue:1889/webkit/webkit-indexeddb-quota-failure-and-visible-retry': browserProjection([
    [reference + 'personal-recovery-faults.mjs', 'Recover from injected quota and shell failures under its explicit WebKit profile.'],
  ]),
  'issue:2566/webkit/webkit-offline-backup-denial-and-recovery': browserProjection([
    [reference + 'personal-recovery-faults.mjs', 'Capture separate WebKit storage and worker recovery.'],
    [browser + 'personal-backup.test.js', 'Exercise personal backup validation and occupied-profile denial.'],
  ]),
  'issue:2570/webkit/webkit-offline-library-and-reference-recovery': browserProjection([
    [mac + 'test-library-bundle.mjs', 'Exercise the bundled Library editors and offline Personal asset boundaries.'],
    [reference + 'library-restore.test.mjs', 'Verify native Library restore and reference provenance.'],
  ]),
  'issue:2571/webkit/webkit-offline-workflow-editions': browserProjection([
    [reference + 'personal-rules.mjs', 'Verify offline WebKit workflow simulation using native domain rules.'],
    [mac + 'test-library-bundle.mjs', 'Exercise workflow edition selectors in the offline bundle.'],
  ]),
  'issue:1948/mac/mac-offline-debug-save-link-backup-and-erase': macProjection([
    [mac + 'verify-personal.mjs', 'Exercise native offline Personal Board.'],
    [mac + 'verify-continuity.mjs', 'Verify checkpoint, isolation and reopen in a local Mac fixture.'],
  ]),
  'issue:1900/mac/mac-debug-window-separation': macProjection([
    [mac + 'server-smoke.mjs', 'Verify a local Mac connection and restart without changing the personal draft.'],
    [mac + 'verify-chat-coding.mjs', 'Exercise an inert task-linked action inside a local debug app.'],
  ]),
};

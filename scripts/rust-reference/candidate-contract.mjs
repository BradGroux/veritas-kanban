// Derive an independent expected response from the retained reference.
// Never transform candidate evidence or remove fields during comparison.
import { nativePiContract } from './candidate-pi-contract.mjs';
import assert from 'node:assert/strict';

export function nativeContract(reference) {
  const pi = nativePiContract(reference);
  if (pi) return pi;
  const expected = structuredClone(reference);
  const events = expected.events;
  let reason;
  switch ([reference.source, reference.surface, reference.scenario].join('/')) {
    case 'issue:2439/provider/mac-action-isolated-assignment': {
      const results = events.filter(event => Number.isInteger(event.status));
      assert.deepEqual(results.map(event => event.status), [1, 0]);
      events.push(
        { operation: 'native preflight stale revision', status: 1,
          error: 'vk: The selected checkout or revision changed. Review the destination again.' },
        { operation: 'native preflight oversized input', status: 1,
          error: 'vk: Check the assignment, reviewed files and verification command.' },
        ...results.map(event => ({
          operation: 'native review and deny unapproved apply', status: event.status === 1 ? 'failed' : 'verified',
          command: event.command, exit: event.status, sameRevision: true, patch: event.patch, persisted: true,
          unapproved: { status: 1, error: 'vk: Approve the exact verified result before applying changes.' },
          originalUnchanged: true,
        })),
      );
      reason = 'The optional Mac JavaScript action produces the original 15 events. Four independent Rust checks cover preflight, durable patch review and refusal to apply without approval.';
      break;
    }
    case 'issue:1920/provider/rex-terminal-disconnect-and-reattach': {
      const permission = 'Permission needed in VERITAS';
      for (const index of [1, 5]) {
        assert.deepEqual(events[index].output, ['Monitor unavailable']);
        assert.equal(events[index].status, 0);
        events[index].status = 1;
        events[index].output = [];
      }
      for (const index of [3, 4]) {
        assert.equal(events[index].output[1], permission);
        events[index].output[1] = 'Working';
      }
      assert.equal(events[6].opens[0].command, '--monitor');
      events[6].opens[0].command = 'rex-viewer';
      events.push(
        { operation: 'open unapproved queued task', status: 'permission', viewer: permission, approved: false },
        { operation: 'approve while held', status: 'Blocked', approved: true, paused: true },
        { operation: 'reconnect selected pane', status: 'blocked', viewer: 'Blocked', terminalOpens: 1 },
        { operation: 'revoke access without dispatch', status: 0, viewer: 'Monitor unavailable', dispatches: 0 },
      );
      reason = 'The native viewer refuses an unopened connection with exit 1. A real running attempt stays working on reconnect. A separate held attempt exercises approval and reattachment in one pane.';
      break;
    }
    case 'issue:1867/storage/backup-restore-without-old-access':
      assert.equal(events[0].format, 'veritas-web-7');
      assert.equal(events[7].revision, events[1].revision);
      assert.equal(events[7].step, 'read-restored-board');
      events[0].format = 'veritas-native-7.1';
      Object.assign(events[1].inventory, {
        privateReviews: 0, workerJobs: 0, connectionRequests: 0, workflowRuns: 0,
      });
      events[7].revision++;
      reason = 'Native archive inventory and the approved restore revision advance';
      break;
    case 'issue:2439/http/dispatcher-interruption-and-queue-retry':
      for (const index of [0, 1, 2, 6, 7, 8]) {
        const receipt = events[index].dispatcher;
        assert.equal(receipt.agent, 'My harness');
        assert.ok(!Object.hasOwn(receipt, 'synthetic'));
        receipt.synthetic = false;
      }
      reason = 'Native receipts identify the local loopback transport explicitly';
      break;
    case 'issue:2444/cli/vk-workspace-restart-and-replay':
      assert.equal(events[5].status, 'SIGTERM');
      assert.equal(events[12].operation, 'read when signed out');
      assert.equal(events[12].stderr, "ENOENT: no such file or directory, open 'session'\n");
      events[5].status = 0;
      events[12].stderr = 'Use a private session file owned by this user.\n';
      reason = 'Approved clean shutdown and private session file instruction';
      break;
    case 'issue:2479/connection/local-caller-approval-and-restart':
      assert.equal(events[10].status, 'SIGTERM');
      events[10].status = 0;
      reason = 'Approved clean shutdown before approval';
      break;
  }
  return { expected, reason };
}

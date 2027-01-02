// Explicit native expectations. The projector observes these outcomes through
// the actual HTTP route and inert peer. This module reads no candidate data.
import assert from 'node:assert/strict';

function discovery(reference) {
  assert.deepEqual(reference.events.map(({ operation }) => operation),
    ['available', 'retry with changed bundle', 'missing', 'bad-id', 'unsupported', 'hang']);
  const events = reference.events.map(({ coalesced, ...event }) => {
    if (event.operation === 'retry with changed bundle') {
      assert.equal(event.policy, 'changed');
      return { ...event, operation: 'retry with changed executable', synthetic: false };
    }
    assert.equal(coalesced, true, 'The frozen probe shares overlapping requests');
    if (event.operation === 'available') {
      assert.deepEqual(event.selection, ['fixture', 'offline-model']);
      return { ...event, selection: ['local', 'fixture-native-pi'], synthetic: false,
        qualification: 'rpc-only', sharedProbeCount: 1 };
    }
    return { ...event, synthetic: false, sharedProbeCount: 1 };
  });
  const unavailable = {
    enabled: false, executable: 'missing', version: null, protocol: 'unchecked', model: 'unchecked', policy: 'disabled',
  };
  events.push(
    { operation: 'missing binary', status: 'missing', ...unavailable, synthetic: false },
    { operation: 'deny revoked probe browser', status: 401 },
    { operation: 'read disabled profile and reopen board', status: 'disabled',
      report: unavailable,
      freshBoardSaved: true, previousBoardReopened: true, providersUnchanged: true, noScratchCreated: true },
  );
  return {
    expected: { ...reference, events },
    reason: 'Pi discovery pins native executable bytes and a fixed local model. Concurrent browsers share one isolated observation and each must still be signed in. The receipt also covers missing binaries and use of the board with Pi disabled.',
  };
}

const unavailable = { status: 404, error: 'Request unavailable. Check your session before sending again.' };

function streaming(phase, status = phase) {
  return { status, phase, events: ['accepted', 'agent_start', 'streaming'], usage: { input: 0, output: 0 } };
}

function turn(reference) {
  assert.deepEqual(reference.events.map(({ operation }) => operation), [
    'deny oversized prompt', 'lose provider transport', 'deny provider tool event', 'deny a different session',
    'attach to running attempt', 'cancel while streaming', 'observe synthetic late frame',
    'deny stale attempt on replacement', 'resume monitoring replacement', 'verify same in-flight completion',
    'publish only settled reply after retry', 'deny attachment after settlement',
  ]);
  assert.equal(reference.events[1].exit, 7);
  assert.equal(reference.events[6].status, 'received');
  assert.equal(reference.events[9].status, 'shared');
  assert.equal(reference.events[10].reply, 'Ready for review');
  const inProgress = { ...streaming('streaming', 'running'), sameAttempt: true };
  const cancelled = streaming('cancelled');
  const review = {
    status: 'completed', phase: 'review',
    events: [
      'accepted', 'agent_start', 'streaming', 'provider_error', 'auto_retry_start', 'auto_retry_end',
      'compaction_start', 'compaction_end', 'assistant', 'agent_end', 'settled',
    ],
    usage: { input: 16, output: 8 },
    reply: 'Inert Pi review reply.',
  };
  const events = [
    { operation: 'deny oversized prompt', status: 400, error: 'Invalid request.', lookup: unavailable, scratchCount: 0 },
    { operation: 'lose provider transport', ...streaming('interrupted') },
    { operation: 'deny provider tool event', ...streaming('denied', 'failed'),
      events: ['accepted', 'agent_start', 'streaming', 'unexpected_tool'] },
    { operation: 'deny a different session', ...unavailable },
    { operation: 'attach to running attempt', ...inProgress },
    { operation: 'deny concurrent run', status: 409, error: 'Another agent session already holds this task.' },
    { operation: 'deny changed thread and queue', status: 404,
      thread: unavailable, queue: unavailable, foreignCancel: unavailable },
    { operation: 'cancel while streaming', ...cancelled },
    { operation: 'observe synthetic late frame', status: 'emitted', retained: cancelled, scratchRemaining: 0 },
    { operation: 'deny stale attempt on replacement', ...unavailable },
    { operation: 'resume monitoring replacement', ...inProgress },
    { operation: 'verify same in-flight completion', status: 'completed', sameAttempt: true },
    { operation: 'publish only settled reply after retry', ...review },
    { operation: 'read receipt after settlement', ...review },
    { operation: 'time out and clean up active peer', ...streaming('timeout', 'failed'),
      notice: 'Agent request timed out.', scratchRemaining: 0 },
    { operation: 'recover interrupted attempt after restart', ...streaming('interrupted'), sameAttempt: true, reaped: true, scratchRemaining: 0 },
    { operation: 'reject capability drift before prompt', status: 'failed',
      notice: 'Agent unavailable. Check the connection and try again.', events: [] },
  ];
  return {
    expected: { ...reference, events },
    reason: 'Native Pi reports scoped durable HTTP status and typed journal events. The inert peer proves late emission and the journal proves cancellation survives that emission. A settled receipt remains readable. The receipt also tests timeout, restart without redispatch, scratch cleanup and pre-prompt pin drift.',
  };
}

export function nativePiContract(reference) {
  switch ([reference.source, reference.surface, reference.scenario].join('/')) {
    case 'issue:1913/provider/pi-offline-discovery-and-retry': return discovery(reference);
    case 'issue:1916/provider/pi-stream-cancel-and-reattach': return turn(reference);
    default: return undefined;
  }
}

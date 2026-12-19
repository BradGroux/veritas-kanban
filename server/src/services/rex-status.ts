import type { AttemptStatus } from '@veritas-kanban/shared';

const states = {
  running: ['working', 'Working'],
  blocked: ['blocked', 'Blocked in VERITAS'],
  permission: ['blocked', 'Permission needed in VERITAS'],
  complete: ['done', 'Finished'],
  failed: ['error', 'Failed'],
  pending: ['idle', 'Waiting'],
} as const;

export type ViewerState = AttemptStatus | 'blocked' | 'permission';

// OSC 7501 root record. Each viewer owns a separate terminal pane.
// Only fixed phrases cross this boundary. Never interpolate task or tool data.
export function rexStatus(state: ViewerState, supported: boolean) {
  const [phase, message] = Object.hasOwn(states, state) ? states[state] : states.pending;
  const kind = state === 'permission' ? ':kind=permission' : '';
  const report = supported
    ? '\x1b]7501;state=' +
      phase +
      kind +
      ':msg=' +
      Buffer.from(message).toString('base64') +
      '\x1b\\'
    : '';
  return report + 'VERITAS · ' + message + '\n';
}

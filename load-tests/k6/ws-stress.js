// Verify one task creation event on each of 25 concurrent connections.
import { createTaskProbe } from './ws-delivery.js';

const probe = createTaskProbe('');
const clients = 25;

export const options = {
  scenarios: {
    connections: { executor: 'per-vu-iterations', vus: clients, iterations: 1, maxDuration: '40s' },
  },
  thresholds: {
    ws_errors: ['rate<0.05'],
    ws_event_delivered: ['rate==1'],
    ws_sessions_completed: [`count==${clients}`],
    checks: ['rate==1'],
  },
};

export default function () {
  probe(28000);
}

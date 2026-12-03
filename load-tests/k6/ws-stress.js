// Verify one task creation event on each of 25 concurrent connections.
import http from 'k6/http';
import ws from 'k6/ws';
import { check } from 'k6';
import { Rate } from 'k6/metrics';
import { WS_URL, API_BASE, defaultHeaders, makeTask } from '../config.js';

const delivery = new Rate('ws_event_delivered');

export const options = {
  scenarios: {
    connections: { executor: 'per-vu-iterations', vus: 25, iterations: 1, maxDuration: '40s' },
  },
  thresholds: { ws_event_delivered: ['rate==1'], checks: ['rate==1'] },
};

export default function () {
  let taskId;
  let delivered = false;
  const response = ws.connect(WS_URL, { headers: defaultHeaders }, (socket) => {
    socket.on('open', () => socket.send(JSON.stringify({ type: 'subscribe:tasks' })));
    socket.on('message', (data) => {
      const message = JSON.parse(data);
      if (message.type === 'tasks:subscribed' && !taskId) {
        const created = http.post(API_BASE + '/tasks', JSON.stringify(makeTask('ws-delivery')), {
          headers: defaultHeaders,
        });
        if (created.status === 201) taskId = created.json('id') || created.json('data.id');
      }
      if (
        taskId &&
        message.type === 'task:changed' &&
        message.changeType === 'created' &&
        message.taskId === taskId
      ) {
        delivered = true;
      }
    });
    socket.setTimeout(() => socket.close(), 28000);
  });
  delivery.add(delivered);
  check(response, { 'WS connected (101)': (r) => r && r.status === 101 });
  if (taskId) {
    const removed = http.del(API_BASE + '/tasks/' + taskId, null, { headers: defaultHeaders });
    check(removed, { 'removed own fixture': (r) => [200, 204].includes(r.status) });
  }
}

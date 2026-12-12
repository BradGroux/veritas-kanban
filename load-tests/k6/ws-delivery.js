import http from 'k6/http';
import ws from 'k6/ws';
import { check } from 'k6';
import { Counter, Rate } from 'k6/metrics';
import { API_BASE, WS_URL, defaultHeaders, makeTask } from '../config.js';

// Record one delivery and one transport outcome per connection. Acknowledgments,
// unrelated broadcasts and repeated subscriptions cannot satisfy delivery.
export function createTaskProbe(prefix) {
  const errors = new Rate(prefix + 'ws_errors');
  const delivery = new Rate(prefix + 'ws_event_delivered');
  const messages = new Counter(prefix + 'ws_messages_received');
  const completed = new Counter(prefix + 'ws_sessions_completed');
  const request = { headers: defaultHeaders, timeout: '5s' };

  return function probe(holdMs, subscribeExtra) {
    let taskId;
    let attempted = false;
    let delivered = false;
    let socketError = false;
    let held = false;
    let response;
    try {
      response = ws.connect(WS_URL, { headers: defaultHeaders }, (socket) => {
        const deadline = Date.now() + holdMs;
        socket.on('open', () => {
          socket.send(JSON.stringify({ type: 'subscribe:tasks' }));
          if (subscribeExtra) subscribeExtra(socket);
        });
        socket.on('error', () => {
          socketError = true;
        });
        socket.on('message', (data) => {
          messages.add(1);
          let message;
          try {
            message = JSON.parse(data);
          } catch {
            return;
          }
          if (message?.type === 'tasks:subscribed' && !attempted) {
            attempted = true;
            const created = http.post(
              API_BASE + '/tasks',
              JSON.stringify(makeTask('ws-delivery')),
              request
            );
            if (created.status === 201) {
              const body = created.json();
              taskId = body?.id || body?.data?.id;
            }
          }
          if (
            taskId &&
            message?.type === 'task:changed' &&
            message.changeType === 'created' &&
            message.taskId === taskId &&
            Date.now() <= deadline
          ) {
            delivered = true;
          }
        });
        socket.setTimeout(() => {
          held = true;
          socket.close();
        }, holdMs);
      });
    } finally {
      const connected = check(
        response,
        { 'WS connected (101)': (r) => r?.status === 101 },
        { probe: 'tasks' }
      );
      errors.add(!connected || socketError || !held);
      delivery.add(delivered);
      if (taskId) {
        const removed = http.del(API_BASE + '/tasks/' + taskId, null, request);
        check(
          removed,
          { 'removed own fixture': (r) => [200, 204].includes(r.status) },
          { probe: 'tasks' }
        );
      }
      completed.add(1);
    }
  };
}

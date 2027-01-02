import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { piTurn } from '../../standalone/pi-turn.js';

const provider = `
  const input = require('node:readline').createInterface({ input: process.stdin });
  const mode = process.argv[1];
  const send = value => console.log(JSON.stringify(value));
  const model = { provider: 'fixture', id: 'review' };
  const checks = {
    get_state: { model, isStreaming: false, messageCount: 0, pendingMessageCount: 0 },
    get_session_stats: { totalMessages: 0, toolCalls: 0 },
    get_available_models: { models: [model] },
  };
  function delta(text) {
    send({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: text } });
  }
  function result(text, stopReason = 'stop') {
    send({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text }],
      usage: { input: 8, output: 3 }, stopReason } });
    send({ type: 'agent_end' });
  }
  function settle() {
    send({ type: 'agent_settled', aborted: false });
    process.disconnect();
  }
  input.on('line', line => {
    const { type, id } = JSON.parse(line);
    if (Object.hasOwn(checks, type)) {
      send({ type: 'response', command: type, id, success: true, data: checks[type] });
    } else if (type === 'prompt') {
      send({ type: 'agent_start' });
      send({ type: 'response', command: type, id, success: true, data: { disposition: 'started' } });
      delta('Fictional partial frame');
      delta('Fictional second partial frame');
      if (mode === 'disconnect') process.exit(7);
      if (mode === 'deny') {
        send({ type: 'message_update', assistantMessageEvent: { type: 'toolcall_start' } });
        process.disconnect();
      }
    } else if (type === 'abort') {
      result('Fictional late reply');
      settle();
    }
  });
  process.on('message', command => {
    if (command !== 'finish' || mode !== 'review') process.exit(2);
    result('Fictional failed reply', 'error');
    send({ type: 'auto_retry_start' });
    send({ type: 'agent_start' });
    delta('Fictional retry partial frame');
    result('Ready for review');
    send({ type: 'auto_retry_end', success: true });
    settle();
  });
`;

async function terminal(events, operation, action) {
  try {
    const result = await action();
    events.push({ operation, status: 'accepted' });
    return result;
  } catch (error) {
    events.push({ operation, status: error.name, message: error.message });
  }
}

// The Pi child echoes generated protocol UUIDs, which stay inside the handshake.
// The trace retains state transitions, token counts, published reply and child exit.
export async function capturePiTurn() {
  const events = [];
  const children = new Set();
  const identity = { workspace: 'reference', task: '1', session: 'review', attempt: 'first' };
  const message = 'Review the inventory note';
  function launch(mode, attempt = identity) {
    const proc = spawn(process.execPath, ['-e', provider, mode], { env: {}, stdio: ['pipe', 'pipe', 'pipe', 'ipc'] });
    children.add(proc);
    proc.once('close', () => children.delete(proc));
    let notify;
    const streamed = new Promise(resolve => { notify = resolve; });
    let transcript = '';
    proc.stdout.on('data', chunk => { transcript += chunk.toString(); });
    const active = piTurn(proc, attempt, message, {
      selection: ['fixture', 'review'], timeout: 10000, grace: 3000,
      onStatus(status) {
        if (status === 'streaming') notify();
      },
    });
    return {
      ...active,
      proc,
      lateFrame: () => transcript.includes('Fictional late reply'),
      streamed: () => Promise.race([
        streamed,
        active.done.then(({ status }) => { throw Error('Pi stopped before reattachment: ' + status); }),
      ]),
    };
  }
  async function settled(operation, { done, proc }) {
    const result = await done;
    events.push({ operation, ...result, exit: proc.exitCode, signal: proc.signalCode });
  }
  try {
    await terminal(events, 'deny oversized prompt', () => piTurn(null, identity, 'x'.repeat(16001)));
    await settled('lose provider transport', launch('disconnect'));
    await settled('deny provider tool event', launch('deny'));
    const old = launch('cancel');
    await old.streamed();
    await terminal(events, 'deny a different session', () => old.attach({ ...identity, session: 'other' }));
    const connected = await terminal(events, 'attach to running attempt', () => old.attach(identity));
    connected.cancel();
    connected.cancel();
    await settled('cancel while streaming', old);
    events.push({ operation: 'observe synthetic late frame', status: old.lateFrame() ? 'received' : 'missing' });
    const currentIdentity = { ...identity, attempt: 'replacement' };
    const current = launch('review', currentIdentity);
    await current.streamed();
    await terminal(events, 'deny stale attempt on replacement', () => current.attach(identity));
    const restored = await terminal(events, 'resume monitoring replacement', () => current.attach({ ...currentIdentity }));
    events.push({ operation: 'verify same in-flight completion', status: restored.done === current.done ? 'shared' : 'different' });
    current.proc.send('finish');
    await settled('publish only settled reply after retry', current);
    await terminal(events, 'deny attachment after settlement', () => current.attach(currentIdentity));
    return { source: 'issue:1916', surface: 'provider', scenario: 'pi-stream-cancel-and-reattach', events };
  } finally {
    await Promise.all([...children].map(async proc => {
      const closed = once(proc, 'close');
      proc.kill('SIGKILL');
      await closed;
    }));
  }
}

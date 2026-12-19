import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { ProviderMappedRunEvent } from './provider-run-event-mappers.js';
import { sanitizeProviderText, type ProviderTerminalClaim } from './provider-completion-service.js';
import type { renderPiTaskEnvelope } from './provider-task-envelope-renderer.js';

export interface PiTransport {
  // Each connection belongs to a single fresh attempt. Subscribe before writing.
  subscribe(line: (json: string) => void, closed: () => void): () => void;
  send(command: { id: string; type: 'prompt'; message: string }): void;
  close(): void;
}
const frame = z.object({ type: z.string() }).passthrough();
const count = z.number().int().nonnegative().safe();
const assistant = z.object({
  role: z.literal('assistant'),
  stopReason: z.enum(['stop', 'length', 'toolUse', 'error', 'aborted']),
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })),
  usage: z
    .object({
      input: count,
      output: count,
      cacheRead: count.optional(),
      cacheWrite: count.optional(),
      totalTokens: count.optional(),
    })
    .optional(),
});

// Returns a claim only. ProviderCompletionService and the lifecycle coordinator
// own evidence verification and task state. No raw protocol records are journaled.
export function runPiPrompt(
  transport: PiTransport,
  request: Pick<ReturnType<typeof renderPiTaskEnvelope>, 'content'>,
  record: (event: ProviderMappedRunEvent) => void,
  timeoutMs = 120000,
  signal?: AbortSignal
): Promise<ProviderTerminalClaim> {
  const id = randomUUID();
  return new Promise((resolve) => {
    let sent = false,
      done = false,
      ack = false,
      started = false,
      ended = false,
      failed = false,
      settled = false,
      aborted = false;
    let answer = '',
      size = 0,
      sequence = 0;
    const tools = new Map<string, number>();
    let detach: () => void = () => {};
    function emit(kind: ProviderMappedRunEvent['kind'], payload: Record<string, unknown>) {
      record({ kind, providerEventId: id + '-' + ++sequence, payload });
    }
    function finish(
      status: ProviderTerminalClaim['status'],
      reason: string,
      terminalSource: ProviderTerminalClaim['terminalSource'] = 'stream'
    ) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      for (const cleanup of [detach, () => transport.close()]) {
        try {
          cleanup();
        } catch {
          status = 'interrupted';
          reason = 'Pi cleanup failed';
        }
      }
      resolve({
        terminalSource,
        status,
        ...(status === 'success' ? { summary: reason } : { error: reason }),
      });
    }
    function cancel() {
      finish('interrupted', 'Pi cancelled', 'operator-interruption');
    }
    const timer = setTimeout(() => finish('interrupted', 'Pi timed out'), timeoutMs);
    if (signal?.aborted) return cancel();
    signal?.addEventListener('abort', cancel, { once: true });
    function complete() {
      if (!ack || !settled) return;
      if (aborted) return finish('interrupted', 'Pi stopped');
      if (!started || !ended || failed || tools.size || !answer)
        return finish('failed', 'Pi settled without a complete answer');
      finish('success', answer);
    }
    function line(json: string) {
      if (done) return;
      try {
        if (!sent) throw new Error();
        size += Buffer.byteLength(json);
        if (size > 8388608 || json.length > 1048576) throw new Error();
        const e = frame.parse(JSON.parse(json));
        if (e.type === 'response') {
          if (e.id !== id || e.command !== 'prompt' || ack) throw new Error();
          if (e.success === false) return finish('failed', 'Pi rejected the prompt');
          if (e.success !== true) throw new Error();
          const { disposition } = z
            .object({ disposition: z.enum(['handled', 'queued', 'started']) })
            .parse(e.data);
          if (disposition !== 'started')
            return finish(
              'blocked',
              disposition === 'handled'
                ? 'Pi handled the prompt without starting a run'
                : 'Pi session is already busy'
            );
          ack = true;
          complete();
          return;
        }
        if (settled) throw new Error();
        switch (e.type) {
          case 'agent_start':
            if (started && !ended) throw new Error();
            started = true;
            ended = false;
            answer = '';
            failed = false;
            emit('progress', { stage: 'started' });
            break;
          case 'agent_end':
            if (!started || ended) throw new Error();
            ended = true;
            if (e.willRetry === true) answer = '';
            emit('progress', { stage: 'agent_end' });
            break;
          case 'agent_settled':
            aborted = z.boolean().parse(e.aborted);
            settled = true;
            complete();
            break;
          case 'message_end': {
            const role = z.object({ role: z.string() }).parse(e.message).role;
            if (role !== 'assistant') break;
            if (!started || ended) throw new Error();
            const msg = assistant.parse(e.message);
            const text = msg.content
              .filter((c) => c.type === 'text')
              .map((c) => c.text)
              .join('')
              .trim();
            answer = msg.stopReason === 'stop' && text ? sanitizeProviderText(text) : '';
            failed = msg.stopReason === 'error' || msg.stopReason === 'aborted';
            if (failed) emit('run.error', { reason: 'Pi assistant response failed' });
            else if (text) emit('message.assistant', { text: sanitizeProviderText(text) });
            if (msg.usage) emit('usage.updated', msg.usage);
            break;
          }
          case 'tool_execution_start':
          case 'tool_execution_update':
          case 'tool_execution_end': {
            const key = z.string().min(1).max(1024).parse(e.toolCallId);
            if (!started || ended) throw new Error();
            if (e.type === 'tool_execution_start') {
              if (tools.has(key)) throw new Error();
              tools.set(key, sequence + 1);
              emit('tool.started', {
                tool: sanitizeProviderText(z.string().parse(e.toolName), 100),
                call: tools.get(key),
              });
            } else {
              if (!tools.has(key)) throw new Error();
              if (e.type === 'tool_execution_end') {
                emit('tool.completed', {
                  call: tools.get(key),
                  isError: z.boolean().parse(e.isError),
                });
                tools.delete(key);
              } else emit('progress', { stage: 'tool_update', call: tools.get(key) });
            }
            break;
          }
          case 'auto_retry_start':
            answer = '';
            emit('progress', { stage: e.type });
            break;
          case 'auto_retry_end':
            if (!z.boolean().parse(e.success)) failed = true;
            emit('progress', { stage: e.type });
            break;
          case 'summarization_retry_scheduled':
          case 'summarization_retry_attempt_start':
          case 'summarization_retry_finished':
          case 'compaction_start':
            emit('progress', { stage: e.type });
            break;
          case 'compaction_end':
            if (e.errorMessage || e.aborted) failed = true;
            else {
              if (!e.result) throw new Error();
              if (e.willRetry) answer = '';
              emit('conversation.compacted', {});
            }
            break;
          case 'extension_error':
          case 'error':
            return finish('failed', 'Pi provider error');
          case 'message_start':
          case 'message_update':
          case 'turn_start':
          case 'turn_end':
          case 'queue_update':
            break;
          default:
            throw new Error();
        }
      } catch {
        finish('failed', 'Unexpected Pi RPC output');
      }
    }
    try {
      detach = transport.subscribe(line, () =>
        finish('interrupted', 'Pi disconnected before settlement')
      );
      if (done) {
        detach();
        return;
      }
      sent = true;
      transport.send({ type: 'prompt', id, message: request.content });
    } catch {
      finish('interrupted', 'Unable to communicate with Pi');
    }
  });
}

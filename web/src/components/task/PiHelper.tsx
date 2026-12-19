import { Group, NativeSelect, Stack, Text, Textarea } from '@mantine/core';
import { useEffect, useRef, useState } from 'react';
import { OverlayFooter, UiModal } from '@/components/ui/UiOverlay';
import { UiAction } from '@/components/ui/UiVocabulary';
import { API_BASE, apiFetch, apiResponse } from '@/lib/api/helpers';

const MAX_PROMPT_LENGTH = 4000;
const PI_MODELS = ['gpt-6-luna', 'gpt-6.2-sol'] as const;
const PI_PROGRESS: Record<string, string> = {
  checking: 'Checking local Pi and its ChatGPT connection…',
  started: 'Waiting for Pi to reply…',
  agent_end: 'Receiving the Pi reply…',
};
type PiModel = (typeof PI_MODELS)[number];

interface PiPreview {
  confirmation: string;
  prompt: string;
  model: string;
}

type PiEvent =
  | { type: 'progress'; stage: string }
  | { type: 'usage'; input: number; output: number }
  | { type: 'result'; text: string }
  | { type: 'error'; message: string };

async function readPiEvents(response: Response, onEvent: (event: PiEvent) => void) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Pi returned no response stream.');
  const decoder = new TextDecoder();
  let pending = '';
  let hasResult = false;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      pending += done ? decoder.decode() : decoder.decode(value, { stream: true });
      const lines = pending.split('\n');
      pending = done ? '' : (lines.pop() ?? '');
      for (const line of lines) {
        if (!line.trim()) continue;
        const event = JSON.parse(line) as PiEvent;
        if (event.type === 'error') throw new Error(event.message);
        if (event.type === 'result') hasResult = true;
        onEvent(event);
      }
      if (done) break;
    }
    if (!hasResult) throw new Error('The Pi connection closed before a reply arrived.');
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}

function piErrorMessage(error: unknown, fallback: string) {
  if (error instanceof Error && error.message === 'HTTP 404') {
    return 'Pi helper is unavailable on this installation. Check Settings → Agents.';
  }
  if (error instanceof Error && !(error instanceof TypeError || error instanceof SyntaxError)) {
    return error.message || fallback;
  }
  return fallback;
}

export function PiHelper({ taskId, visible }: { taskId: string; visible: boolean }) {
  const [open, setOpen] = useState(false);
  const [model, setModel] = useState<PiModel>('gpt-6-luna');
  const [text, setText] = useState('');
  const [preview, setPreview] = useState<PiPreview | null>(null);
  const [phase, setPhase] = useState<'idle' | 'preview' | 'run'>('idle');
  const [stage, setStage] = useState('');
  const [usage, setUsage] = useState<Extract<PiEvent, { type: 'usage' }> | null>(null);
  const [reply, setReply] = useState<string | null>(null);
  const [error, setError] = useState('');
  const operation = useRef<{ phase: 'preview' | 'run'; controller: AbortController } | null>(null);
  const reviewRef = useRef<HTMLPreElement>(null);
  const endpoint = `${API_BASE}/agents/${encodeURIComponent(taskId)}/pi`;
  const validText = text.trim().length > 0 && text.length <= MAX_PROMPT_LENGTH;
  const running = phase === 'run';

  useEffect(() => () => operation.current?.controller.abort(), []);
  useEffect(() => {
    if (open && preview) reviewRef.current?.focus();
  }, [open, preview]);

  function close() {
    if (operation.current?.phase === 'preview') operation.current.controller.abort();
    setPreview(null);
    setOpen(false);
  }

  async function reviewPrompt() {
    if (!validText || operation.current || preview) return;
    const controller = new AbortController();
    operation.current = { phase: 'preview', controller };
    setPhase('preview');
    setError('');
    setReply(null);
    setUsage(null);
    setStage('');
    try {
      const response = await apiFetch<PiPreview>(`${endpoint}/preview`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, text }),
        signal: controller.signal,
      });
      if (!response?.confirmation || !response.prompt || !response.model) {
        throw new Error('Pi returned an incomplete preview. Review the prompt again.');
      }
      if (!controller.signal.aborted) setPreview(response);
    } catch (error) {
      if (!controller.signal.aborted) {
        setError(piErrorMessage(error, 'Could not prepare the Pi prompt. Check your connection.'));
      }
    } finally {
      operation.current = null;
      setPhase('idle');
    }
  }

  async function sendPrompt() {
    if (!preview || operation.current) return;
    const controller = new AbortController();
    operation.current = { phase: 'run', controller };
    setPreview(null);
    setPhase('run');
    setStage('Starting Pi…');
    try {
      const response = await apiResponse(`${endpoint}/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmation: preview.confirmation }),
        signal: controller.signal,
      });
      await readPiEvents(response, (event) => {
        if (controller.signal.aborted) return;
        if (event.type === 'progress') setStage(PI_PROGRESS[event.stage] ?? 'Pi is running…');
        if (event.type === 'usage') setUsage(event);
        if (event.type === 'result') setReply(event.text);
      });
      if (!controller.signal.aborted) setText('');
    } catch (error) {
      if (!controller.signal.aborted) {
        setReply(null);
        setError(piErrorMessage(error, 'Could not finish the Pi request. Check your connection.'));
      }
    } finally {
      if (controller.signal.aborted) {
        setReply(null);
        setStage('Pi request canceled.');
      } else {
        setStage('');
      }
      operation.current = null;
      setPhase('idle');
    }
  }

  const status = running ? stage : reply !== null ? 'Pi reply ready' : stage;

  return (
    <>
      {visible && (
        <Group gap="xs">
          <UiAction variant="secondary" onClick={() => setOpen(true)}>
            Pi helper
          </UiAction>
          {!open && (status || error) && (
            <Text role="status" size="xs" c="dimmed">
              {error ? 'Pi request needs attention' : status}
            </Text>
          )}
        </Group>
      )}
      <UiModal opened={open} onClose={close} title="Pi helper">
        <Stack gap="md">
          <Text size="sm" c="dimmed">
            Pi works in an empty folder. It sends the text you confirm using the local ChatGPT
            account connected through OAuth and uses that account’s model allowance. Tools are
            disabled. VERITAS does not attach project files or change your task. This panel keeps
            your reply until you leave the task or review a new prompt.
          </Text>
          {error && (
            <div role="alert">
              <Text size="sm" c="red">
                {error}
              </Text>
              <Text size="sm">You can use your usual agent in the Run tab.</Text>
            </div>
          )}
          {preview ? (
            <>
              <Text size="sm" fw={600}>
                Exact prompt for {preview.model}
              </Text>
              <Text
                component="pre"
                ref={reviewRef}
                tabIndex={0}
                aria-label="Exact prompt"
                size="sm"
                className="max-h-60 overflow-auto whitespace-pre-wrap break-words rounded bg-muted p-3"
              >
                {preview.prompt}
              </Text>
              <OverlayFooter>
                <UiAction variant="secondary" onClick={() => setPreview(null)}>
                  Edit prompt
                </UiAction>
                <UiAction variant="primary" onClick={sendPrompt}>
                  Confirm and send
                </UiAction>
              </OverlayFooter>
            </>
          ) : (
            <>
              {status && (
                <Text role="status" size="sm">
                  {status}
                </Text>
              )}
              {reply !== null && (
                <Text
                  component="pre"
                  aria-label="Pi reply"
                  tabIndex={0}
                  size="sm"
                  className="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded bg-muted p-3"
                >
                  {reply}
                </Text>
              )}
              {usage && (
                <Text size="sm" c="dimmed">
                  {usage.input.toLocaleString()} input tokens · {usage.output.toLocaleString()}{' '}
                  output tokens
                </Text>
              )}
              {running ? (
                <OverlayFooter>
                  <UiAction variant="secondary" onClick={close}>
                    Close and keep running
                  </UiAction>
                  <UiAction
                    variant="destructive"
                    onClick={() => operation.current?.controller.abort()}
                  >
                    Cancel Pi request
                  </UiAction>
                </OverlayFooter>
              ) : (
                <>
                  <NativeSelect
                    label="Model"
                    value={model}
                    data={[...PI_MODELS]}
                    disabled={phase === 'preview'}
                    onChange={(event) => setModel(event.currentTarget.value as PiModel)}
                  />
                  <Textarea
                    label="Prompt"
                    description={`${text.length.toLocaleString()} / ${MAX_PROMPT_LENGTH.toLocaleString()} characters`}
                    value={text}
                    maxLength={MAX_PROMPT_LENGTH}
                    minRows={4}
                    disabled={phase === 'preview'}
                    data-autofocus
                    onChange={(event) => setText(event.currentTarget.value)}
                  />
                  <OverlayFooter>
                    <UiAction
                      variant="primary"
                      disabled={!validText || phase === 'preview'}
                      onClick={reviewPrompt}
                    >
                      {phase === 'preview' ? 'Preparing preview…' : 'Review prompt'}
                    </UiAction>
                  </OverlayFooter>
                </>
              )}
            </>
          )}
        </Stack>
      </UiModal>
    </>
  );
}

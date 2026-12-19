import { act, cleanup, fireEvent, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PiHelper } from '@/components/task/PiHelper';
import { API_BASE } from '@/lib/api/helpers';
import { renderWithProviders } from './test-utils';

const ENDPOINT = `${API_BASE}/agents/task-1/pi`;
const prompt = 'Help write a release note.';
const exactPrompt = `Text for Pi\n\n${prompt}\n<literal>`;

function previewResponse(confirmation: string) {
  return Response.json({ confirmation, prompt: exactPrompt, model: 'gpt-6.2-sol' });
}

function openDialog() {
  fireEvent.click(screen.getByRole('button', { name: 'Pi helper' }));
  return within(screen.getByRole('dialog', { name: 'Pi helper' }));
}

function reviewPrompt(dialog: ReturnType<typeof within>) {
  fireEvent.change(dialog.getByLabelText('Model'), { target: { value: 'gpt-6.2-sol' } });
  fireEvent.change(dialog.getByLabelText('Prompt'), { target: { value: prompt } });
  fireEvent.click(dialog.getByRole('button', { name: 'Review prompt' }));
}

describe('Pi helper', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('sends only confirmed requests and follows the response when the dialog closes', async () => {
    let stream!: ReadableStreamDefaultController<Uint8Array>;
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        stream = controller;
      },
    });
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(previewResponse('discarded'))
      .mockResolvedValueOnce(previewResponse('approved'))
      .mockResolvedValueOnce(new Response(body));
    vi.stubGlobal('fetch', fetch);
    renderWithProviders(<PiHelper taskId="task-1" visible />);

    let dialog = openDialog();
    expect(fetch).not.toHaveBeenCalled();
    expect(dialog.getByRole('button', { name: 'Review prompt' })).toBeDisabled();
    reviewPrompt(dialog);
    expect((await dialog.findByLabelText('Exact prompt')).textContent).toBe(exactPrompt);
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      `${ENDPOINT}/preview`,
      expect.objectContaining({
        credentials: 'include',
        method: 'POST',
        body: JSON.stringify({ model: 'gpt-6.2-sol', text: prompt }),
      })
    );

    fireEvent.click(dialog.getByRole('button', { name: 'Close dialog' }));
    dialog = openDialog();
    expect(dialog.queryByRole('button', { name: 'Confirm and send' })).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);

    fireEvent.click(dialog.getByRole('button', { name: 'Review prompt' }));
    fireEvent.click(await dialog.findByRole('button', { name: 'Confirm and send' }));
    expect(fetch).toHaveBeenNthCalledWith(
      3,
      `${ENDPOINT}/run`,
      expect.objectContaining({
        credentials: 'include',
        method: 'POST',
        body: JSON.stringify({ confirmation: 'approved' }),
        signal: expect.any(AbortSignal),
      })
    );
    await act(async () => {
      stream.enqueue(encoder.encode('{"type":"progress","stage":"started"}\n{"type":'));
    });
    expect(dialog.getByRole('status')).toHaveTextContent('Waiting for Pi to reply');
    fireEvent.click(dialog.getByRole('button', { name: 'Close and keep running' }));
    expect(fetch.mock.calls[2][1].signal.aborted).toBe(false);
    await act(async () => {
      stream.enqueue(
        encoder.encode('"usage","input":14,"output":8}\n{"type":"result","text":"Draft reply"}')
      );
      stream.close();
    });

    expect(screen.getByRole('status')).toHaveTextContent('Pi reply ready');
    dialog = openDialog();
    expect(dialog.getByLabelText('Pi reply')).toHaveTextContent('Draft reply');
    expect(dialog.getByText(/14 input tokens · 8 output tokens/)).toBeVisible();
    expect(dialog.getByLabelText('Prompt')).toHaveValue('');
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('cancels the active request without resending it', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(previewResponse('approved'))
      .mockImplementationOnce(
        (_url, { signal }: RequestInit) =>
          new Promise((_resolve, reject) => {
            signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
          })
      );
    vi.stubGlobal('fetch', fetch);
    renderWithProviders(<PiHelper taskId="task-1" visible />);

    const dialog = openDialog();
    reviewPrompt(dialog);
    fireEvent.click(await dialog.findByRole('button', { name: 'Confirm and send' }));
    fireEvent.click(dialog.getByRole('button', { name: 'Cancel Pi request' }));

    expect(await dialog.findByText('Pi request canceled.')).toBeVisible();
    expect(fetch.mock.calls[1][1].signal.aborted).toBe(true);
    expect(dialog.getByLabelText('Prompt')).toHaveValue(prompt);
    expect(dialog.queryByRole('button', { name: 'Confirm and send' })).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('shows the server’s setup message with the ordinary agent fallback', async () => {
    const message = 'Pi was not found. Install Pi 1.10.0 on this computer.';
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(previewResponse('approved'))
      .mockResolvedValueOnce(new Response(`${JSON.stringify({ type: 'error', message })}\n`));
    vi.stubGlobal('fetch', fetch);
    renderWithProviders(<PiHelper taskId="task-1" visible />);

    const dialog = openDialog();
    reviewPrompt(dialog);
    fireEvent.click(await dialog.findByRole('button', { name: 'Confirm and send' }));

    const alert = await dialog.findByRole('alert');
    expect(alert).toHaveTextContent(message);
    expect(alert).toHaveTextContent('You can use your usual agent in the Run tab.');
    expect(dialog.queryByRole('button', { name: 'Confirm and send' })).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});

import { useQuery, useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useState, useEffect } from 'react';
import { chatApi } from '@/lib/api/chat';
import { chatEventTarget } from '@/hooks/useTaskSync';
import type {
  ChatMessage,
  ChatSendInput,
  SquadMessage,
  SquadMessageInput,
  SquadSearchResponse,
  SquadUnreadState,
} from '@veritas-kanban/shared';

/**
 * List all chat sessions
 */
export function useChatSessions(enabled = true, scope?: string, projectId?: string) {
  return useQuery({
    enabled,
    queryKey: ['chat', 'sessions', 'list', scope, projectId],
    queryFn: () => chatApi.listSessions(projectId),
    retry: false,
    gcTime: 0,
    refetchOnReconnect: 'always',
    refetchInterval: enabled ? 30000 : false,
  });
}

/**
 * Get a single chat session with messages
 */
export function useChatSession(sessionId: string | undefined, scope?: string, projectId?: string) {
  return useQuery({
    queryKey: ['chat', 'sessions', sessionId, scope],
    gcTime: 0,
    retry: false,
    refetchOnMount: 'always',
    refetchOnReconnect: 'always',
    refetchInterval: sessionId ? 10000 : false,
    queryFn: () => chatApi.getSession(sessionId!, projectId),
    enabled: !!sessionId,
    staleTime: 10_000,
  });
}

/**
 * Send a chat message
 */
export function useSendChatMessage() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: ChatSendInput) => chatApi.sendMessage(input),
    onSuccess: (response) => {
      // Invalidate sessions list and the specific session to refetch
      queryClient.invalidateQueries({ queryKey: ['chat', 'sessions'] });
      if (response.sessionId) {
        queryClient.invalidateQueries({ queryKey: ['chat', 'sessions', response.sessionId] });
      }
    },
  });
}

/**
 * Delete a chat session
 */
export function useDeleteChatSession(projectId?: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (sessionId: string) => chatApi.deleteSession(sessionId, projectId),
    onSuccess: (_data, sessionId) => {
      // Remove the specific session from cache entirely — invalidate alone
      // keeps stale data when the refetch 404s (file deleted)
      queryClient.removeQueries({ queryKey: ['chat', 'sessions', sessionId] });
      queryClient.invalidateQueries({ queryKey: ['chat', 'sessions'] });
    },
  });
}

/**
 * Listen for streaming chat messages via WebSocket
 */
export function useChatStream(sessionId: string | undefined) {
  const [streamingMessage, setStreamingMessage] = useState<Partial<ChatMessage> | null>(null);
  const [, setStreamingText] = useState('');
  const queryClient = useQueryClient();

  // Listen for chat events from the shared WebSocket (via useTaskSync)
  useEffect(() => {
    if (!sessionId) return;

    const handler = (e: Event) => {
      const msg = (e as CustomEvent).detail;
      const msgSessionId = msg.sessionId as string;
      if (msgSessionId !== sessionId) return;

      if (msg.type === 'chat:delta') {
        const text = msg.text as string;
        setStreamingText((prev) => {
          const newText = prev + text;
          setStreamingMessage({
            id: 'streaming',
            role: 'assistant',
            content: newText,
            timestamp: new Date().toISOString(),
          });
          return newText;
        });
      }

      if (msg.type === 'chat:message') {
        setStreamingMessage(null);
        setStreamingText('');
        queryClient.invalidateQueries({ queryKey: ['chat', 'sessions', sessionId] });
      }

      if (msg.type === 'chat:error') {
        setStreamingMessage(null);
        setStreamingText('');
        queryClient.invalidateQueries({ queryKey: ['chat', 'sessions', sessionId] });
      }
    };

    chatEventTarget.addEventListener('chat', handler);
    return () => {
      chatEventTarget.removeEventListener('chat', handler);
      setStreamingMessage(null);
      setStreamingText('');
    };
  }, [sessionId, queryClient]);

  return { streamingMessage };
}

/**
 * ============================================================
 * SQUAD CHAT HOOKS
 * ============================================================
 */

/** Refresh only the typed list keys; the server owns filtering, order and bounded history. */
function refreshSquadMessageLists(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({
    queryKey: ['chat', 'squad'],
    predicate: ({ queryKey }) =>
      queryKey.length === 3 &&
      (queryKey[2] === undefined ||
        (queryKey[2] !== null && typeof queryKey[2] === 'object' && !Array.isArray(queryKey[2]))),
  });
}

/**
 * Get squad messages with optional filters
 */
export function useSquadMessages(options?: {
  since?: string;
  agent?: string;
  limit?: number;
  includeSystem?: boolean;
}) {
  return useQuery({
    queryKey: ['chat', 'squad', options],
    queryFn: () => chatApi.getSquadMessages(options),
    refetchOnReconnect: 'always',
    refetchInterval: (query) =>
      query.state.data?.some((item) => item.delivery === 'pending') ? 3000 : 30000,
    staleTime: 10_000,
  });
}

/**
 * Send a squad message
 */
export function useSendSquadMessage() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: SquadMessageInput) => chatApi.sendSquadMessage(input),
    onSuccess: () => {
      refreshSquadMessageLists(queryClient);
    },
  });
}

export function useSquadSearch(options: {
  query: string;
  limit?: number;
  agent?: string;
  includeSystem?: boolean;
}) {
  const enabled = options.query.trim().length > 0;
  return useQuery({
    queryKey: ['chat', 'squad', 'search', options],
    queryFn: () => chatApi.searchSquadMessages(options),
    enabled,
    staleTime: 5_000,
    placeholderData: (): SquadSearchResponse => ({ query: options.query, results: [] }),
  });
}

export function useSquadUnread(actor: string | undefined) {
  return useQuery({
    queryKey: ['chat', 'squad', 'unread', actor],
    queryFn: () => chatApi.getSquadUnread(actor ?? ''),
    enabled: !!actor,
    staleTime: 5_000,
  });
}

export function useMarkSquadRead() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: { actor: string; messageId?: string }) => chatApi.markSquadRead(input),
    onSuccess: (unread) => {
      queryClient.setQueryData(['chat', 'squad', 'unread', unread.actor], unread);
    },
  });
}

export function useUpdateSquadMessageState() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: { messageId: string; pinned?: boolean; decision?: boolean }) =>
      chatApi.updateSquadMessageState(input.messageId, {
        pinned: input.pinned,
        decision: input.decision,
      }),
    onSuccess: (updatedMessage) => {
      queryClient.setQueriesData({ queryKey: ['chat', 'squad'] }, (old: unknown) =>
        Array.isArray(old)
          ? old.map((message) => (message.id === updatedMessage.id ? updatedMessage : message))
          : old
      );
      queryClient.invalidateQueries({ queryKey: ['chat', 'squad', 'search'] });
    },
  });
}

export function useAddSquadReaction() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: { messageId: string; actor: string; reaction: string }) =>
      chatApi.addSquadReaction(input.messageId, {
        actor: input.actor,
        reaction: input.reaction,
      }),
    onSuccess: (updatedMessage) => {
      queryClient.setQueriesData({ queryKey: ['chat', 'squad'] }, (old: unknown) =>
        Array.isArray(old)
          ? old.map((message) => (message.id === updatedMessage.id ? updatedMessage : message))
          : old
      );
    },
  });
}

/**
 * Listen for squad messages via WebSocket
 */
export function useSquadStream() {
  const [newMessage, setNewMessage] = useState<SquadMessage | null>(null);
  const queryClient = useQueryClient();

  useEffect(() => {
    const handler = (e: Event) => {
      const msg = (e as CustomEvent).detail;

      if (msg.type === 'squad:message') {
        const incomingMessage = msg.message as SquadMessage;
        setNewMessage(incomingMessage);

        refreshSquadMessageLists(queryClient);

        // Clear the new message notification after a short delay
        setTimeout(() => setNewMessage(null), 3000);
      }

      if (msg.type === 'squad:pin' || msg.type === 'squad:reaction') {
        const updatedMessage = msg.message as SquadMessage | undefined;
        if (!updatedMessage) return;
        queryClient.setQueriesData({ queryKey: ['chat', 'squad'] }, (old: unknown) =>
          Array.isArray(old)
            ? old.map((message) => (message.id === updatedMessage.id ? updatedMessage : message))
            : old
        );
        queryClient.invalidateQueries({ queryKey: ['chat', 'squad', 'search'] });
      }

      if (msg.type === 'squad:read') {
        const readState = msg.readState as SquadUnreadState | undefined;
        if (readState) {
          queryClient.setQueryData(['chat', 'squad', 'unread', readState.actor], readState);
        } else {
          queryClient.invalidateQueries({ queryKey: ['chat', 'squad', 'unread'] });
        }
      }
    };

    chatEventTarget.addEventListener('squad', handler);
    return () => {
      chatEventTarget.removeEventListener('squad', handler);
      setNewMessage(null);
    };
  }, [queryClient]);

  return { newMessage };
}

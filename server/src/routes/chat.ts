/**
 * Chat Routes
 *
 * Built-in chat interface for conversing with agents.
 */

import { actorFromRequest } from '../utils/concurrency.js';
import { Router, type Router as RouterType } from 'express';
import { z } from 'zod';
import { getChatService } from '../services/chat-service.js';
import { sendGatewayChat, loadGatewayToken } from '../services/gateway-chat-client.js';
import {
  broadcastChatMessage,
  broadcastSquadEvent,
  broadcastSquadMessage,
} from '../services/broadcast-service.js';
import { fireSquadWebhook } from '../services/squad-webhook-service.js';
import { ConfigService } from '../services/config-service.js';
import { getVeritasContextService } from '../services/veritas-context-service.js';
import type { ChatSendInput } from '@veritas-kanban/shared';
import { asyncHandler } from '../middleware/async-handler.js';
import { ForbiddenError, NotFoundError } from '../middleware/error-handler.js';
import { createLogger } from '../lib/logger.js';

const log = createLogger('chat');

// Load gateway token on startup
loadGatewayToken().catch(() => {});

const router: RouterType = Router();
const chatService = getChatService();
const configService = new ConfigService();

async function requireThread(taskId: string) {
  const { getTaskService } = await import('../services/task-service.js');
  const task = await getTaskService().getTask(taskId);
  if (task && !task.deletedAt) {
    if (!task.project) return;
    const { projectService } = await import('./projects.js');
    if (!(await projectService.list(true)).some((p) => p.id === task.project && p.isHidden)) return;
  }
  throw new ForbiddenError('Task chat unavailable');
}
async function checkThread(sessionId: string, taskId?: string) {
  if (!taskId && !sessionId.startsWith('task_')) return;
  if (!taskId || sessionId !== 'task_' + taskId) throw new ForbiddenError('Task chat unavailable');
  await requireThread(taskId);
}

const projectKey = z.string().trim().min(1).max(200).optional();
async function checkBoard(projectId?: string) {
  if (!projectId) return;
  const { projectService } = await import('./projects.js');
  if (!(await projectService.visibleDirectory()).some((p) => p.id === projectId && !p.isHidden))
    throw new ForbiddenError('Board chat unavailable');
}
async function validateScope(
  session: import('@veritas-kanban/shared').ChatSession,
  projectId?: string
) {
  if (session.projectId !== projectId) throw new ForbiddenError('Board chat unavailable');
  await checkBoard(projectId);
}
// Validation schemas
const chatSendSchema = z.object({
  sessionId: z.string().optional(),
  projectId: projectKey,
  operationId: z.string().uuid().optional(),
  taskId: z.string().optional(),
  message: z.string().trim().min(1, 'Message cannot be empty'),
  agent: z.string().optional(),
  model: z.string().optional(),
  mode: z.enum(['ask', 'build']).optional(),
  includeContext: z.boolean().optional(),
});

type Delivery = import('@veritas-kanban/shared').SquadDelivery;
const delivery = new Map<string, Delivery>();
function noteDelivery(id: string, state: Delivery) {
  delivery.set(id, state);
  if (delivery.size > 500) delivery.delete(delivery.keys().next().value!);
}
const squadMessageSchema = z.object({
  operationId: z.string().uuid().optional(),
  agent: z.string().min(1, 'Agent name required'),
  message: z.string().min(1, 'Message cannot be empty'),
  tags: z.array(z.string()).optional(),
  model: z.string().optional(),
  system: z.boolean().optional(),
  event: z.enum(['agent.spawned', 'agent.completed', 'agent.failed', 'agent.status']).optional(),
  taskTitle: z.string().optional(),
  duration: z.string().optional(),
  card: z.record(z.string(), z.unknown()).optional(), // Adaptive Card v1.5 JSON
  replyToId: z.string().optional(),
  mentions: z
    .array(
      z.union([
        z.string(),
        z.object({
          target: z.string().min(1),
          kind: z.enum(['user', 'agent', 'role', 'owner']).optional(),
        }),
      ])
    )
    .optional(),
  taskId: z.string().optional(),
  runId: z.string().optional(),
  pinned: z.boolean().optional(),
  decision: z.boolean().optional(),
});

const squadReadSchema = z.object({
  actor: z.string().min(1, 'Actor required'),
  messageId: z.string().optional(),
});

const squadStateSchema = z.object({
  pinned: z.boolean().optional(),
  decision: z.boolean().optional(),
});

const squadReactionSchema = z.object({
  actor: z.string().min(1, 'Actor required'),
  reaction: z.string().min(1).max(32),
});

/**
 * POST /api/chat/send
 * Send a message to the chat interface
 *
 * Returns the user message echo immediately.
 * Agent response will stream via WebSocket (chat:message events).
 */
router.post(
  '/send',
  asyncHandler(async (req, res) => {
    // Validate input
    const validatedInput = chatSendSchema.parse(req.body);
    const input = validatedInput as ChatSendInput;

    let session: import('@veritas-kanban/shared').ChatSession | null;
    let sessionId: string;
    let userMessage: import('@veritas-kanban/shared').ChatMessage;
    if (input.taskId && input.projectId) throw new ForbiddenError('Chat unavailable');
    await checkBoard(input.projectId);
    if (!input.taskId && input.operationId) {
      const accepted = await chatService.acceptBoard(input, actorFromRequest(req));
      session = accepted.session;
      sessionId = session.id;
      userMessage = accepted.userMessage;
      if (accepted.replayed) {
        res.json({ sessionId, messageId: userMessage.id, message: 'Message already received' });
        return;
      }
    } else {
      if (input.taskId && input.sessionId && input.sessionId !== 'task_' + input.taskId)
        throw new ForbiddenError('Task chat unavailable');
      if (input.taskId) await requireThread(input.taskId);
      // Get or create session
      if (input.sessionId) {
        session = await chatService.getSession(input.sessionId);
        if (!session && input.taskId) {
          // Session was deleted — recreate for task-scoped chats
          log.info(
            { sessionId: input.sessionId, taskId: input.taskId },
            'Recreating deleted task chat session'
          );
          session = await chatService.createSession({
            taskId: input.taskId,
            agent: input.agent || 'veritas',
            mode: input.mode || 'ask',
          });
        } else if (!session) {
          throw new NotFoundError(`Session ${input.sessionId} not found`);
        }
        sessionId = input.sessionId;
      } else if (input.taskId) {
        // Task-scoped session
        session = await chatService.getSessionForTask(input.taskId);
        if (!session) {
          // Create new task-scoped session
          session = await chatService.createSession({
            taskId: input.taskId,
            agent: input.agent || 'veritas',
            mode: input.mode || 'ask',
          });
        }
        sessionId = session.id;
      } else {
        // Create new board-level session
        session = await chatService.createSession({
          projectId: input.projectId,
          agent: input.agent || 'veritas',
          mode: input.mode || 'ask',
        });
        sessionId = session.id;
      }

      await checkThread(sessionId, session.taskId);
      if (input.taskId && session.taskId !== input.taskId)
        throw new ForbiddenError('Task chat unavailable');
      // Add user message
      await validateScope(session, input.projectId);
      userMessage = await chatService.addMessage(sessionId, {
        role: 'user',
        content: input.message,
      });
    }
    log.info({ sessionId, messageId: userMessage.id, taskId: session.taskId }, 'Chat message sent');

    // Return immediately - agent response will arrive async
    res.status(200).json({
      sessionId,
      messageId: userMessage.id,
      message: 'Message sent — agent response incoming',
    });

    // Trigger async AI response via Clawdbot Gateway
    const gatewaySessionKey = `kanban-chat-${sessionId}`;

    const boundTask = session.taskId;
    const boundProject = session.projectId;
    async function stillCurrent() {
      if (!boundTask && !boundProject) return true;
      try {
        if (boundTask) await requireThread(boundTask);
        if (boundProject) await checkBoard(boundProject);
        const latest = await chatService.getSession(sessionId);
        return (
          latest &&
          latest.projectId === boundProject &&
          latest.taskId === boundTask &&
          latest.messages.some((m) => m.id === userMessage.id)
        );
      } catch {
        return false;
      }
    }

    const agent = input.agent || session.agent || 'veritas';
    const shouldInjectContext =
      !boundProject && input.includeContext !== false && agent.toLowerCase().includes('veritas');
    let gatewayMessage = input.message;

    if (shouldInjectContext) {
      const context = await getVeritasContextService().buildContext({
        message: input.message,
        taskId: input.taskId || session.taskId || undefined,
      });
      if (context.contextBlock) {
        gatewayMessage = `${input.message}\n\n${context.contextBlock}`;
      }
    }

    if (!(await stillCurrent())) return;
    sendGatewayChat(gatewayMessage, gatewaySessionKey, {
      onDelta: (text) => {
        // Task replies are fetched after an authorized read. Avoid streaming partial content past archival.
        if (boundTask || boundProject) return;
        // Broadcast streaming chunk to kanban WebSocket clients
        broadcastChatMessage(sessionId, {
          type: 'chat:delta',
          sessionId,
          text,
        });
      },
      onFinal: async (response) => {
        try {
          if (!(await stillCurrent())) return;
          // Save the assistant response to the session
          const assistantMessage = await chatService.addMessage(sessionId, {
            role: 'assistant',
            content: response.text,
            agent: session.agent,
          });

          log.info({ sessionId, messageId: assistantMessage.id }, 'Assistant response saved');

          // Broadcast final message to kanban WebSocket clients
          broadcastChatMessage(sessionId, {
            type: 'chat:message',
            sessionId,
            projectId: boundProject,
            message: assistantMessage,
          });
        } catch (err: any) {
          log.error({ err: err.message, sessionId }, 'Failed to save assistant response');
        }
      },
      onError: async (error) => {
        log.error({ error, sessionId }, 'Gateway chat error');

        if (!(await stillCurrent())) return;
        // Save error as system message
        try {
          await chatService.addMessage(sessionId, {
            role: 'system',
            content: `Error: ${error}`,
          });

          broadcastChatMessage(sessionId, {
            type: 'chat:error',
            sessionId,
            projectId: boundProject,
            error,
          });
        } catch (err: any) {
          log.error({ err: err.message }, 'Failed to save error message');
        }
      },
    }).catch((err) => {
      log.error({ err: err.message, sessionId }, 'Gateway chat failed');
    });
  })
);

/**
 * GET /api/chat/sessions
 * List all board-level chat sessions
 */
router.get(
  '/sessions',
  asyncHandler(async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    const projectId = projectKey.parse(req.query.projectId);
    await checkBoard(projectId);
    const sessions = await chatService.listSessions(projectId);
    res.json(sessions);
  })
);

/**
 * GET /api/chat/sessions/:id
 * Get a specific chat session with messages
 */
router.get(
  '/sessions/:id',
  asyncHandler(async (req, res) => {
    const sessionId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    res.set('Cache-Control', 'private, no-store');
    const session = await chatService.getSession(sessionId);
    if (!session && sessionId.startsWith('task_')) await requireThread(sessionId.slice(5));
    if (session) {
      await validateScope(session, projectKey.parse(req.query.projectId));
      await checkThread(sessionId, session.taskId);
    }
    if (!session) {
      throw new NotFoundError(`Session ${sessionId} not found`);
    }

    res.json(session);
  })
);

/**
 * GET /api/chat/sessions/:id/history
 * Get messages for a session (messages only, no metadata)
 */
router.get(
  '/sessions/:id/history',
  asyncHandler(async (req, res) => {
    const sessionId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    res.set('Cache-Control', 'private, no-store');
    const session = await chatService.getSession(sessionId);
    if (!session && sessionId.startsWith('task_')) await requireThread(sessionId.slice(5));
    if (session) {
      await validateScope(session, projectKey.parse(req.query.projectId));
      await checkThread(sessionId, session.taskId);
    }
    if (!session) {
      throw new NotFoundError(`Session ${sessionId} not found`);
    }

    res.json(session.messages);
  })
);

/**
 * DELETE /api/chat/sessions/:id
 * Delete a chat session
 */
router.delete(
  '/sessions/:id',
  asyncHandler(async (req, res) => {
    const sessionId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    if (sessionId.startsWith('task_')) await requireThread(sessionId.slice(5));
    const existing = await chatService.getSession(sessionId);
    if (existing) await validateScope(existing, projectKey.parse(req.query.projectId));
    await chatService.deleteSession(sessionId);

    log.info({ sessionId }, 'Chat session deleted');

    res.status(204).send();
  })
);

/**
 * ============================================================
 * SQUAD CHAT ROUTES
 * Agent-to-agent communication channel (not task-scoped)
 * ============================================================
 */

/**
 * POST /api/chat/squad
 * Send a message to the squad channel
 */
router.post(
  '/squad',
  asyncHandler(async (req, res) => {
    const validatedInput = squadMessageSchema.parse(req.body);

    // Get displayName from settings if agent is Human
    const config = await configService.getFeatureSettings();
    const isHuman =
      validatedInput.agent === 'Human' || validatedInput.agent.toLowerCase() === 'human';
    const displayName = isHuman ? config.general.humanDisplayName : undefined;

    const result = validatedInput.operationId
      ? await chatService.acceptSquad(validatedInput, actorFromRequest(req), displayName)
      : {
          replayed: false,
          message: await chatService.sendSquadMessage(
            {
              agent: validatedInput.agent,
              message: validatedInput.message,
              tags: validatedInput.tags,
              model: validatedInput.model,
              system: validatedInput.system,
              event: validatedInput.event,
              taskTitle: validatedInput.taskTitle,
              duration: validatedInput.duration,
              card: validatedInput.card,
              replyToId: validatedInput.replyToId,
              mentions: validatedInput.mentions,
              taskId: validatedInput.taskId,
              runId: validatedInput.runId,
              pinned: validatedInput.pinned,
              decision: validatedInput.decision,
            },
            displayName
          ),
        };
    const message = result.message;
    if (result.replayed) {
      res.json({ ...message, delivery: delivery.get(message.id) });
      return;
    }

    log.info(
      { messageId: message.id, agent: message.agent, system: message.system },
      'Squad message sent'
    );

    // Broadcast to WebSocket clients
    broadcastSquadMessage(message);
    if (message.mentions?.length) {
      broadcastSquadEvent({
        type: 'squad:mention',
        message,
        mentions: message.mentions,
      });
    }

    // Fire webhook if configured (async, don't block response)
    noteDelivery(message.id, config.squadWebhook?.enabled ? 'pending' : 'disabled');
    if (config.squadWebhook?.enabled) {
      fireSquadWebhook(message, config.squadWebhook, (state) =>
        noteDelivery(message.id, state)
      ).catch((err) => {
        noteDelivery(message.id, 'failed');
        log.error({ err: err.message, messageId: message.id }, 'Squad webhook failed');
      });
    }

    res.status(201).json({ ...message, delivery: delivery.get(message.id) });
  })
);

/**
 * GET /api/chat/squad
 * Get squad messages with optional filters
 * Query params: since (ISO timestamp), agent (filter by agent), limit (max messages), includeSystem (true/false)
 */
router.get(
  '/squad',
  asyncHandler(async (req, res) => {
    const since = typeof req.query.since === 'string' ? req.query.since : undefined;
    const agent = typeof req.query.agent === 'string' ? req.query.agent : undefined;
    const limit = typeof req.query.limit === 'string' ? parseInt(req.query.limit, 10) : undefined;
    const includeSystem = req.query.includeSystem === 'false' ? false : true; // Default to true

    const messages = await chatService.getSquadMessages({
      since,
      agent,
      limit,
      includeSystem,
    });

    res.json(messages.map((m) => ({ ...m, delivery: delivery.get(m.id) })));
  })
);

/**
 * GET /api/chat/squad/search
 * Search squad messages over redacted, bounded snippets.
 */
router.get(
  '/squad/search',
  asyncHandler(async (req, res) => {
    const query = typeof req.query.q === 'string' ? req.query.q : '';
    const limit = typeof req.query.limit === 'string' ? parseInt(req.query.limit, 10) : undefined;
    const agent = typeof req.query.agent === 'string' ? req.query.agent : undefined;
    const includeSystem = req.query.includeSystem === 'false' ? false : true;

    const results = await chatService.searchSquadMessages({
      query,
      limit,
      agent,
      includeSystem,
    });

    res.json(results);
  })
);

/**
 * GET /api/chat/squad/unread
 * Get unread state for a user/agent actor.
 */
router.get(
  '/squad/unread',
  asyncHandler(async (req, res) => {
    const actor = typeof req.query.actor === 'string' ? req.query.actor : undefined;
    if (!actor) {
      res.status(400).json({ code: 'INVALID_REQUEST', message: 'actor query param is required' });
      return;
    }

    const unread = await chatService.getSquadUnreadState(actor);
    res.json(unread);
  })
);

/**
 * POST /api/chat/squad/read
 * Mark squad messages read for a user/agent actor.
 */
router.post(
  '/squad/read',
  asyncHandler(async (req, res) => {
    const input = squadReadSchema.parse(req.body);
    const unread = await chatService.markSquadRead(input);

    broadcastSquadEvent({
      type: 'squad:read',
      actor: input.actor,
      readState: unread,
    });

    res.json(unread);
  })
);

/**
 * GET /api/chat/squad/:messageId/thread
 * Get a compact thread for a root or reply message.
 */
router.get(
  '/squad/:messageId/thread',
  asyncHandler(async (req, res) => {
    const messageId = Array.isArray(req.params.messageId)
      ? req.params.messageId[0]
      : req.params.messageId;
    const thread = await chatService.getSquadThread(messageId);
    if (thread.length === 0) {
      throw new NotFoundError(`Squad message ${messageId} not found`);
    }
    res.json(thread);
  })
);

/**
 * POST /api/chat/squad/:messageId/pin
 * Pin/unpin or mark/unmark a squad message as a decision.
 */
router.post(
  '/squad/:messageId/pin',
  asyncHandler(async (req, res) => {
    const messageId = Array.isArray(req.params.messageId)
      ? req.params.messageId[0]
      : req.params.messageId;
    const input = squadStateSchema.parse(req.body);
    const message = await chatService.updateSquadMessageState(messageId, input);
    if (!message) {
      throw new NotFoundError(`Squad message ${messageId} not found`);
    }

    broadcastSquadEvent({
      type: 'squad:pin',
      message,
    });

    res.json(message);
  })
);

/**
 * POST /api/chat/squad/:messageId/react
 * Add a lightweight reaction/acknowledgement to a squad message.
 */
router.post(
  '/squad/:messageId/react',
  asyncHandler(async (req, res) => {
    const messageId = Array.isArray(req.params.messageId)
      ? req.params.messageId[0]
      : req.params.messageId;
    const input = squadReactionSchema.parse(req.body);
    const message = await chatService.addSquadReaction({
      messageId,
      actor: input.actor,
      reaction: input.reaction,
    });
    if (!message) {
      throw new NotFoundError(`Squad message ${messageId} not found`);
    }

    broadcastSquadEvent({
      type: 'squad:reaction',
      message,
      actor: input.actor,
      reaction: input.reaction,
    });

    res.json(message);
  })
);

export { router as chatRoutes };

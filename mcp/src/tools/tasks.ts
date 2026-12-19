import type { WorkLinksV1, DependencyEditV1 } from '@veritas-kanban/shared';
import { z } from 'zod';
import { TASK_PRIORITIES } from '@veritas-kanban/shared';
import { api } from '../utils/api.js';
import { findTask } from '../utils/find.js';
import { Task } from '../utils/types.js';

// Tool input schemas
const ListTasksSchema = z.object({
  status: z.string().min(1).max(50).optional(),
  type: z.string().min(1).optional(),
  project: z.string().optional(),
  sprint: z.string().optional(),
});

const CreateTaskSchema = z.object({
  title: z.string().min(1),
  description: z.string().optional(),
  type: z.string().min(1).default('code'),
  priority: z.enum(TASK_PRIORITIES).default('medium'),
  project: z.string().optional(),
  sprint: z.string().optional(),
  commitPolicy: z.enum(['forbidden', 'allowed', 'required']).optional(),
});

const UpdateTaskSchema = z.object({
  id: z.string().min(1),
  title: z.string().optional(),
  description: z.string().optional(),
  status: z.string().min(1).max(50).optional(),
  type: z.string().min(1).optional(),
  priority: z.enum(TASK_PRIORITIES).optional(),
  project: z.string().optional(),
  sprint: z.string().optional(),
  commitPolicy: z.enum(['forbidden', 'allowed', 'required']).optional(),
});

const TaskIdSchema = z.object({
  id: z.string().min(1),
});

function commentCount(task: Pick<Task, 'comments'>): number {
  return Array.isArray(task.comments) ? task.comments.length : 0;
}

function changedFieldList(updates: Record<string, unknown>): string {
  const fields = Object.entries(updates)
    .filter(([, value]) => value !== undefined)
    .map(([field]) => field);

  return fields.length > 0 ? fields.join(', ') : 'none';
}

export const taskTools = [
  {
    name: 'task_links',
    description:
      'Read v1 relationships by exact task ID. To edit a dependency supply action, kind and targetId together.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['id'],
      properties: {
        id: { type: 'string' },
        action: { type: 'string', enum: ['add', 'remove'] },
        kind: { type: 'string', enum: ['depends_on', 'blocks'] },
        targetId: { type: 'string' },
      },
    },
  },
  {
    name: 'list_tasks',
    description: 'List all tasks in Veritas Kanban. Can filter by status, type, or project.',
    inputSchema: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          description: 'Filter by task status',
        },
        type: {
          type: 'string',
          minLength: 1,
          description: 'Filter by task type',
        },
        project: {
          type: 'string',
          description: 'Filter by project name',
        },
        sprint: {
          type: 'string',
          description: 'Filter by sprint ID',
        },
      },
    },
  },
  {
    name: 'get_task',
    description: 'Get details of a specific task by ID (supports partial ID matching)',
    inputSchema: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'Task ID or partial ID (last 6+ characters)',
        },
      },
      required: ['id'],
    },
  },
  {
    name: 'create_task',
    description: 'Create a new task in Veritas Kanban',
    inputSchema: {
      type: 'object',
      properties: {
        title: {
          type: 'string',
          description: 'Task title',
        },
        description: {
          type: 'string',
          description: 'Task description',
        },
        type: {
          type: 'string',
          minLength: 1,
          description: 'Task type (default: code)',
        },
        priority: {
          type: 'string',
          enum: [...TASK_PRIORITIES],
          description: 'Task priority (default: medium)',
        },
        project: {
          type: 'string',
          description: 'Project name',
        },
        sprint: {
          type: 'string',
          description: 'Sprint ID',
        },
        commitPolicy: {
          type: 'string',
          enum: ['forbidden', 'allowed', 'required'],
          description: 'Task-level commit policy used for future agent runs',
        },
      },
      required: ['title'],
    },
  },
  {
    name: 'update_task',
    description: 'Update an existing task',
    inputSchema: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'Task ID or partial ID',
        },
        title: {
          type: 'string',
          description: 'New title',
        },
        description: {
          type: 'string',
          description: 'New description',
        },
        status: {
          type: 'string',
          description: 'New status',
        },
        type: {
          type: 'string',
          minLength: 1,
          description: 'New type',
        },
        priority: {
          type: 'string',
          enum: [...TASK_PRIORITIES],
          description: 'New priority',
        },
        project: {
          type: 'string',
          description: 'New project',
        },
        sprint: {
          type: 'string',
          description: 'New sprint ID',
        },
        commitPolicy: {
          type: 'string',
          enum: ['forbidden', 'allowed', 'required'],
          description: 'Task-level commit policy used for future agent runs',
        },
      },
      required: ['id'],
    },
  },
  {
    name: 'archive_task',
    description: 'Archive a completed task',
    inputSchema: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'Task ID or partial ID',
        },
      },
      required: ['id'],
    },
  },
  {
    name: 'delete_task',
    description: 'Delete a task permanently',
    inputSchema: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'Task ID or partial ID',
        },
      },
      required: ['id'],
    },
  },
];

export async function handleTaskTool(name: string, args: any): Promise<any> {
  switch (name) {
    case 'task_links': {
      const exact = z.string().regex(/^task_[a-zA-Z0-9_-]+$/);
      const input = z
        .union([
          z.object({ id: exact }).strict(),
          z
            .object({
              id: exact,
              action: z.enum(['add', 'remove']),
              kind: z.enum(['depends_on', 'blocks']),
              targetId: exact,
            })
            .strict(),
        ])
        .parse(args);
      const edit: DependencyEditV1 | undefined =
        'action' in input
          ? {
              version: 1,
              workspaceId: 'local',
              action: input.action,
              kind: input.kind,
              targetId: input.targetId,
            }
          : undefined;
      const result = await api<WorkLinksV1>(
        '/api/tasks/' + input.id + '/links',
        edit ? { method: 'POST', body: JSON.stringify(edit) } : {}
      );
      return { content: [{ type: 'text', text: JSON.stringify(result) }] };
    }
    case 'list_tasks': {
      const params = ListTasksSchema.parse(args || {});
      let tasks = await api<Task[]>('/api/tasks');

      if (params.status) {
        tasks = tasks.filter((t) => t.status === params.status);
      }
      if (params.type) {
        tasks = tasks.filter((t) => t.type === params.type);
      }
      if (params.project) {
        tasks = tasks.filter((t) => t.project === params.project);
      }
      if (params.sprint) {
        tasks = tasks.filter((t) => t.sprint === params.sprint);
      }

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(tasks, null, 2),
          },
        ],
      };
    }

    case 'get_task': {
      const { id } = TaskIdSchema.parse(args);
      const task = await findTask(id);

      if (!task) {
        return {
          content: [{ type: 'text', text: `Task not found: ${id}` }],
          isError: true,
        };
      }

      return {
        content: [{ type: 'text', text: JSON.stringify(task, null, 2) }],
      };
    }

    case 'create_task': {
      const { commitPolicy, ...params } = CreateTaskSchema.parse(args);
      const task = await api<Task>('/api/tasks', {
        method: 'POST',
        body: JSON.stringify({
          ...params,
          executionPolicy: commitPolicy ? { commitPolicy } : undefined,
        }),
      });

      return {
        content: [
          {
            type: 'text',
            text: [
              `Task created: ${task.id}`,
              `Status: ${task.status}`,
              `Priority: ${task.priority}`,
              `Comments: ${commentCount(task)}`,
            ].join('\n'),
          },
        ],
      };
    }

    case 'update_task': {
      const { id, commitPolicy, ...updates } = UpdateTaskSchema.parse(args);
      const task = await findTask(id);

      if (!task) {
        return {
          content: [{ type: 'text', text: `Task not found: ${id}` }],
          isError: true,
        };
      }

      const updated = await api<Task>(`/api/tasks/${task.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          ...updates,
          expectedRevision: task.revision,
          executionPolicy: commitPolicy ? { commitPolicy } : undefined,
        }),
      });

      return {
        content: [
          {
            type: 'text',
            text: `Task updated: ${updated.id}; fields: ${changedFieldList({ ...updates, commitPolicy })}; comments: ${commentCount(updated)}`,
          },
        ],
      };
    }

    case 'archive_task': {
      const { id } = TaskIdSchema.parse(args);
      const task = await findTask(id);

      if (!task) {
        return {
          content: [{ type: 'text', text: `Task not found: ${id}` }],
          isError: true,
        };
      }

      await api(`/api/tasks/${task.id}/archive`, { method: 'POST' });

      return {
        content: [{ type: 'text', text: `Task archived: ${task.id}` }],
      };
    }

    case 'delete_task': {
      const { id } = TaskIdSchema.parse(args);
      const task = await findTask(id);

      if (!task) {
        return {
          content: [{ type: 'text', text: `Task not found: ${id}` }],
          isError: true,
        };
      }

      await api(`/api/tasks/${task.id}`, { method: 'DELETE' });

      return {
        content: [{ type: 'text', text: `Task deleted: ${task.id}` }],
      };
    }

    default:
      throw new Error(`Unknown task tool: ${name}`);
  }
}

/**
 * MCP Task Tools — Integration Tests
 *
 * Tests the task tool handlers against the live VK server (localhost:3001).
 * Covers: list (with project/status/type filters), create, get, update, delete.
 */
import { describe, it, expect, afterAll } from 'vitest';
import { handleTaskTool, taskTools } from '../tools/tasks.js';

const describeLive = process.env.VK_MCP_INTEGRATION_TEST === '1' ? describe : describe.skip;

function parseToolResponse(result: any): any {
  const text = result.content[0].text;
  const jsonStart = text.indexOf('{');
  const jsonArrayStart = text.indexOf('[');
  const start =
    jsonStart === -1
      ? jsonArrayStart
      : jsonArrayStart === -1
        ? jsonStart
        : Math.min(jsonStart, jsonArrayStart);
  if (start === -1) return text;
  return JSON.parse(text.substring(start));
}

function extractCreatedTaskId(result: any): string {
  const text = result.content[0].text;
  const match = text.match(/^Task created: ([^\n]+)/);
  if (!match) throw new Error(`Unable to extract task id from response: ${text}`);
  return match[1];
}

describe('Task MCP Tools', () => {
  const testTaskIds: string[] = [];

  afterAll(async () => {
    for (const id of testTaskIds) {
      try {
        await handleTaskTool('delete_task', { id });
      } catch {
        // Already deleted
      }
    }
  });

  describe('Tool definitions', () => {
    it('should export 7 task tools', () => {
      expect(taskTools).toHaveLength(7);
    });

    it('should have correct tool names', () => {
      const names = taskTools.map((t) => t.name);
      expect(names).toEqual([
        'task_links',
        'list_tasks',
        'get_task',
        'create_task',
        'update_task',
        'archive_task',
        'delete_task',
      ]);
    });

    it.each(['list_tasks', 'create_task', 'update_task'])(
      'advertises workspace task types for %s',
      (name) => {
        const tool = taskTools.find((entry) => entry.name === name);
        const type = tool?.inputSchema.properties.type;
        expect(type).toMatchObject({ type: 'string', minLength: 1 });
        expect(type).not.toHaveProperty('enum');
      }
    );

    it('should require title for create_task', () => {
      const tool = taskTools.find((t) => t.name === 'create_task');
      expect(tool?.inputSchema.required).toContain('title');
    });

    it('should require id for update_task', () => {
      const tool = taskTools.find((t) => t.name === 'update_task');
      expect(tool?.inputSchema.required).toContain('id');
    });

    it('should have project filter on list_tasks', () => {
      const tool = taskTools.find((t) => t.name === 'list_tasks');
      expect(tool?.inputSchema.properties.project).toBeDefined();
    });
  });

  describeLive('list_tasks', () => {
    it('should return an array', async () => {
      const result = await handleTaskTool('list_tasks', {});
      const tasks = parseToolResponse(result);
      expect(Array.isArray(tasks)).toBe(true);
    });

    it('should filter by status', async () => {
      const result = await handleTaskTool('list_tasks', { status: 'done' });
      const tasks = parseToolResponse(result);
      expect(Array.isArray(tasks)).toBe(true);
      for (const task of tasks) {
        expect(task.status).toBe('done');
      }
    });

    it('should filter by type', async () => {
      const result = await handleTaskTool('list_tasks', { type: 'code' });
      const tasks = parseToolResponse(result);
      for (const task of tasks) {
        expect(task.type).toBe('code');
      }
    });

    it('should filter by project', async () => {
      const result = await handleTaskTool('list_tasks', { project: '__nonexistent_project__' });
      const tasks = parseToolResponse(result);
      expect(tasks).toHaveLength(0);
    });
  });

  describeLive('create + get + update + delete lifecycle', () => {
    let taskId: string;

    it('should create a task', async () => {
      const result = await handleTaskTool('create_task', {
        title: '__mcp_test_task',
        type: 'research',
        priority: 'low',
        description: 'Integration test task — safe to delete',
      });
      taskId = extractCreatedTaskId(result);
      const getResult = await handleTaskTool('get_task', { id: taskId });
      const task = parseToolResponse(getResult);
      expect(task.title).toBe('__mcp_test_task');
      expect(task.type).toBe('research');
      expect(task.priority).toBe('low');
      expect(task.id).toBeDefined();
      testTaskIds.push(taskId);
    });

    it('should get the created task', async () => {
      const result = await handleTaskTool('get_task', { id: taskId });
      const task = parseToolResponse(result);
      expect(task.id).toBe(taskId);
      expect(task.title).toBe('__mcp_test_task');
    });

    it('should update the task', async () => {
      const result = await handleTaskTool('update_task', {
        id: taskId,
        status: 'in-progress',
        priority: 'high',
      });
      expect(result.content[0].text).toContain(`Task updated: ${taskId}`);
      const getResult = await handleTaskTool('get_task', { id: taskId });
      const task = parseToolResponse(getResult);
      expect(task.status).toBe('in-progress');
      expect(task.priority).toBe('high');
    });

    it('should delete the task', async () => {
      const result = await handleTaskTool('delete_task', { id: taskId });
      expect(result.content[0].text).toContain('deleted');
      const idx = testTaskIds.indexOf(taskId);
      if (idx !== -1) testTaskIds.splice(idx, 1);
    });
  });

  describe('error handling', () => {
    it('should throw for unknown tool', async () => {
      await expect(handleTaskTool('fake_tool', {})).rejects.toThrow('Unknown task tool');
    });

    it('should throw for create_task with missing title', async () => {
      await expect(handleTaskTool('create_task', {})).rejects.toThrow();
    });
  });

  describeLive('live error handling', () => {
    it('should return isError for nonexistent task', async () => {
      const result = await handleTaskTool('get_task', { id: 'nonexistent_id_12345' });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('not found');
    });
  });
});

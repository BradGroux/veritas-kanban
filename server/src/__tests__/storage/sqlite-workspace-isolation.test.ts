import { expect, it } from 'vitest';
import { createTestSqliteDatabase } from '../../storage/sqlite/test-helpers.js';
import { SqliteTaskRepository } from '../../storage/sqlite/task-repository.js';
import { SqliteChatRepository } from '../../storage/sqlite/chat-repository.js';
import { SqliteStatusHistoryRepository } from '../../storage/sqlite/status-history-repository.js';
import { SqliteNotificationRepository } from '../../storage/sqlite/notification-repository.js';
import { SqliteRunEventRepository } from '../../storage/sqlite/run-event-repository.js';
import { SqliteSettingsRepository } from '../../storage/sqlite/settings-repository.js';
import { RunEventJournalService } from '../../services/run-event-journal-service.js';
import type { Task, ChatSession } from '@veritas-kanban/shared';

const timestamp = '2026-01-01T00:00:00.000Z';
const task: Task = {
  id: 'task_1',
  title: 'Private draft',
  description: 'personal',
  type: 'code',
  priority: 'medium',
  status: 'todo',
  created: timestamp,
  updated: timestamp,
  attachments: [
    {
      id: 'a',
      filename: 'draft.txt',
      originalName: 'draft.txt',
      size: 5,
      mimeType: 'text/plain',
      uploaded: timestamp,
    },
  ],
};
const chat: ChatSession = {
  id: 'chat_1',
  taskId: task.id,
  title: task.title,
  agent: 'codex',
  mode: 'build',
  created: timestamp,
  updated: timestamp,
  messages: [],
};

it('keeps identical local IDs independent across two stores after restart', async () => {
  const personal = createTestSqliteDatabase(),
    team = createTestSqliteDatabase();
  try {
    const db = personal.database;
    db.open();
    await new SqliteTaskRepository(db).create(task);
    new SqliteChatRepository(db).saveSession(chat);
    new SqliteNotificationRepository(db).saveNotifications([
      {
        id: 'n',
        type: 'review',
        fromAgent: 'codex',
        targetAgent: 'reviewer',
        taskId: task.id,
        content: task.title,
        createdAt: timestamp,
        delivered: false,
      },
    ]);
    await new SqliteStatusHistoryRepository(db).logStatusChange(
      'idle',
      'working',
      task.id,
      task.title
    );
    const run = { taskId: task.id, attemptId: 'attempt_1' };
    await new RunEventJournalService(new SqliteRunEventRepository(db)).append({
      ...run,
      kind: 'progress',
      source: { provider: 'codex-cli', adapter: 'codex-cli', agent: 'codex' },
      payload: { summary: task.title },
    });
    const defaults = { repos: [], agents: [], defaultAgent: 'codex' as const };
    await new SqliteSettingsRepository(db, { defaultConfig: defaults }).saveConfig(defaults);
    db.close();
    const other = team.database;
    other.open();
    const board = new SqliteTaskRepository(other);
    expect(await board.findById(task.id)).toBeNull();
    expect(await board.search('private')).toEqual([]);
    expect(new SqliteChatRepository(other).getSession(chat.id)).toBeNull();
    expect(new SqliteNotificationRepository(other).loadNotifications()).toEqual([]);
    expect(await new SqliteStatusHistoryRepository(other).getHistory()).toEqual([]);
    expect((await new SqliteRunEventRepository(other).list(run)).events).toEqual([]);
    for (const table of ['task_attachments', 'app_config_documents'])
      expect(
        other
          .getConnection()
          .prepare('SELECT 1 FROM ' + table)
          .get()
      ).toBeUndefined();
    await board.create({ ...task, title: 'Shared', description: 'team', attachments: [] });
    db.open();
    expect((await new SqliteTaskRepository(db).findById(task.id))?.title).toBe(task.title);
  } finally {
    personal.cleanup();
    team.cleanup();
  }
});

it('refuses foreign IDs before changing an existing task, attachment, chat or search index', async () => {
  const fixture = createTestSqliteDatabase();
  try {
    const db = fixture.database.open();
    const board = new SqliteTaskRepository(fixture.database),
      chats = new SqliteChatRepository(fixture.database);
    await board.create(task);
    chats.saveSession(chat);
    await expect(
      board.update(task.id, {
        title: 'changed',
        attachments: task.attachments?.map((a) => ({ ...a, workspaceId: 'other' })),
      })
    ).rejects.toThrow('Unsupported task workspace');
    expect((await board.findById(task.id))?.title).toBe(task.title);
    db.exec(
      "INSERT INTO workspaces(id,slug,name) VALUES('other','other','Other'); UPDATE tasks SET workspace_id='other'; UPDATE chat_sessions SET workspace_id='other'"
    );
    await expect(board.create({ ...task, title: 'changed' })).rejects.toThrow(
      'Unsupported task workspace'
    );
    expect(await board.deleteActive(task.id)).toBe(false);
    expect(() => chats.saveSession({ ...chat, title: 'changed' })).toThrow(
      'Unsupported chat workspace'
    );
    expect(db.prepare('SELECT title FROM tasks').get()?.title).toBe(task.title);
    expect(db.prepare('SELECT title FROM chat_sessions').get()?.title).toBe(task.title);
    expect(db.prepare('SELECT title FROM task_search').get()?.title).toBe(task.title);
    expect(db.prepare('SELECT id FROM task_attachments').get()?.id).toBe('a');
  } finally {
    fixture.cleanup();
  }
});

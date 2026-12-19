/**
 * BacklogRepository - File-based storage for backlog tasks
 *
 * Mirrors the archive pattern: tasks in tasks/backlog/ directory,
 * separate from active tasks, not loaded by main task service.
 */

import fs from 'fs/promises';
import { atomicWriteFile } from './fs-helpers.js';
import path from 'path';
import matter from '../utils/frontmatter.js';
import { readTaskReviewMarkdown, writeTaskMarkdown } from './task-review-markdown.js';
import type { Task } from '@veritas-kanban/shared';
import { createLogger } from '../lib/logger.js';
import { getTasksBacklogDir } from '../utils/paths.js';
import type { TaskIdentityScanSource } from '../services/task-identity-diagnostics.js';

const log = createLogger('backlog-repo');

// Default paths are resolved via the shared paths utility so Docker, tests,
// and local dev all agree on where backlog tasks live.
const DEFAULT_BACKLOG_DIR = getTasksBacklogDir();

export interface BacklogRepositoryOptions {
  backlogDir?: string;
}

export class BacklogRepository {
  private backlogDir: string;

  constructor(options: BacklogRepositoryOptions = {}) {
    this.backlogDir = options.backlogDir || DEFAULT_BACKLOG_DIR;
    this.ensureDirectory();
  }

  private ensureDirectory(): void {
    fs.mkdir(this.backlogDir, { recursive: true }).catch((err) => {
      log.error({ err }, 'Failed to create backlog directory');
    });
  }

  getIdentityScanSources(): TaskIdentityScanSource[] {
    return [{ location: 'backlog', dir: this.backlogDir }];
  }

  /**
   * Parse a task markdown file
   */
  private parseTaskFile(content: string, filename: string): Task | null {
    try {
      const parsed = matter(content);
      const frontmatter = parsed.data as Partial<Task>;
      const task: Task = {
        ...frontmatter,
        id: frontmatter.id || '',
        title: frontmatter.title || '',
        ...readTaskReviewMarkdown(parsed.content, parsed.data),
        type: frontmatter.type || 'task',
        status: frontmatter.status || 'todo',
        priority: (frontmatter.priority as Task['priority']) || 'medium',
        project: frontmatter.project,
        sprint: frontmatter.sprint,
        dueDate: frontmatter.dueDate,
        assignment: frontmatter.assignment,
        created: frontmatter.created || new Date().toISOString(),
        updated: frontmatter.updated || new Date().toISOString(),
        agent: frontmatter.agent,
        git: frontmatter.git,
        github: frontmatter.github,
        attempt: frontmatter.attempt,
        attempts: frontmatter.attempts,
        reviewScores: frontmatter.reviewScores,
        review: frontmatter.review,
        outcome: frontmatter.outcome,
        exceptionHistory: frontmatter.exceptionHistory,
        reviewHistory: frontmatter.reviewHistory,
        staleProofAttemptId: frontmatter.staleProofAttemptId,
        subtasks: frontmatter.subtasks,
        autoCompleteOnSubtasks: frontmatter.autoCompleteOnSubtasks,
        verificationSteps: frontmatter.verificationSteps,
        blockedBy: frontmatter.blockedBy,
        blockedReason: frontmatter.blockedReason,
        automation: frontmatter.automation,
        timeTracking: frontmatter.timeTracking,
        comments: frontmatter.comments,
        observations: frontmatter.observations,
        commitEvidence: frontmatter.commitEvidence,
        attachments: frontmatter.attachments,
        position: frontmatter.position,
      };
      return task;
    } catch (err) {
      log.error({ err, filename }, 'Failed to parse backlog task file');
      return null;
    }
  }

  /**
   * Generate filename from task (same pattern as active tasks)
   */
  private taskToFilename(task: Task): string {
    const slug = task.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 50);
    return `${task.id}-${slug}.md`;
  }

  /**
   * List all backlog tasks
   */
  async listAll(): Promise<Task[]> {
    await this.ensureDirectory();

    const files = await fs.readdir(this.backlogDir);
    const mdFiles = files.filter((f) => f.endsWith('.md'));

    const results = await Promise.all(
      mdFiles.map(async (filename) => {
        const filepath = path.join(this.backlogDir, filename);
        const content = await fs.readFile(filepath, 'utf-8');
        return this.parseTaskFile(content, filename);
      })
    );

    // Filter out null values from failed parses
    const tasks = results.filter((t: Task | null): t is Task => t !== null);

    // Sort by updated date, newest first
    return tasks.sort(
      (a: Task, b: Task) => new Date(b.updated).getTime() - new Date(a.updated).getTime()
    );
  }

  /**
   * Get a single backlog task by ID
   * Uses direct file lookup by ID prefix instead of scanning all files.
   */
  async findById(id: string): Promise<Task | null> {
    await this.ensureDirectory();

    // Files are named: ${id}-${slug}.md
    // Find file that starts with the ID
    const files = await fs.readdir(this.backlogDir);
    const targetFile = files.find((f) => f.startsWith(`${id}-`) && f.endsWith('.md'));

    if (!targetFile) {
      return null;
    }

    const filepath = path.join(this.backlogDir, targetFile);
    const content = await fs.readFile(filepath, 'utf-8');
    const parsed = this.parseTaskFile(content, targetFile);
    return parsed?.id === id ? parsed : null;
  }

  /**
   * Create a new task in backlog
   */
  async create(task: Task): Promise<Task> {
    const filename = this.taskToFilename(task);
    const filepath = path.join(this.backlogDir, filename);
    const content = writeTaskMarkdown(task);

    await fs.writeFile(filepath, content, 'utf-8');
    log.debug({ taskId: task.id }, 'Created backlog task');

    return task;
  }

  /**
   * Update a backlog task
   */
  async update(id: string, updates: Partial<Task>): Promise<Task> {
    const existing = await this.findById(id);
    if (!existing) {
      throw new Error(`Backlog task not found: ${id}`);
    }

    const oldFilename = this.taskToFilename(existing);
    const oldFilepath = path.join(this.backlogDir, oldFilename);

    const updated: Task = {
      ...existing,
      ...updates,
      id: existing.id, // Never change ID
      revision: (existing.revision ?? 1) + 1,
      updated: new Date().toISOString(),
    };

    const newFilename = this.taskToFilename(updated);
    const newFilepath = path.join(this.backlogDir, newFilename);

    const content = writeTaskMarkdown(updated);

    if (oldFilename === newFilename) await atomicWriteFile(newFilepath, content, 'utf8');
    else {
      await fs.writeFile(newFilepath, content, { flag: 'wx' });
      try {
        await fs.unlink(oldFilepath);
      } catch (error) {
        await fs.unlink(newFilepath);
        throw error;
      }
    }
    log.debug({ taskId: id }, 'Updated backlog task');

    return updated;
  }

  /**
   * Delete a backlog task
   */
  async delete(id: string): Promise<boolean> {
    const task = await this.findById(id);
    if (!task) {
      return false;
    }

    const filename = this.taskToFilename(task);
    const filepath = path.join(this.backlogDir, filename);

    await fs.unlink(filepath);
    log.debug({ taskId: id }, 'Deleted backlog task');

    return true;
  }

  /**
   * Move a task file from backlog to active tasks
   */
  async moveToActive(id: string, activeTasksDir: string, status = 'todo'): Promise<Task | null> {
    const task = await this.findById(id);
    if (!task) return null;
    return this.transfer(task, this.backlogDir, activeTasksDir, status);
  }

  async moveFromActive(task: Task, activeTasksDir: string): Promise<Task | null> {
    return this.transfer(task, activeTasksDir, this.backlogDir, task.status);
  }

  private async transfer(task: Task, source: string, destination: string, status: string) {
    if (!/^task_[a-zA-Z0-9_-]+$/.test(task.id)) throw new Error('Invalid task identity');
    const matches = (file: string) => file.startsWith(task.id + '-') && file.endsWith('.md');
    const sources = (await fs.readdir(source)).filter(matches);
    if (sources.length !== 1 || !sources[0]) throw new Error('Task location changed');
    const original = path.join(source, sources[0]);
    const current = this.parseTaskFile(await fs.readFile(original, 'utf8'), sources[0]);
    if (!current || current.id !== task.id || (current.revision ?? 1) !== (task.revision ?? 1))
      throw new Error('Task changed before move');
    await fs.mkdir(destination, { recursive: true });
    if ((await fs.readdir(destination)).some(matches))
      throw new Error('Task already exists at destination');
    const updated = {
      ...current,
      ...(current.review?.human ? { review: undefined } : {}),
      status,
      revision: (current.revision ?? 1) + 1,
      updated: new Date().toISOString(),
    };
    const output = path.join(destination, this.taskToFilename(updated));
    const staged = output + '.' + crypto.randomUUID() + '.tmp';
    try {
      await fs.writeFile(staged, writeTaskMarkdown(updated), { flag: 'wx' });
      await fs.link(staged, output);
      try {
        await fs.unlink(original);
      } catch (error) {
        await fs.unlink(output);
        throw error;
      }
    } finally {
      await fs.rm(staged, { force: true }).catch(() => {});
    }
    return updated;
  }
}

// Singleton instance
let backlogRepositoryInstance: BacklogRepository | null = null;

export function getBacklogRepository(): BacklogRepository {
  if (!backlogRepositoryInstance) {
    backlogRepositoryInstance = new BacklogRepository();
  }
  return backlogRepositoryInstance;
}

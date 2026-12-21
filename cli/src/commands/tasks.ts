import type { WorkLinksV1, DependencyEditV1 } from '@veritas-kanban/shared';
import { Command } from 'commander';
import chalk from 'chalk';
import { api } from '../utils/api.js';
import { formatApiError, isValidBoardColumnId } from '@veritas-kanban/shared';
import { findTask } from '../utils/find.js';
import { formatTask, formatTaskJson, formatTasksJson } from '../utils/format.js';
import type { Task } from '../utils/types.js';

export function registerTaskCommands(program: Command): void {
  program
    .command('links <taskId> [action] [kind] [targetId]')
    .description('Export task links as JSON or add/remove a depends_on or blocks link by exact ID')
    .action(async (taskId: string, action?: string, kind?: string, targetId?: string) => {
      try {
        const route = '/api/tasks/' + encodeURIComponent(taskId) + '/links';
        if (!/^task_[a-zA-Z0-9_-]+$/.test(taskId)) throw new Error('Supply an exact task ID');
        let edit: DependencyEditV1 | undefined;
        if (action !== undefined) {
          if (
            (action !== 'add' && action !== 'remove') ||
            (kind !== 'depends_on' && kind !== 'blocks') ||
            !targetId
          )
            throw new Error('Expected add|remove depends_on|blocks <targetId>');
          edit = { version: 1, workspaceId: 'local', action, kind, targetId };
        }
        const response = await api<WorkLinksV1>(
          route,
          edit ? { method: 'POST', body: JSON.stringify(edit) } : {}
        );
        console.log(JSON.stringify(response, null, 2));
      } catch (error) {
        console.error(formatApiError(error));
        process.exitCode = 1;
      }
    });
  async function inspectTask(id: string, target?: string) {
    try {
      if (!/^task_[a-zA-Z0-9_-]+$/.test(id)) throw new Error('Supply an exact task ID');
      if (target !== undefined && !isValidBoardColumnId(target))
        throw new Error('Invalid target stage');
      const endpoint =
        target === undefined
          ? 'result-history'
          : 'transition-checks?to=' + encodeURIComponent(target);
      const result = await api('/api/tasks/' + encodeURIComponent(id) + '/' + endpoint);
      console.log(JSON.stringify(result, null, 2));
    } catch (error) {
      console.error(formatApiError(error));
      process.exitCode = 1;
    }
  }

  program
    .command('history <taskId>')
    .description('Show results, checks and review decisions for an exact task ID as JSON')
    .action((id: string) => inspectTask(id));

  program
    .command('checks <taskId> <stage>')
    .description('Preview a move to a stage without changing the task (JSON)')
    .action((id: string, target: string) => inspectTask(id, target));

  // List tasks
  program
    .command('list')
    .alias('ls')
    .description('List tasks')
    .option('-s, --status <status>', 'Filter by status')
    .option('-t, --type <type>', 'Filter by workspace task type')
    .option('-p, --project <project>', 'Filter by project')
    .option('-S, --sprint <sprint>', 'Filter by sprint')
    .option('-v, --verbose', 'Show more details')
    .option('--json', 'Output as JSON')
    .action(async (options) => {
      try {
        const tasks = await api<Task[]>('/api/tasks');

        let filtered = tasks;
        if (options.status) {
          filtered = filtered.filter((t: Task) => t.status === options.status);
        }
        if (options.type) {
          filtered = filtered.filter((t: Task) => t.type === options.type);
        }
        if (options.project) {
          filtered = filtered.filter((t: Task) => t.project === options.project);
        }
        if (options.sprint) {
          filtered = filtered.filter((t: Task) => t.sprint === options.sprint);
        }

        if (options.json) {
          console.log(formatTasksJson(filtered));
        } else if (filtered.length === 0) {
          console.log(chalk.dim('No tasks found'));
        } else {
          filtered.forEach((task: Task) => console.log(formatTask(task, options.verbose)));
        }
      } catch (err) {
        console.error(
          options.json ? formatApiError(err, true) : chalk.red(`Error: ${formatApiError(err)}`)
        );
        process.exit(1);
      }
    });

  // Show task details
  program
    .command('show <id>')
    .description('Show task details')
    .option('--json', 'Output as JSON')
    .action(async (id, options) => {
      try {
        const task = await findTask(id);

        if (!task) {
          console.error(chalk.red(`Task not found: ${id}`));
          process.exit(1);
        }

        if (options.json) {
          console.log(formatTaskJson(task));
        } else {
          console.log(formatTask(task, true));
          console.log(chalk.dim('─'.repeat(60)));
          console.log(chalk.dim(`ID: ${task.id}`));
          console.log(chalk.dim(`Created: ${new Date(task.created).toLocaleString()}`));
          console.log(chalk.dim(`Updated: ${new Date(task.updated).toLocaleString()}`));
          // Tags feature not yet implemented in shared types
          // if (task.tags?.length) {
          //   console.log(chalk.dim(`Tags: ${task.tags.join(', ')}`));
          // }
          if (task.description) {
            console.log('\n' + task.description);
          }
        }
      } catch (err) {
        console.error(
          options.json ? formatApiError(err, true) : chalk.red(`Error: ${formatApiError(err)}`)
        );
        process.exit(1);
      }
    });

  // Create task
  program
    .command('create <title>')
    .description('Create a new task')
    .option('-t, --type <type>', 'Workspace task type', 'code')
    .option('-p, --project <project>', 'Project name')
    .option('-S, --sprint <sprint>', 'Sprint name or ID')
    .option('-d, --description <desc>', 'Task description')
    .option('--priority <priority>', 'Priority (low, medium, high)', 'medium')
    .option('-s, --status <status>', 'Initial status')
    .option('--commit-policy <policy>', 'Task commit policy (forbidden, allowed, or required)')
    .option('--json', 'Output as JSON')
    .action(async (title, options) => {
      try {
        const task = await api<Task>('/api/tasks', {
          method: 'POST',
          body: JSON.stringify({
            title,
            type: options.type,
            project: options.project,
            sprint: options.sprint,
            description: options.description || '',
            priority: options.priority,
            status: options.status,
            executionPolicy: options.commitPolicy
              ? { commitPolicy: options.commitPolicy }
              : undefined,
          }),
        });

        if (options.json) {
          console.log(formatTaskJson(task));
        } else {
          console.log(chalk.green('✓ Task created'));
          console.log(formatTask(task, true));
        }
      } catch (err) {
        console.error(
          options.json ? formatApiError(err, true) : chalk.red(`Error: ${formatApiError(err)}`)
        );
        process.exit(1);
      }
    });

  // Update task
  program
    .command('update <id>')
    .description('Update a task')
    .option('-s, --status <status>', 'New status')
    .option('-t, --type <type>', 'New type')
    .option('-p, --project <project>', 'New project')
    .option('-S, --sprint <sprint>', 'Sprint name or ID')
    .option('--priority <priority>', 'New priority')
    .option('--title <title>', 'New title')
    .option('--commit-policy <policy>', 'Task commit policy (forbidden, allowed, or required)')
    .option('--json', 'Output as JSON')
    .action(async (id, options) => {
      try {
        const existing = await findTask(id);

        if (!existing) {
          console.error(chalk.red(`Task not found: ${id}`));
          process.exit(1);
        }

        const updates: Record<string, unknown> = {};
        if (options.status) updates.status = options.status;
        if (options.type) updates.type = options.type;
        if (options.project) updates.project = options.project;
        if (options.sprint) updates.sprint = options.sprint;
        if (options.priority) updates.priority = options.priority;
        if (options.title) updates.title = options.title;
        if (options.commitPolicy) {
          updates.executionPolicy = { commitPolicy: options.commitPolicy };
        }

        if (Object.keys(updates).length === 0) {
          console.error(chalk.yellow('No updates specified'));
          process.exit(1);
        }

        const task = await api<Task>(`/api/tasks/${existing.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ ...updates, expectedRevision: existing.revision }),
        });

        if (options.json) {
          console.log(formatTaskJson(task));
        } else {
          console.log(chalk.green('✓ Task updated'));
          console.log(formatTask(task, true));
        }
      } catch (err) {
        console.error(
          options.json ? formatApiError(err, true) : chalk.red(`Error: ${formatApiError(err)}`)
        );
        process.exit(1);
      }
    });

  // Archive task
  program
    .command('archive <id>')
    .description('Archive a completed task')
    .option('--json', 'Output as JSON')
    .action(async (id, options) => {
      try {
        const task = await findTask(id);

        if (!task) {
          console.error(chalk.red(`Task not found: ${id}`));
          process.exit(1);
        }

        await api(`/api/tasks/${task.id}/archive`, { method: 'POST' });

        if (options.json) {
          console.log(JSON.stringify({ archived: true }));
        } else {
          console.log(chalk.green('✓ Task archived'));
        }
      } catch (err) {
        console.error(
          options.json ? formatApiError(err, true) : chalk.red(`Error: ${formatApiError(err)}`)
        );
        process.exit(1);
      }
    });

  // Delete task
  program
    .command('delete <id>')
    .description('Delete a task')
    .option('--json', 'Output as JSON')
    .action(async (id, options) => {
      try {
        const task = await findTask(id);

        if (!task) {
          console.error(chalk.red(`Task not found: ${id}`));
          process.exit(1);
        }

        await api(`/api/tasks/${task.id}`, { method: 'DELETE' });

        if (options.json) {
          console.log(JSON.stringify({ deleted: true }));
        } else {
          console.log(chalk.green('✓ Task deleted'));
        }
      } catch (err) {
        console.error(
          options.json ? formatApiError(err, true) : chalk.red(`Error: ${formatApiError(err)}`)
        );
        process.exit(1);
      }
    });
}

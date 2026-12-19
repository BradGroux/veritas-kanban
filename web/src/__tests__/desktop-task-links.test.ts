import { describe, expect, it } from 'vitest';
import type { DesktopCommandDispatchRequest } from '@veritas-kanban/shared';
import {
  getAvailableTaskDetailTabMetadata,
  getTaskWorkspaceDestination,
  resolveTaskDetailNavigationTab,
} from '@/lib/task-detail-tabs';
import { desktopTaskLink } from '@/lib/desktop-task-links';
function request(params: Record<string, unknown> = {}): DesktopCommandDispatchRequest {
  return {
    command: 'open-command-center',
    source: 'deep-link',
    payload: {
      deepLink: { resource: 'task', resourceId: 'task-exact', params },
    },
  };
}
describe('native task navigation targets', () => {
  it('preserves all 17 legacy task links and five workspace modes', () => {
    const tabs = getAvailableTaskDetailTabMetadata({
      isCodeTask: true,
      hasWorktree: true,
      attachmentsEnabled: true,
      dependenciesEnabled: true,
    });
    const legacy = {
      overview: ['work'],
      plan: ['details', 'progress', 'observations', 'dependencies', 'attachments'],
      run: ['agent', 'workflow', 'access', 'git'],
      results: ['work-products', 'changes', 'review', 'verification', 'evidence'],
      history: ['timeline', 'metrics'],
    } as const;
    for (const [mode, sections] of Object.entries(legacy))
      for (const tab of sections) {
        const target = desktopTaskLink(request({ tab }))?.target;
        expect(target).toEqual({ tab });
        expect(resolveTaskDetailNavigationTab(target ?? {}, tabs)).toBe(tab);
        const destination = getTaskWorkspaceDestination(tab);
        expect(destination).toEqual({ mode, section: tab });
        expect(
          resolveTaskDetailNavigationTab({ workspace: { version: 1, ...destination } }, tabs)
        ).toBe(tab);
      }
  });
  it('preserves attempt and event targets from existing search links', () => {
    expect(
      desktopTaskLink(request({ tab: 'timeline', attempt: 'attempt-1', event: 'event-1' }))
    ).toEqual({
      taskId: 'task-exact',
      target: { tab: 'timeline', timelineAttemptId: 'attempt-1', timelineEventId: 'event-1' },
    });
  });
  it('uses normal task navigation when no section is supplied', () => {
    expect(desktopTaskLink(request())).toEqual({ taskId: 'task-exact', target: {} });
  });
  it.each([{ tab: 'unsupported' }, { tab: 1 }, { attempt: '' }, { event: false }])(
    'rejects unsupported target %j',
    (params) => {
      expect(() => desktopTaskLink(request(params))).toThrow();
    }
  );
  it('does not reinterpret the ordinary Command Center action', () => {
    expect(desktopTaskLink({ command: 'open-command-center', source: 'menu' })).toBeNull();
  });
  it('rejects malformed task identities and parameter containers', () => {
    expect(() =>
      desktopTaskLink({
        command: 'open-command-center',
        source: 'deep-link',
        payload: { deepLink: { resource: 'task', resourceId: '' } },
      })
    ).toThrow();
    expect(() =>
      desktopTaskLink({
        command: 'open-command-center',
        source: 'deep-link',
        payload: { deepLink: { resource: 'task', resourceId: 'task-exact', params: [] } },
      })
    ).toThrow();
  });
});

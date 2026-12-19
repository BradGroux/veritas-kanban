import { useState } from 'react';
import { MultiSelect, Select, Button } from '@mantine/core';
import { isEligibleTaskPerson, type TaskAssignment } from '@veritas-kanban/shared';
import { belongsHere, useTaskPeople } from '@/hooks/useTaskPeople';

export function TaskPeople({
  assignment,
  readOnly,
  onChange,
}: {
  assignment?: TaskAssignment | null;
  readOnly?: boolean;
  onChange: (value: TaskAssignment | null) => void;
}) {
  const [opened, setOpened] = useState(!!assignment);
  const { workspace, people, loading, failed } = useTaskPeople(opened);
  if (!assignment && (readOnly || !workspace)) return null;
  const options = (kind: 'assignee' | 'reviewer' | 'watcher') =>
    Array.from(people.values()).filter((person) => isEligibleTaskPerson(person.role, kind));
  const local = assignment && belongsHere(assignment, workspace) ? assignment : null;
  const watchers = local?.watcherIds ?? [];
  const stale =
    assignment &&
    (!local ||
      (local.assigneeId && !options('assignee').some((p) => p.value === local.assigneeId)) ||
      (local.reviewerId && !options('reviewer').some((p) => p.value === local.reviewerId)) ||
      watchers.some((id) => !people.has(id)));
  function change(patch: Partial<TaskAssignment>) {
    if (!workspace || readOnly || stale) return;
    const { assigneeId, reviewerId, watcherIds } = { ...local, ...patch };
    onChange(
      assigneeId || reviewerId || watcherIds?.length
        ? {
            workspaceId: workspace.id,
            workspaceCreatedAt: workspace.createdAt,
            assigneeId,
            reviewerId,
            watcherIds: watcherIds?.length ? watcherIds : undefined,
          }
        : null
    );
  }
  return (
    <details open={opened} onToggle={(event) => setOpened(event.currentTarget.open)}>
      <summary className="cursor-pointer text-sm font-medium">People</summary>
      {opened && (
        <div className="mt-3 space-y-3">
          {loading ? (
            <p>Loading people…</p>
          ) : failed || !workspace ? (
            <p>Workspace members unavailable.</p>
          ) : stale ? (
            <div className="space-y-2">
              <p>Some assignments no longer match this workspace.</p>
              {!readOnly &&
                local?.reviewerId &&
                !options('reviewer').some((p) => p.value === local.reviewerId) &&
                (!local.assigneeId ||
                  options('assignee').some((p) => p.value === local.assigneeId)) &&
                watchers.every((id) => people.has(id)) && (
                  <Select
                    label="Replace unavailable reviewer"
                    placeholder="Choose reviewer"
                    data={options('reviewer')}
                    onChange={(id) => {
                      if (id) onChange({ ...local, reviewerId: id });
                    }}
                  />
                )}
              {!readOnly && (
                <Button variant="light" onClick={() => onChange(null)}>
                  Clear assignments
                </Button>
              )}
            </div>
          ) : (
            <>
              <Select
                label="Owner"
                placeholder="Unassigned"
                clearable
                searchable
                disabled={readOnly}
                data={options('assignee')}
                value={local?.assigneeId ?? null}
                onChange={(value) => change({ assigneeId: value ?? undefined })}
              />
              <Select
                label="Reviewer"
                placeholder="Optional"
                clearable
                searchable
                disabled={readOnly}
                data={options('reviewer')}
                value={local?.reviewerId ?? null}
                onChange={(value) => change({ reviewerId: value ?? undefined })}
              />
              <MultiSelect
                label="Watchers"
                placeholder="Optional"
                searchable
                disabled={readOnly}
                data={options('watcher')}
                value={watchers}
                onChange={(value) => change({ watcherIds: value })}
              />
            </>
          )}
        </div>
      )}
    </details>
  );
}

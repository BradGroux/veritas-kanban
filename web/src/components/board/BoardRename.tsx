import { createContext, useContext, useState, useRef } from 'react';
import type { Task } from '@veritas-kanban/shared';
import { useUpdateTask } from '@/hooks/useTasks';
import { useLiveAnnouncer } from '@/components/shared/LiveAnnouncer';

export const RenameContext = createContext<{ task: Task; close: () => void } | null>(null);
export function InlineTitle({ id, children }: { id: string; children: React.ReactNode }) {
  const edit = useContext(RenameContext);
  return edit?.task.id === id ? <RenameInput {...edit} /> : children;
}

function RenameInput({ task, close }: { task: Task; close: () => void }) {
  const [title, setTitle] = useState(task.title);
  const saving = useRef(false);
  const mutation = useUpdateTask(task.id);
  const { announce } = useLiveAnnouncer();
  function finish() {
    close();
    requestAnimationFrame(() =>
      document.querySelector<HTMLElement>('[data-task-id="' + CSS.escape(task.id) + '"]')?.focus()
    );
  }
  function save() {
    if (!title.trim() || saving.current) return;
    if (title.trim() === task.title) {
      finish();
      return;
    }
    saving.current = true;
    mutation.mutate(
      { id: task.id, baseRevision: task.revision ?? 1, input: { title: title.trim() } },
      {
        onSuccess: () => {
          announce('Renamed task to ' + title.trim());
          finish();
        },
        onSettled: () => {
          saving.current = false;
        },
      }
    );
  }
  return (
    <div
      className="min-w-0 space-y-1"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.nativeEvent.isComposing || e.keyCode === 229 || saving.current) return;
        if (e.key === 'Escape') {
          e.preventDefault();
          finish();
        }
      }}
    >
      <input
        autoFocus
        aria-label="Rename task"
        maxLength={200}
        className="w-full rounded border border-border bg-background p-1 text-sm"
        value={title}
        readOnly={mutation.isPending}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setTitle(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) {
            e.preventDefault();
            save();
          }
        }}
      />
      <div className="flex flex-wrap gap-2 text-sm">
        <button
          type="button"
          className="px-2 py-1 font-medium text-primary"
          onClick={save}
          disabled={mutation.isPending || !title.trim()}
        >
          Save title
        </button>
        <button type="button" className="px-2 py-1" disabled={mutation.isPending} onClick={finish}>
          Cancel
        </button>
      </div>
      {mutation.isError && (
        <p role="alert">Could not rename. Review the latest task and your permissions.</p>
      )}
    </div>
  );
}

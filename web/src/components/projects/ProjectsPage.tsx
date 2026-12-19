import { useState } from 'react';
import { useIdentity } from '@/hooks/useIdentity';
import { IssueImportDialog } from './IssueImportDialog';
import { Pin, PinOff, ArrowRight } from 'lucide-react';
import { PrimaryPageShell } from '@/components/layout/PrimaryPageShell';
import { useProjectContext } from '@/contexts/ProjectContext';
import { ProjectMark } from './ProjectSwitcher';
import { useProjects } from '@/hooks/useProjects';
import type { ViewComponentProps } from '@/lib/views';

export default function ProjectsPage({ onBack }: ViewComponentProps) {
  const state = useProjectContext();
  const [importing, setImporting] = useState(false);
  const canImport = useIdentity().hasPermission('task:write');
  const { refetch } = useProjects();
  if (!state) return null;
  return (
    <PrimaryPageShell
      title="Projects"
      subtitle="Pin a project for quick access. Each board remembers your view on this device."
      onBack={onBack}
      actions={
        <div className="flex flex-wrap gap-2">
          {canImport && (
            <button
              type="button"
              className="rounded-md bg-primary-action px-3 py-2 text-sm font-medium text-white"
              onClick={() => setImporting(true)}
            >
              Offline import
            </button>
          )}
          <button
            className="rounded-md bg-muted px-3 py-2 text-sm font-medium"
            disabled={state.pending}
            onClick={() => void state.select(null)}
          >
            All projects
          </button>
        </div>
      }
    >
      {canImport && importing && <IssueImportDialog close={() => setImporting(false)} />}
      {state.loading ? (
        <p role="status">Loading projects…</p>
      ) : state.failed ? (
        <p role="alert">
          Could not load projects.{' '}
          <button className="underline" onClick={() => void refetch()}>
            Retry
          </button>
        </p>
      ) : !state.projects.length ? (
        <p>Add a project to a task to group related work here.</p>
      ) : null}
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {[...state.projects]
          .sort((a, b) => Number(state.pins.includes(b.id)) - Number(state.pins.includes(a.id)))
          .map((p) => {
            const pinned = state.pins.includes(p.id);
            const Icon = pinned ? PinOff : Pin;
            return (
              <article
                key={p.id}
                className="flex min-w-0 flex-col gap-3 rounded-xl border border-border bg-card p-4"
              >
                <div className="flex items-center gap-3">
                  <ProjectMark project={p} />
                  <h2 className="min-w-0 flex-1 break-words font-semibold">{p.label}</h2>
                  <button
                    type="button"
                    className="grid size-10 shrink-0 place-items-center rounded-lg hover:bg-muted"
                    disabled={!state.personal}
                    aria-pressed={pinned}
                    aria-label={(pinned ? 'Unpin ' : 'Pin ') + p.label}
                    onClick={() => state.togglePin(p.id)}
                  >
                    <Icon aria-hidden size={16} />
                  </button>
                </div>
                {p.description && (
                  <details className="text-sm text-muted-foreground">
                    <summary className="cursor-pointer">Project guide</summary>
                    <p className="mt-2 whitespace-pre-line break-words">{p.description}</p>
                  </details>
                )}
                <button
                  className="mt-auto flex min-h-10 items-center gap-2 self-start text-sm font-semibold text-primary"
                  aria-label={'Open ' + p.label}
                  disabled={state.pending}
                  onClick={() => void state.select(p.id)}
                >
                  Open board <ArrowRight size={16} aria-hidden />
                </button>
              </article>
            );
          })}
      </div>
    </PrimaryPageShell>
  );
}

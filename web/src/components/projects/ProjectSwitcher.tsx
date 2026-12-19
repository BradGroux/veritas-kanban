import { Menu } from '@mantine/core';
import { Layers, Folder, Files, BookOpen, ChevronDown, Pin } from 'lucide-react';
import type { ProjectConfig } from '@veritas-kanban/shared';
import { useProjectContext } from '@/contexts/ProjectContext';
import { useView } from '@/contexts/ViewContext';
import { AVAILABLE_PROJECT_COLORS } from '@/hooks/useProjects';

export function ProjectMark({ project }: { project?: ProjectConfig }) {
  const n = Array.from(project?.id ?? '').reduce((acc, c) => (acc * 31 + c.charCodeAt(0)) >>> 0, 0);
  const Icon = project ? ([Folder, Files, BookOpen, Layers][n % 4] ?? Folder) : Layers;
  const color =
    AVAILABLE_PROJECT_COLORS.find((c) => c.value === project?.color) ??
    AVAILABLE_PROJECT_COLORS[n % AVAILABLE_PROJECT_COLORS.length];
  return (
    <span
      className={
        'inline-grid size-7 shrink-0 place-items-center rounded-md ' +
        (project ? color?.value : 'bg-muted')
      }
    >
      <Icon className="size-4" aria-hidden />
    </span>
  );
}

export function ProjectSwitcher() {
  const state = useProjectContext();
  const { setView } = useView();
  if (!state) return null;
  const selected = state.projects.find((p) => p.id === state.current);
  const name = selected?.label ?? (state.current ? 'Project filter' : 'All projects');
  return (
    <Menu position="bottom-start" width={240} shadow="md" withinPortal>
      <Menu.Target>
        <button
          type="button"
          className="desktop-no-drag flex min-w-0 shrink items-center gap-1 rounded-md p-1 text-sm font-medium hover:bg-muted"
          aria-label={'Switch project, ' + name}
          disabled={state.pending}
        >
          <ProjectMark project={selected} />
          <span className="hidden max-w-32 truncate xl:inline">{name}</span>
          <ChevronDown aria-hidden className="hidden size-3 xl:block" />
        </button>
      </Menu.Target>
      <Menu.Dropdown>
        <Menu.Item onClick={() => void state.select(null)}>All projects</Menu.Item>
        <div className="max-h-[48vh] overflow-y-auto">
          {[...state.projects]
            .sort((a, b) => Number(state.pins.includes(b.id)) - Number(state.pins.includes(a.id)))
            .map((p) => (
              <Menu.Item
                key={p.id}
                leftSection={<ProjectMark project={p} />}
                rightSection={
                  state.pins.includes(p.id) ? <Pin size={14} aria-label="Pinned" /> : null
                }
                onClick={() => void state.select(p.id)}
              >
                <span className="break-all">{p.label}</span>
              </Menu.Item>
            ))}
        </div>
        <Menu.Divider />
        <Menu.Item onClick={() => setView('projects')} rightSection={<kbd>Alt Shift P</kbd>}>
          Projects
        </Menu.Item>
      </Menu.Dropdown>
    </Menu>
  );
}

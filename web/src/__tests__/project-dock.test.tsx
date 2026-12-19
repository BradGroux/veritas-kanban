import { cleanup, render, fireEvent, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { DesktopShellProvider, useDesktopShell } from '@/components/layout/DesktopShellContext';
import { ProjectProvider, useProjectContext, useRememberBoard } from '@/contexts/ProjectContext';

vi.mock('@/contexts/PersonalPreferences', () => ({ usePreferenceScope: () => 'dock-test' }));
vi.mock('@/hooks/useProjects', () => {
  const data: never[] = [];
  return { useProjects: () => ({ data }) };
});
vi.mock('@/contexts/ViewContext', () => ({ useView: () => ({ view: 'board' }) }));
vi.mock('@/hooks/useToast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

function Board() {
  const { bottomPanel, openBottomPanel, leftRailOpen } = useDesktopShell();
  useRememberBoard(
    { search: '', project: null, type: null, agent: null },
    'cards',
    { field: 'id', descending: false },
    null
  );
  return (
    <button onClick={() => openBottomPanel('board-chat')}>
      {bottomPanel ?? (leftRailOpen ? 'rail' : 'collapsed')}
    </button>
  );
}
function ProjectBoard() {
  const project = useProjectContext();
  return project?.saved ? <Board key={project.boardKey} /> : null;
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();

  window.history.replaceState(null, '', '/');
  delete document.documentElement.dataset.client;
});
it('restores a saved rail once and lets chat take its place on a compact desktop', () => {
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  });
  vi.stubGlobal('veritasDesktop', {});
  vi.stubGlobal('innerWidth', 1180);
  localStorage.setItem(
    'vk.project.v1.dock-test.board.null',
    JSON.stringify({
      filters: { project: null, type: null, agent: null },
      layout: 'cards',
      sort: { field: 'id', descending: false },
      stage: null,
      scroll: 52,
      rail: true,
    })
  );
  render(
    <DesktopShellProvider>
      <ProjectProvider>
        <main id="main-content">
          <ProjectBoard />
        </main>
      </ProjectProvider>
    </DesktopShellProvider>
  );
  const main = screen.getByRole('main');
  expect(main.scrollTop).toBe(52);
  main.scrollTop = 100;
  fireEvent.click(screen.getByRole('button', { name: 'rail' }));
  expect(screen.getByRole('button').textContent).toBe('board-chat');
  expect(main.scrollTop).toBe(100);
});

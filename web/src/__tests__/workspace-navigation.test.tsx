import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { UiModal, useWorkspaceDestination } from '@/components/ui/UiOverlay';
import { WorkspaceHost } from '@/components/ui/WorkspacePage';
import { renderWithProviders } from './test-utils';

function CurrentPage() {
  return <output>{useWorkspaceDestination() ?? 'board'}</output>;
}
function Workspace() {
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const [settings, setSettings] = useState(true);
  const [details, setDetails] = useState(false);
  return (
    <WorkspaceHost.Provider value={host}>
      <CurrentPage />
      <button onClick={() => window.dispatchEvent(new CustomEvent('veritas:leave-page'))}>
        Board
      </button>
      <main>
        <div ref={setHost} />
      </main>
      <UiModal
        opened={settings}
        destination="settings"
        onClose={() => setSettings(false)}
        title="Settings"
      >
        <button onClick={() => setDetails(true)}>Review</button>
        <UiModal opened={details} title="Details" onClose={() => setDetails(false)}>
          Example
        </UiModal>
      </UiModal>
    </WorkspaceHost.Provider>
  );
}

afterEach(cleanup);
describe('In-window navigation', () => {
  it('uses the main page and restores the previous destination with Escape and Back', () => {
    renderWithProviders(<Workspace />);
    const main = within(screen.getByRole('main'));
    expect(main.getByRole('heading', { name: 'Settings' })).toBeDefined();
    fireEvent.click(main.getByText('Review'));
    expect(main.getByRole('heading', { name: 'Details' })).toBeDefined();
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByRole('status').textContent).toBe('settings');
    fireEvent.click(main.getByRole('button', { name: 'Back' }));
    expect(screen.getByRole('status').textContent).toBe('board');
  });
  it('leaves all nested pages when navigating to a sidebar route', () => {
    renderWithProviders(<Workspace />);
    fireEvent.click(screen.getByText('Review'));
    fireEvent.click(screen.getByText('Board'));
    expect(screen.getByRole('main').querySelector('[data-workspace-page]')).toBeNull();
  });
});

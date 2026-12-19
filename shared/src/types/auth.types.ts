export interface DesktopSetupDataCounts {
  tasks: number;
  squadMessages: number;
  telemetryEvents: number;
  workflowDefinitions: number;
  workflowRuns: number;
}

export interface DesktopSetupContext {
  storageMode: 'sqlite';
  hasExistingData: boolean;
  counts: DesktopSetupDataCounts;
}

export interface AuthStatus {
  /** Resolved membership for a signed-in team browser, never a client-selected store. */
  team?: { workspaceId: string; userId: string; role: string; createdAt: string };
  needsSetup: boolean;
  authenticated: boolean;
  sessionExpiry: string | null;
  authEnabled: boolean;
  openaiSignInEnabled?: boolean;
  setupContext?: DesktopSetupContext;
}

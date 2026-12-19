import type {
  PlaybookDraft,
  PlaybookRecord,
  WorkflowDefinition,
  LaunchRecommendationsResponse,
  WorkflowOutputTarget,
  WorkflowPipelineSummary,
  WorkflowSchedule,
  WorkflowStep,
  WorkflowSkillAuditSummary,
  AgentBudgetPolicy,
  WorkflowAccess,
  WorkflowRun,
} from '@veritas-kanban/shared';
import { API_BASE, apiFetch } from './helpers';

export type WorkflowRecipeInputType = 'text' | 'textarea' | 'select' | 'boolean';
export type WorkflowLintSeverity = 'error' | 'warning' | 'info';
export type WorkflowLintCategory =
  | 'definition'
  | 'input'
  | 'context'
  | 'permission'
  | 'policy'
  | 'secret'
  | 'skill'
  | 'pipeline'
  | 'client'
  | 'output'
  | 'schedule';

export interface WorkflowSummary {
  manualPlaybook?: boolean;
  id: string;
  name: string;
  version: number;
  description: string;
  agents?: Array<{ id: string; name: string; role?: string }>;
  steps?: Array<{ id: string; name: string }>;
  activeRunCount?: number;
}

export interface WorkflowRecipeInput {
  id: string;
  label: string;
  type: WorkflowRecipeInputType;
  required: boolean;
  defaultValue?: string | boolean;
  placeholder?: string;
  helpText?: string;
  options?: Array<{ value: string; label: string }>;
}

export interface WorkflowRecipe {
  id: string;
  name: string;
  description: string;
  tags: string[];
  inputs: WorkflowRecipeInput[];
  defaultOutputTargets: WorkflowOutputTarget[];
  schedule?: WorkflowSchedule;
}

export interface WorkflowLintMessage {
  id: string;
  severity: WorkflowLintSeverity;
  category: WorkflowLintCategory;
  path: string;
  message: string;
  remediation: string;
}

export interface WorkflowLintResult {
  ok: boolean;
  yaml?: string;
  messages: WorkflowLintMessage[];
  summary: {
    errors: number;
    warnings: number;
    info: number;
  };
}

export interface WorkflowDryRunCheck {
  id: string;
  label: string;
  status: 'pass' | 'warn' | 'fail';
  detail: string;
}

export interface WorkflowDryRunResult extends WorkflowLintResult {
  status: 'ready' | 'attention' | 'blocked';
  canRun: boolean;
  checks: WorkflowDryRunCheck[];
  skillAudit?: WorkflowSkillAuditSummary;
  pipelineSummary?: WorkflowPipelineSummary;
  workflow?: WorkflowDefinition;
}

export interface WorkflowAuthoringContext {
  taskId?: string;
  clientMode?: 'local' | 'remote' | 'cloud';
  availableSecrets?: string[];
  now?: string;
}

export interface WorkflowRecipeMaterialization {
  recipe: WorkflowRecipe;
  workflow: WorkflowDefinition;
  yaml: string;
  missingInputs: string[];
  lint: WorkflowLintResult;
  preview: {
    steps: Array<{ id: string; name: string; type: WorkflowStep['type']; agent?: string }>;
    pipeline?: WorkflowPipelineSummary;
    outputTargets: WorkflowOutputTarget[];
    schedule?: WorkflowSchedule;
  };
}

export type WorkflowRunStartResponse = WorkflowRun;

export interface WorkflowLaunchRecommendationParams {
  workflowId?: string;
  taskId?: string;
  project?: string;
  taskType?: string;
  cwd?: string;
  verificationGates?: string[];
}

function unwrapData<T>(value: T | { data: T }): T {
  if (value && typeof value === 'object' && 'data' in value) {
    return (value as { data: T }).data;
  }
  return value as T;
}

export const workflowsApi = {
  revisePlaybook: (
    id: string,
    change:
      | { action: 'save'; draft: PlaybookDraft; expectedRevision: number }
      | { action: 'publish'; summary: string; expectedRevision: number }
  ) =>
    apiFetch<PlaybookRecord>(
      API_BASE + '/workflows/playbooks/' + encodeURIComponent(id) + '/revisions',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(change),
      }
    ),
  createPlaybook: (draft: PlaybookDraft) =>
    apiFetch<{ id: string; playbook: PlaybookRecord }>(API_BASE + '/workflows/playbooks/drafts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ draft }),
    }),
  list: async (): Promise<WorkflowSummary[]> => {
    const response = await apiFetch<WorkflowSummary[] | { data: WorkflowSummary[] }>(
      `${API_BASE}/workflows`
    );
    return unwrapData(response);
  },

  get: async (workflowId: string): Promise<WorkflowDefinition> => {
    const response = await apiFetch<WorkflowDefinition | { data: WorkflowDefinition }>(
      `${API_BASE}/workflows/${encodeURIComponent(workflowId)}`
    );
    return unwrapData(response);
  },

  listRuns: async (
    filters: { workflowId?: string; taskId?: string } = {}
  ): Promise<WorkflowRun[]> => {
    const query = new URLSearchParams();
    if (filters.workflowId) query.set('workflowId', filters.workflowId);
    if (filters.taskId) query.set('taskId', filters.taskId);
    const suffix = query.toString() ? `?${query.toString()}` : '';
    return apiFetch<WorkflowRun[]>(`${API_BASE}/workflows/runs${suffix}`);
  },

  getRun: async (runId: string): Promise<WorkflowRun> => {
    return apiFetch<WorkflowRun>(`${API_BASE}/workflows/runs/${encodeURIComponent(runId)}`);
  },

  gateDecision: (runId: string, stepId: string, action: 'approve' | 'reject', revision: number) =>
    apiFetch<WorkflowRun>(
      API_BASE +
        '/workflows/runs/' +
        encodeURIComponent(runId) +
        '/steps/' +
        encodeURIComponent(stepId) +
        '/' +
        action,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expectedRevision: revision }),
      }
    ),
  publishedSteps: async (id: string, version: number) => {
    const { draft } = await apiFetch<{ draft: PlaybookDraft }>(
      API_BASE + '/workflows/playbooks/' + encodeURIComponent(id) + '/export?version=' + version
    );
    return {
      id,
      name: draft.name,
      version,
      steps: draft.steps.map((step, i) => ({
        id: 'review-' + (i + 1),
        name: step.name,
        type: 'gate',
        on_false: { escalate_to: 'human' },
      })),
    };
  },
  resumeRun: async (runId: string): Promise<WorkflowRun> => {
    return apiFetch<WorkflowRun>(`${API_BASE}/workflows/runs/${encodeURIComponent(runId)}/resume`, {
      method: 'POST',
    });
  },

  access: async (workflowId: string): Promise<WorkflowAccess> => {
    const response = await apiFetch<WorkflowAccess | { data: WorkflowAccess }>(
      `${API_BASE}/workflows/${encodeURIComponent(workflowId)}/access`
    );
    return unwrapData(response);
  },

  create: async (workflow: WorkflowDefinition): Promise<{ success: true; workflowId: string }> =>
    apiFetch(`${API_BASE}/workflows`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(workflow),
    }),

  update: async (
    workflowId: string,
    workflow: WorkflowDefinition,
    expectedVersion: number
  ): Promise<{ success: true; version: number }> =>
    apiFetch(`${API_BASE}/workflows/${encodeURIComponent(workflowId)}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-Resource-Revision': String(expectedVersion),
      },
      body: JSON.stringify(workflow),
    }),

  startRun: async (
    workflowId: string,
    options: {
      taskId?: string;
      budget?: AgentBudgetPolicy;
      context?: Record<string, unknown>;
    } = {}
  ): Promise<WorkflowRun> => {
    const response = await apiFetch<WorkflowRun | { data: WorkflowRun }>(
      `${API_BASE}/workflows/${encodeURIComponent(workflowId)}/runs`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(options),
      }
    );
    return unwrapData(response);
  },

  recipes: async (): Promise<WorkflowRecipe[]> => {
    const response = await apiFetch<WorkflowRecipe[] | { data: WorkflowRecipe[] }>(
      `${API_BASE}/workflows/recipes`
    );
    return unwrapData(response);
  },

  materializeRecipe: async (
    recipeId: string,
    inputs: Record<string, unknown>,
    context?: WorkflowAuthoringContext
  ): Promise<WorkflowRecipeMaterialization> => {
    const response = await apiFetch<
      WorkflowRecipeMaterialization | { data: WorkflowRecipeMaterialization }
    >(`${API_BASE}/workflows/recipes/${encodeURIComponent(recipeId)}/materialize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ inputs, context }),
    });
    return unwrapData(response);
  },

  lint: async (input: {
    workflow?: WorkflowDefinition;
    yaml?: string;
    context?: WorkflowAuthoringContext;
  }): Promise<WorkflowLintResult> =>
    apiFetch<WorkflowLintResult>(`${API_BASE}/workflows/authoring/lint`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    }),

  dryRun: async (input: {
    workflow?: WorkflowDefinition;
    yaml?: string;
    context?: WorkflowAuthoringContext;
  }): Promise<WorkflowDryRunResult> =>
    apiFetch<WorkflowDryRunResult>(`${API_BASE}/workflows/authoring/dry-run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    }),

  renderYaml: async (workflow: WorkflowDefinition): Promise<{ yaml: string }> =>
    apiFetch<{ yaml: string }>(`${API_BASE}/workflows/authoring/yaml`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workflow }),
    }),

  launchRecommendations: async (
    params: WorkflowLaunchRecommendationParams
  ): Promise<LaunchRecommendationsResponse> => {
    const query = new URLSearchParams();
    if (params.workflowId) query.set('workflowId', params.workflowId);
    if (params.taskId) query.set('taskId', params.taskId);
    if (params.project) query.set('project', params.project);
    if (params.taskType) query.set('taskType', params.taskType);
    if (params.cwd) query.set('cwd', params.cwd);
    if (params.verificationGates?.length) {
      query.set('verificationGates', params.verificationGates.join(','));
    }
    const suffix = query.toString() ? `?${query.toString()}` : '';
    const response = await apiFetch<
      LaunchRecommendationsResponse | { data: LaunchRecommendationsResponse }
    >(`${API_BASE}/workflows/launch-recommendations${suffix}`);
    return unwrapData(response);
  },
};

import { useQuery } from '@tanstack/react-query';
import { apiFetch } from '@/lib/api/helpers';
import { helperChoice } from '@/lib/helper-choice';
import { executableChoice, type HelperContext } from '@veritas-kanban/shared';
import { useState, useRef, useEffect, useMemo } from 'react';
import { UiModal as Modal, OverlayFooter } from '@/components/ui/UiOverlay';
import { UiAction } from '@/components/ui/UiVocabulary';
import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Code,
  Group,
  Paper,
  Select,
  Stack,
  Text,
  TextInput,
  Textarea,
  Tooltip,
} from '@mantine/core';
import { useConfig } from '@/hooks/useConfig';
import {
  useAgentStatus,
  useStartAgent,
  useStopAgent,
  useSendMessage,
  useAgentStream,
  useAgentAttempts,
  useAgentLog,
} from '@/hooks/useAgent';
import { useResolveAgent } from '@/hooks/useRouting';
import {
  Play,
  Square,
  Send,
  Bot,
  Loader2,
  Terminal,
  AlertCircle,
  Wifi,
  WifiOff,
  History,
  RotateCcw,
  CheckCircle2,
  XCircle,
  Clock,
  ShieldAlert,
} from 'lucide-react';
import { evaluateTaskReadiness } from '@veritas-kanban/shared';
import type { Task, AgentType, AttemptStatus } from '@veritas-kanban/shared';
import { cn } from '@/lib/utils';
import { sanitizeText } from '@/lib/sanitize';
import FeatureErrorBoundary from '@/components/shared/FeatureErrorBoundary';
import { useIdentity } from '@/hooks/useIdentity';
import { useToast } from '@/hooks/useToast';
import { clientAllowsLocalAgentControls } from '@/lib/client-policy';
import { RunSessionSharesSection } from './RunSessionSharesSection';

interface AgentPanelProps {
  task: Task;
  executionState?: string;
  readOnly?: boolean;
  selected?: string | null;
  select?: (id: string | null) => void;
  onPlan?: () => void;
  onResults?: (id: string | null) => void;
  onOpenTimeline?: (attemptId?: string) => void;
}

const attemptStatusIcons: Record<AttemptStatus, React.ReactNode> = {
  pending: <Clock className="h-3 w-3 text-muted-foreground" />,
  running: <Loader2 className="h-3 w-3 text-blue-500 animate-spin" />,
  complete: <CheckCircle2 className="h-3 w-3 text-green-500" />,
  failed: <XCircle className="h-3 w-3 text-red-500" />,
};

const attemptStatusColors: Record<AttemptStatus | 'idle', string> = {
  idle: 'gray',
  pending: 'gray',
  running: 'blue',
  complete: 'green',
  failed: 'red',
};

export function AgentPanel({
  task,
  executionState,
  readOnly,
  selected,
  select,
  onPlan,
  onResults,
  onOpenTimeline,
}: AgentPanelProps) {
  const { data: config } = useConfig();
  const {
    data: agentStatus,
    error: agentStatusError,
    isFetching: isAgentStatusFetching,
  } = useAgentStatus(task.id);
  const { outputs, isConnected, isRunning, clearOutputs } = useAgentStream(
    task.id,
    agentStatus?.attemptId
  );
  const { data: attempts, refetch: refetchAttempts } = useAgentAttempts(task.id);
  const { data: routingResult } = useResolveAgent(task.id);
  const { authContext, hasPermission } = useIdentity();
  const { toast } = useToast();

  const startAgent = useStartAgent();
  const stopAgent = useStopAgent();
  const sendMessage = useSendMessage();

  const [selectedAgent, setSelectedAgent] = useState<AgentType | undefined>();
  const [selectedModel, setSelectedModel] = useState<string | undefined>();
  const [message, setMessage] = useState('');
  const [autoScroll, setAutoScroll] = useState(true);
  const [localSelection, setLocalSelection] = useState<string | null>(null);
  const selection = selected === undefined ? localSelection : selected;
  const viewingAttemptId = selection === task.attempt?.id ? null : selection;
  const setViewingAttemptId = select ?? setLocalSelection;
  const [stopDialogOpen, setStopDialogOpen] = useState(false);
  const stopInFlight = useRef(false);
  const [isStopping, setIsStopping] = useState(false);
  const [stopError, setStopError] = useState<string | null>(null);
  const [readinessOverrideOpen, setReadinessOverrideOpen] = useState(false);
  const [readinessOverrideReason, setReadinessOverrideReason] = useState('');
  const startInFlight = useRef(false);
  const [isStarting, setIsStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const startErrorRef = useRef<HTMLParagraphElement | null>(null);

  useEffect(() => {
    if (startError) {
      startErrorRef.current?.focus({ preventScroll: true });
      startErrorRef.current?.scrollIntoView({ block: 'center', behavior: 'instant' });
    }
  }, [startError]);

  const models = ['sonnet', 'opus', 'haiku'];

  const outputRef = useRef<HTMLDivElement>(null);

  // Fetch log for historical attempt
  const { data: attemptLog, isLoading: isLoadingLog } = useAgentLog(
    viewingAttemptId ? task.id : undefined,
    viewingAttemptId || undefined
  );

  // Get enabled agents
  const enabledAgents = config?.agents.filter(executableChoice) || [];
  const defaultAgent = config?.defaultAgent;
  const scope = useQuery({
    queryKey: [
      'helper-context',
      task.id,
      task.project,
      task.revision,
      authContext?.workspaceId,
      authContext?.userId,
      authContext?.role,
    ],
    enabled:
      !viewingAttemptId && hasPermission('task:read') && hasPermission('agent:read') && !!config,
    queryFn: ({ signal }) =>
      apiFetch<HelperContext>('/api/tasks/' + encodeURIComponent(task.id) + '/helper-context', {
        signal,
        cache: 'no-store',
      }),
    gcTime: 0,
    retry: false,
    refetchInterval: 30000,
  });
  const context =
    scope.isError || scope.isPaused || !hasPermission('agent:read') || !hasPermission('task:read')
      ? undefined
      : scope.data;
  const choices = enabledAgents.map((agent) => ({
    agent,
    choice: helperChoice(task, agent, config!, context, routingResult ?? undefined),
  }));
  const agentOptions = choices.map(({ agent, choice }) => ({
    disabled: !!choice.blocked,
    value: agent.type,
    label: `${agent.name}${agent.type === defaultAgent ? ' (default)' : ''}${choice.blocked ? ' · ' + choice.blocked : choice.signal?.working ? ' · busy' : ''}`,
  }));
  const modelOptions = models.map((model) => ({ value: model, label: model }));
  const resolvedAgent =
    selectedAgent ||
    (task.agent && task.agent !== 'auto' ? task.agent : undefined) ||
    routingResult?.agent ||
    defaultAgent;
  const readinessSummary = useMemo(
    () =>
      evaluateTaskReadiness(task, {
        isCodeTask: task.type === 'code',
        selectedAgent: resolvedAgent,
      }),
    [task, resolvedAgent]
  );

  // Auto-scroll to bottom
  useEffect(() => {
    if (autoScroll && outputRef.current) {
      outputRef.current.scrollTop = outputRef.current.scrollHeight;
    }
  }, [outputs, autoScroll]);

  // Handle scroll to detect user scroll up
  const handleScroll = () => {
    if (!outputRef.current) return;
    const { scrollTop, scrollHeight, clientHeight } = outputRef.current;
    const isAtBottom = scrollHeight - scrollTop - clientHeight < 50;
    setAutoScroll(isAtBottom);
  };

  const startAgentRun = async (overrideReason?: string) => {
    if (startInFlight.current || !canStart) return;
    startInFlight.current = true;
    setIsStarting(true);
    setStartError(null);
    clearOutputs();
    setViewingAttemptId(null); // Switch back to live view
    try {
      await startAgent.mutateAsync({
        taskId: task.id,
        agent: resolvedAgent,
        ...(overrideReason ? { overrideReason } : {}),
      });
      refetchAttempts();
      setReadinessOverrideOpen(false);
      setReadinessOverrideReason('');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unable to start the agent.';
      setStartError(message);
      if (!overrideReason) {
        toast({ title: 'Agent not started', description: message, variant: 'destructive' });
      }
    } finally {
      startInFlight.current = false;
      setIsStarting(false);
    }
  };

  const closeReadinessOverride = () => {
    if (!startInFlight.current) {
      setReadinessOverrideOpen(false);
      setStartError(null);
    }
  };

  const handleStart = () => {
    if (startInFlight.current || !canStart) return;
    setStartError(null);
    if (!readinessSummary.ready) {
      setReadinessOverrideOpen(true);
      return;
    }

    startAgentRun();
  };

  const handleReadinessOverride = () => {
    const reason = readinessOverrideReason.trim();
    if (reason.length < 8) return;
    startAgentRun(reason);
  };

  const closeStopDialog = () => {
    if (!stopInFlight.current) {
      setStopDialogOpen(false);
      setStopError(null);
    }
  };

  const handleStop = async () => {
    if (stopInFlight.current || !canControlAgent || !canStop || !agentStatus?.attemptId) return;
    stopInFlight.current = true;
    setIsStopping(true);
    setStopError(null);
    try {
      await stopAgent.mutateAsync({ taskId: task.id, attemptId: agentStatus.attemptId });
      setStopDialogOpen(false);
    } catch (error) {
      setStopError(error instanceof Error ? error.message : 'Unable to stop the agent.');
    } finally {
      stopInFlight.current = false;
      setIsStopping(false);
    }
  };

  const handleSendMessage = (e: React.FormEvent) => {
    e.preventDefault();
    if (!message.trim() || !canSendMessage || !agentStatus?.attemptId) return;

    sendMessage.mutate(
      {
        taskId: task.id,
        attemptId: agentStatus.attemptId,
        message: message.trim(),
      },
      {
        onSuccess: (result) => {
          if (result.delivered) {
            setMessage('');
            return;
          }
          toast({
            title: 'Message not delivered',
            description: result.note,
            variant: 'destructive',
          });
        },
        onError: (error) => {
          toast({
            title: 'Message not delivered',
            description: error instanceof Error ? error.message : 'Unknown error',
            variant: 'destructive',
          });
        },
      }
    );
  };

  // Check if we can start an agent
  const canControlAgent =
    !readOnly &&
    !viewingAttemptId &&
    clientAllowsLocalAgentControls(authContext) &&
    hasPermission('agent:write');
  // The polled status is authoritative once it settles. While a realtime start
  // signal refreshes a stale idle snapshot, preserve the stream's running state.
  const isAgentRunning = agentStatus?.running === true || (isAgentStatusFetching && isRunning);
  const currentAttemptStatus: AttemptStatus | 'idle' = isAgentRunning
    ? 'running'
    : (task.attempt?.status ?? 'idle');
  const selectedChoice = choices.find((c) => c.agent.type === resolvedAgent);
  const provider = selectedChoice?.agent;
  const fit = selectedChoice?.choice;
  const queued = task.attempt?.status === 'pending' || executionState === 'queued';
  const waiting =
    executionState === 'waiting' ||
    executionState === 'working' ||
    task.status === 'blocked' ||
    task.attempt?.status === 'running';
  const canStart =
    provider &&
    !fit?.blocked &&
    !waiting &&
    !queued &&
    !agentStatusError &&
    canControlAgent &&
    task.git?.worktreePath &&
    !isAgentRunning;
  const stopControl = agentStatus?.controls?.controls.find((control) => control.action === 'stop');
  const messageControl = agentStatus?.controls?.controls.find(
    (control) => control.action === 'message'
  );
  const statusErrorReason =
    agentStatusError instanceof Error
      ? agentStatusError.message
      : agentStatusError
        ? 'Provider runtime status could not be validated.'
        : undefined;
  const stopReason =
    statusErrorReason ??
    stopControl?.reason ??
    'Validated stop capability evidence is not available for this run.';
  const messageReason =
    statusErrorReason ??
    messageControl?.reason ??
    'Validated steer capability evidence is not available for this run.';
  const hasActiveAttempt = Boolean(agentStatus?.attemptId);
  const canStop = !agentStatusError && hasActiveAttempt && stopControl?.available === true;
  const canSendMessage =
    !agentStatusError && hasActiveAttempt && messageControl?.available === true;

  if (viewingAttemptId) {
    const previous = task.attempts?.find((a) => a.id === viewingAttemptId);
    return (
      <Stack>
        <Text>
          Historical attempt · {previous?.provider || previous?.agent || 'Provider unknown'} ·{' '}
          {previous?.status || 'Status unavailable'}
        </Text>
        <Group>
          <Button variant="light" onClick={() => setViewingAttemptId(null)}>
            Back to current run
          </Button>
          {onResults && <Button onClick={() => onResults(viewingAttemptId)}>Review results</Button>}
        </Group>
        {viewingAttemptId && viewingAttemptId !== task.attempt?.id && (
          <Paper className="overflow-hidden bg-muted/30" radius="md" withBorder>
            <Group justify="space-between" className="border-b bg-card p-2">
              <Text size="xs" c="dimmed">
                Viewing: <Code>{viewingAttemptId}</Code>
              </Text>
              <Button variant="subtle" size="xs" onClick={() => setViewingAttemptId(null)}>
                Close
              </Button>
            </Group>
            <div className="h-[200px] overflow-y-auto p-3 font-mono text-xs bg-zinc-950 text-zinc-200">
              {isLoadingLog ? (
                <div className="flex items-center justify-center h-full">
                  <Loader2 className="h-4 w-4 animate-spin mr-2" />
                  Loading log...
                </div>
              ) : attemptLog ? (
                <pre className="whitespace-pre-wrap">{attemptLog}</pre>
              ) : (
                <div className="text-muted-foreground">No log available</div>
              )}
            </div>
          </Paper>
        )}
      </Stack>
    );
  }
  function nextStep() {
    if (!canControlAgent)
      return 'View only. Review the results or ask an operator to run this task.';
    if (statusErrorReason) return 'Refresh the runtime status before starting.';
    if (task.status === 'blocked') return 'Resolve the blocker in Plan before continuing.';
    if (isAgentRunning) return 'Running. Follow progress in History.';
    if (queued) return 'Queued. Wait for the agent to start.';
    if (waiting) return 'Check the existing session in History before continuing.';
    if (fit?.blocked) return fit.blocked;
    if (!provider) return 'Enable a provider in Settings or select another agent.';
    if (!task.git?.worktreePath) return 'Set up the workspace before starting.';
    if (!readinessSummary.ready) return 'Review the missing requirements below.';
    return 'Ready. Start when you choose.';
  }
  const summary = (
    <Paper withBorder p="sm">
      <Text size="sm" fw={600}>
        {isAgentRunning || queued
          ? task.attempt?.provider || task.attempt?.agent || 'Provider unknown'
          : provider?.name || 'Provider unavailable'}{' '}
        · {task.git?.branch || 'No workspace selected'}
      </Text>
      <Text size="sm">{nextStep()}</Text>
      {!queued && !isAgentRunning && (
        <>
          <Text size="xs">You can assign a person in Plan without starting an AI helper.</Text>
          {fit && (
            <details className="mt-2 text-sm">
              <summary className="cursor-pointer">
                {fit.suggest ? 'Suggested · ' : ''}
                {fit.reason}
              </summary>
              <p>
                Registry · {fit.signal?.registry ?? 'No live registration'} ·{' '}
                {context ? (fit.signal?.working ?? 0) : 'Unknown'} other active runs in this project
              </p>
              <p>Declared skills · {fit.skills.join(', ') || 'None listed'}</p>
              <p>
                Verified tasks of this type ·{' '}
                {context ? (fit.signal?.demonstrated ?? 0) : 'History unavailable'}
              </p>
              <p>
                Profile tools · {fit.tools ? fit.tools.join(', ') || 'None' : 'No list declared'}
              </p>
              <p>Data handling · {context?.handling ?? 'Check project policy before sharing'}</p>
              <p>
                Budget ·{' '}
                {fit.limits.map(([key, value]) => key + ' ' + value).join(', ') ||
                  'Workspace rules apply'}
              </p>
              <p>
                Matching skills grant no access. Runtime permissions, limits and human review still
                apply.
              </p>
            </details>
          )}
        </>
      )}
      {onPlan && (
        <Button variant="subtle" size="xs" onClick={onPlan}>
          Open Plan
        </Button>
      )}
      {onResults && (
        <Button variant="subtle" size="xs" onClick={() => onResults(task.attempt?.id ?? null)}>
          Review results
        </Button>
      )}
    </Paper>
  );
  if (!task.git?.worktreePath) {
    return (
      <Stack gap="xs">
        {summary}
        <Group gap="xs">
          <Bot className="h-4 w-4 text-muted-foreground" />
          <Text size="sm" c="dimmed">
            AI Agent
          </Text>
        </Group>
        <Paper className="p-3" radius="md" withBorder>
          <Group gap="xs" wrap="nowrap">
            <AlertCircle className="h-4 w-4 text-muted-foreground" />
            <Text size="sm" c="dimmed">
              Create a worktree first to use an AI agent.
            </Text>
          </Group>
        </Paper>
      </Stack>
    );
  }

  return (
    <FeatureErrorBoundary fallbackTitle="Agent panel failed to load">
      <Stack gap="sm">
        {summary}
        <Group justify="space-between">
          <Group gap="xs">
            <Bot className="h-4 w-4 text-muted-foreground" />
            <Text size="sm" fw={600}>
              Agent activity
            </Text>
          </Group>
          <Group gap="xs" wrap="wrap">
            <Badge
              color={isConnected ? 'green' : 'gray'}
              variant="light"
              leftSection={
                isConnected ? <Wifi className="h-3 w-3" /> : <WifiOff className="h-3 w-3" />
              }
            >
              Transport: {isConnected ? 'connected' : 'disconnected'}
            </Badge>
            <Badge color={attemptStatusColors[currentAttemptStatus]} variant="light">
              Attempt: {currentAttemptStatus}
            </Badge>
          </Group>
        </Group>

        <Paper className="overflow-hidden bg-muted/30" radius="md" withBorder>
          {!canControlAgent && (
            <Alert
              color="blue"
              icon={<ShieldAlert className="h-4 w-4" />}
              title="Agent controls unavailable for this client"
              className="m-2"
            >
              <Text size="sm">
                This client can inspect run history and live output, but start, stop, retry, and
                message controls require an agent-capable desktop or CLI session.
              </Text>
            </Alert>
          )}

          {!isAgentRunning && !readinessSummary.ready && (
            <Alert
              color="yellow"
              icon={<AlertCircle className="h-4 w-4" />}
              title="Task is not ready for agent execution"
              className="m-2"
            >
              <Stack gap={4}>
                {readinessSummary.missingRequired.map((check) => (
                  <Text key={check.id} size="xs">
                    {check.label}: {check.detail}
                  </Text>
                ))}
              </Stack>
            </Alert>
          )}

          {/* Controls */}
          {canControlAgent && (
            <Group gap="xs" className="border-b bg-card p-2">
              {!isAgentRunning ? (
                <>
                  {routingResult && fit?.suggest && !selectedAgent && (
                    <Text
                      size="xs"
                      c="dimmed"
                      truncate
                      className="max-w-[200px]"
                      title={routingResult.reason}
                    >
                      Rec:{' '}
                      {enabledAgents.find((a) => a.type === routingResult.agent)?.name ||
                        routingResult.agent}
                      {routingResult.model ? ` (${routingResult.model})` : ''}
                    </Text>
                  )}
                  <Select
                    value={resolvedAgent}
                    onChange={(value) => setSelectedAgent(value as AgentType)}
                    data={agentOptions}
                    placeholder="Select agent..."
                    aria-label="Agent"
                    disabled={isStarting}
                    className="w-[180px]"
                    size="xs"
                    checkIconPosition="right"
                  />
                  <Select
                    value={selectedModel || routingResult?.model || 'sonnet'}
                    onChange={(value) => setSelectedModel(value ?? undefined)}
                    data={modelOptions}
                    placeholder="Model..."
                    aria-label="Model"
                    disabled={isStarting}
                    className="w-[100px]"
                    size="xs"
                    checkIconPosition="right"
                  />
                  <Button
                    size="sm"
                    onClick={handleStart}
                    disabled={!canStart || isStarting}
                    leftSection={
                      isStarting ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Play className="h-4 w-4" />
                      )
                    }
                  >
                    Start
                  </Button>
                </>
              ) : (
                <Button
                  size="sm"
                  color="red"
                  leftSection={<Square className="h-4 w-4" />}
                  onClick={() => setStopDialogOpen(true)}
                  disabled={!canStop}
                  aria-label={canStop ? 'Stop agent' : `Stop agent unavailable: ${stopReason}`}
                  title={canStop ? 'Stop agent' : stopReason}
                >
                  Stop
                </Button>
              )}
            </Group>
          )}

          {isAgentRunning && canControlAgent && (!canStop || !canSendMessage) && (
            <Alert
              color="yellow"
              icon={<ShieldAlert className="h-4 w-4" />}
              title="Provider runtime controls are limited"
              className="m-2"
            >
              <Stack gap={4}>
                {!canStop && <Text size="xs">Stop: {stopReason}</Text>}
                {!canSendMessage && <Text size="xs">Message: {messageReason}</Text>}
              </Stack>
            </Alert>
          )}

          {/* Output */}
          <div
            ref={outputRef}
            onScroll={handleScroll}
            className="h-[300px] overflow-y-auto p-3 font-mono text-xs bg-zinc-950 text-zinc-200"
          >
            {outputs.length === 0 ? (
              <div className="flex items-center justify-center h-full text-muted-foreground">
                <Terminal className="h-6 w-6 mr-2 opacity-50" />
                {isAgentRunning ? 'Waiting for output...' : 'Agent output will appear here'}
              </div>
            ) : (
              outputs.map((output, i) => (
                <div
                  key={i}
                  className={cn(
                    'whitespace-pre-wrap break-all',
                    output.type === 'stderr' && 'text-red-400',
                    output.type === 'stdin' &&
                      'text-blue-400 bg-blue-500/10 px-2 py-1 rounded my-1',
                    output.type === 'system' && 'text-yellow-400 italic'
                  )}
                >
                  {output.type === 'stdin' && <span className="font-bold">You: </span>}
                  {sanitizeText(output.content)}
                </div>
              ))
            )}
          </div>

          {/* Input */}
          {isAgentRunning && canControlAgent && (
            <form onSubmit={handleSendMessage} className="flex gap-2 p-2 border-t bg-card">
              <TextInput
                value={message}
                onChange={(e) => setMessage(e.currentTarget.value)}
                placeholder="Send a message to the agent..."
                className="flex-1 h-8 text-sm"
                disabled={!canSendMessage}
                aria-label={
                  canSendMessage
                    ? 'Send a message to the agent'
                    : `Message unavailable: ${messageReason}`
                }
                title={canSendMessage ? undefined : messageReason}
              />
              <Button
                type="submit"
                size="sm"
                disabled={!canSendMessage || !message.trim() || sendMessage.isPending}
                aria-label={
                  canSendMessage ? 'Send message' : `Send message unavailable: ${messageReason}`
                }
                title={canSendMessage ? 'Send message' : messageReason}
              >
                <Send className="h-4 w-4" />
              </Button>
            </form>
          )}
        </Paper>

        {/* New Attempt button for completed/failed tasks */}
        {task.attempt &&
          ['complete', 'failed'].includes(task.attempt.status) &&
          !isAgentRunning &&
          canControlAgent && (
            <Button
              variant="outline"
              size="sm"
              fullWidth
              leftSection={<RotateCcw className="h-4 w-4" />}
              onClick={handleStart}
            >
              New Attempt
            </Button>
          )}

        {/* Attempt History */}
        {attempts && attempts.length > 0 && (
          <Stack gap="xs">
            <Group gap="xs">
              <History className="h-4 w-4" />
              <Text size="sm" c="dimmed">
                Attempt History ({attempts.length})
              </Text>
            </Group>
            <div className="space-y-1 max-h-32 overflow-y-auto">
              {attempts.map((attemptId) => {
                const isCurrentAttempt = task.attempt?.id === attemptId;
                const attemptStatus = isCurrentAttempt
                  ? task.attempt?.status
                  : task.attempts?.find((a) => a.id === attemptId)?.status;
                const isViewing = viewingAttemptId === attemptId;

                return (
                  <div
                    key={attemptId}
                    className={cn(
                      'flex items-center gap-2 p-2 rounded-md text-xs cursor-pointer transition-colors',
                      isViewing
                        ? 'bg-primary/10 border border-primary/30'
                        : 'bg-muted/50 hover:bg-muted'
                    )}
                    onClick={() => {
                      if (isCurrentAttempt) {
                        setViewingAttemptId(null); // Show live output
                      } else {
                        setViewingAttemptId(isViewing ? null : attemptId);
                      }
                    }}
                  >
                    {attemptStatusIcons[attemptStatus as AttemptStatus] || (
                      <History className="h-4 w-4" />
                    )}
                    <span className="font-mono flex-1 truncate">{attemptId}</span>
                    {isCurrentAttempt && (
                      <Badge variant="light" size="xs">
                        Current
                      </Badge>
                    )}
                    {isViewing && !isCurrentAttempt && (
                      <Badge variant="outline" size="xs">
                        Viewing
                      </Badge>
                    )}
                    {onOpenTimeline && (
                      <Tooltip label="Open run timeline">
                        <ActionIcon
                          aria-label={`Open timeline for ${attemptId}`}
                          size="sm"
                          variant="subtle"
                          onClick={(event) => {
                            event.stopPropagation();
                            onOpenTimeline(attemptId);
                          }}
                        >
                          <History className="h-3 w-3" />
                        </ActionIcon>
                      </Tooltip>
                    )}
                  </div>
                );
              })}
            </div>
          </Stack>
        )}

        {/* Historical attempt log viewer */}
        {/* Current attempt info */}
        {task.attempt && !viewingAttemptId && (
          <Paper className="bg-muted/30 p-2" radius="md">
            <Stack gap={4}>
              <Group gap="xs">
                {attemptStatusIcons[task.attempt.status]}
                <Text size="xs" c="dimmed" fw={500}>
                  Current: {task.attempt.id}
                </Text>
              </Group>
              <Text size="xs" c="dimmed">
                Agent: {task.attempt.agent}
              </Text>
              {task.attempt.started && (
                <Text size="xs" c="dimmed">
                  Started: {new Date(task.attempt.started).toLocaleString()}
                </Text>
              )}
              {task.attempt.ended && (
                <Text size="xs" c="dimmed">
                  Ended: {new Date(task.attempt.ended).toLocaleString()}
                </Text>
              )}
              {onOpenTimeline && (
                <Button
                  size="compact-xs"
                  variant="subtle"
                  leftSection={<History className="h-3 w-3" />}
                  onClick={() => onOpenTimeline(task.attempt?.id)}
                >
                  Timeline
                </Button>
              )}
            </Stack>
          </Paper>
        )}

        <RunSessionSharesSection task={task} isAgentRunning={isAgentRunning} />

        <Modal
          variant="confirm"
          compound
          opened={stopDialogOpen}
          onClose={closeStopDialog}
          title="Stop the agent?"
          centered
        >
          <Stack gap="md" className="vk-overlay-scroll">
            <Text size="sm" c="dimmed">
              This will terminate the running agent. The attempt will be marked as failed.
            </Text>
            {!canStop && (
              <Alert color="yellow" icon={<AlertCircle className="h-4 w-4" />}>
                Stop unavailable: {stopReason}
              </Alert>
            )}
            {stopError && (
              <Text role="alert" size="sm" c="red">
                {stopError}
              </Text>
            )}
          </Stack>
          <OverlayFooter>
            <UiAction variant="quiet" onClick={closeStopDialog} disabled={isStopping}>
              Cancel
            </UiAction>
            <UiAction
              variant="destructive"
              disabled={!canStop || !canControlAgent || isStopping}
              loading={isStopping}
              title={canStop ? 'Stop Agent' : stopReason}
              onClick={handleStop}
            >
              Stop Agent
            </UiAction>
          </OverlayFooter>
        </Modal>

        <Modal
          compound
          opened={readinessOverrideOpen}
          onClose={closeReadinessOverride}
          closeButtonProps={{ disabled: isStarting }}
          title="Start with readiness override?"
          centered
        >
          <Stack gap="md" className="vk-overlay-scroll [&>*]:shrink-0">
            <Stack gap={6}>
              {readinessSummary.missingRequired.map((check) => (
                <Group key={check.id} gap="xs" align="flex-start" wrap="nowrap">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-yellow-500" />
                  <div>
                    <Text size="sm" fw={500}>
                      {check.label}
                    </Text>
                    <Text size="xs" c="dimmed">
                      {check.detail}
                    </Text>
                  </div>
                </Group>
              ))}
            </Stack>
            <Textarea
              label="Override reason"
              disabled={isStarting}
              value={readinessOverrideReason}
              onChange={(event) => setReadinessOverrideReason(event.currentTarget.value)}
              rows={3}
              placeholder="Why is this task safe to start before it is ready?"
            />
            {startError && (
              <Text ref={startErrorRef} role="alert" tabIndex={-1} size="sm" c="red">
                {startError}
              </Text>
            )}
          </Stack>
          <OverlayFooter>
            <UiAction variant="quiet" onClick={closeReadinessOverride} disabled={isStarting}>
              Cancel
            </UiAction>
            <UiAction
              onClick={handleReadinessOverride}
              disabled={readinessOverrideReason.trim().length < 8 || !canStart || isStarting}
              loading={isStarting}
            >
              Start Anyway
            </UiAction>
          </OverlayFooter>
        </Modal>
      </Stack>
    </FeatureErrorBoundary>
  );
}

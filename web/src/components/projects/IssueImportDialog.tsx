import { useState, useRef, useMemo } from 'react';
import { Alert, Button, Group, Select, Stack, Text, Textarea, TextInput } from '@mantine/core';
import { useQueryClient } from '@tanstack/react-query';
import { type ImportOrigin, type ImportReport, maxImportBytes } from '@veritas-kanban/shared';
import { UiModal } from '@/components/ui/UiOverlay';
import { apiFetch } from '@/lib/api/helpers';
import { parseExport } from '@/lib/issue-export';
import { useProjectContext } from '@/contexts/ProjectContext';

function request<T>(body: unknown) {
  return apiFetch<T>('/api/task-imports', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}
const formats = [
  { value: 'jira', label: 'Jira CSV' },
  { value: 'linear', label: 'Linear CSV' },
  { value: 'github', label: 'GitHub JSON' },
];
export function IssueImportDialog({ close }: { close: () => void }) {
  const projects = useProjectContext();
  const query = useQueryClient();
  const [project, setProject] = useState(projects?.current ?? '');
  const [origin, setOrigin] = useState<ImportOrigin>('jira');
  const [source, setSource] = useState('');
  const [id, setId] = useState<string>();
  const [title, setTitle] = useState<string>();
  const [repo, setRepo] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [error, setError] = useState('');
  const [report, setReport] = useState<ImportReport>();
  const [applied, setApplied] = useState(false);
  const [undo, setUndo] = useState('');
  const parsed = useMemo(() => {
    if (!source) return {};
    try {
      return { table: parseExport(origin, source) };
    } catch (e) {
      return { problem: e instanceof Error ? e.message : 'Could not read this export.' };
    }
  }, [source, origin]);
  const { table, problem } = parsed;
  const reset = () => {
    setError('');
    setReport(undefined);
  };
  function load(text: string) {
    reset();
    setSource(text);
    setId(undefined);
    setTitle(undefined);
  }
  async function perform(fn: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Check your access and retry.');
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  function refresh() {
    void query.invalidateQueries({ queryKey: ['tasks'] });
    void query.invalidateQueries({ queryKey: ['task-counts'] });
  }
  const counts = (result: string) => report?.rows.filter((r) => r.result === result).length ?? 0;
  const hasProject = projects?.projects.some((p) => p.id === project);
  return (
    <UiModal
      opened
      onClose={() => {
        if (!lock.current) close();
      }}
      title="Offline issue import"
      variant="form"
      closeButtonProps={{ disabled: busy }}
    >
      <Stack gap="sm">
        {!applied && (
          <>
            <Text size="sm">
              Choose an export and review it before creating tasks. Only mapped text goes to your
              workspace server. No tracker connection is used.
            </Text>
            <Select
              label="Destination project"
              disabled={busy}
              value={project || null}
              onChange={(value) => {
                reset();
                setProject(value ?? '');
              }}
              data={projects?.projects.map((p) => ({ value: p.id, label: p.label })) ?? []}
            />
            {!hasProject && (
              <Text size="sm">Choose an existing project. Create one from New Task if needed.</Text>
            )}
            <Select
              label="Export format"
              value={origin}
              allowDeselect={false}
              disabled={busy}
              onChange={(value) => {
                load('');
                setRepo('');
                setOrigin(value as ImportOrigin);
              }}
              data={formats}
            />
            <label className="text-sm font-medium">
              Local file · UTF-8, up to 256 KiB and 200 issues
              <input
                type="file"
                disabled={busy}
                className="mt-1 block w-full rounded-md border border-border p-2"
                accept={origin === 'github' ? '.json' : '.csv'}
                onChange={(e) => {
                  const file = e.currentTarget.files?.[0];
                  e.currentTarget.value = '';
                  if (!file) return;
                  void perform(async () => {
                    load('');
                    if (file.size > maxImportBytes) throw new Error('Choose a file up to 256 KiB.');
                    load(
                      new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
                    );
                  });
                }}
              />
            </label>
            <Textarea
              label="Or paste exported data"
              rows={3}
              value={source}
              disabled={busy}
              onChange={(e) => load(e.currentTarget.value)}
            />
            {problem && (
              <Text role="alert" c="red" size="sm">
                {problem}
              </Text>
            )}
            {origin === 'github' ? (
              <TextInput
                disabled={busy}
                label="Repository for rows without one"
                description="Maps number to external ID and title to task title."
                placeholder="owner/repository"
                value={repo}
                onChange={(e) => {
                  reset();
                  setRepo(e.currentTarget.value);
                }}
              />
            ) : (
              table && (
                <Group grow>
                  <Select
                    label="External ID column"
                    disabled={busy}
                    data={table.headers}
                    value={id ?? (table.id || null)}
                    onChange={(v) => {
                      reset();
                      setId(v ?? '');
                    }}
                  />
                  <Select
                    label="Title column"
                    disabled={busy}
                    data={table.headers}
                    value={title ?? (table.title || null)}
                    onChange={(v) => {
                      reset();
                      setTitle(v ?? '');
                    }}
                  />
                </Group>
              )
            )}
            <Text size="xs" c="dimmed">
              Status, labels, comments and assignees are skipped. Tasks start in the planning column
              without running automation.
            </Text>
          </>
        )}
        {report && (
          <>
            <Text role="status" fw={600}>
              {applied ? counts('created') + ' created' : counts('ready') + ' ready'} ·{' '}
              {counts('duplicate')} duplicate{counts('duplicate') === 1 ? '' : 's'} ·{' '}
              {counts('invalid') + counts('failed')} error
              {counts('invalid') + counts('failed') === 1 ? '' : 's'}
            </Text>
            <div
              className="max-h-52 overflow-auto rounded-md border border-border"
              aria-label="Import rows"
            >
              {report.rows.map((row) => (
                <div key={row.row} className="break-words border-b border-border p-2 text-sm">
                  <strong>
                    Row {row.row} · {row.result}
                  </strong>{' '}
                  {row.repository} {row.externalId} {row.title}
                  {row.error && <p>{row.error}</p>}
                  {row.taskId && <p>{row.taskId}</p>}
                </div>
              ))}
            </div>
          </>
        )}
        {error && (
          <Alert color="red" role="alert">
            {error}
          </Alert>
        )}
        {undo && <Text role="status">{undo}</Text>}
        <Group justify="flex-end">
          <Button variant="subtle" disabled={busy} onClick={close}>
            {applied ? 'Close' : 'Cancel'}
          </Button>
          {!report ? (
            <Button
              loading={busy}
              disabled={!table || !hasProject}
              onClick={() =>
                void perform(async () => {
                  if (!table) return;
                  const rows = table.map(id ?? table.id, title ?? table.title, repo);
                  setReport(
                    await request<ImportReport>({ action: 'preview', project, origin, rows })
                  );
                })
              }
            >
              Preview rows
            </Button>
          ) : !applied ? (
            <Button
              loading={busy}
              disabled={!counts('ready') || !hasProject}
              onClick={() =>
                void perform(async () => {
                  const rows = report.rows
                    .filter((r) => r.result === 'ready')
                    .map((r) => ({
                      row: r.row,
                      title: r.title,
                      externalId: r.externalId,
                      repository: r.repository,
                    }));
                  const result = await request<ImportReport>({
                    action: 'apply',
                    batch: report.batch,
                    project,
                    origin,
                    rows,
                  });
                  setReport({
                    ...report,
                    rows: report.rows.map(
                      (r) => result.rows.find((item) => item.row === r.row) ?? r
                    ),
                  });
                  setApplied(true);
                  setSource('');
                  refresh();
                })
              }
            >
              Import {counts('ready')} task{counts('ready') === 1 ? '' : 's'}
            </Button>
          ) : (
            !undo &&
            (counts('created') > 0 || counts('duplicate') > 0) && (
              <Button
                loading={busy}
                variant="light"
                onClick={() =>
                  void perform(async () => {
                    const result = await request<{ archived: string[]; skipped: number }>({
                      action: 'undo',
                      project,
                      batch: report.batch,
                    });
                    setUndo(
                      result.archived.length +
                        ' moved to Archive. ' +
                        result.skipped +
                        ' changed tasks kept.'
                    );
                    refresh();
                  })
                }
              >
                Undo by archiving unchanged tasks
              </Button>
            )
          )}
        </Group>
      </Stack>
    </UiModal>
  );
}

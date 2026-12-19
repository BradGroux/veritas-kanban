import { useState, type FormEvent } from 'react';
import { useQuery, useMutation } from '@tanstack/react-query';
import { Button, TextInput, Textarea, NativeSelect, MultiSelect, Stack, Text } from '@mantine/core';
import {
  guideKinds,
  guidePolicies,
  type ProjectGuide,
  type ProjectConfig,
  type Task,
} from '@veritas-kanban/shared';
import { useIdentity } from '@/hooks/useIdentity';
import { apiFetch } from '@/lib/api/helpers';

interface RecordView {
  guide: ProjectGuide | null;
  missing: number;
  expected: string | null;
}
const path = '/api/project-guides';
function useAccess() {
  const { activeWorkspaceId, activeMembership, authContext, error, isLoading, hasPermission } =
    useIdentity();
  return {
    allowed:
      !isLoading &&
      !error &&
      hasPermission('task:read') &&
      (!activeWorkspaceId || activeWorkspaceId === 'local') &&
      (!activeMembership || (activeMembership.status === 'active' && !activeMembership.disabledAt)),
    edit: hasPermission('settings:write'),
    scope: [
      authContext?.userId,
      activeWorkspaceId,
      activeMembership?.role,
      authContext?.deviceSessionId,
    ],
  };
}
export function Guide({
  project,
  projects,
}: {
  project: ProjectConfig;
  projects: ProjectConfig[];
}) {
  const { allowed, edit, scope } = useAccess();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const { data, error, refetch, isFetching } = useQuery({
    queryKey: ['project-guide', project.id, ...scope],
    enabled: open && allowed,
    gcTime: 0,
    retry: false,
    refetchOnMount: 'always',
    queryFn: ({ signal }) =>
      apiFetch<RecordView>(path + '?' + new URLSearchParams({ project: project.id }), {
        signal,
        cache: 'no-store',
      }),
  });
  const save = useMutation({
    mutationFn: (guide: ProjectGuide | null) =>
      apiFetch(path, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ project: project.id, expected: data?.expected, guide }),
      }),
    onSuccess: async () => {
      setEditing(false);
      await refetch();
    },
  });
  const g = data?.guide;
  const [confirm, setConfirm] = useState(false);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!allowed || !edit || !data || save.isPending || error) return;
    const fields = new FormData(event.currentTarget);
    const value = (key: string) => String(fields.get(key) ?? '').trim();
    save.mutate({
      purpose: value('purpose'),
      owner: value('owner'),
      kind: value('kind') as ProjectGuide['kind'],
      policy: value('policy') as ProjectGuide['policy'],
      links: value('links').split(/\s+/).filter(Boolean),
      repository: value('repository') || undefined,
      components: value('components'),
      environments: value('environments'),
      runbook: value('runbook') || undefined,
      dependencies,
    });
  }
  const [dependencies, setDependencies] = useState<string[]>([]);
  if (!allowed) return null;
  return (
    <div className="text-sm">
      <button
        type="button"
        className="font-medium underline"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
          setEditing(false);
          setConfirm(false);
          save.reset();
          if (!open) void refetch();
        }}
      >
        Project guide
      </button>
      {open &&
        (error ? (
          <p role="alert">Guide unavailable. Reopen to check access.</p>
        ) : !data || isFetching ? (
          <p role="status">Loading guide…</p>
        ) : (
          <Stack gap="xs" mt="xs">
            {project.description && <p className="break-words">{project.description}</p>}
            {data.missing > 0 && (
              <p>Some related projects are unavailable. Saving removes unavailable links.</p>
            )}
            {edit && editing ? (
              <form key={data.expected} onSubmit={submit}>
                <Stack gap="xs">
                  <Text size="xs">
                    Visible to task readers. Leave out private paths, passwords and tokens.
                  </Text>
                  <Textarea
                    required
                    label="Purpose"
                    name="purpose"
                    defaultValue={g?.purpose}
                    maxLength={1000}
                  />
                  <TextInput label="Owner" name="owner" defaultValue={g?.owner} maxLength={120} />
                  <NativeSelect
                    label="Work type"
                    name="kind"
                    data={[...guideKinds]}
                    defaultValue={g?.kind}
                  />
                  <Textarea
                    label="Useful links"
                    description="One HTTPS link per line, without queries or fragments"
                    name="links"
                    defaultValue={g?.links?.join('\n')}
                  />
                  <NativeSelect
                    label="Data handling"
                    name="policy"
                    data={[...guidePolicies]}
                    defaultValue={g?.policy}
                  />
                  <details>
                    <summary className="cursor-pointer">Optional details</summary>
                    <MultiSelect
                      searchable
                      label="Related projects"
                      data={projects
                        .filter((p) => p.id !== project.id)
                        .map((p) => ({ value: p.id, label: p.label }))}
                      value={dependencies}
                      onChange={setDependencies}
                      maxValues={20}
                    />
                    <TextInput
                      name="repository"
                      label="Repository link"
                      defaultValue={g?.repository}
                    />
                    <TextInput
                      name="components"
                      label="Components"
                      defaultValue={g?.components}
                      maxLength={500}
                    />
                    <TextInput
                      name="environments"
                      label="Environments"
                      defaultValue={g?.environments}
                      maxLength={500}
                    />
                    <TextInput name="runbook" label="Runbook link" defaultValue={g?.runbook} />
                  </details>
                  <Button type="submit" loading={save.isPending}>
                    Save guide
                  </Button>
                  <Button
                    variant="subtle"
                    disabled={save.isPending}
                    onClick={() => {
                      setEditing(false);
                      save.reset();
                    }}
                  >
                    Cancel
                  </Button>
                </Stack>
              </form>
            ) : (
              <>
                {g ? (
                  <div className="space-y-1 break-words">
                    <p className="font-medium">
                      {g.kind} · {g.policy}
                    </p>
                    <p>{g.purpose}</p>
                    {g.owner && <p>Owner · {g.owner}</p>}
                    {g.components && <p>Components · {g.components}</p>}
                    {g.environments && <p>Environments · {g.environments}</p>}
                    {g.dependencies.map((id) => (
                      <p key={id}>
                        Related · {projects.find((p) => p.id === id)?.label ?? 'Unavailable'}
                      </p>
                    ))}
                    {[g.repository, g.runbook, ...(g.links ?? [])].map(
                      (link, i) =>
                        link && (
                          <a
                            className="block underline"
                            key={i}
                            href={link}
                            target="_blank"
                            rel="noreferrer"
                          >
                            {i === 0 ? 'Repository · ' : i === 1 ? 'Runbook · ' : ''}
                            {link}
                          </a>
                        )
                    )}
                  </div>
                ) : (
                  <p>No guide saved.</p>
                )}
                {edit && (
                  <Button
                    variant="light"
                    onClick={() => {
                      setConfirm(false);
                      setDependencies(g?.dependencies ?? []);
                      setEditing(true);
                    }}
                  >
                    {g ? 'Edit guide' : 'Add guide'}
                  </Button>
                )}
                {edit && g && (
                  <Button
                    variant="subtle"
                    color="red"
                    loading={save.isPending}
                    onClick={() => (confirm ? save.mutate(null) : setConfirm(true))}
                  >
                    {confirm ? 'Confirm removal' : 'Remove guide'}
                  </Button>
                )}
              </>
            )}
            {save.isError && (
              <p role="alert">
                Could not save. Check links, permissions and whether the project changed.
              </p>
            )}
          </Stack>
        ))}
    </div>
  );
}

export function GuidePreview({ task }: { task: Task }) {
  const { allowed, scope } = useAccess();
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState('');
  const query = useQuery({
    queryKey: ['guide-preview', task.id, task.project, task.revision, ...scope],
    enabled: allowed && open,
    retry: false,
    gcTime: 0,
    queryFn: ({ signal }) =>
      apiFetch<{ text: string | null; missing: number }>(
        path + '/preview?' + new URLSearchParams({ task: task.id, project: task.project ?? '' }),
        { signal, cache: 'no-store' }
      ),
  });
  if (!allowed || !task.project) return null;
  const preview = query.data?.text;
  async function copy() {
    const next = await query.refetch();
    if (!preview || next.isError || next.isPaused || next.data?.text !== preview) {
      setStatus('Guide changed or unavailable. Review it again.');
      return;
    }
    try {
      await navigator.clipboard.writeText(preview);
      setStatus('Copied project context.');
    } catch {
      setStatus('Select the preview and copy manually.');
    }
  }
  return (
    <Stack gap="xs">
      <Button
        variant="subtle"
        onClick={() => {
          if (!open) void query.refetch();
          setOpen(!open);
          setStatus('');
        }}
      >
        {open ? 'Hide project context' : 'Preview project context for AI'}
      </Button>
      {open &&
        (query.isError || query.isPaused ? (
          <p>Project context unavailable.</p>
        ) : query.isFetching ? (
          <p>Checking access…</p>
        ) : preview ? (
          <>
            <Text size="xs">
              Only the text below is copied. No notes, links, names or paths are included. Nothing
              is sent.
            </Text>
            {!!query.data?.missing && <p>Unavailable projects excluded.</p>}
            <pre className="whitespace-pre-wrap text-sm">{preview}</pre>
            <Button variant="light" onClick={() => void copy()}>
              Copy project context
            </Button>
          </>
        ) : (
          <p>No guide saved.</p>
        ))}
      {status && <p role="status">{status}</p>}
    </Stack>
  );
}

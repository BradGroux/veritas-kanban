import { execFileSync } from 'node:child_process';
import { WorkspaceCheckpointOwnershipService } from '../services/workspace-checkpoint-ownership-service.js';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it, expect, vi, afterEach } from 'vitest';
import type {
  TaskEnvelope,
  WorktreeManifest,
  SandboxPolicyDryRunResult,
} from '@veritas-kanban/shared';
import { PiBoundary, piRuntimeIdentity } from '../services/pi-boundary.js';
import { FilesystemSandboxService } from '../services/filesystem-sandbox-service.js';
import { getEgressPolicyService } from '../services/egress-policy-service.js';
const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((p) => fs.rm(p, { recursive: true, force: true })));
});
async function fixture() {
  const root = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'vk-pi-boundary-')));
  roots.push(root);
  vi.stubEnv('DATA_DIR', root);
  const path = join(root, 'workspace');
  await fs.mkdir(path);
  const verify = vi.fn(async () => ({
    status: 'verified' as const,
    manifest: {
      path,
      lease: { expiresAt: new Date(Date.now() + 60000).toISOString() },
    } as WorktreeManifest,
  }));
  const policy: SandboxPolicyDryRunResult = {
    provider: 'pi-rpc',
    decision: 'allow',
    unsupportedRules: [],
    warnings: [],
    evaluations: [],
    effective: {
      sandboxMode: 'read-only',
      networkAccessEnabled: false,
      credentialRefs: [],
      envPassthrough: [],
      filesystemBackend: {
        backend: 'codex-sandbox',
        state: 'available',
        capabilityVersion: 'fixture',
        platformBackend: 'seatbelt',
        supported: [],
        reason: 'fixture',
      },
    },
    preset: {
      id: 'personal',
      name: 'offline',
      enabled: true,
      enforcement: 'required',
      requiredCapabilities: [],
      createdAt: '',
      updatedAt: '',
      filesystem: {
        readPaths: ['<workspace>'],
        writePaths: [],
        deniedPaths: [],
        dotfileMasking: true,
        localOnlyHandles: true,
      },
      network: {
        defaultEgress: 'deny',
        allowedHosts: [],
        allowedMethods: [],
        allowedPathPrefixes: [],
        blockPrivateNetwork: true,
        blockLoopback: true,
        blockMetadataEndpoints: true,
      },
      environment: { passthrough: [], redactDisplay: true },
      credentials: { mode: 'none', brokerRefs: [] },
    },
  };
  policy.effective.networkPolicy = getEgressPolicyService().compile(policy.preset.network);
  const input = {
    taskId: 'task-a',
    attemptId: 'attempt-a',
    taskEnvelope: { workspace: { worktreePath: path } } as TaskEnvelope,
    mode: 'personal' as const,
    policy,
    runtimeDigest: 'fixture',
  };
  return {
    verify,
    path,
    root,
    input,
    boundary: new PiBoundary({ verify }, undefined, async () => ({
      path: 'fixture',
      node: 'fixture',
      fingerprint: 'fixture',
    })),
  };
}
it('rejects shared mode, egress and workspace write before inspecting the worktree', async () => {
  const { input, boundary, verify } = await fixture();
  await expect(boundary.qualify({ ...input, mode: 'shared' })).rejects.toThrow('isolated');
  input.policy.effective.networkAccessEnabled = true;
  await expect(boundary.qualify(input)).rejects.toThrow('isolated');
  input.policy.effective.networkAccessEnabled = false;
  input.policy.preset.filesystem.writePaths.push('<workspace>');
  await expect(boundary.qualify(input)).rejects.toThrow('isolated');
  expect(verify).not.toHaveBeenCalled();
});
it('only saves a new approved report with exact content in the managed root', async () => {
  const { input, boundary, path } = await fixture();
  let approved = '';
  const broker = {
    async withApproval(d: string, write: () => Promise<void>) {
      if (!approved) approved = d;
      if (approved !== d) throw new Error('Denied');
      await write();
    },
  };
  await expect(boundary.saveReport(input, '../report-other.md', 'ok', broker)).rejects.toThrow(
    'scope'
  );
  input.policy.preset.filesystem.deniedPaths.push('<workspace>/report-one.md');
  await expect(boundary.saveReport(input, 'report-one.md', 'ok', broker)).rejects.toThrow(
    'isolated'
  );
  input.policy.preset.filesystem.deniedPaths = [];
  await boundary.saveReport(input, 'report-one.md', 'ok', broker);
  await expect(boundary.saveReport(input, 'report-one.md', 'changed', broker)).rejects.toThrow(
    'Denied'
  );
  await expect(boundary.saveReport(input, 'report-one.md', 'ok', broker)).rejects.toMatchObject({
    code: 'EEXIST',
  });
  expect(await fs.readFile(join(path, 'report-one.md'), 'utf8')).toBe('ok');
});
it.runIf(process.env.VK_PI_QUALIFY === '1')(
  'checks the installed Pi in a restricted Git worktree and cleans up',
  async () => {
    const { input, root, path } = await fixture();
    const git = (...args: string[]) =>
      execFileSync('git', args, {
        cwd: root,
        env: {
          PATH: '/usr/bin:/bin',
          HOME: root,
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: '/dev/null',
        },
      });
    git('init', '-q', 'repo');
    git(
      '-C',
      'repo',
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.invalid',
      'commit',
      '--allow-empty',
      '-qm',
      'initial'
    );
    git('-C', 'repo', 'worktree', 'add', '-q', '-b', 'test', path);
    const manifest = {
      id: 'manifest',
      taskId: input.taskId,
      path,
      branch: 'test',
      lease: {
        id: 'lease',
        ownerTaskId: input.taskId,
        ownerAttemptId: input.attemptId,
        expiresAt: new Date(Date.now() + 60000).toISOString(),
      },
      lifecycle: { creation: 'ready', integration: 'idle', cleanup: 'active' },
      rebase: { state: 'idle' },
    } as WorktreeManifest;
    const ownership = new WorkspaceCheckpointOwnershipService({
      ownership: { getManifest: async () => manifest },
    });
    input.taskEnvelope = {
      subject: { id: input.taskId },
      attempt: { id: input.attemptId },
      workspace: {
        worktreeManifestId: 'manifest',
        worktreePath: path,
        branch: 'test',
        ownershipLeaseId: 'lease',
        ownershipAttemptId: input.attemptId,
      },
    } as TaskEnvelope;
    await fs.writeFile(join(path, '.private'), 'hidden');
    const sandbox = new FilesystemSandboxService({
      environment: { PATH: '/usr/bin:/bin:/opt/homebrew/bin' },
    });
    const boundary = new PiBoundary(ownership, sandbox);
    input.policy.effective.filesystemBackend = await sandbox.probe('pi-rpc');
    await expect(boundary.qualify(input)).rejects.toThrow('runtime changed');
    input.runtimeDigest = (await piRuntimeIdentity()).fingerprint;
    expect(await boundary.qualify(input)).toMatchObject({ modelAvailable: false });
    const wrap = sandbox.wrap.bind(sandbox);
    vi.spyOn(sandbox, 'wrap').mockImplementationOnce((plan, _cmd, _args, cwd) =>
      wrap(
        plan,
        process.execPath,
        [
          '-e',
          `
      const fs = require('node:fs');
      fs.writeFileSync(process.env.TMPDIR+'/fixture','ok');
      for(const op of [()=>fs.readFileSync('.private'),()=>fs.writeFileSync('direct.txt','blocked')]){
        try { op(); process.exit(1) } catch (e) { if(!['EACCES','EPERM'].includes(e.code)) throw e }
      }
      console.log('unsupported');
    `,
        ],
        cwd
      )
    );
    await expect(boundary.qualify(input)).rejects.toThrow('Unqualified Pi');
    expect((await fs.readdir(path)).sort()).toEqual(['.git', '.private']);
    manifest.lease.ownerAttemptId = 'other';
    await expect(boundary.qualify(input)).rejects.toThrow('authority');
    expect(await fs.readdir(join(root, '.veritas-kanban', 'sandboxes', 'task-a'))).toEqual([]);
  },
  30000
);

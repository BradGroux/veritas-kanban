import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import type { SandboxPolicyDryRunResult } from '@veritas-kanban/shared';
import { realpath, readFile, readdir, writeFile } from '../storage/fs-helpers.js';
import { digestRunLaunchValue } from '../utils/run-launch-manifest-digest.js';
import { resolveFilesystemSandboxExecutable } from '../utils/filesystem-sandbox-runtime.js';
import { FilesystemSandboxService } from './filesystem-sandbox-service.js';
import {
  piEnvironment,
  piIdleRequests,
  piIsolationFlags,
  readPiCapabilities,
} from './pi-readiness.js';
import {
  WorkspaceCheckpointOwnershipService,
  type WorkspaceCheckpointOwnershipInput,
} from './workspace-checkpoint-ownership-service.js';

type Request = WorkspaceCheckpointOwnershipInput & {
  mode: 'personal' | 'shared';
  policy: SandboxPolicyDryRunResult;
  runtimeDigest: string;
};
import { getEgressPolicyService } from './egress-policy-service.js';

export async function piRuntimeIdentity() {
  const launcher = await resolveFilesystemSandboxExecutable('/opt/homebrew/bin/pi');
  const cli = await resolveFilesystemSandboxExecutable(
    '/opt/homebrew/Cellar/pi-coding-agent/1.10.0/libexec/bin/pi'
  );
  const node = await resolveFilesystemSandboxExecutable('/opt/homebrew/opt/node/bin/node');
  const root = dirname(cli.path);
  const files = await readdir(root, { recursive: true, withFileTypes: true });
  const bundle = [];
  for (const file of files) {
    if (file.isDirectory()) continue;
    if (!file.isFile()) throw new Error('Unsupported Pi bundle');
    const path = join(file.parentPath, file.name);
    bundle.push([
      path,
      createHash('sha256')
        .update(await readFile(path))
        .digest('hex'),
    ]);
  }
  return {
    path: cli.path,
    node: node.path,
    fingerprint: digestRunLaunchValue({ launcher, cli, node, bundle: bundle.sort() }),
  };
}

export function assertPiPolicy({ mode, policy: p }: Pick<Request, 'mode' | 'policy'>) {
  const { filesystem: f, network: n, credentials: c } = p.preset;
  const b = p.effective.filesystemBackend;
  if (
    mode !== 'personal' ||
    p.provider !== 'pi-rpc' ||
    p.decision !== 'allow' ||
    p.unsupportedRules.length ||
    !p.preset.enabled ||
    p.preset.enforcement !== 'required' ||
    p.effective.sandboxMode !== 'read-only' ||
    !f.dotfileMasking ||
    !f.localOnlyHandles ||
    f.writePaths.length ||
    f.deniedPaths.length ||
    f.readPaths.length !== 1 ||
    f.readPaths[0] !== '<workspace>' ||
    n.defaultEgress !== 'deny' ||
    !n.blockLoopback ||
    !n.blockPrivateNetwork ||
    !n.blockMetadataEndpoints ||
    n.allowedHosts.length ||
    p.effective.networkAccessEnabled ||
    n.allowApprovals ||
    n.dangerouslyAllowGlobalWildcard ||
    !p.effective.networkPolicy ||
    digestRunLaunchValue(p.effective.networkPolicy) !==
      digestRunLaunchValue(getEgressPolicyService().compile(n)) ||
    p.effective.credentialRefs.length ||
    p.effective.envPassthrough.length ||
    c.mode !== 'none' ||
    c.brokerRefs.length ||
    p.preset.environment.passthrough.length ||
    b.backend !== 'codex-sandbox' ||
    b.state !== 'available' ||
    b.platformBackend !== 'seatbelt'
  )
    throw new Error(
      'Pi requires an isolated personal read-only workspace with no network, tools or credentials'
    );
}

// Server-internal qualification only. No prompt, account, extension, MCP or provider dispatch.
export class PiBoundary {
  constructor(
    private readonly ownership: Pick<
      WorkspaceCheckpointOwnershipService,
      'verify'
    > = new WorkspaceCheckpointOwnershipService(),
    private readonly sandbox = new FilesystemSandboxService({
      environment: { PATH: '/usr/bin:/bin:/opt/homebrew/bin' },
    }),
    private readonly identity = piRuntimeIdentity
  ) {}
  private async workspace(input: Request) {
    assertPiPolicy(input);
    const owner = await this.ownership.verify(input);
    if (owner.status !== 'verified' || !Number.isFinite(Date.parse(owner.manifest.lease.expiresAt)))
      throw new Error('Pi requires a managed worktree');
    if (Date.parse(owner.manifest.lease.expiresAt) <= Date.now())
      throw new Error('Pi ownership expired');
    const cwd = owner.manifest.path;
    if ((await realpath(cwd)) !== cwd) throw new Error('Pi requires a canonical worktree');
    return cwd;
  }
  async qualify(input: Request) {
    const cwd = await this.workspace(input);
    const runtime = await this.identity();
    if (runtime.fingerprint !== input.runtimeDigest) throw new Error('Pi runtime changed');
    const plan = await this.sandbox.compile({
      taskId: input.taskId,
      attemptId: randomUUID(),
      provider: 'pi-rpc',
      workspacePath: cwd,
      sandboxPolicy: input.policy,
      providerCommand: runtime.path,
      providerRuntimeManifestDigest: runtime.fingerprint,
    });
    if (
      !plan.wrapper ||
      !plan.directories ||
      plan.evidence.state !== 'enforced' ||
      !plan.evidence.descendantsEnforced
    )
      throw new Error('Pi isolation unavailable');
    const env = {
      ...piEnvironment(plan.directories.tempPath),
      CODEX_HOME: plan.directories.cachePath,
    };
    try {
      await this.sandbox.activate(plan);
      const run = async (args: string[], stdin = '') => {
        if (
          (await this.workspace(input)) !== cwd ||
          (await this.identity()).fingerprint !== runtime.fingerprint
        )
          throw new Error('Pi authority changed');
        const launch = this.sandbox.wrap(plan, runtime.node, [runtime.path, ...args], cwd);
        return new Promise<string>((resolve, reject) => {
          const child = spawn(launch.command, launch.args, {
            cwd,
            env,
            shell: false,
            detached: true,
            stdio: 'pipe',
          });
          let bytes = 0;
          let failed = false;
          const chunks: Buffer[] = [];
          function stop() {
            failed = true;
            if (child.pid) {
              try {
                process.kill(-child.pid, 'SIGKILL');
              } catch {
                child.kill('SIGKILL');
              }
            }
          }
          const timer = setTimeout(stop, 8000);
          child.on('error', () => {
            failed = true;
          });
          child.on('close', (code) => {
            clearTimeout(timer);
            if (failed || code !== 0) reject(new Error('Isolated Pi check failed'));
            else resolve(Buffer.concat(chunks).toString('utf8'));
          });
          for (const stream of [child.stdout, child.stderr]) {
            stream.on('error', stop);
            stream.on('data', (chunk: Buffer) => {
              bytes += chunk.length;
              if (bytes > 524288) {
                if (!failed) stop();
                return;
              }
              if (stream === child.stdout) chunks.push(chunk);
            });
          }
          child.stdin.on('error', stop);
          child.stdin?.end(stdin);
        });
      };
      if ((await run(['--version'])).trim() !== '1.10.0')
        throw new Error('Unqualified Pi worktree runtime');
      const output = await run(
        ['--mode', 'rpc', ...piIsolationFlags, '--no-approve'],
        piIdleRequests
      );
      return { modelAvailable: readPiCapabilities(output), policyHash: plan.evidence.policyHash };
    } finally {
      await this.sandbox.cleanup(plan);
    }
  }

  // A trusted broker must hold the task lock, revalidate and consume an exact human grant.
  // No broker is registered for Pi in production.
  async saveReport(input: Request, name: string, content: string, broker: PiReportBroker) {
    if (!/^report-[a-z0-9-]{1,64}\.md$/.test(name) || Buffer.byteLength(content) > 65536)
      throw new Error('Pi report outside approved scope');
    const cwd = await this.workspace(input);
    const digest = digestRunLaunchValue({
      task: input.taskId,
      attempt: input.attemptId,
      workspace: input.taskEnvelope.workspace,
      runtime: input.runtimeDigest,
      policy: input.policy,
      name,
      content,
    });
    return broker.withApproval(digest, async () => {
      if ((await this.identity()).fingerprint !== input.runtimeDigest)
        throw new Error('Pi runtime changed');
      if ((await this.workspace(input)) !== cwd) throw new Error('Pi authority changed');
      await writeFile(join(cwd, name), content, { flag: 'wx', mode: 0o600 });
    });
  }
}

export interface PiReportBroker {
  withApproval(digest: string, write: () => Promise<void>): Promise<void>;
}

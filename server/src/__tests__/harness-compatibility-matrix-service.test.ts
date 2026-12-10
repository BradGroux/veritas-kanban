import { describe, expect, it } from 'vitest';
import type { HarnessSupportStatus } from '@veritas-kanban/shared';
import {
  getHarnessCompatibilityRecordDigest,
  HarnessCompatibilityMatrixService,
} from '../services/harness-compatibility-matrix-service.js';

const NOW = new Date('2026-07-24T12:00:00.000Z');

describe('HarnessCompatibilityMatrixService', () => {
  it('publishes the reviewed harnesses from one versioned contract', () => {
    const matrix = new HarnessCompatibilityMatrixService(() => NOW).build();

    expect(matrix).toMatchObject({
      schemaVersion: 'harness-compatibility-matrix/v1',
      generatedAt: NOW.toISOString(),
      probeRevision: 19,
    });
    expect(matrix.records.map((record) => record.agentType)).toEqual([
      'nodecode-codex',
      'orcarouter-codex',
      'buzz-agent',
      'grok-build',
      'codex-app-server',
      'claude-code',
      'copilot',
    ]);
    expect(matrix.records.map((record) => record.testedVersions[0])).toEqual([
      'codex-cli 0.162.1',
      'codex-cli 0.155.1',
      'buzz-agent 0.1.0',
      'Grok Build 0.2.111',
      'codex-cli 0.145.0',
      '2.1.218 (Claude Code)',
      'Copilot 1.0.74',
    ]);
    expect(matrix.records.find((record) => record.agentType === 'nodecode-codex')).toMatchObject({
      profileId: 'nodecode-codex-cli',
      adapterId: 'codex-cli',
      reviewedAt: '2026-12-10',
      testedVersions: ['codex-cli 0.162.1'],
      testedBuilds: [],
      certification: { status: 'not-run', fixtureRevision: 1 },
      guide: { authentication: expect.stringContaining('NODECODE_API_KEY') },
      limitations: expect.arrayContaining([expect.stringContaining('live API acceptance')]),
    });
    expect(matrix.records.find((record) => record.agentType === 'orcarouter-codex')).toMatchObject({
      profileId: 'orcarouter-codex-cli',
      adapterId: 'codex-cli',
      reviewedAt: '2026-10-23',
      testedVersions: ['codex-cli 0.155.1'],
      testedBuilds: [],
      certification: { status: 'not-run', fixtureRevision: 1 },
      guide: { authentication: expect.stringContaining('ORCAROUTER_API_KEY') },
      limitations: expect.arrayContaining([expect.stringContaining('live gateway acceptance')]),
    });
    expect(matrix.records.find((record) => record.agentType === 'grok-build')).toMatchObject({
      sourceAvailability: 'partial-source',
      protocolVersion: 'acp/v1',
      testedBuilds: ['94172f2aa4e5'],
    });
    const buzz = matrix.records.find((record) => record.agentType === 'buzz-agent');
    expect(buzz).toMatchObject({
      sourceAvailability: 'open-source',
      protocolVersion: 'acp/v1',
      testedVersions: ['buzz-agent 0.1.0'],
      testedBuilds: ['710ed9fff57878a1d69f809b80a6ee0416c53fc4'],
      certification: {
        fixtureRevision: 1,
        credentialSmokePolicy: 'supplemental-only',
      },
    });
    expect(buzz?.certification.deterministicEvidence.map((entry) => entry.path)).toEqual([
      'server/src/__tests__/acp-stdio-provider.test.ts',
      'server/src/__tests__/buzz-compatibility-integration.test.ts',
      'server/src/__tests__/buzz-communication-adapter-service.test.ts',
      'server/src/__tests__/run-tool-bridge-runtime.test.ts',
      'server/src/__tests__/buzz-definition-import-service.test.ts',
      'server/src/__tests__/buzz-workflow-trigger-service.test.ts',
    ]);
  });

  it('keeps deterministic evidence and all drift keys in the stable record digest', () => {
    const service = new HarnessCompatibilityMatrixService(() => NOW);
    const first = service.build();
    const second = service.build();

    expect(first.digest).toBe(second.digest);
    for (const record of first.records) {
      expect(record.certification).toMatchObject({
        fixtureRevision: 1,
        credentialSmokePolicy: 'supplemental-only',
        status: 'not-run',
      });
      expect(record.certification.deterministicEvidence.length).toBeGreaterThan(0);
      expect(record.certification.invalidatedBy).toEqual(
        expect.arrayContaining([
          'provider-version',
          'provider-build',
          'probe-revision',
          'protocol-version',
          'capability-digest',
          'fixture-revision',
        ])
      );
      expect(getHarnessCompatibilityRecordDigest(record.profileId)).toBe(
        record.certification.capabilityDigest
      );
    }
  });

  it('projects live support without letting it rewrite deterministic certification identity', () => {
    const status: HarnessSupportStatus = {
      agentType: 'copilot',
      enabled: true,
      profileId: 'github-copilot-cli',
      adapterId: 'acp-stdio',
      transport: 'acp',
      supportTier: 'degraded',
      reason: 'The certified provider evidence no longer matches the installed runtime.',
      failureClass: 'certification-stale',
      checkedAt: NOW.toISOString(),
      executableFound: true,
      authenticated: null,
      certification: {
        fixtureSet: 'github-copilot-cli/v1',
        status: 'stale',
      },
      diagnosticCommands: ['copilot --version'],
      remediation: ['Install the tested release.'],
    };

    const withoutLiveStatus = new HarnessCompatibilityMatrixService(() => NOW).build();
    const withLiveStatus = new HarnessCompatibilityMatrixService(() => NOW).build([status]);
    const record = withLiveStatus.records.find((candidate) => candidate.agentType === 'copilot');

    expect(record?.certification.capabilityDigest).toBe(
      withoutLiveStatus.records.find((candidate) => candidate.agentType === 'copilot')
        ?.certification.capabilityDigest
    );
    expect(record).toMatchObject({
      certification: { status: 'stale' },
      supportStatus: status,
    });
    expect(withLiveStatus.supportStatuses).toEqual([status]);
  });
});

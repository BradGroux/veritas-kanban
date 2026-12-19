import { CredentialAudit } from './credential-audit.js';
import type { StorageProvider } from '../interfaces.js';
import type { FileStorageOptions } from '../file-storage.js';
import { SqliteDatabase, type SqliteConnectionOptions } from './database.js';
import { SqliteTaskRepository } from './task-repository.js';
import { SqliteSettingsRepository } from './settings-repository.js';
import { SqliteManagedListProvider } from './managed-list-repository.js';
import { SqliteTemplateRepository } from './template-repository.js';
import { SqlitePromptRegistryRepository } from './prompt-registry-repository.js';
import { SqliteActivityRepository } from './activity-repository.js';
import { SqliteStatusHistoryRepository } from './status-history-repository.js';
import { SqliteTelemetryRepository } from './telemetry-repository.js';
import { SqliteOperationalProvenanceRepository } from './provenance-repository.js';
import { SqliteSetupContextRepository } from './setup-context-repository.js';
import { SqliteRunEventRepository } from './run-event-repository.js';
import { SqliteRunApprovalRepository } from './run-approval-repository.js';
import { SqlitePhaseTransitionRepository } from './phase-transition-repository.js';
import { SqliteRunSupervisorRepository } from './run-supervisor-repository.js';
import { SqliteDurableGoalRepository } from './durable-goal-repository.js';
import { SqliteReflectionExtractionJobRepository } from './reflection-extraction-job-repository.js';
import { SqliteAdmissionReservationRepository } from './admission-reservation-repository.js';
import { SqliteToolControlPlaneRepository } from './tool-control-plane-repository.js';
import { SqliteRunOutputArtifactRepository } from './run-output-artifact-repository.js';
import { SqliteWorkProductArtifactRepository } from './work-product-artifact-repository.js';
import { createDefaultConfig, normalizeAppConfig } from '../../services/config-service.js';

export interface SqliteStorageOptions {
  database?: SqliteConnectionOptions;
  fileStorageOptions?: FileStorageOptions;
}

export class SqliteStorageProvider implements StorageProvider {
  readonly tasks: SqliteTaskRepository;
  readonly settings: SqliteSettingsRepository;
  readonly activities: SqliteActivityRepository;
  readonly templates: SqliteTemplateRepository;
  readonly promptRegistry: SqlitePromptRegistryRepository;
  readonly statusHistory: SqliteStatusHistoryRepository;
  readonly managedLists: SqliteManagedListProvider;
  readonly telemetry: SqliteTelemetryRepository;
  readonly provenance: SqliteOperationalProvenanceRepository;
  readonly setupContext: SqliteSetupContextRepository;
  readonly runEvents: SqliteRunEventRepository;
  readonly runApprovals: SqliteRunApprovalRepository;
  readonly phaseTransitions: SqlitePhaseTransitionRepository;
  readonly runSupervisors: SqliteRunSupervisorRepository;
  readonly durableGoals: SqliteDurableGoalRepository;
  readonly reflectionExtractionJobs: SqliteReflectionExtractionJobRepository;
  readonly admissionReservations: SqliteAdmissionReservationRepository;
  readonly toolControlPlane: SqliteToolControlPlaneRepository;
  readonly runOutputArtifacts: SqliteRunOutputArtifactRepository;
  readonly workProductArtifacts: SqliteWorkProductArtifactRepository;

  private readonly sqlite: SqliteDatabase;

  constructor(options: SqliteStorageOptions = {}) {
    this.sqlite = new SqliteDatabase(options.database);

    this.tasks = new SqliteTaskRepository(this.sqlite);
    this.settings = new SqliteSettingsRepository(this.sqlite, {
      defaultConfig: createDefaultConfig(),
      normalizeConfig: normalizeAppConfig,
    });
    this.activities = new SqliteActivityRepository(this.sqlite);
    this.templates = new SqliteTemplateRepository(this.sqlite);
    this.promptRegistry = new SqlitePromptRegistryRepository(this.sqlite);
    this.statusHistory = new SqliteStatusHistoryRepository(this.sqlite);
    this.managedLists = new SqliteManagedListProvider(this.sqlite);
    this.telemetry = new SqliteTelemetryRepository(this.sqlite);
    this.provenance = new SqliteOperationalProvenanceRepository(this.sqlite);
    this.setupContext = new SqliteSetupContextRepository(this.sqlite);
    this.runEvents = new SqliteRunEventRepository(this.sqlite);
    this.runApprovals = new SqliteRunApprovalRepository(this.sqlite);
    this.phaseTransitions = new SqlitePhaseTransitionRepository(this.sqlite);
    this.runSupervisors = new SqliteRunSupervisorRepository(this.sqlite);
    this.durableGoals = new SqliteDurableGoalRepository(this.sqlite);
    this.reflectionExtractionJobs = new SqliteReflectionExtractionJobRepository(this.sqlite);
    this.admissionReservations = new SqliteAdmissionReservationRepository(this.sqlite);
    this.toolControlPlane = new SqliteToolControlPlaneRepository(this.sqlite);
    this.runOutputArtifacts = new SqliteRunOutputArtifactRepository(this.sqlite);
    this.workProductArtifacts = new SqliteWorkProductArtifactRepository(this.sqlite);
  }

  getDatabase(): SqliteDatabase {
    return this.sqlite;
  }

  async initialize(): Promise<void> {
    try {
      const db = this.sqlite.open();
      if (db.prepare('SELECT 1 FROM pending_revocation_audits LIMIT 1').get()) {
        try {
          new CredentialAudit(this.sqlite).flushRevocations();
        } catch {
          throw new Error(
            'Pending revocation audits could not be delivered. Repair audit storage and restart.'
          );
        }
      }
      await this.telemetry.init();
    } catch (error) {
      this.sqlite.close();
      throw error;
    }
  }

  async shutdown(): Promise<void> {
    await this.telemetry.flush().catch(() => {});
    this.sqlite.close();
  }
}

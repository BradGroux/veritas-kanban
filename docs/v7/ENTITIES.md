# Migration entity dictionary

Read this with the [migration runbook](../MIGRATION.md). The source schema comes from the 36 migrations in [6.4.0](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/storage/sqlite/migrations.ts) plus the migration ledger. The destination includes the [workspace store](../../standalone/store.js), [recovery schema](../../standalone/recovery.js), [queue](../../standalone/admission.js) and [handoffs](../../standalone/handoffs.js). SQLite internal and full-text shadow tables are implementation details of their parent indexes.

The ERDs show declared foreign keys. A dotted relationship is optional at the child end when its foreign key permits null. See the tables for exact columns, composite key order and all references. Additional application relationships appear in the runbook.

## 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.


```mermaid
erDiagram
  workspaces ||--o{ activity_events : workspace_id
  workspaces ||--o{ agent_policies : workspace_id
  users |o..o{ api_tokens : revoked_by
  users ||--o{ api_tokens : created_by
  workspaces ||--o{ api_tokens : workspace_id
  workspaces ||--o{ audit_entries : workspace_id
  chat_sessions ||--o{ chat_messages : session_id
```

```mermaid
erDiagram
  workspaces ||--o{ chat_messages : workspace_id
  workspaces ||--o{ chat_sessions : workspace_id
  workspaces ||--o{ decision_records : workspace_id
  users |o..o{ device_pairing_codes : used_by
  users ||--o{ device_pairing_codes : created_by
  workspaces ||--o{ device_pairing_codes : workspace_id
  users |o..o{ device_sessions : revoked_by
```

```mermaid
erDiagram
  users ||--o{ device_sessions : user_id
  workspaces ||--o{ device_sessions : workspace_id
  workspaces ||--o{ drift_alerts : workspace_id
  workspaces ||--o{ drift_baselines : workspace_id
  workspaces ||--o{ feedback_records : workspace_id
  workspaces ||--o{ governance_decision_traces : workspace_id
  knowledge_ingestion_proposals ||--o{ knowledge_activity_entries : proposal_id
```

```mermaid
erDiagram
  knowledge_collections ||--o{ knowledge_activity_entries : collection_id
  knowledge_collections ||--o{ knowledge_ingestion_proposals : collection_id
  knowledge_collections ||--o{ knowledge_integrity_findings : collection_id
  knowledge_collections ||--o{ knowledge_pages : collection_id
  knowledge_collections ||--o{ knowledge_sources : collection_id
  workspaces ||--o{ notifications : workspace_id
  workspaces ||--o{ phase_transitions : workspace_id
```

```mermaid
erDiagram
  workspaces ||--o{ run_approvals : workspace_id
  workspaces ||--o{ run_events : workspace_id
  workspaces ||--o{ run_supervisors : workspace_id
  workspaces ||--o{ scheduled_deliverable_runs : workspace_id
  workspaces ||--o{ scheduled_deliverables : workspace_id
  workspaces ||--o{ scoring_evaluations : workspace_id
  workspaces ||--o{ scoring_profiles : workspace_id
```

```mermaid
erDiagram
  workspaces ||--o{ squad_messages : workspace_id
  workspaces ||--o{ status_history : workspace_id
  tasks ||--o{ task_attachments : task_id
  workspaces ||--o{ task_attachments : workspace_id
  tasks ||--o{ task_deliverables : task_id
  workspaces ||--o{ task_deliverables : workspace_id
  workspaces ||--o{ tasks : workspace_id
```

```mermaid
erDiagram
  workspaces ||--o{ telemetry_events : workspace_id
  workspaces ||--o{ thread_subscriptions : workspace_id
  workspaces ||--o{ tool_policies : workspace_id
  workspaces ||--o{ work_product_versions : workspace_id
  work_products ||--o{ work_product_versions : product_id
  workspaces ||--o{ work_products : workspace_id
  workspaces ||--o{ workflow_acls : workspace_id
```

```mermaid
erDiagram
  workspaces ||--o{ workflow_audit_events : workspace_id
  workspaces ||--o{ workflow_definitions : workspace_id
  workspaces ||--o{ workflow_runs : workspace_id
  users |o..o{ workspace_invitations : accepted_by
  users ||--o{ workspace_invitations : invited_by
  workspaces ||--o{ workspace_invitations : workspace_id
  users ||--o{ workspace_memberships : user_id
```

```mermaid
erDiagram
  workspaces ||--o{ workspace_memberships : workspace_id
```

| Entity | Purpose | Location | Handling |
| --- | --- | --- | --- |
| `activity_events` | Workspace activity and attribution | Format 3 + original | Retain in protected archive |
| `admission_queue` | Pending admission entries and lease times | Original only | Stop, reconcile and start fresh if needed |
| `admission_reservations` | Reserved provider capacity and execution lineage | Original only | Stop, reconcile and start fresh if needed |
| `agent_policies` | Agent execution restrictions | Format 3 + original | Recreate and review manually |
| `api_tokens` | Programmatic access credentials and revocations | Original only | Expire or revoke. Issue fresh access |
| `app_config_documents` | Application settings documents | Database export only + original | Recreate and review manually |
| `audit_entries` | Recorded operations and actors | Format 3 + original | Retain in protected archive |
| `chat_messages` | Messages within a conversation | Format 3 + original | Retain in protected archive |
| `chat_sessions` | Conversation headers | Format 3 + original | Retain in protected archive |
| `decision_records` | Decision records and supporting context | Format 3 + original | Retain in protected archive |
| `device_pairing_codes` | Single-use device enrollment codes | Original only | Expire or revoke. Issue fresh access |
| `device_sessions` | Device access and revocations | Original only | Expire or revoke. Issue fresh access |
| `drift_alerts` | Detected behavioral deviations | Format 3 + original | Retain in protected archive |
| `drift_baselines` | Reference measurements for drift analysis | Format 3 + original | Retain in protected archive |
| `durable_goals` | Persistent goal definitions and execution state | Original only | Recreate and review manually |
| `feedback_records` | User feedback on work | Format 3 + original | Retain in protected archive |
| `governance_decision_traces` | Policy decisions and their reasons | Format 3 + original | Retain in protected archive |
| `knowledge_activity_entries` | Collection changes and proposal activity | Original only | Retain in protected archive |
| `knowledge_collections` | Knowledge bases and their settings | Original only | Retain in protected archive |
| `knowledge_ingestion_proposals` | Pending or decided knowledge imports | Original only | Retain in protected archive |
| `knowledge_integrity_findings` | Detected knowledge consistency problems | Original only | Retain in protected archive |
| `knowledge_pages` | Stored knowledge pages | Original only | Retain in protected archive |
| `knowledge_sources` | Sources used to populate collections | Original only | Retain in protected archive |
| `managed_list_items` | Named ordered items such as projects and types | Database export only + original | Recreate and review manually |
| `notifications` | Per-recipient notifications | Format 3 + original | Retain in protected archive |
| `openai_oidc_transactions` | Short-lived identity sign-in exchanges | Original only | Expire or revoke. Issue fresh access |
| `phase_transitions` | Phase changes during execution | Original only | Retain in protected archive |
| `prompt_templates` | Reusable prompt definitions | Database export only + original | Recreate and review manually |
| `prompt_usage` | Prompt invocation history | Database export only + original | Retain in protected archive |
| `prompt_versions` | Immutable editions of prompts | Database export only + original | Retain in protected archive |
| `reflection_extraction_jobs` | Pending extraction of lessons from work | Original only | Stop, reconcile and start fresh if needed |
| `run_approvals` | Authorization decisions for earlier runs | Original only | Stop, reconcile and start fresh if needed |
| `run_events` | Execution events and progress | Original only | Retain in protected archive |
| `run_output_artifacts` | Files emitted by runs | Original only | Retain in protected archive |
| `run_supervisors` | Running task supervision and leases | Original only | Stop, reconcile and start fresh if needed |
| `run_tool_catalogs` | Tools available to a specific attempt | Original only | Retain in protected archive |
| `scheduled_deliverable_runs` | Scheduled delivery attempts and outcomes | Format 3 + original | Retain in protected archive |
| `scheduled_deliverables` | Delivery schedules | Format 3 + original | Recreate and review manually |
| `schema_migrations` | SQLite upgrade checksums and application history | Original only | Retain in protected archive |
| `scoring_evaluations` | Recorded assessments of work | Format 3 + original | Retain in protected archive |
| `scoring_profiles` | Rubrics used for assessment | Format 3 + original | Retain in protected archive |
| `squad_messages` | Shared agent conversation entries | Format 3 + original | Retain in protected archive |
| `status_history` | Task stage changes | Format 3 + original | Retain in protected archive |
| `task_attachments` | Attachment metadata, paths and checksums | Format 3 + original | Reconcile with task JSON. [Select verified originals](../MIGRATION.md#reconcile-every-attachment) for task sources and archive original metadata |
| `task_deliverables` | Expected or delivered task outputs | Format 3 + original | Retain in protected archive |
| `task_search` | Derived task full-text index | Original only | Rebuild through the destination app |
| `task_templates` | Reusable starting tasks | Database export only + original | Recreate and review manually |
| `tasks` | Current task snapshots and storage state | Format 3 + original | Convert eligible rows |
| `telemetry_events` | Usage, cost and execution measurements | Format 3 + original | Retain in protected archive |
| `thread_subscriptions` | Agent subscriptions to task conversations | Format 3 + original | Retain in protected archive |
| `tool_policies` | Role-specific tool authorization | Format 3 + original | Recreate and review manually |
| `tool_server_definitions` | Tool-server connection definitions | Original only | Recreate and review manually |
| `tool_server_discoveries` | Cached tool capabilities | Original only | Retain in protected archive |
| `users` | Account identity and authentication data | Format 3 + original | Recreate and review manually |
| `work_product_artifacts` | Binary content for versioned results | Format 3 + original | Retain in protected archive |
| `work_product_search` | Derived work-product full-text index | Original only | Rebuild through the destination app |
| `work_product_versions` | Historical editions of results | Format 3 + original | Retain in protected archive |
| `work_products` | Result metadata, source links and rendered content | Format 3 + original | Retain in protected archive |
| `workflow_acls` | Workflow authorization rules | Format 3 + original | Recreate and review manually |
| `workflow_audit_events` | Changes to workflow definitions and access | Format 3 + original | Retain in protected archive |
| `workflow_definitions` | Executable workflow specifications | Format 3 + original | Recreate and review manually |
| `workflow_runs` | Workflow instances and outcomes | Format 3 + original | Retain in protected archive |
| `workspace_invitations` | Pending and redeemed invitations | Format 3 + original | Expire or revoke. Issue fresh access |
| `workspace_memberships` | Workspace roles by user | Format 3 + original | Recreate and review manually |
| `workspaces` | Workspace identities and names | Format 3 + original | Recreate and review manually |

### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 columns

PK marks the primary key position. NN means SQLite explicitly declares NOT NULL. An arrow names the referenced table and column.

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · activity_events

`id` TEXT PK1, `workspace_id` TEXT NN → workspaces.id, `type` TEXT NN, `task_id` TEXT, `task_title` TEXT, `agent` TEXT, `details_json` TEXT, `activity_json` TEXT NN, `created_at` TEXT NN

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · admission_queue

`id` TEXT PK1, `workspace_id` TEXT NN, `task_id` TEXT NN, `state` TEXT NN, `revision` INTEGER NN, `enqueue_sequence` INTEGER NN, `available_at` TEXT NN, `lease_expires_at` TEXT, `queue_json` TEXT NN, `created_at` TEXT NN, `updated_at` TEXT NN

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · admission_reservations

`id` TEXT PK1, `workspace_id` TEXT NN, `task_id` TEXT NN, `root_task_id` TEXT NN, `provider` TEXT NN, `host_id` TEXT NN, `state` TEXT NN, `revision` INTEGER NN, `idempotency_key` TEXT NN, `lease_expires_at` TEXT NN, `reservation_json` TEXT NN, `created_at` TEXT NN, `updated_at` TEXT NN, `workflow_run_id` TEXT, `workflow_step_id` TEXT, `root_reservation_id` TEXT, `root_objective_id` TEXT, `node_id` TEXT, `parent_node_id` TEXT

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · agent_policies

`id` TEXT PK1, `workspace_id` TEXT NN → workspaces.id, `name` TEXT NN, `type` TEXT NN, `enabled` INTEGER NN, `response_action` TEXT NN, `preset` TEXT, `policy_json` TEXT NN, `created_at` TEXT NN, `updated_at` TEXT NN

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · api_tokens

`id` TEXT PK1, `workspace_id` TEXT NN → workspaces.id, `name` TEXT NN, `token_prefix` TEXT NN, `token_hash` TEXT NN, `scopes_json` TEXT NN, `created_by` TEXT NN → users.id, `created_at` TEXT NN, `expires_at` TEXT, `revoked_at` TEXT, `revoked_by` TEXT → users.id, `last_used_at` TEXT, `last_used_ip` TEXT

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · app_config_documents

`key` TEXT PK1, `document_json` TEXT NN, `created_at` TEXT NN, `updated_at` TEXT NN

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · audit_entries

`id` INTEGER PK1, `workspace_id` TEXT NN → workspaces.id, `action` TEXT NN, `actor` TEXT NN, `resource` TEXT, `integrity` TEXT NN, `entry_json` TEXT NN, `created_at` TEXT NN

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · chat_messages

`id` TEXT PK1, `workspace_id` TEXT NN → workspaces.id, `session_id` TEXT NN → chat_sessions.id, `task_id` TEXT, `role` TEXT NN, `agent` TEXT, `model` TEXT, `message_json` TEXT NN, `created_at` TEXT NN

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · chat_sessions

`id` TEXT PK1, `workspace_id` TEXT NN → workspaces.id, `task_id` TEXT, `title` TEXT NN, `agent` TEXT NN, `model` TEXT, `mode` TEXT NN, `session_json` TEXT NN, `created_at` TEXT NN, `updated_at` TEXT NN

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · decision_records

`id` TEXT PK1, `workspace_id` TEXT NN → workspaces.id, `agent_id` TEXT, `task_id` TEXT, `parent_decision_id` TEXT, `confidence_level` REAL NN, `risk_score` REAL NN, `decision_json` TEXT NN, `created_at` TEXT NN

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · device_pairing_codes

`id` TEXT PK1, `workspace_id` TEXT NN → workspaces.id, `created_by` TEXT NN → users.id, `code_prefix` TEXT NN, `code_hash` TEXT NN, `device_name` TEXT NN, `device_type` TEXT NN, `device_id` TEXT NN, `client_id` TEXT NN, `client_mode` TEXT NN, `capabilities_json` TEXT NN, `scopes_json` TEXT NN, `role` TEXT NN, `nonce` TEXT NN, `signed_at` TEXT NN, `signature` TEXT NN, `created_at` TEXT NN, `expires_at` TEXT NN, `session_expires_at` TEXT NN, `used_at` TEXT, `used_by` TEXT → users.id, `revoked_at` TEXT, `attempt_count` INTEGER NN, `last_attempt_at` TEXT

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · device_sessions

`id` TEXT PK1, `workspace_id` TEXT NN → workspaces.id, `user_id` TEXT NN → users.id, `device_name` TEXT NN, `device_type` TEXT NN, `device_id` TEXT NN, `client_id` TEXT NN, `client_mode` TEXT NN, `capabilities_json` TEXT NN, `scopes_json` TEXT NN, `role` TEXT NN, `token_prefix` TEXT NN, `token_hash` TEXT NN, `nonce` TEXT NN, `signed_at` TEXT NN, `signature` TEXT NN, `created_at` TEXT NN, `expires_at` TEXT NN, `revoked_at` TEXT, `revoked_by` TEXT → users.id, `last_seen_at` TEXT, `last_seen_ip` TEXT, `connection_state` TEXT NN, `state_reason` TEXT, `last_auth_failure` TEXT, `degraded_reason` TEXT

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · drift_alerts

`id` TEXT PK1, `workspace_id` TEXT NN → workspaces.id, `agent_id` TEXT NN, `metric` TEXT NN, `severity` TEXT NN, `acknowledged` INTEGER NN, `payload_json` TEXT NN, `created_at` TEXT NN, `updated_at` TEXT NN

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · drift_baselines

`id` TEXT PK1, `workspace_id` TEXT NN → workspaces.id, `agent_id` TEXT NN, `metric` TEXT NN, `payload_json` TEXT NN, `created_at` TEXT NN, `updated_at` TEXT NN

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · durable_goals

`id` TEXT PK1, `workspace_id` TEXT NN, `root_task_id` TEXT, `root_workflow_id` TEXT, `state` TEXT NN, `revision` INTEGER NN, `goal_json` TEXT NN, `created_at` TEXT NN, `updated_at` TEXT NN

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · feedback_records

`id` TEXT PK1, `workspace_id` TEXT NN → workspaces.id, `task_id` TEXT NN, `agent` TEXT, `rating` INTEGER NN, `sentiment` TEXT NN, `resolved` INTEGER NN, `categories_json` TEXT NN, `feedback_json` TEXT NN, `created_at` TEXT NN, `updated_at` TEXT NN

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · governance_decision_traces

`id` TEXT PK1, `workspace_id` TEXT NN → workspaces.id, `kind` TEXT NN, `outcome` TEXT NN, `agent_id` TEXT, `task_id` TEXT, `action_type` TEXT, `trace_json` TEXT NN, `created_at` TEXT NN

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · knowledge_activity_entries

`id` TEXT PK1, `workspace_id` TEXT NN, `collection_id` TEXT NN → knowledge_collections.id, `proposal_id` TEXT NN → knowledge_ingestion_proposals.id, `type` TEXT NN, `entry_json` TEXT NN, `created_at` TEXT NN

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · knowledge_collections

`id` TEXT PK1, `workspace_id` TEXT NN, `slug` TEXT NN, `operation_id_digest` TEXT NN, `collection_json` TEXT NN, `created_at` TEXT NN, `updated_at` TEXT NN

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · knowledge_ingestion_proposals

`id` TEXT PK1, `workspace_id` TEXT NN, `collection_id` TEXT NN → knowledge_collections.id, `operation_id_digest` TEXT NN, `state` TEXT NN, `proposal_json` TEXT NN, `proposed_at` TEXT NN, `updated_at` TEXT NN

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · knowledge_integrity_findings

`id` TEXT PK1, `workspace_id` TEXT NN, `collection_id` TEXT NN → knowledge_collections.id, `status` TEXT NN, `severity` TEXT NN, `finding_json` TEXT NN, `first_seen_at` TEXT NN, `last_seen_at` TEXT NN

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · knowledge_pages

`id` TEXT PK1, `workspace_id` TEXT NN, `collection_id` TEXT NN → knowledge_collections.id, `stable_key` TEXT NN, `page_json` TEXT NN, `updated_at` TEXT NN

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · knowledge_sources

`id` TEXT PK1, `workspace_id` TEXT NN, `collection_id` TEXT NN → knowledge_collections.id, `source_key` TEXT NN, `revision` INTEGER NN, `operation_id_digest` TEXT NN, `content_hash` TEXT NN, `source_json` TEXT NN, `content` BLOB, `captured_at` TEXT NN

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · managed_list_items

`list_name` TEXT PK1 NN, `item_id` TEXT PK2 NN, `item_json` TEXT NN, `order_index` INTEGER NN, `is_default` INTEGER NN, `is_hidden` INTEGER NN, `created_at` TEXT NN, `updated_at` TEXT NN

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · notifications

`id` TEXT PK1, `workspace_id` TEXT NN → workspaces.id, `task_id` TEXT NN, `target_agent` TEXT NN, `from_agent` TEXT NN, `type` TEXT NN, `delivered` INTEGER NN, `delivered_at` TEXT, `content` TEXT NN, `title` TEXT, `task_title` TEXT, `project` TEXT, `target_url` TEXT, `dedupe_key` TEXT, `source_json` TEXT, `notification_json` TEXT NN, `created_at` TEXT NN

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · openai_oidc_transactions

`id` TEXT PK1, `payload` TEXT NN, `expires_at` INTEGER NN, `created_at` TEXT NN

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · phase_transitions

`id` TEXT PK1, `workspace_id` TEXT NN → workspaces.id, `task_id` TEXT NN, `attempt_id` TEXT NN, `sequence` INTEGER NN, `operation_id` TEXT NN, `from_evidence_digest` TEXT NN, `to_evidence_digest` TEXT NN, `manifest_digest` TEXT NN, `transition_json` TEXT NN, `created_at` TEXT NN

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · prompt_templates

`id` TEXT PK1, `name` TEXT NN, `category` TEXT NN, `current_version_id` TEXT NN, `template_json` TEXT NN, `created_at` TEXT NN, `updated_at` TEXT NN

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · prompt_usage

`id` TEXT PK1, `template_id` TEXT NN, `used_at` TEXT NN, `used_by` TEXT, `model` TEXT, `usage_json` TEXT NN

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · prompt_versions

`id` TEXT PK1, `template_id` TEXT NN, `version_number` INTEGER NN, `version_json` TEXT NN, `created_at` TEXT NN

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · reflection_extraction_jobs

`id` TEXT PK1, `workspace_id` TEXT NN, `state` TEXT NN, `revision` INTEGER NN, `idempotency_key` TEXT NN, `available_at` TEXT NN, `lease_owner_id` TEXT, `lease_expires_at` TEXT, `job_json` TEXT NN, `created_at` TEXT NN, `updated_at` TEXT NN

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · run_approvals

`id` TEXT PK1, `workspace_id` TEXT NN → workspaces.id, `task_id` TEXT NN, `attempt_id` TEXT NN, `provider` TEXT NN, `agent_id` TEXT NN, `provider_request_id` TEXT NN, `status` TEXT NN, `revision` INTEGER NN, `action_hash` TEXT NN, `expires_at` TEXT NN, `approval_json` TEXT NN, `created_at` TEXT NN, `updated_at` TEXT NN

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · run_events

`event_id` TEXT PK1, `workspace_id` TEXT NN → workspaces.id, `task_id` TEXT NN, `attempt_id` TEXT NN, `sequence` INTEGER NN, `provider_event_id` TEXT, `dedupe_key` TEXT, `received_at` TEXT NN, `event_json` TEXT NN

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · run_output_artifacts

`id` TEXT PK1, `workspace_id` TEXT NN, `task_id` TEXT NN, `run_id` TEXT NN, `attempt_id` TEXT NN, `turn_id` TEXT, `state` TEXT NN, `expires_at` TEXT NN, `active_lease_until` TEXT, `stored_bytes` INTEGER NN, `metadata_json` TEXT NN, `content` BLOB, `created_at` TEXT NN

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · run_supervisors

`id` TEXT PK1, `workspace_id` TEXT NN → workspaces.id, `task_id` TEXT NN, `attempt_id` TEXT NN, `provider` TEXT NN, `state` TEXT NN, `revision` INTEGER NN, `lease_owner_id` TEXT NN, `lease_expires_at` TEXT NN, `supervisor_json` TEXT NN, `created_at` TEXT NN, `updated_at` TEXT NN

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · run_tool_catalogs

`task_id` TEXT PK1 NN, `attempt_id` TEXT PK2 NN, `provider` TEXT NN, `digest` TEXT NN, `document_json` TEXT NN, `created_at` TEXT NN

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · scheduled_deliverable_runs

`id` TEXT PK1, `workspace_id` TEXT NN → workspaces.id, `deliverable_id` TEXT NN, `status` TEXT NN, `output_file` TEXT, `summary` TEXT, `duration_ms` INTEGER, `error` TEXT, `source_run_id` TEXT, `workflow_id` TEXT, `snapshot_json` TEXT, `run_json` TEXT NN, `run_at` TEXT NN

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · scheduled_deliverables

`id` TEXT PK1, `workspace_id` TEXT NN → workspaces.id, `name` TEXT NN, `description` TEXT NN, `schedule` TEXT NN, `cron_expr` TEXT, `schedule_description` TEXT NN, `enabled` INTEGER NN, `agent` TEXT, `output_path` TEXT, `tags_json` TEXT NN, `deliverable_json` TEXT NN, `created_at` TEXT NN, `last_run_at` TEXT, `next_run_at` TEXT, `total_runs` INTEGER NN

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · schema_migrations

`version` INTEGER PK1, `name` TEXT NN, `checksum` TEXT NN, `applied_at` TEXT NN, `execution_ms` INTEGER NN, `rolled_back_at` TEXT

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · scoring_evaluations

`id` TEXT PK1, `workspace_id` TEXT NN → workspaces.id, `profile_id` TEXT NN, `agent` TEXT, `task_id` TEXT, `composite_score` REAL NN, `evaluation_json` TEXT NN, `created_at` TEXT NN

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · scoring_profiles

`id` TEXT PK1, `workspace_id` TEXT NN → workspaces.id, `name` TEXT NN, `built_in` INTEGER NN, `profile_json` TEXT NN, `created_at` TEXT NN, `updated_at` TEXT NN

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · squad_messages

`id` TEXT PK1, `workspace_id` TEXT NN → workspaces.id, `agent` TEXT NN, `display_name` TEXT, `message` TEXT NN, `tags_json` TEXT, `timestamp` TEXT NN, `model` TEXT, `is_system` INTEGER NN, `event` TEXT, `task_title` TEXT, `duration` TEXT, `card_json` TEXT, `message_json` TEXT NN

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · status_history

`id` TEXT PK1, `workspace_id` TEXT NN → workspaces.id, `previous_status` TEXT NN, `new_status` TEXT NN, `task_id` TEXT, `task_title` TEXT, `sub_agent_count` INTEGER, `duration_ms` INTEGER, `entry_json` TEXT NN, `created_at` TEXT NN

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · task_attachments

`id` TEXT PK1, `workspace_id` TEXT NN → workspaces.id, `task_id` TEXT NN → tasks.id, `filename` TEXT NN, `original_name` TEXT NN, `mime_type` TEXT NN, `size_bytes` INTEGER NN, `sha256` TEXT, `storage_path` TEXT NN, `uploaded_at` TEXT NN, `uploaded_by` TEXT, `session_id` TEXT, `validation_status` TEXT NN, `validation_error` TEXT, `retention_status` TEXT NN, `cleanup_eligible` INTEGER NN, `attachment_json` TEXT NN, `deleted_at` TEXT

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · task_deliverables

`id` TEXT PK1, `workspace_id` TEXT NN → workspaces.id, `task_id` TEXT NN → tasks.id, `title` TEXT NN, `type` TEXT NN, `status` TEXT NN, `path` TEXT, `agent` TEXT, `model` TEXT, `source_run_id` TEXT, `description` TEXT, `version_number` INTEGER NN, `redaction_json` TEXT, `deliverable_json` TEXT NN, `created_at` TEXT NN, `updated_at` TEXT, `deleted_at` TEXT

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · task_search

`task_id` FTS, `title` FTS, `description` FTS

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · task_templates

`id` TEXT PK1, `name` TEXT NN, `category` TEXT, `template_json` TEXT NN, `created_at` TEXT NN, `updated_at` TEXT NN

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · tasks

`id` TEXT PK1, `workspace_id` TEXT NN → workspaces.id, `storage_state` TEXT NN, `title` TEXT NN, `description` TEXT NN, `type` TEXT NN, `status` TEXT NN, `priority` TEXT NN, `project` TEXT, `sprint` TEXT, `position` INTEGER, `task_json` TEXT NN, `created_at` TEXT NN, `updated_at` TEXT NN, `archived_at` TEXT, `deleted_at` TEXT

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · telemetry_events

`id` TEXT PK1, `workspace_id` TEXT NN → workspaces.id, `type` TEXT NN, `task_id` TEXT, `project_id` TEXT, `agent` TEXT, `model` TEXT, `attempt_id` TEXT, `success` INTEGER, `duration_ms` INTEGER, `exit_code` INTEGER, `input_tokens` INTEGER, `output_tokens` INTEGER, `cache_tokens` INTEGER, `total_tokens` INTEGER, `cost` REAL, `error` TEXT, `stack_trace` TEXT, `session_key` TEXT, `payload_json` TEXT NN, `created_at` TEXT NN

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · thread_subscriptions

`task_id` TEXT PK2 NN, `agent` TEXT PK3 NN, `workspace_id` TEXT PK1 NN → workspaces.id, `reason` TEXT NN, `subscription_json` TEXT NN, `subscribed_at` TEXT NN

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · tool_policies

`role` TEXT PK1, `workspace_id` TEXT NN → workspaces.id, `allowed_json` TEXT NN, `denied_json` TEXT NN, `policy_json` TEXT NN, `created_at` TEXT NN, `updated_at` TEXT NN

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · tool_server_definitions

`id` TEXT PK1, `version` TEXT NN, `digest` TEXT NN, `document_json` TEXT NN, `created_at` TEXT NN, `updated_at` TEXT NN

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · tool_server_discoveries

`definition_digest` TEXT PK1, `server_id` TEXT NN, `server_version` TEXT NN, `discovery_digest` TEXT NN, `document_json` TEXT NN, `discovered_at` TEXT NN

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · users

`id` TEXT PK1, `display_name` TEXT NN, `email` TEXT, `created_at` TEXT NN, `updated_at` TEXT NN, `handle` TEXT, `auth_subject` TEXT, `avatar_url` TEXT, `disabled_at` TEXT, `last_seen_at` TEXT

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · work_product_artifacts

`id` TEXT PK1, `workspace_id` TEXT NN, `product_id` TEXT NN, `version_number` INTEGER NN, `task_id` TEXT NN, `attempt_id` TEXT NN, `request_id_digest` TEXT NN, `state` TEXT NN, `byte_size` INTEGER NN, `sha256` TEXT NN, `metadata_json` TEXT NN, `content` BLOB, `created_at` TEXT NN

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · work_product_search

`product_id` FTS, `title` FTS, `body` FTS

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · work_product_versions

`id` TEXT PK1, `product_id` TEXT NN → work_products.id, `workspace_id` TEXT NN → workspaces.id, `version_number` INTEGER NN, `change_type` TEXT NN, `change_summary` TEXT, `title` TEXT NN, `kind` TEXT NN, `agent` TEXT, `model` TEXT, `redaction_json` TEXT, `render_json` TEXT NN, `version_json` TEXT NN, `created_at` TEXT NN

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · work_products

`id` TEXT PK1, `workspace_id` TEXT NN → workspaces.id, `kind` TEXT NN, `title` TEXT NN, `status` TEXT NN, `task_id` TEXT, `source_run_id` TEXT, `agent` TEXT, `model` TEXT, `version_number` INTEGER NN, `redaction_json` TEXT, `source_links_json` TEXT, `metadata_json` TEXT, `render_json` TEXT NN, `product_json` TEXT NN, `created_at` TEXT NN, `updated_at` TEXT NN, `archived_at` TEXT, `deleted_at` TEXT

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · workflow_acls

`workflow_id` TEXT PK1, `workspace_id` TEXT NN → workspaces.id, `acl_json` TEXT NN, `updated_at` TEXT NN

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · workflow_audit_events

`id` INTEGER PK1, `workspace_id` TEXT NN → workspaces.id, `workflow_id` TEXT NN, `action` TEXT NN, `user_id` TEXT NN, `event_json` TEXT NN, `created_at` TEXT NN

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · workflow_definitions

`id` TEXT PK1, `workspace_id` TEXT NN → workspaces.id, `name` TEXT NN, `version` INTEGER NN, `description` TEXT, `workflow_json` TEXT NN, `created_at` TEXT NN, `updated_at` TEXT NN

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · workflow_runs

`id` TEXT PK1, `workspace_id` TEXT NN → workspaces.id, `workflow_id` TEXT NN, `workflow_version` INTEGER NN, `task_id` TEXT, `status` TEXT NN, `current_step` TEXT, `run_json` TEXT NN, `workflow_snapshot_json` TEXT, `started_at` TEXT NN, `completed_at` TEXT, `last_checkpoint` TEXT, `error` TEXT

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · workspace_invitations

`id` TEXT PK1, `workspace_id` TEXT NN → workspaces.id, `email` TEXT, `role` TEXT NN, `token_hash` TEXT NN, `invited_by` TEXT NN → users.id, `created_at` TEXT NN, `expires_at` TEXT NN, `accepted_by` TEXT → users.id, `accepted_at` TEXT, `revoked_at` TEXT

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · workspace_memberships

`workspace_id` TEXT PK1 NN → workspaces.id, `user_id` TEXT PK2 NN → users.id, `role` TEXT NN, `status` TEXT NN, `invited_by` TEXT, `joined_at` TEXT, `disabled_at` TEXT, `created_at` TEXT NN, `updated_at` TEXT NN

#### 6.4 source

**Database export only** marks the six global tables for which [workspace exports always return zero rows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975). Compare these against the database-wide backup. Workspace exports select one workspace and its member users. The remaining scoped tables filter by `workspace_id`.
 · workspaces

`id` TEXT PK1, `slug` TEXT NN, `name` TEXT NN, `description` TEXT, `created_at` TEXT NN, `updated_at` TEXT NN, `mode` TEXT NN, `created_by` TEXT, `archived_at` TEXT


## 7.0 destination

```mermaid
erDiagram
  users ||--o{ agent_tokens : issuer
  users ||--o{ room_messages : actor
  room_messages ||--o{ room_reads : seq
  users ||--o{ room_reads : actor
  users |o..o{ sessions : user
```

| Entity | Purpose | Location | Handling |
| --- | --- | --- | --- |
| `agent_tokens` | Read-only summary token digests and issuers | veritas.sqlite | Created by 7.0 |
| `audit` | Shared change and access records | veritas.sqlite | Created by 7.0 |
| `board` | Singleton revision and shared board JSON | veritas.sqlite | Created by 7.0 |
| `installation` | Host identity and team enrollment | veritas.sqlite | Created by 7.0 |
| `invites` | Reserved usernames, roles and redemption state | veritas.sqlite | Created by 7.0 |
| `journal` | Task deltas and actors in sequence order | veritas.sqlite | Created by 7.0 |
| `mutations` | Committed request fingerprints and receipts | veritas.sqlite | Created by 7.0 |
| `pending_audit` | Audit entries awaiting processing | veritas.sqlite | Created by 7.0 |
| `room_messages` | Persisted project and task discussion messages | veritas.sqlite | Created by 7.0 |
| `room_reads` | Per-account discussion positions | veritas.sqlite | Created by 7.0 |
| `sessions` | Signed-in browser bindings and expirations | veritas.sqlite | Created by 7.0 |
| `stream` | Change-feed generation identifier | veritas.sqlite | Created by 7.0 |
| `users` | Stable user IDs, slots, preferences and account versions | veritas.sqlite | Created by 7.0 |
| `approvals` | Agent attempt approval markers | admission.sqlite | Created by 7.0 |
| `controls` | Local execution controls | admission.sqlite | Created by 7.0 |
| `handoffs` | Requests for control of an agent session | admission.sqlite | Created by 7.0 |
| `requests` | Private queued and running agent requests | admission.sqlite | Created by 7.0 |
| `usage` | Attempt accounting and terminal state | admission.sqlite | Created by 7.0 |

### 7.0 destination columns

PK marks the primary key position. NN means SQLite explicitly declares NOT NULL. An arrow names the referenced table and column.

#### 7.0 destination · agent_tokens

`id` TEXT PK1, `issuer` TEXT NN → users.id, `credential` INTEGER NN, `digest` TEXT NN, `label` TEXT NN, `expires` INTEGER NN

#### 7.0 destination · audit

`id` TEXT PK1, `workspace` TEXT, `actor` TEXT, `action` TEXT, `target` TEXT, `at` INTEGER

#### 7.0 destination · board

`id` INTEGER PK1, `revision` INTEGER, `data` TEXT

#### 7.0 destination · installation

`id` TEXT PK1, `name` TEXT, `host` TEXT, `owner` TEXT

#### 7.0 destination · invites

`id` TEXT PK1, `key` TEXT, `label` TEXT, `expires` INTEGER, `username` TEXT, `recipient` TEXT, `role` TEXT, `accepted` INTEGER

#### 7.0 destination · journal

`seq` INTEGER PK1, `revision` INTEGER NN, `task` INTEGER NN, `actor` TEXT NN, `at` INTEGER NN, `created` INTEGER NN, `delta` TEXT NN, `origin` TEXT

#### 7.0 destination · mutations

`actor` TEXT PK1, `request` TEXT PK2, `fingerprint` TEXT, `revision` INTEGER, `version` INTEGER

#### 7.0 destination · pending_audit

`id` TEXT PK1, `workspace` TEXT, `actor` TEXT, `action` TEXT, `target` TEXT, `at` INTEGER

#### 7.0 destination · room_messages

`seq` INTEGER PK1, `actor` TEXT NN → users.id, `request` TEXT NN, `project` INTEGER NN, `task` INTEGER, `body` TEXT NN, `at` INTEGER NN

#### 7.0 destination · room_reads

`actor` TEXT PK1 NN → users.id, `project` INTEGER PK2 NN, `seq` INTEGER NN → room_messages.seq, `task` INTEGER PK3 NN

#### 7.0 destination · sessions

`key` TEXT PK1, `user` TEXT → users.id, `expires` INTEGER, `workspace` TEXT, `credential` INTEGER, `idle` INTEGER, `client` TEXT

#### 7.0 destination · stream

`epoch` TEXT PK1

#### 7.0 destination · users

`slot` INTEGER PK1, `id` TEXT, `username` TEXT, `name` TEXT, `role` TEXT, `password` TEXT, `recovery` TEXT, `prefs` TEXT, `version` INTEGER, `credential` INTEGER NN

#### 7.0 destination · approvals

`attempt` TEXT PK1

#### 7.0 destination · controls

`id` INTEGER PK1, `value` TEXT NN

#### 7.0 destination · handoffs

`id` TEXT PK1, `workspace` TEXT NN, `actor` TEXT NN, `task` INTEGER NN, `attempt` TEXT NN, `holder` TEXT NN, `requester` TEXT NN, `binding` TEXT, `created` INTEGER NN, `status` TEXT NN, `resolved` INTEGER, `successor` TEXT

#### 7.0 destination · requests

`queue` TEXT PK1, `attempt` TEXT NN, `request` TEXT NN, `signature` TEXT NN, `workspace` TEXT NN, `actor` TEXT NN, `binding` TEXT NN, `thread` TEXT NN, `mode` TEXT NN, `engine` TEXT NN, `profile` TEXT NN, `created` INTEGER NN, `revision` INTEGER NN, `status` TEXT NN, `messages` TEXT, `reply` TEXT, `task` INTEGER

#### 7.0 destination · usage

`attempt` TEXT PK1, `started` INTEGER NN, `engine` TEXT, `task` INTEGER, `status` TEXT, `ended` INTEGER

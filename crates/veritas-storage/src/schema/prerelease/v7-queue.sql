-- Fictional workspace saved by the pre-release build d13701f6 (schema 7).
PRAGMA application_id=1448233811;
PRAGMA user_version=7;
BEGIN TRANSACTION;
CREATE TABLE native_job_attempts (
    id TEXT PRIMARY KEY, job TEXT NOT NULL REFERENCES native_jobs(id),
    generation INTEGER NOT NULL, deadline INTEGER NOT NULL,
    started INTEGER, status TEXT NOT NULL, finished INTEGER, fingerprint BLOB,
    UNIQUE(job,generation)
) STRICT;
CREATE TABLE native_job_events (
    seq INTEGER PRIMARY KEY, job TEXT NOT NULL REFERENCES native_jobs(id),
    attempt TEXT, status TEXT NOT NULL, at INTEGER NOT NULL, evidence TEXT
) STRICT;
CREATE TABLE native_job_handoffs(
    id TEXT PRIMARY KEY, run TEXT NOT NULL REFERENCES native_jobs(id),
    from_worker TEXT NOT NULL REFERENCES native_workers(id),
    to_worker TEXT NOT NULL REFERENCES native_workers(id),
    attempt TEXT, generation INTEGER NOT NULL, expires INTEGER NOT NULL,
    state TEXT NOT NULL, created INTEGER NOT NULL, decided INTEGER,
    CHECK(from_worker<>to_worker)
) STRICT;
CREATE TABLE native_jobs (
    seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE,
    workspace TEXT NOT NULL REFERENCES preview_workspace(id),
    worker TEXT NOT NULL REFERENCES native_workers(id),
    actor TEXT NOT NULL, session TEXT NOT NULL, request TEXT NOT NULL,
    fingerprint BLOB NOT NULL, consent TEXT NOT NULL,
    work TEXT NOT NULL, destination TEXT NOT NULL, task INTEGER,
    expires INTEGER NOT NULL, available INTEGER NOT NULL, status TEXT NOT NULL,
    attempt TEXT, generation INTEGER NOT NULL DEFAULT 0,
    result TEXT, cents INTEGER NOT NULL DEFAULT 0,
    UNIQUE(workspace,actor,request)
) STRICT;
CREATE TABLE native_provider_attempts (
    request TEXT PRIMARY KEY, queue TEXT NOT NULL UNIQUE, attempt TEXT NOT NULL UNIQUE,
    workspace TEXT NOT NULL REFERENCES preview_workspace(id),
    actor TEXT NOT NULL, session TEXT NOT NULL, signature TEXT NOT NULL,
    thread TEXT NOT NULL, task INTEGER, engine TEXT NOT NULL, mode TEXT NOT NULL,
    created INTEGER NOT NULL, deadline INTEGER NOT NULL, revision INTEGER NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('queued','running','completed','cancelled','interrupted','failed','timeout','unavailable')),
    reply TEXT, synthetic INTEGER NOT NULL DEFAULT 1 CHECK(synthetic IN (0,1)), notice TEXT, executor_attempt TEXT, executor_session TEXT
) STRICT;
CREATE TABLE native_provider_controls (
    workspace TEXT PRIMARY KEY REFERENCES preview_workspace(id),
    revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 9007199254740991),
    paused INTEGER NOT NULL CHECK(paused IN (0,1)),
    approve INTEGER NOT NULL DEFAULT 0 CHECK(approve IN (0,1)),
    hard INTEGER NOT NULL CHECK(hard IN (0,1)),
    monthly_limit INTEGER NOT NULL CHECK(monthly_limit BETWEEN 0 AND 1000000),
    profiles TEXT NOT NULL CHECK(json_valid(profiles) AND json_type(profiles)='object')
) STRICT;
CREATE TABLE native_provider_models (
    workspace TEXT PRIMARY KEY REFERENCES preview_workspace(id),
    revision INTEGER NOT NULL CHECK(revision > 0 AND revision <= 9007199254740991),
    approved TEXT NOT NULL CHECK(json_valid(approved) AND json_type(approved)='array')
) STRICT;
CREATE TABLE native_provider_monitors (
    attempt TEXT PRIMARY KEY, terminal_session TEXT NOT NULL, window TEXT NOT NULL, block TEXT NOT NULL
) STRICT;
CREATE TABLE native_provider_pending(
        request TEXT PRIMARY KEY REFERENCES native_provider_attempts(request) ON DELETE CASCADE,
        payload TEXT NOT NULL CHECK(length(CAST(payload AS BLOB))<=196608 AND json_valid(payload) AND json_type(payload)='array' AND json_array_length(payload)>0),
        approved INTEGER NOT NULL DEFAULT 0 CHECK(approved IN (0,1)),
        endpoint TEXT NOT NULL CHECK(length(endpoint)=64)
    ) STRICT;
CREATE TABLE native_provider_transfers(
 id TEXT PRIMARY KEY,actor TEXT NOT NULL REFERENCES preview_accounts(id),task INTEGER NOT NULL,
 attempt TEXT NOT NULL,holder TEXT NOT NULL,requester TEXT NOT NULL,binding TEXT,
 created INTEGER NOT NULL,status TEXT NOT NULL,resolved INTEGER,successor TEXT,
 UNIQUE(attempt,binding)) STRICT;
CREATE TABLE native_provider_usage (
    workspace TEXT NOT NULL REFERENCES preview_workspace(id), actor TEXT NOT NULL,
    month TEXT NOT NULL, billing TEXT NOT NULL CHECK(billing IN ('actor','workspace')),
    used INTEGER NOT NULL CHECK(used > 0 AND used <= 9007199254740991),
    PRIMARY KEY(workspace,actor,month,billing)
) STRICT;
CREATE TABLE native_rex_views (
    attempt TEXT PRIMARY KEY REFERENCES native_provider_attempts(attempt) ON DELETE CASCADE,
    terminal_session TEXT NOT NULL, checkout TEXT NOT NULL, window TEXT, block TEXT,
    CHECK((window IS NULL) = (block IS NULL))
) STRICT;
CREATE TABLE native_worker_consent (
    id TEXT PRIMARY KEY, worker TEXT NOT NULL REFERENCES native_workers(id),
    actor TEXT NOT NULL, session TEXT NOT NULL, fingerprint BLOB NOT NULL,
    destination TEXT NOT NULL, expires INTEGER NOT NULL
) STRICT;
CREATE TABLE native_worker_control (
    singleton INTEGER PRIMARY KEY CHECK(singleton = 1), paused INTEGER NOT NULL CHECK(paused IN (0,1))
) STRICT;
INSERT INTO "native_worker_control" VALUES(1,1);
CREATE TABLE native_workers (
    id TEXT PRIMARY KEY, workspace TEXT NOT NULL REFERENCES preview_workspace(id),
    kind TEXT NOT NULL CHECK(kind IN ('builtin','python','remote')),
    digest TEXT UNIQUE, enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
    CHECK ((kind = 'remote') = (digest IS NOT NULL))
) STRICT;
CREATE TABLE preview_accounts (
    slot INTEGER PRIMARY KEY CHECK(slot >= 0),
    id TEXT NOT NULL UNIQUE,
    username TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    role TEXT NOT NULL CHECK(
        (slot = 0 AND role = 'owner') OR
        (slot > 0 AND role IN ('admin','member','reviewer','viewer','removed'))
    ),
    password_hash TEXT,
    recovery_hash TEXT,
    credential INTEGER NOT NULL DEFAULT 1 CHECK(credential > 0),
    prefs TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 0 CHECK(version >= 0)
) STRICT;
INSERT INTO "preview_accounts" VALUES(0,'dfb72a28-9f5a-4762-8c35-eb12d5f115cd','fixture-owner','Fixture Owner','owner','retired-fixture','retired-fixture',1,'{"dark":false,"notify":true,"views":[],"alerts":[]}',2);
CREATE TABLE preview_admission (
        operation TEXT PRIMARY KEY, workspace TEXT NOT NULL, actor TEXT NOT NULL,
        session TEXT NOT NULL, capability TEXT NOT NULL, role TEXT NOT NULL,
        credential INTEGER NOT NULL, state TEXT NOT NULL CHECK(state IN ('pending','claimed','revoked'))
    ) STRICT;
CREATE TABLE preview_agent_tokens (
      id TEXT PRIMARY KEY, issuer TEXT NOT NULL REFERENCES preview_accounts(id),
      credential INTEGER NOT NULL,digest TEXT UNIQUE NOT NULL,label TEXT NOT NULL,expires INTEGER NOT NULL
    ) STRICT;
CREATE TABLE preview_clip_history(
       actor TEXT NOT NULL REFERENCES preview_accounts(id),action TEXT NOT NULL CHECK(action IN('save','unlink')),
       task INTEGER NOT NULL CHECK(task>=0),id TEXT NOT NULL,at INTEGER NOT NULL) STRICT;
CREATE TABLE preview_clip_jobs(
       job TEXT PRIMARY KEY,task INTEGER NOT NULL,id TEXT NOT NULL) STRICT;
CREATE TABLE preview_clip_links(
       task INTEGER NOT NULL CHECK(task>=0),id TEXT NOT NULL REFERENCES preview_clips(id),
       guide TEXT CHECK(json_valid(guide) OR guide IS NULL),PRIMARY KEY(task,id)) STRICT;
CREATE TABLE preview_clips(
       id TEXT PRIMARY KEY, type TEXT NOT NULL CHECK(type IN('video/mp4','video/webm')),
       video BLOB NOT NULL CHECK(length(video) BETWEEN 1 AND 4194304)) STRICT;
CREATE TABLE preview_connection_control(
    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
    paused INTEGER NOT NULL CHECK(paused IN(0,1))
) STRICT;
INSERT INTO "preview_connection_control" VALUES(1,0);
CREATE TABLE preview_connection_grants(
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    workspace TEXT NOT NULL REFERENCES preview_workspace(id),
    policy TEXT NOT NULL CHECK(json_valid(policy)),
    state TEXT NOT NULL CHECK(state IN('active','paused','revoked')),
    generation INTEGER NOT NULL,
    used INTEGER NOT NULL DEFAULT 0,
    cents INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE TABLE preview_connection_jobs(
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    grant_id TEXT NOT NULL REFERENCES preview_connection_grants(id),
    request_key TEXT NOT NULL,
    fingerprint BLOB NOT NULL,
    edition TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN('pending approval','queued','running','uncertain','cancelled','succeeded','failed')),
    created INTEGER NOT NULL,
    deadline INTEGER,
    cents INTEGER NOT NULL DEFAULT 0,
    result TEXT,
    request TEXT NOT NULL CHECK(json_valid(request)),
    decision TEXT CHECK(decision IS NULL OR json_valid(decision)),
    worker_attempt TEXT,
    UNIQUE(grant_id,request_key)
) STRICT;
CREATE TABLE preview_identity_audit (
    seq INTEGER PRIMARY KEY,
    actor TEXT NOT NULL,
    action TEXT NOT NULL,
    target TEXT,
    at INTEGER NOT NULL
) STRICT;
INSERT INTO "preview_identity_audit" VALUES(1,'dfb72a28-9f5a-4762-8c35-eb12d5f115cd','setup','dfb72a28-9f5a-4762-8c35-eb12d5f115cd',1798828306184);
CREATE TABLE preview_import_audit(seq INTEGER PRIMARY KEY REFERENCES preview_identity_audit(seq),original_id TEXT NOT NULL UNIQUE,pending INTEGER NOT NULL CHECK(pending IN (0,1))) STRICT;
CREATE TABLE preview_import_manifest(workspace TEXT PRIMARY KEY REFERENCES preview_workspace(id),digest TEXT NOT NULL,report TEXT NOT NULL CHECK(json_valid(report))) STRICT;
CREATE TABLE preview_invitations (
    id TEXT PRIMARY KEY,
    digest TEXT UNIQUE,
    label TEXT NOT NULL,
    expires INTEGER NOT NULL,
    username TEXT,
    recipient TEXT,
    role TEXT,
    accepted INTEGER
) STRICT;
CREATE TABLE preview_journal (
    seq INTEGER PRIMARY KEY,
    task INTEGER NOT NULL,
    revision INTEGER NOT NULL,
    actor TEXT NOT NULL REFERENCES preview_accounts(id),
    at INTEGER NOT NULL,
    created INTEGER NOT NULL CHECK (created IN (0, 1)),
    delta TEXT NOT NULL
, origin TEXT NOT NULL DEFAULT 'human' CHECK(origin IN ('human','system','agent'))) STRICT;
INSERT INTO "preview_journal" VALUES(1,1,2,'dfb72a28-9f5a-4762-8c35-eb12d5f115cd',1798828306194,1,'{"priority":[null,2],"title":[null,"Check the upgrade"],"desc":[null,""],"date":[null,""],"owner":[null,-1],"reviewer":[null,-1],"type":[null,0],"p":[null,0],"s":[null,0],"bin":[null,""],"minutes":[null,0],"checks":[null,null],"events":[null,null]}','human');
INSERT INTO "preview_journal" VALUES(2,2,2,'dfb72a28-9f5a-4762-8c35-eb12d5f115cd',1798828306194,1,'{"priority":[null,2],"title":[null,"Keep every record"],"desc":[null,""],"date":[null,""],"owner":[null,-1],"reviewer":[null,-1],"type":[null,0],"p":[null,0],"s":[null,0],"bin":[null,""],"minutes":[null,0],"checks":[null,null],"events":[null,null]}','human');
INSERT INTO "preview_journal" VALUES(3,1,3,'dfb72a28-9f5a-4762-8c35-eb12d5f115cd',1798828306204,0,'{"title":["Check the upgrade","Check the upgrade twice"]}','human');
CREATE TABLE preview_mutations (
    actor TEXT NOT NULL REFERENCES preview_accounts(id),
    request TEXT NOT NULL,
    fingerprint BLOB NOT NULL,
    revision INTEGER NOT NULL,
    version INTEGER NOT NULL,
    role TEXT NOT NULL,
    PRIMARY KEY (actor, request)
) STRICT;
INSERT INTO "preview_mutations" VALUES('dfb72a28-9f5a-4762-8c35-eb12d5f115cd','45dc55c3-baee-4812-b059-87f9f325f277',X'C273A32342B9A33C9CFEB2F4AA57B5B02AC22B7CF31BF0B9EE7BD80BC6B8D18C',2,1,'owner');
INSERT INTO "preview_mutations" VALUES('dfb72a28-9f5a-4762-8c35-eb12d5f115cd','0ecdd336-ca76-4d26-bd22-8478123df062',X'76798FE36A7D89A2A2493AEAA3989CB890ADE202533FCBAB4DD40FDF5E36DD79',3,2,'owner');
CREATE TABLE preview_pending (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    actor TEXT NOT NULL,
    request TEXT NOT NULL,
    UNIQUE(actor,request),
    FOREIGN KEY(actor,request) REFERENCES preview_mutations(actor,request)
) STRICT;
CREATE TABLE preview_record_fields (
    workspace TEXT NOT NULL REFERENCES preview_record_snapshots(workspace) ON DELETE CASCADE,
    name TEXT NOT NULL,
    position INTEGER NOT NULL CHECK (position >= 0),
    revision INTEGER NOT NULL CHECK (revision >= 0),
    value TEXT,
    item_count INTEGER CHECK (item_count >= 0),
    CHECK ((value IS NULL) != (item_count IS NULL)),
    PRIMARY KEY (workspace, name)
) STRICT;
INSERT INTO "preview_record_fields" VALUES('3d425d7d-bf4e-4ca2-bd1f-8cb6e5e0495f','projects',0,2,NULL,1);
INSERT INTO "preview_record_fields" VALUES('3d425d7d-bf4e-4ca2-bd1f-8cb6e5e0495f','types',1,2,NULL,1);
INSERT INTO "preview_record_fields" VALUES('3d425d7d-bf4e-4ca2-bd1f-8cb6e5e0495f','tasks',2,2,NULL,2);
INSERT INTO "preview_record_fields" VALUES('3d425d7d-bf4e-4ca2-bd1f-8cb6e5e0495f','messages',3,2,NULL,0);
INSERT INTO "preview_record_fields" VALUES('3d425d7d-bf4e-4ca2-bd1f-8cb6e5e0495f','templates',4,2,NULL,0);
CREATE TABLE preview_record_items (
    record INTEGER PRIMARY KEY AUTOINCREMENT,
    workspace TEXT NOT NULL,
    field TEXT NOT NULL,
    position INTEGER NOT NULL CHECK (position >= 0),
    revision INTEGER NOT NULL CHECK (revision >= 0),
    value TEXT NOT NULL,
    FOREIGN KEY (workspace, field) REFERENCES preview_record_fields(workspace, name) ON DELETE CASCADE
) STRICT;
INSERT INTO "preview_record_items" VALUES(1,'3d425d7d-bf4e-4ca2-bd1f-8cb6e5e0495f','projects',0,2,'"Release"');
INSERT INTO "preview_record_items" VALUES(2,'3d425d7d-bf4e-4ca2-bd1f-8cb6e5e0495f','types',0,2,'"Work"');
INSERT INTO "preview_record_items" VALUES(3,'3d425d7d-bf4e-4ca2-bd1f-8cb6e5e0495f','tasks',0,3,'{"id":1,"p":0,"title":"Check the upgrade twice","desc":"","owner":-1,"reviewer":-1,"s":0,"type":0,"minutes":0,"date":"","bin":"","priority":2,"checks":[],"events":[]}');
INSERT INTO "preview_record_items" VALUES(4,'3d425d7d-bf4e-4ca2-bd1f-8cb6e5e0495f','tasks',1,2,'{"id":2,"p":0,"title":"Keep every record","desc":"","owner":-1,"reviewer":-1,"s":0,"type":0,"minutes":0,"date":"","bin":"","priority":2,"checks":[],"events":[]}');
CREATE TABLE preview_record_snapshots (
    workspace TEXT PRIMARY KEY REFERENCES preview_workspace(id),
    revision INTEGER NOT NULL CHECK (revision >= 0),
    has_board INTEGER NOT NULL CHECK (has_board IN (0, 1))
) STRICT;
INSERT INTO "preview_record_snapshots" VALUES('3d425d7d-bf4e-4ca2-bd1f-8cb6e5e0495f',3,1);
CREATE TABLE preview_reserved_names (
            username TEXT PRIMARY KEY,
            actor TEXT NOT NULL,
            credential INTEGER NOT NULL CHECK(credential>0)
         ) STRICT;
CREATE TABLE preview_room_messages(
            seq INTEGER PRIMARY KEY,
            actor TEXT NOT NULL REFERENCES preview_accounts(id),
            request TEXT NOT NULL,
            project INTEGER NOT NULL CHECK(project >= -1),
            task INTEGER CHECK(task >= 0),
            body TEXT NOT NULL,
            at INTEGER NOT NULL,
            UNIQUE(actor,request)
        ) STRICT;
CREATE TABLE preview_room_reads(
            actor TEXT NOT NULL REFERENCES preview_accounts(id),
            project INTEGER NOT NULL CHECK(project >= -1),
            task INTEGER NOT NULL CHECK(task >= -1),
            seq INTEGER NOT NULL REFERENCES preview_room_messages(seq),
            PRIMARY KEY(actor,project,task)
        ) STRICT;
CREATE TABLE preview_rounds(
      seq INTEGER PRIMARY KEY, workspace TEXT NOT NULL,task INTEGER NOT NULL,id TEXT NOT NULL,
      data TEXT NOT NULL CHECK(json_valid(data) AND json_extract(data,'$.id')=id),
      UNIQUE(workspace,task,id)) STRICT;
CREATE TABLE preview_sessions (
    digest TEXT PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    actor TEXT NOT NULL REFERENCES preview_accounts(id),
    credential INTEGER NOT NULL,
    idle INTEGER NOT NULL,
    expires INTEGER NOT NULL,
    client TEXT NOT NULL DEFAULT 'Browser'
) STRICT;
INSERT INTO "preview_sessions" VALUES('retired-session','2cb4d181-3e47-4cb2-a82b-196f0c1e77c7','dfb72a28-9f5a-4762-8c35-eb12d5f115cd',1,1798914706204,1800037906184,'Browser');
CREATE TABLE preview_stream (epoch TEXT PRIMARY KEY) STRICT;
INSERT INTO "preview_stream" VALUES('939a6af4-daab-449a-99b9-4b057da8cf8d');
CREATE TABLE preview_team (
        singleton INTEGER PRIMARY KEY CHECK(singleton=1),host TEXT NOT NULL,
        name TEXT NOT NULL,username TEXT NOT NULL,owner TEXT NOT NULL UNIQUE
    ) STRICT;
CREATE TABLE preview_workflow_runs(
      id TEXT PRIMARY KEY, record TEXT NOT NULL CHECK(json_valid(record) AND json_extract(record,'$.id') IS id),
      due INTEGER NOT NULL CHECK(due>=0), held INTEGER NOT NULL CHECK(held IN(0,1))) STRICT;
CREATE TABLE preview_workspace (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    id TEXT NOT NULL UNIQUE,
    revision INTEGER NOT NULL,
    board TEXT
) STRICT;
INSERT INTO "preview_workspace" VALUES(1,'3d425d7d-bf4e-4ca2-bd1f-8cb6e5e0495f',3,NULL);
CREATE TABLE veritas_storage (
                    singleton INTEGER PRIMARY KEY CHECK (singleton = 1)
                ) STRICT;
INSERT INTO "veritas_storage" VALUES(1);
CREATE INDEX preview_record_fields_order
    ON preview_record_fields(workspace, position);
CREATE INDEX preview_record_fields_revision
    ON preview_record_fields(workspace, revision);
CREATE INDEX preview_record_items_order
    ON preview_record_items(workspace, field, position);
CREATE INDEX preview_record_items_revision
    ON preview_record_items(workspace, revision);
CREATE INDEX preview_session_actor ON preview_sessions(actor, idle);
CREATE UNIQUE INDEX preview_pending_username
    ON preview_invitations(username) WHERE accepted IS NULL;
CREATE TRIGGER preview_identity_audit_update BEFORE UPDATE ON preview_identity_audit
BEGIN SELECT RAISE(ABORT, 'immutable identity audit'); END;
CREATE TRIGGER preview_identity_audit_delete BEFORE DELETE ON preview_identity_audit
BEGIN SELECT RAISE(ABORT, 'immutable identity audit'); END;
CREATE INDEX preview_journal_task ON preview_journal(task, seq);
CREATE TRIGGER journal_update BEFORE UPDATE ON preview_journal
BEGIN SELECT RAISE(ABORT, 'immutable journal'); END;
CREATE TRIGGER journal_delete BEFORE DELETE ON preview_journal
BEGIN SELECT RAISE(ABORT, 'immutable journal'); END;
CREATE INDEX admission_actor ON preview_admission(actor,state);
CREATE INDEX admission_session ON preview_admission(session,state);
CREATE TRIGGER invalidate_authority AFTER UPDATE OF role,credential ON preview_accounts
      WHEN OLD.role != NEW.role OR OLD.credential != NEW.credential
      BEGIN UPDATE preview_admission SET state='revoked' WHERE actor=OLD.id AND state!='revoked'; END;
CREATE TRIGGER invalidate_session AFTER DELETE ON preview_sessions
      BEGIN UPDATE preview_admission SET state='revoked' WHERE session=OLD.id AND state!='revoked'; END;
CREATE TRIGGER withdraw_tokens AFTER UPDATE OF credential,role ON preview_accounts
    WHEN OLD.credential!=NEW.credential OR NEW.role NOT IN ('admin','owner')
    BEGIN DELETE FROM preview_agent_tokens WHERE issuer=NEW.id; END;
CREATE INDEX preview_room_project_order ON preview_room_messages(project,seq);
CREATE INDEX preview_room_thread_order ON preview_room_messages(project,task,seq);
CREATE INDEX native_jobs_dispatch ON native_jobs(worker,status,available,seq);
CREATE UNIQUE INDEX native_job_handoff_unique
    ON native_job_handoffs(run,to_worker) WHERE state='pending';
CREATE INDEX native_job_handoff_due ON native_job_handoffs(state,expires);
CREATE INDEX preview_round_list ON preview_rounds(workspace,task,seq);
CREATE INDEX preview_clip_use ON preview_clip_links(id);
CREATE INDEX preview_connection_job_status ON preview_connection_jobs(grant_id,status,seq);
CREATE INDEX preview_workflow_due ON preview_workflow_runs(due)
         WHERE held=0 AND json_extract(record,'$.status') IN ('scheduled','armed','wait','approval','dispatching');
CREATE INDEX preview_workflow_history ON preview_workflow_runs(json_extract(record,'$.workflow'));
CREATE UNIQUE INDEX preview_workflow_receipt ON preview_workflow_runs(
         json_extract(record,'$.workflow'),json_extract(record,'$.webhook.grantId'),json_extract(record,'$.webhook.job'));
CREATE UNIQUE INDEX native_provider_active_thread ON native_provider_attempts(workspace,actor,thread) WHERE status IN ('queued','running');
CREATE UNIQUE INDEX native_provider_active_task ON native_provider_attempts(workspace,task) WHERE status IN ('queued','running') AND task IS NOT NULL;
CREATE TRIGGER native_provider_release_payload AFTER UPDATE OF status ON native_provider_attempts
    WHEN OLD.status='queued' AND NEW.status!='queued'
    BEGIN DELETE FROM native_provider_pending WHERE request=OLD.request; END;
CREATE TRIGGER native_provider_end_session AFTER DELETE ON preview_sessions
    BEGIN UPDATE native_provider_attempts SET status='cancelled',revision=revision+1
    WHERE session=OLD.id AND status='queued'; END;
CREATE INDEX native_transfer_task ON native_provider_transfers(actor,task);
CREATE INDEX native_attempt_task ON native_provider_attempts(actor,task);
DELETE FROM "sqlite_sequence";
INSERT INTO "sqlite_sequence" VALUES('preview_record_items',4);
INSERT INTO "sqlite_sequence" VALUES('preview_pending',2);
COMMIT;

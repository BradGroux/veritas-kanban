-- VERITAS 7 workspace schema. Released migrations never change: a workspace
-- records each file's checksum. Add a new numbered file for the next change.

CREATE TABLE workspace (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    id TEXT NOT NULL UNIQUE,
    revision INTEGER NOT NULL,
    board TEXT
) STRICT;
CREATE TABLE event_stream (epoch TEXT PRIMARY KEY) STRICT;
CREATE TABLE record_snapshots (
    workspace TEXT PRIMARY KEY REFERENCES workspace(id),
    revision INTEGER NOT NULL CHECK (revision >= 0),
    has_board INTEGER NOT NULL CHECK (has_board IN (0, 1))
) STRICT;
CREATE TABLE record_fields (
    workspace TEXT NOT NULL REFERENCES record_snapshots(workspace) ON DELETE CASCADE,
    name TEXT NOT NULL,
    position INTEGER NOT NULL CHECK (position >= 0),
    revision INTEGER NOT NULL CHECK (revision >= 0),
    value TEXT,
    item_count INTEGER CHECK (item_count >= 0),
    CHECK ((value IS NULL) != (item_count IS NULL)),
    PRIMARY KEY (workspace, name)
) STRICT;
CREATE INDEX record_fields_order
    ON record_fields(workspace, position);
CREATE INDEX record_fields_revision
    ON record_fields(workspace, revision);
CREATE TABLE record_items (
    record INTEGER PRIMARY KEY AUTOINCREMENT,
    workspace TEXT NOT NULL,
    field TEXT NOT NULL,
    position INTEGER NOT NULL CHECK (position >= 0),
    revision INTEGER NOT NULL CHECK (revision >= 0),
    value TEXT NOT NULL,
    FOREIGN KEY (workspace, field) REFERENCES record_fields(workspace, name) ON DELETE CASCADE
) STRICT;
CREATE INDEX record_items_order
    ON record_items(workspace, field, position);
CREATE INDEX record_items_revision
    ON record_items(workspace, revision);
CREATE TABLE accounts (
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
CREATE TABLE sessions (
    digest TEXT PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    actor TEXT NOT NULL REFERENCES accounts(id),
    credential INTEGER NOT NULL,
    idle INTEGER NOT NULL,
    expires INTEGER NOT NULL,
    client TEXT NOT NULL DEFAULT 'Browser'
) STRICT;
CREATE INDEX session_actor ON sessions(actor, idle);
CREATE TABLE invitations (
    id TEXT PRIMARY KEY,
    digest TEXT UNIQUE,
    label TEXT NOT NULL,
    expires INTEGER NOT NULL,
    username TEXT,
    recipient TEXT,
    role TEXT,
    accepted INTEGER
) STRICT;
CREATE UNIQUE INDEX invitation_pending_username
    ON invitations(username) WHERE accepted IS NULL;
CREATE TABLE identity_audit (
    seq INTEGER PRIMARY KEY,
    actor TEXT NOT NULL,
    action TEXT NOT NULL,
    target TEXT,
    at INTEGER NOT NULL
) STRICT;
CREATE TRIGGER identity_audit_update BEFORE UPDATE ON identity_audit
BEGIN SELECT RAISE(ABORT, 'immutable identity audit'); END;
CREATE TRIGGER identity_audit_delete BEFORE DELETE ON identity_audit
BEGIN SELECT RAISE(ABORT, 'immutable identity audit'); END;
CREATE TABLE journal (
    seq INTEGER PRIMARY KEY,
    task INTEGER NOT NULL,
    revision INTEGER NOT NULL,
    actor TEXT NOT NULL REFERENCES accounts(id),
    at INTEGER NOT NULL,
    created INTEGER NOT NULL CHECK (created IN (0, 1)),
    delta TEXT NOT NULL,
    origin TEXT NOT NULL DEFAULT 'human' CHECK(origin IN ('human','system','agent'))) STRICT;
CREATE INDEX journal_task ON journal(task, seq);
CREATE TRIGGER journal_update BEFORE UPDATE ON journal
BEGIN SELECT RAISE(ABORT, 'immutable journal'); END;
CREATE TRIGGER journal_delete BEFORE DELETE ON journal
BEGIN SELECT RAISE(ABORT, 'immutable journal'); END;
CREATE TABLE mutations (
    actor TEXT NOT NULL REFERENCES accounts(id),
    request TEXT NOT NULL,
    fingerprint BLOB NOT NULL,
    revision INTEGER NOT NULL,
    version INTEGER NOT NULL,
    role TEXT NOT NULL,
    PRIMARY KEY (actor, request)
) STRICT;
CREATE TABLE pending_mutations (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    actor TEXT NOT NULL,
    request TEXT NOT NULL,
    UNIQUE(actor,request),
    FOREIGN KEY(actor,request) REFERENCES mutations(actor,request)
) STRICT;
CREATE TABLE reserved_names (
    username TEXT PRIMARY KEY,
    actor TEXT NOT NULL,
    credential INTEGER NOT NULL CHECK(credential>0)
) STRICT;
CREATE TABLE team (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1),host TEXT NOT NULL,
    name TEXT NOT NULL,username TEXT NOT NULL,owner TEXT NOT NULL UNIQUE
) STRICT;
CREATE TABLE admissions (
    operation TEXT PRIMARY KEY, workspace TEXT NOT NULL, actor TEXT NOT NULL,
    session TEXT NOT NULL, capability TEXT NOT NULL, role TEXT NOT NULL,
    credential INTEGER NOT NULL, state TEXT NOT NULL CHECK(state IN ('pending','claimed','revoked'))
) STRICT;
CREATE INDEX admission_actor ON admissions(actor,state);
CREATE INDEX admission_session ON admissions(session,state);
CREATE TRIGGER invalidate_authority AFTER UPDATE OF role,credential ON accounts
    WHEN OLD.role != NEW.role OR OLD.credential != NEW.credential
    BEGIN UPDATE admissions SET state='revoked' WHERE actor=OLD.id AND state!='revoked'; END;
CREATE TRIGGER invalidate_session AFTER DELETE ON sessions
    BEGIN UPDATE admissions SET state='revoked' WHERE session=OLD.id AND state!='revoked'; END;
CREATE TABLE agent_tokens (
    id TEXT PRIMARY KEY, issuer TEXT NOT NULL REFERENCES accounts(id),
    credential INTEGER NOT NULL,digest TEXT UNIQUE NOT NULL,label TEXT NOT NULL,expires INTEGER NOT NULL
) STRICT;
CREATE TRIGGER withdraw_tokens AFTER UPDATE OF credential,role ON accounts
    WHEN OLD.credential!=NEW.credential OR NEW.role NOT IN ('admin','owner')
    BEGIN DELETE FROM agent_tokens WHERE issuer=NEW.id; END;
CREATE TABLE room_messages(
    seq INTEGER PRIMARY KEY,
    actor TEXT NOT NULL REFERENCES accounts(id),
    request TEXT NOT NULL,
    project INTEGER NOT NULL CHECK(project >= -1),
    task INTEGER CHECK(task >= 0),
    body TEXT NOT NULL,
    at INTEGER NOT NULL,
    UNIQUE(actor,request)
) STRICT;
CREATE INDEX room_project_order ON room_messages(project,seq);
CREATE INDEX room_thread_order ON room_messages(project,task,seq);
CREATE TABLE room_reads(
    actor TEXT NOT NULL REFERENCES accounts(id),
    project INTEGER NOT NULL CHECK(project >= -1),
    task INTEGER NOT NULL CHECK(task >= -1),
    seq INTEGER NOT NULL REFERENCES room_messages(seq),
    PRIMARY KEY(actor,project,task)
) STRICT;
CREATE TABLE workers (
    id TEXT PRIMARY KEY, workspace TEXT NOT NULL REFERENCES workspace(id),
    kind TEXT NOT NULL CHECK(kind IN ('builtin','python','remote')),
    digest TEXT UNIQUE, enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
    CHECK ((kind = 'remote') = (digest IS NOT NULL))
) STRICT;
CREATE TABLE worker_control (
    singleton INTEGER PRIMARY KEY CHECK(singleton = 1), paused INTEGER NOT NULL CHECK(paused IN (0,1))
) STRICT;
INSERT INTO worker_control VALUES (1,1);
CREATE TABLE worker_consent (
    id TEXT PRIMARY KEY, worker TEXT NOT NULL REFERENCES workers(id),
    actor TEXT NOT NULL, session TEXT NOT NULL, fingerprint BLOB NOT NULL,
    destination TEXT NOT NULL, expires INTEGER NOT NULL
) STRICT;
CREATE TABLE worker_jobs (
    seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE,
    workspace TEXT NOT NULL REFERENCES workspace(id),
    worker TEXT NOT NULL REFERENCES workers(id),
    actor TEXT NOT NULL, session TEXT NOT NULL, request TEXT NOT NULL,
    fingerprint BLOB NOT NULL, consent TEXT NOT NULL,
    work TEXT NOT NULL, destination TEXT NOT NULL, task INTEGER,
    expires INTEGER NOT NULL, available INTEGER NOT NULL, status TEXT NOT NULL,
    attempt TEXT, generation INTEGER NOT NULL DEFAULT 0,
    result TEXT, cents INTEGER NOT NULL DEFAULT 0,
    UNIQUE(workspace,actor,request)
) STRICT;
CREATE INDEX worker_jobs_dispatch ON worker_jobs(worker,status,available,seq);
CREATE INDEX worker_jobs_active ON worker_jobs(seq)
    WHERE status IN ('queued','leased','running');
CREATE INDEX worker_jobs_task_hold ON worker_jobs(workspace,task,seq)
    WHERE task IS NOT NULL AND status IN ('leased','running','uncertain');
CREATE TABLE worker_job_attempts (
    id TEXT PRIMARY KEY, job TEXT NOT NULL REFERENCES worker_jobs(id),
    generation INTEGER NOT NULL, deadline INTEGER NOT NULL,
    started INTEGER, status TEXT NOT NULL, finished INTEGER, fingerprint BLOB,
    UNIQUE(job,generation)
) STRICT;
CREATE TABLE worker_job_events (
    seq INTEGER PRIMARY KEY, job TEXT NOT NULL REFERENCES worker_jobs(id),
    attempt TEXT, status TEXT NOT NULL, at INTEGER NOT NULL, evidence TEXT
) STRICT;
CREATE TABLE worker_job_handoffs(
    id TEXT PRIMARY KEY, run TEXT NOT NULL REFERENCES worker_jobs(id),
    from_worker TEXT NOT NULL REFERENCES workers(id),
    to_worker TEXT NOT NULL REFERENCES workers(id),
    attempt TEXT, generation INTEGER NOT NULL, expires INTEGER NOT NULL,
    state TEXT NOT NULL, created INTEGER NOT NULL, decided INTEGER,
    CHECK(from_worker<>to_worker)
) STRICT;
CREATE UNIQUE INDEX worker_job_handoff_unique
    ON worker_job_handoffs(run,to_worker) WHERE state='pending';
CREATE INDEX worker_job_handoff_due ON worker_job_handoffs(state,expires);
CREATE TABLE review_rounds(
    seq INTEGER PRIMARY KEY, workspace TEXT NOT NULL,task INTEGER NOT NULL,id TEXT NOT NULL,
    data TEXT NOT NULL CHECK(json_valid(data) AND json_extract(data,'$.id')=id),
    UNIQUE(workspace,task,id)) STRICT;
CREATE INDEX review_rounds_task ON review_rounds(workspace,task,seq);
CREATE INDEX review_rounds_id ON review_rounds(workspace,id,task);
CREATE TABLE clips(
    id TEXT PRIMARY KEY, type TEXT NOT NULL CHECK(type IN('video/mp4','video/webm')),
    video BLOB NOT NULL CHECK(length(video) BETWEEN 1 AND 4194304)) STRICT;
CREATE TABLE clip_links(
    task INTEGER NOT NULL CHECK(task>=0),id TEXT NOT NULL REFERENCES clips(id),
    guide TEXT CHECK(json_valid(guide) OR guide IS NULL),PRIMARY KEY(task,id)) STRICT;
CREATE INDEX clip_use ON clip_links(id);
CREATE TABLE clip_history(
    actor TEXT NOT NULL REFERENCES accounts(id),action TEXT NOT NULL CHECK(action IN('save','unlink')),
    task INTEGER NOT NULL CHECK(task>=0),id TEXT NOT NULL,at INTEGER NOT NULL) STRICT;
CREATE TABLE clip_jobs(
    job TEXT PRIMARY KEY,task INTEGER NOT NULL,id TEXT NOT NULL) STRICT;
CREATE TABLE connection_control(
    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
    paused INTEGER NOT NULL CHECK(paused IN(0,1))
) STRICT;
INSERT INTO connection_control VALUES (1,0);
CREATE TABLE connection_grants(
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    workspace TEXT NOT NULL REFERENCES workspace(id),
    policy TEXT NOT NULL CHECK(json_valid(policy)),
    state TEXT NOT NULL CHECK(state IN('active','paused','revoked')),
    generation INTEGER NOT NULL,
    used INTEGER NOT NULL DEFAULT 0,
    cents INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE TABLE connection_jobs(
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    grant_id TEXT NOT NULL REFERENCES connection_grants(id),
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
CREATE INDEX connection_job_status ON connection_jobs(grant_id,status,seq);
CREATE INDEX connection_running_deadline ON connection_jobs(deadline) WHERE status='running';
CREATE TABLE workflow_runs(
    id TEXT PRIMARY KEY, record TEXT NOT NULL CHECK(json_valid(record) AND json_extract(record,'$.id') IS id),
    due INTEGER NOT NULL CHECK(due>=0), held INTEGER NOT NULL CHECK(held IN(0,1))) STRICT;
CREATE INDEX workflow_due ON workflow_runs(due)
    WHERE held=0 AND json_extract(record,'$.status') IN ('scheduled','armed','wait','approval','dispatching');
CREATE INDEX workflow_history ON workflow_runs(json_extract(record,'$.workflow'));
CREATE UNIQUE INDEX workflow_receipt ON workflow_runs(
    json_extract(record,'$.workflow'),json_extract(record,'$.webhook.grantId'),json_extract(record,'$.webhook.job'));
CREATE TABLE provider_attempts (
    request TEXT PRIMARY KEY, queue TEXT NOT NULL UNIQUE, attempt TEXT NOT NULL UNIQUE,
    workspace TEXT NOT NULL REFERENCES workspace(id),
    actor TEXT NOT NULL, session TEXT NOT NULL, signature TEXT NOT NULL,
    thread TEXT NOT NULL, task INTEGER, engine TEXT NOT NULL, mode TEXT NOT NULL,
    created INTEGER NOT NULL, deadline INTEGER NOT NULL, revision INTEGER NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('queued','running','completed','cancelled','interrupted','failed','timeout','unavailable')),
    reply TEXT, synthetic INTEGER NOT NULL DEFAULT 1 CHECK(synthetic IN (0,1)), notice TEXT, executor_attempt TEXT, executor_session TEXT,
    endpoint_id TEXT) STRICT;
CREATE UNIQUE INDEX provider_active_thread ON provider_attempts(workspace,actor,thread) WHERE status IN ('queued','running');
CREATE UNIQUE INDEX provider_active_task ON provider_attempts(workspace,task) WHERE status IN ('queued','running') AND task IS NOT NULL;
CREATE TABLE provider_usage (
    workspace TEXT NOT NULL REFERENCES workspace(id), actor TEXT NOT NULL,
    month TEXT NOT NULL, billing TEXT NOT NULL CHECK(billing IN ('actor','workspace')),
    used INTEGER NOT NULL CHECK(used > 0 AND used <= 9007199254740991),
    PRIMARY KEY(workspace,actor,month,billing)
) STRICT;
CREATE TABLE provider_monitors (
    attempt TEXT PRIMARY KEY, terminal_session TEXT NOT NULL, window TEXT NOT NULL, block TEXT NOT NULL
) STRICT;
CREATE TABLE provider_controls (
    workspace TEXT PRIMARY KEY REFERENCES workspace(id),
    revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 9007199254740991),
    paused INTEGER NOT NULL CHECK(paused IN (0,1)),
    approve INTEGER NOT NULL DEFAULT 0 CHECK(approve IN (0,1)),
    hard INTEGER NOT NULL CHECK(hard IN (0,1)),
    monthly_limit INTEGER NOT NULL CHECK(monthly_limit BETWEEN 0 AND 1000000),
    profiles TEXT NOT NULL CHECK(json_valid(profiles) AND json_type(profiles)='object')
) STRICT;
CREATE TABLE provider_models (
    workspace TEXT PRIMARY KEY REFERENCES workspace(id),
    revision INTEGER NOT NULL CHECK(revision > 0 AND revision <= 9007199254740991),
    approved TEXT NOT NULL CHECK(json_valid(approved) AND json_type(approved)='array')
) STRICT;
CREATE TABLE rex_views (
    attempt TEXT PRIMARY KEY REFERENCES provider_attempts(attempt) ON DELETE CASCADE,
    terminal_session TEXT NOT NULL, checkout TEXT NOT NULL, window TEXT, block TEXT,
    CHECK((window IS NULL) = (block IS NULL))
) STRICT;
CREATE TABLE provider_pending(
    request TEXT PRIMARY KEY REFERENCES provider_attempts(request) ON DELETE CASCADE,
    payload TEXT NOT NULL CHECK(length(CAST(payload AS BLOB))<=196608 AND json_valid(payload) AND json_type(payload)='array' AND json_array_length(payload)>0),
    approved INTEGER NOT NULL DEFAULT 0 CHECK(approved IN (0,1)),
    endpoint TEXT NOT NULL CHECK(length(endpoint)=64)
) STRICT;
CREATE TRIGGER provider_release_payload AFTER UPDATE OF status ON provider_attempts
    WHEN OLD.status='queued' AND NEW.status!='queued'
    BEGIN DELETE FROM provider_pending WHERE request=OLD.request; END;
CREATE TRIGGER provider_end_session AFTER DELETE ON sessions
    BEGIN UPDATE provider_attempts SET status='cancelled',revision=revision+1
    WHERE session=OLD.id AND status='queued'; END;
CREATE TABLE provider_transfers(
    id TEXT PRIMARY KEY,actor TEXT NOT NULL REFERENCES accounts(id),task INTEGER NOT NULL,
    attempt TEXT NOT NULL,holder TEXT NOT NULL,requester TEXT NOT NULL,binding TEXT,
    created INTEGER NOT NULL,status TEXT NOT NULL,resolved INTEGER,successor TEXT,
    UNIQUE(attempt,binding)) STRICT;
CREATE INDEX provider_transfer_task ON provider_transfers(actor,task);
CREATE INDEX provider_attempt_task ON provider_attempts(actor,task);
CREATE TABLE pi_journal (
    request TEXT PRIMARY KEY REFERENCES provider_attempts(request) ON DELETE CASCADE,
    events TEXT NOT NULL CHECK(length(events)<=163840),
    terminal TEXT
) STRICT;
CREATE TABLE import_audit(seq INTEGER PRIMARY KEY REFERENCES identity_audit(seq),original_id TEXT NOT NULL UNIQUE,pending INTEGER NOT NULL CHECK(pending IN (0,1))) STRICT;
CREATE TABLE import_manifest(workspace TEXT PRIMARY KEY REFERENCES workspace(id),digest TEXT NOT NULL,report TEXT NOT NULL CHECK(json_valid(report))) STRICT;

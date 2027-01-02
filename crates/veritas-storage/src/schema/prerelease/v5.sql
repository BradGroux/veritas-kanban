-- Fictional workspace saved by the pre-release build ab3187f0 (schema 5).
PRAGMA application_id=1448233811;
PRAGMA user_version=5;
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
INSERT INTO "preview_accounts" VALUES(0,'e4c2db90-83cf-4305-accf-38d8cca49436','fixture-owner','Fixture Owner','owner','retired-fixture','retired-fixture',1,'{"dark":false,"notify":true,"views":[],"alerts":[]}',2);
CREATE TABLE preview_admission (
        operation TEXT PRIMARY KEY, workspace TEXT NOT NULL, actor TEXT NOT NULL,
        session TEXT NOT NULL, capability TEXT NOT NULL, role TEXT NOT NULL,
        credential INTEGER NOT NULL, state TEXT NOT NULL CHECK(state IN ('pending','claimed','revoked'))
    ) STRICT;
CREATE TABLE preview_agent_tokens (
      id TEXT PRIMARY KEY, issuer TEXT NOT NULL REFERENCES preview_accounts(id),
      credential INTEGER NOT NULL,digest TEXT UNIQUE NOT NULL,label TEXT NOT NULL,expires INTEGER NOT NULL
    ) STRICT;
CREATE TABLE preview_identity_audit (
    seq INTEGER PRIMARY KEY,
    actor TEXT NOT NULL,
    action TEXT NOT NULL,
    target TEXT,
    at INTEGER NOT NULL
) STRICT;
INSERT INTO "preview_identity_audit" VALUES(1,'e4c2db90-83cf-4305-accf-38d8cca49436','setup','e4c2db90-83cf-4305-accf-38d8cca49436',1798828239561);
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
INSERT INTO "preview_journal" VALUES(1,1,2,'e4c2db90-83cf-4305-accf-38d8cca49436',1798828239615,1,'{"priority":[null,2],"title":[null,"Check the upgrade"],"desc":[null,""],"date":[null,""],"owner":[null,-1],"reviewer":[null,-1],"type":[null,0],"p":[null,0],"s":[null,0],"bin":[null,""],"minutes":[null,0],"checks":[null,null],"events":[null,null]}','human');
INSERT INTO "preview_journal" VALUES(2,2,2,'e4c2db90-83cf-4305-accf-38d8cca49436',1798828239615,1,'{"priority":[null,2],"title":[null,"Keep every record"],"desc":[null,""],"date":[null,""],"owner":[null,-1],"reviewer":[null,-1],"type":[null,0],"p":[null,0],"s":[null,0],"bin":[null,""],"minutes":[null,0],"checks":[null,null],"events":[null,null]}','human');
INSERT INTO "preview_journal" VALUES(3,1,3,'e4c2db90-83cf-4305-accf-38d8cca49436',1798828239644,0,'{"title":["Check the upgrade","Check the upgrade twice"]}','human');
CREATE TABLE preview_mutations (
    actor TEXT NOT NULL REFERENCES preview_accounts(id),
    request TEXT NOT NULL,
    fingerprint BLOB NOT NULL,
    revision INTEGER NOT NULL,
    version INTEGER NOT NULL,
    role TEXT NOT NULL,
    PRIMARY KEY (actor, request)
) STRICT;
INSERT INTO "preview_mutations" VALUES('e4c2db90-83cf-4305-accf-38d8cca49436','b9b332c3-ad63-40c2-b4dc-931ae16afae8',X'1284FFA4AC783C92D3B2E49538CB7738A6B8100A568C0F374DC1CC94344CE2D2',2,1,'owner');
INSERT INTO "preview_mutations" VALUES('e4c2db90-83cf-4305-accf-38d8cca49436','09fae64b-2f8c-4aed-a5bb-56263274fecd',X'E2ABD8A5B5CF5D790D19AC9F120B0E86CFE7B116AF96B32A34F23E7E00280304',3,2,'owner');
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
INSERT INTO "preview_record_fields" VALUES('be61f2ad-d664-44bd-b11a-c9b0de577d09','projects',0,2,NULL,1);
INSERT INTO "preview_record_fields" VALUES('be61f2ad-d664-44bd-b11a-c9b0de577d09','types',1,2,NULL,1);
INSERT INTO "preview_record_fields" VALUES('be61f2ad-d664-44bd-b11a-c9b0de577d09','tasks',2,2,NULL,2);
INSERT INTO "preview_record_fields" VALUES('be61f2ad-d664-44bd-b11a-c9b0de577d09','messages',3,2,NULL,0);
INSERT INTO "preview_record_fields" VALUES('be61f2ad-d664-44bd-b11a-c9b0de577d09','templates',4,2,NULL,0);
CREATE TABLE preview_record_items (
    record INTEGER PRIMARY KEY AUTOINCREMENT,
    workspace TEXT NOT NULL,
    field TEXT NOT NULL,
    position INTEGER NOT NULL CHECK (position >= 0),
    revision INTEGER NOT NULL CHECK (revision >= 0),
    value TEXT NOT NULL,
    FOREIGN KEY (workspace, field) REFERENCES preview_record_fields(workspace, name) ON DELETE CASCADE
) STRICT;
INSERT INTO "preview_record_items" VALUES(1,'be61f2ad-d664-44bd-b11a-c9b0de577d09','projects',0,2,'"Release"');
INSERT INTO "preview_record_items" VALUES(2,'be61f2ad-d664-44bd-b11a-c9b0de577d09','types',0,2,'"Work"');
INSERT INTO "preview_record_items" VALUES(3,'be61f2ad-d664-44bd-b11a-c9b0de577d09','tasks',0,3,'{"id":1,"p":0,"title":"Check the upgrade twice","desc":"","owner":-1,"reviewer":-1,"s":0,"type":0,"minutes":0,"date":"","bin":"","priority":2,"checks":[],"events":[]}');
INSERT INTO "preview_record_items" VALUES(4,'be61f2ad-d664-44bd-b11a-c9b0de577d09','tasks',1,2,'{"id":2,"p":0,"title":"Keep every record","desc":"","owner":-1,"reviewer":-1,"s":0,"type":0,"minutes":0,"date":"","bin":"","priority":2,"checks":[],"events":[]}');
CREATE TABLE preview_record_snapshots (
    workspace TEXT PRIMARY KEY REFERENCES preview_workspace(id),
    revision INTEGER NOT NULL CHECK (revision >= 0),
    has_board INTEGER NOT NULL CHECK (has_board IN (0, 1))
) STRICT;
INSERT INTO "preview_record_snapshots" VALUES('be61f2ad-d664-44bd-b11a-c9b0de577d09',3,1);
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
INSERT INTO "preview_sessions" VALUES('retired-session','5b3d5ac8-f187-43a8-9f14-bfbb61a5bf3a','e4c2db90-83cf-4305-accf-38d8cca49436',1,1798914639644,1800037839561,'Browser');
CREATE TABLE preview_stream (epoch TEXT PRIMARY KEY) STRICT;
INSERT INTO "preview_stream" VALUES('a9f6a3ba-a308-4268-af26-883618aa92e9');
CREATE TABLE preview_team (
        singleton INTEGER PRIMARY KEY CHECK(singleton=1),host TEXT NOT NULL,
        name TEXT NOT NULL,username TEXT NOT NULL,owner TEXT NOT NULL UNIQUE
    ) STRICT;
CREATE TABLE preview_workspace (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    id TEXT NOT NULL UNIQUE,
    revision INTEGER NOT NULL,
    board TEXT
) STRICT;
INSERT INTO "preview_workspace" VALUES(1,'be61f2ad-d664-44bd-b11a-c9b0de577d09',3,NULL);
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
DELETE FROM "sqlite_sequence";
INSERT INTO "sqlite_sequence" VALUES('preview_record_items',4);
INSERT INTO "sqlite_sequence" VALUES('preview_pending',2);
COMMIT;

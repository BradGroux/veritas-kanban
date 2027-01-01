-- Fictional workspace saved by the pre-release build c421c3a6 (schema 2).
PRAGMA application_id=1448233811;
PRAGMA user_version=2;
BEGIN TRANSACTION;
CREATE TABLE preview_journal (
    seq INTEGER PRIMARY KEY,
    task INTEGER NOT NULL,
    revision INTEGER NOT NULL,
    actor TEXT NOT NULL REFERENCES preview_owner(id),
    at INTEGER NOT NULL,
    created INTEGER NOT NULL CHECK (created IN (0, 1)),
    delta TEXT NOT NULL
) STRICT;
INSERT INTO "preview_journal" VALUES(1,1,2,'e68c96cf-73d7-4ed2-bfaf-22f0fb16b0a4',1798828094073,1,'{"priority":[null,2],"title":[null,"Check the upgrade"],"desc":[null,""],"date":[null,""],"owner":[null,-1],"reviewer":[null,-1],"type":[null,0],"p":[null,0],"s":[null,0],"bin":[null,""],"minutes":[null,0],"checks":[null,null],"events":[null,null]}');
INSERT INTO "preview_journal" VALUES(2,2,2,'e68c96cf-73d7-4ed2-bfaf-22f0fb16b0a4',1798828094073,1,'{"priority":[null,2],"title":[null,"Keep every record"],"desc":[null,""],"date":[null,""],"owner":[null,-1],"reviewer":[null,-1],"type":[null,0],"p":[null,0],"s":[null,0],"bin":[null,""],"minutes":[null,0],"checks":[null,null],"events":[null,null]}');
INSERT INTO "preview_journal" VALUES(3,1,3,'e68c96cf-73d7-4ed2-bfaf-22f0fb16b0a4',1798828094207,0,'{"title":["Check the upgrade","Check the upgrade twice"]}');
CREATE TABLE preview_mutations (
    actor TEXT NOT NULL REFERENCES preview_owner(id),
    request TEXT NOT NULL,
    fingerprint BLOB NOT NULL,
    revision INTEGER NOT NULL,
    version INTEGER NOT NULL,
    PRIMARY KEY (actor, request)
) STRICT;
INSERT INTO "preview_mutations" VALUES('e68c96cf-73d7-4ed2-bfaf-22f0fb16b0a4','8c215161-4859-401c-a8a1-c92ab5b2fb44',X'9A17E6038E8D04F9E9A6EEFB9B1C90FE489B3847666D7ADC022E8B0C140BC123',2,1);
INSERT INTO "preview_mutations" VALUES('e68c96cf-73d7-4ed2-bfaf-22f0fb16b0a4','759353f8-2998-4213-aaec-36467711ea36',X'640438E5FBB852AD09F8D17A5E21084CA6230149F5D63351D02AF3599DB6B84F',3,2);
CREATE TABLE preview_owner (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    id TEXT NOT NULL UNIQUE,
    username TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    prefs TEXT NOT NULL,
    version INTEGER NOT NULL
) STRICT;
INSERT INTO "preview_owner" VALUES(1,'e68c96cf-73d7-4ed2-bfaf-22f0fb16b0a4','fixture-owner','Fixture Owner','retired-fixture','{"dark":false,"notify":true,"views":[],"alerts":[]}',2);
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
INSERT INTO "preview_record_fields" VALUES('64268c45-4a12-4883-a4d3-37f6d28cd2ef','projects',0,2,NULL,1);
INSERT INTO "preview_record_fields" VALUES('64268c45-4a12-4883-a4d3-37f6d28cd2ef','types',1,2,NULL,1);
INSERT INTO "preview_record_fields" VALUES('64268c45-4a12-4883-a4d3-37f6d28cd2ef','tasks',2,2,NULL,2);
INSERT INTO "preview_record_fields" VALUES('64268c45-4a12-4883-a4d3-37f6d28cd2ef','messages',3,2,NULL,0);
INSERT INTO "preview_record_fields" VALUES('64268c45-4a12-4883-a4d3-37f6d28cd2ef','templates',4,2,NULL,0);
CREATE TABLE preview_record_items (
    record INTEGER PRIMARY KEY AUTOINCREMENT,
    workspace TEXT NOT NULL,
    field TEXT NOT NULL,
    position INTEGER NOT NULL CHECK (position >= 0),
    revision INTEGER NOT NULL CHECK (revision >= 0),
    value TEXT NOT NULL,
    FOREIGN KEY (workspace, field) REFERENCES preview_record_fields(workspace, name) ON DELETE CASCADE
) STRICT;
INSERT INTO "preview_record_items" VALUES(1,'64268c45-4a12-4883-a4d3-37f6d28cd2ef','projects',0,2,'"Release"');
INSERT INTO "preview_record_items" VALUES(2,'64268c45-4a12-4883-a4d3-37f6d28cd2ef','types',0,2,'"Work"');
INSERT INTO "preview_record_items" VALUES(3,'64268c45-4a12-4883-a4d3-37f6d28cd2ef','tasks',0,3,'{"id":1,"p":0,"title":"Check the upgrade twice","desc":"","owner":-1,"reviewer":-1,"s":0,"type":0,"minutes":0,"date":"","bin":"","priority":2,"checks":[],"events":[]}');
INSERT INTO "preview_record_items" VALUES(4,'64268c45-4a12-4883-a4d3-37f6d28cd2ef','tasks',1,2,'{"id":2,"p":0,"title":"Keep every record","desc":"","owner":-1,"reviewer":-1,"s":0,"type":0,"minutes":0,"date":"","bin":"","priority":2,"checks":[],"events":[]}');
CREATE TABLE preview_record_snapshots (
    workspace TEXT PRIMARY KEY REFERENCES preview_workspace(id),
    revision INTEGER NOT NULL CHECK (revision >= 0),
    has_board INTEGER NOT NULL CHECK (has_board IN (0, 1))
) STRICT;
INSERT INTO "preview_record_snapshots" VALUES('64268c45-4a12-4883-a4d3-37f6d28cd2ef',3,1);
CREATE TABLE preview_sessions (
    digest TEXT PRIMARY KEY,
    actor TEXT NOT NULL REFERENCES preview_owner(id),
    expires INTEGER NOT NULL
) STRICT;
INSERT INTO "preview_sessions" VALUES('retired-session','e68c96cf-73d7-4ed2-bfaf-22f0fb16b0a4',1800037693915);
CREATE TABLE preview_stream (epoch TEXT PRIMARY KEY) STRICT;
INSERT INTO "preview_stream" VALUES('f6fe4003-1090-45a0-bc93-1e8cc930d7fa');
CREATE TABLE preview_workspace (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    id TEXT NOT NULL UNIQUE,
    revision INTEGER NOT NULL,
    board TEXT
) STRICT;
INSERT INTO "preview_workspace" VALUES(1,'64268c45-4a12-4883-a4d3-37f6d28cd2ef',3,NULL);
CREATE TABLE veritas_storage (
                    singleton INTEGER PRIMARY KEY CHECK (singleton = 1)
                ) STRICT;
INSERT INTO "veritas_storage" VALUES(1);
CREATE INDEX preview_journal_task ON preview_journal(task, seq);
CREATE TRIGGER journal_update BEFORE UPDATE ON preview_journal
BEGIN SELECT RAISE(ABORT, 'immutable journal'); END;
CREATE TRIGGER journal_delete BEFORE DELETE ON preview_journal
BEGIN SELECT RAISE(ABORT, 'immutable journal'); END;
CREATE INDEX preview_record_fields_order
    ON preview_record_fields(workspace, position);
CREATE INDEX preview_record_fields_revision
    ON preview_record_fields(workspace, revision);
CREATE INDEX preview_record_items_order
    ON preview_record_items(workspace, field, position);
CREATE INDEX preview_record_items_revision
    ON preview_record_items(workspace, revision);
DELETE FROM "sqlite_sequence";
INSERT INTO "sqlite_sequence" VALUES('preview_record_items',4);
INSERT INTO "sqlite_sequence" VALUES('preview_pending',2);
COMMIT;

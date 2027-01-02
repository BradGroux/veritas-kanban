-- Fictional workspace saved by the pre-release build 5975f233 (schema 1).
PRAGMA application_id=1448233811;
PRAGMA user_version=1;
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
INSERT INTO "preview_journal" VALUES(1,1,2,'02e83b32-4390-4255-aa86-302286ca5a53',1798828091442,1,'{"bin":[null,""],"checks":[null,null],"date":[null,""],"desc":[null,""],"events":[null,null],"minutes":[null,0],"owner":[null,-1],"p":[null,0],"priority":[null,2],"reviewer":[null,-1],"s":[null,0],"title":[null,"Check the upgrade"],"type":[null,0]}');
INSERT INTO "preview_journal" VALUES(2,2,2,'02e83b32-4390-4255-aa86-302286ca5a53',1798828091442,1,'{"bin":[null,""],"checks":[null,null],"date":[null,""],"desc":[null,""],"events":[null,null],"minutes":[null,0],"owner":[null,-1],"p":[null,0],"priority":[null,2],"reviewer":[null,-1],"s":[null,0],"title":[null,"Keep every record"],"type":[null,0]}');
INSERT INTO "preview_journal" VALUES(3,1,3,'02e83b32-4390-4255-aa86-302286ca5a53',1798828091507,0,'{"title":["Check the upgrade","Check the upgrade twice"]}');
CREATE TABLE preview_mutations (
    actor TEXT NOT NULL REFERENCES preview_owner(id),
    request TEXT NOT NULL,
    fingerprint BLOB NOT NULL,
    revision INTEGER NOT NULL,
    version INTEGER NOT NULL,
    PRIMARY KEY (actor, request)
) STRICT;
INSERT INTO "preview_mutations" VALUES('02e83b32-4390-4255-aa86-302286ca5a53','23d52d07-db96-4910-b0f3-fe048cc67469',X'1AEBB383CAB1717F2AD4C9877E6AFC108301113AD29B90DB1D441C249EB1C8EC',2,1);
INSERT INTO "preview_mutations" VALUES('02e83b32-4390-4255-aa86-302286ca5a53','ca36d8e3-3901-4031-a3a6-72b3562f82b2',X'A3E5973D51AB8D468FC8D62B53F1732940F64D2CBDAA570D98C405A033F3B090',3,2);
CREATE TABLE preview_owner (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    id TEXT NOT NULL UNIQUE,
    username TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    prefs TEXT NOT NULL,
    version INTEGER NOT NULL
) STRICT;
INSERT INTO "preview_owner" VALUES(1,'02e83b32-4390-4255-aa86-302286ca5a53','fixture-owner','Fixture Owner','retired-fixture','{"alerts":[],"dark":false,"notify":true,"views":[]}',2);
CREATE TABLE preview_sessions (
    digest TEXT PRIMARY KEY,
    actor TEXT NOT NULL REFERENCES preview_owner(id),
    expires INTEGER NOT NULL
) STRICT;
INSERT INTO "preview_sessions" VALUES('retired-session','02e83b32-4390-4255-aa86-302286ca5a53',1800037691352);
CREATE TABLE preview_workspace (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    id TEXT NOT NULL UNIQUE,
    revision INTEGER NOT NULL,
    board TEXT
) STRICT;
INSERT INTO "preview_workspace" VALUES(1,'cd8d681a-fbb8-48fe-bc14-8b077e68f997',3,'{"messages":[],"projects":["Release"],"tasks":[{"bin":"","checks":[],"date":"","desc":"","events":[],"id":1,"minutes":0,"owner":-1,"p":0,"priority":2,"reviewer":-1,"s":0,"title":"Check the upgrade twice","type":0},{"bin":"","checks":[],"date":"","desc":"","events":[],"id":2,"minutes":0,"owner":-1,"p":0,"priority":2,"reviewer":-1,"s":0,"title":"Keep every record","type":0}],"templates":[],"types":["Work"]}');
CREATE TABLE veritas_storage (
                    singleton INTEGER PRIMARY KEY CHECK (singleton = 1)
                ) STRICT;
INSERT INTO "veritas_storage" VALUES(1);
CREATE INDEX preview_journal_task ON preview_journal(task, seq);
COMMIT;

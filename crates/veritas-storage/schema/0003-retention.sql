-- How long history stays, and which requests outlive their finished work.
-- A missing row keeps task and access history forever.
CREATE TABLE retention(
    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
    years INTEGER CHECK(years IN (1,2,3,5,7)),
    journal INTEGER NOT NULL DEFAULT 0,
    audit INTEGER NOT NULL DEFAULT 0,
    cleaned INTEGER
) STRICT;
-- The newest edit receipt at a given time. Receipts themselves have no date.
CREATE TABLE receipt_marks(at INTEGER PRIMARY KEY, through INTEGER NOT NULL) STRICT;
CREATE INDEX worker_job_event_job ON worker_job_events(job);
CREATE INDEX worker_job_handoff_run ON worker_job_handoffs(run);
-- A removed job leaves its request here, so the same request cannot run again.
CREATE TABLE used_requests(
    seq INTEGER PRIMARY KEY,
    scope TEXT NOT NULL,
    request TEXT NOT NULL,
    UNIQUE(scope,request)
) STRICT;
CREATE TRIGGER connection_job_used AFTER DELETE ON connection_jobs
BEGIN INSERT OR IGNORE INTO used_requests(scope,request) VALUES(OLD.grant_id,OLD.request_key); END;
CREATE TRIGGER connection_job_repeat BEFORE INSERT ON connection_jobs
WHEN EXISTS(SELECT 1 FROM used_requests WHERE scope=NEW.grant_id AND request=NEW.request_key)
BEGIN SELECT RAISE(ABORT, 'request already used'); END;
CREATE TRIGGER worker_job_used AFTER DELETE ON worker_jobs
BEGIN INSERT OR IGNORE INTO used_requests(scope,request) VALUES(OLD.actor,OLD.request); END;
CREATE TRIGGER worker_job_repeat BEFORE INSERT ON worker_jobs
WHEN EXISTS(SELECT 1 FROM used_requests WHERE scope=NEW.actor AND request=NEW.request)
BEGIN SELECT RAISE(ABORT, 'request already used'); END;
-- History stays immutable. An owner's choice only lets the oldest rows go.
DROP TRIGGER journal_delete;
CREATE TRIGGER journal_delete BEFORE DELETE ON journal
WHEN NOT EXISTS(SELECT 1 FROM retention WHERE years IS NOT NULL AND OLD.seq<=journal)
BEGIN SELECT RAISE(ABORT, 'immutable journal'); END;
DROP TRIGGER identity_audit_delete;
CREATE TRIGGER identity_audit_delete BEFORE DELETE ON identity_audit
WHEN OLD.action IN ('setup','restore','retention')
    OR NOT EXISTS(SELECT 1 FROM retention WHERE years IS NOT NULL AND OLD.seq<=audit)
BEGIN SELECT RAISE(ABORT, 'immutable identity audit'); END;

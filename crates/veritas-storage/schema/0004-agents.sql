-- A named agent and the person responsible for it. Tokens expire or go away.
-- The agent stays, so its past work keeps its name.
CREATE TABLE agents(
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    owner TEXT NOT NULL REFERENCES accounts(id),
    created INTEGER NOT NULL,
    removed INTEGER
) STRICT;
CREATE UNIQUE INDEX agent_name ON agents(name COLLATE NOCASE) WHERE removed IS NULL;
-- Which agent wrote a history entry or a comment, and the request it used.
CREATE TABLE agent_entries(
    seq INTEGER PRIMARY KEY,
    agent TEXT NOT NULL REFERENCES agents(id),
    kind TEXT NOT NULL CHECK(kind IN ('task','comment')),
    entry INTEGER NOT NULL,
    task INTEGER NOT NULL,
    request TEXT NOT NULL,
    fingerprint BLOB NOT NULL,
    UNIQUE(agent,request),
    UNIQUE(kind,entry)
) STRICT;
CREATE TRIGGER agent_entry_expired AFTER DELETE ON journal
BEGIN DELETE FROM agent_entries WHERE kind='task' AND entry=OLD.seq; END;
-- A token without a project still reads board totals only.
ALTER TABLE agent_tokens ADD COLUMN agent TEXT REFERENCES agents(id);
ALTER TABLE agent_tokens ADD COLUMN project INTEGER CHECK(project>=0);
ALTER TABLE agent_tokens ADD COLUMN reads INTEGER NOT NULL DEFAULT 0 CHECK(reads IN (0,1));
ALTER TABLE agent_tokens ADD COLUMN creates INTEGER NOT NULL DEFAULT 0 CHECK(creates IN (0,1));
ALTER TABLE agent_tokens ADD COLUMN comments INTEGER NOT NULL DEFAULT 0 CHECK(comments IN (0,1));

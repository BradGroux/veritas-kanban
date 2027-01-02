-- Tasks a person asked an agent to work on or to read before a person decides.
-- Neither makes the agent an owner or reviewer.
CREATE TABLE agent_requests(
    agent TEXT NOT NULL REFERENCES agents(id),
    task INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('work','review')),
    actor TEXT NOT NULL REFERENCES accounts(id),
    at INTEGER NOT NULL,
    PRIMARY KEY(agent,task,kind)
) STRICT;
CREATE INDEX agent_request_task ON agent_requests(task);
-- What still needs the agent's attention. The newest event of a kind replaces
-- the one before it. Only the agent clears an entry.
CREATE TABLE agent_inbox(
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    agent TEXT NOT NULL REFERENCES agents(id),
    task INTEGER NOT NULL,
    reason TEXT NOT NULL CHECK(reason IN ('assigned','mentioned','review_requested','unblocked')),
    actor TEXT NOT NULL REFERENCES accounts(id),
    comment INTEGER,
    at INTEGER NOT NULL,
    UNIQUE(agent,task,reason)
) STRICT;

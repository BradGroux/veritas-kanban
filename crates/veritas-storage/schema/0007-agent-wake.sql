-- An owner's standing approval for new work to start their agent, with a daily
-- limit. The command stays on the owner's computer and is never stored here.
CREATE TABLE agent_wakes(
    agent TEXT PRIMARY KEY REFERENCES agents(id),
    daily INTEGER NOT NULL CHECK(daily BETWEEN 1 AND 24),
    approved INTEGER NOT NULL
) STRICT;
-- Each start covers every inbox item up to `through`, so an item starts the
-- agent at most once. Starting never clears the inbox.
CREATE TABLE agent_runs(
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    agent TEXT NOT NULL REFERENCES agents(id),
    project INTEGER NOT NULL,
    through INTEGER NOT NULL,
    started INTEGER NOT NULL,
    deadline INTEGER NOT NULL,
    finished INTEGER,
    outcome TEXT CHECK(outcome IN ('done','failed','timed_out','stopped'))
) STRICT;
CREATE INDEX agent_run_recent ON agent_runs(agent,seq);

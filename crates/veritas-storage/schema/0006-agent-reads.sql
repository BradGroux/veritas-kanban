-- The newest comment each agent has been shown on a task. Before an agent
-- replies, anything newer than this is returned to it once.
CREATE TABLE agent_reads(
    agent TEXT NOT NULL REFERENCES agents(id),
    task INTEGER NOT NULL,
    seq INTEGER NOT NULL,
    PRIMARY KEY(agent,task)
) STRICT;

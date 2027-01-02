-- A member's own computer, connected to run approved coding work.
CREATE TABLE worker_coding (
    worker TEXT PRIMARY KEY REFERENCES workers(id),
    actor TEXT NOT NULL REFERENCES accounts(id),
    name TEXT NOT NULL,
    seen INTEGER NOT NULL DEFAULT 0,
    offer TEXT CHECK(offer IS NULL OR json_valid(offer))
) STRICT;
CREATE INDEX worker_coding_actor ON worker_coding(actor);

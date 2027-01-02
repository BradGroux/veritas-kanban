-- Lasting keys for apps that run on another computer. Only a digest is kept.
-- The connection holds the limits and end date. A new password, a replaced key
-- or a restored backup ends the key.
CREATE TABLE app_keys(
    grant_id TEXT PRIMARY KEY REFERENCES connection_grants(id),
    digest TEXT NOT NULL UNIQUE,
    issuer TEXT NOT NULL REFERENCES accounts(id),
    credential INTEGER NOT NULL,
    generation INTEGER NOT NULL,
    receipt TEXT
) STRICT;

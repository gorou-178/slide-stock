CREATE TABLE agent_audit (
    id INTEGER PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    client_id TEXT NOT NULL,
    scope TEXT NOT NULL,
    operation TEXT NOT NULL,
    target_id TEXT,
    request_key TEXT,
    canonical_url TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (user_id, client_id, request_key)
);

CREATE TABLE agent_assertions (
    digest TEXT PRIMARY KEY,
    expires INTEGER NOT NULL
);

CREATE INDEX agent_assertion_expiry ON agent_assertions(expires);

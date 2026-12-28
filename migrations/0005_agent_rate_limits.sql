CREATE TABLE agent_rate_limits (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    client_id TEXT NOT NULL,
    operation TEXT NOT NULL,
    expires REAL NOT NULL
);

CREATE INDEX agent_rate_bucket ON agent_rate_limits(user_id, client_id, operation, expires);
CREATE INDEX agent_rate_expiry ON agent_rate_limits(expires);

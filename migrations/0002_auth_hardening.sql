-- Auth hardening: OAuth browser binding and persistent rate limiting.
--
-- oauth_states is recreated because the new browser_hash column is required.
-- State rows are short lived (10 minutes) and safe to discard on upgrade.
DROP TABLE oauth_states;

CREATE TABLE oauth_states (
  state_hash TEXT PRIMARY KEY,
  browser_hash TEXT NOT NULL,
  next_path TEXT NOT NULL DEFAULT '/dashboard',
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Fixed-window counters for unauthenticated auth endpoints (OAuth start and
-- callback). Stored in D1 so the limit survives between Worker isolates.
CREATE TABLE auth_rate_limits (
  limit_key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_auth_rate_limits_expires ON auth_rate_limits(expires_at);

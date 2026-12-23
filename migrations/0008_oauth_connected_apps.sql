-- OAuth 2.0 connected applications.
-- Access is always evaluated against the user's current web-api permissions.
CREATE TABLE IF NOT EXISTS oauth_apps (
    client_id       TEXT PRIMARY KEY,
    client_secret_hash TEXT NOT NULL,
    name            TEXT NOT NULL,
    description     TEXT NOT NULL DEFAULT '',
    redirect_uris   TEXT NOT NULL,
    allowed_scopes  TEXT NOT NULL DEFAULT '["api"]',
    status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
    created_by      TEXT NOT NULL,
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS oauth_grants (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id   TEXT NOT NULL,
    firebase_uid TEXT NOT NULL,
    email       TEXT NOT NULL COLLATE NOCASE,
    scopes      TEXT NOT NULL,
    granted_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    revoked_at  TEXT,
    UNIQUE (client_id, firebase_uid)
);

CREATE TABLE IF NOT EXISTS oauth_authorization_codes (
    code_hash       TEXT PRIMARY KEY,
    client_id       TEXT NOT NULL,
    firebase_uid    TEXT NOT NULL,
    email           TEXT NOT NULL COLLATE NOCASE,
    redirect_uri    TEXT NOT NULL,
    scopes          TEXT NOT NULL,
    code_challenge  TEXT NOT NULL,
    expires_at      TEXT NOT NULL,
    consumed_at     TEXT,
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS oauth_access_tokens (
    token_hash  TEXT PRIMARY KEY,
    family_id   TEXT NOT NULL,
    client_id   TEXT NOT NULL,
    firebase_uid TEXT NOT NULL,
    email       TEXT NOT NULL COLLATE NOCASE,
    scopes      TEXT NOT NULL,
    expires_at  TEXT NOT NULL,
    revoked_at  TEXT,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS oauth_refresh_tokens (
    token_hash          TEXT PRIMARY KEY,
    family_id           TEXT NOT NULL,
    client_id           TEXT NOT NULL,
    firebase_uid        TEXT NOT NULL,
    email               TEXT NOT NULL COLLATE NOCASE,
    scopes              TEXT NOT NULL,
    expires_at          TEXT NOT NULL,
    family_expires_at   TEXT NOT NULL,
    consumed_at         TEXT,
    revoked_at          TEXT,
    created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_oauth_grants_user ON oauth_grants(firebase_uid, revoked_at);
CREATE INDEX IF NOT EXISTS idx_oauth_codes_expiry ON oauth_authorization_codes(expires_at);
CREATE INDEX IF NOT EXISTS idx_oauth_access_user ON oauth_access_tokens(firebase_uid, client_id);
CREATE INDEX IF NOT EXISTS idx_oauth_refresh_family ON oauth_refresh_tokens(family_id);

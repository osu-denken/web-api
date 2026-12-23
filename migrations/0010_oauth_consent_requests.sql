-- Preserve student-ID matching for Kansuke and the portal's Connected Apps view.
ALTER TABLE oauth_grants ADD COLUMN student_id TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_oauth_grants_client_student_id ON oauth_grants(client_id, student_id);

-- Pending, one-time consent requests created by a trusted server-side OAuth client.
CREATE TABLE IF NOT EXISTS oauth_consent_requests (
    request_hash    TEXT PRIMARY KEY,
    client_id       TEXT NOT NULL,
    firebase_uid    TEXT NOT NULL,
    email           TEXT NOT NULL COLLATE NOCASE,
    student_id      TEXT NOT NULL,
    redirect_uri    TEXT NOT NULL,
    state           TEXT NOT NULL,
    code_challenge  TEXT NOT NULL,
    scopes          TEXT NOT NULL,
    expires_at      TEXT NOT NULL,
    consumed_at     TEXT,
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_oauth_consent_expiry ON oauth_consent_requests(expires_at);
CREATE INDEX IF NOT EXISTS idx_oauth_consent_client ON oauth_consent_requests(client_id, consumed_at);

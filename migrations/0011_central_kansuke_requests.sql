-- Queue requests from authenticated web-api clients to the private local Kansuke runtime.
CREATE TABLE IF NOT EXISTS central_kansuke_requests (
    id              TEXT PRIMARY KEY,
    requester_uid   TEXT NOT NULL,
    requester_email TEXT NOT NULL COLLATE NOCASE,
    message         TEXT NOT NULL,
    conversation_id TEXT,
    status          TEXT NOT NULL CHECK (status IN ('queued', 'processing', 'completed', 'failed', 'expired')),
    result          TEXT,
    created_at      TEXT NOT NULL,
    updated_at      TEXT NOT NULL,
    expires_at      TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_central_kansuke_queue
    ON central_kansuke_requests(status, created_at);
CREATE INDEX IF NOT EXISTS idx_central_kansuke_requester
    ON central_kansuke_requests(requester_uid, created_at);

-- Mark confidential server-side OAuth clients. These clients must keep their
-- client secret on their backend and use an explicit user consent flow.
ALTER TABLE oauth_apps ADD COLUMN server_only INTEGER NOT NULL DEFAULT 0;

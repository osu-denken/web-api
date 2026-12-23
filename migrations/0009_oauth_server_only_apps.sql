-- Distinguish confidential server-to-server clients from browser redirect clients.
ALTER TABLE oauth_apps ADD COLUMN server_only INTEGER NOT NULL DEFAULT 0;

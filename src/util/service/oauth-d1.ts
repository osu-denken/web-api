import { HttpError } from "../HttpError";

const ACCESS_TOKEN_TTL_SECONDS = 60 * 60;
const REFRESH_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60;
const REFRESH_FAMILY_TTL_SECONDS = 90 * 24 * 60 * 60;
const AUTHORIZATION_CODE_TTL_SECONDS = 5 * 60;

export interface OAuthUser {
    localId: string;
    email: string;
    emailVerified: true;
    oauthScopes: string[];
    oauthClientId: string;
}

interface OAuthAppRow {
    client_id: string;
    client_secret_hash: string;
    name: string;
    description: string;
    redirect_uris: string;
    allowed_scopes: string;
    status: "active" | "disabled";
    server_only: number;
}

interface AuthorizationCodeRow {
    client_id: string;
    firebase_uid: string;
    email: string;
    redirect_uri: string;
    scopes: string;
    code_challenge: string;
    expires_at: string;
    consumed_at: string | null;
}

interface KansukeMemberRow {
    id: number;
    student_id: string;
    email: string;
    local_id: string | null;
    status: string;
}

interface OAuthConsentRequestRow {
    request_hash: string;
    client_id: string;
    firebase_uid: string;
    email: string;
    student_id: string;
    redirect_uri: string;
    state: string;
    code_challenge: string;
    scopes: string;
    expires_at: string;
    consumed_at: string | null;
}

interface KansukeConsentIdentity {
    firebaseUid: string;
    email: string;
    studentId?: string;
}

interface RefreshTokenRow {
    token_hash: string;
    family_id: string;
    client_id: string;
    firebase_uid: string;
    email: string;
    scopes: string;
    expires_at: string;
    family_expires_at: string;
    consumed_at: string | null;
    revoked_at: string | null;
}

interface ConnectedAppRow {
    client_id: string;
    name: string;
    description: string;
    scopes: string;
    granted_at: string;
    revoked_at: string | null;
}

function base64Url(bytes: Uint8Array): string {
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function randomToken(prefix: string): string {
    return prefix + base64Url(crypto.getRandomValues(new Uint8Array(32)));
}

async function sha256(value: string): Promise<string> {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
    return base64Url(new Uint8Array(digest));
}

function safeJsonArray(value: string): string[] {
    try {
        const parsed = JSON.parse(value);
        return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
    } catch {
        return [];
    }
}

function constantTimeEqual(a: string, b: string): boolean {
    const length = Math.max(a.length, b.length);
    let diff = a.length ^ b.length;
    for (let i = 0; i < length; i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
    return diff === 0;
}

function isoAfter(seconds: number): string {
    return new Date(Date.now() + seconds * 1000).toISOString();
}

export function validateRedirectUri(value: string): boolean {
    try {
        const url = new URL(value);
        if (url.username || url.password || url.hash) return false;
        if (url.protocol === "https:") return true;
        return url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    } catch {
        return false;
    }
}

export class OAuthService {
    constructor(private readonly db: D1Database) {}

    async createApp(input: {
        name: string;
        description: string;
        redirectUris: string[];
        createdBy: string;
        serverOnly?: boolean;
    }) {
        const clientId = randomToken("wapi_app_");
        const clientSecret = randomToken("wapi_secret_");
        await this.db.prepare(
            "INSERT INTO oauth_apps (client_id, client_secret_hash, name, description, redirect_uris, allowed_scopes, created_by, server_only) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
        ).bind(
            clientId,
            await sha256(clientSecret),
            input.name,
            input.description,
            JSON.stringify(input.redirectUris),
            JSON.stringify(["api"]),
            input.createdBy,
            input.serverOnly ? 1 : 0
        ).run();
        return { clientId, clientSecret };
    }

    async listApps() {
        const { results } = await this.db.prepare(
            "SELECT client_id, name, description, redirect_uris, allowed_scopes, status, server_only, created_at FROM oauth_apps ORDER BY created_at DESC"
        ).all<any>();
        return results.map(row => ({
            clientId: row.client_id,
            name: row.name,
            description: row.description,
            redirectUris: safeJsonArray(row.redirect_uris),
            allowedScopes: safeJsonArray(row.allowed_scopes),
            status: row.status,
            serverOnly: Boolean(row.server_only),
            createdAt: row.created_at
        }));
    }

    async updateApp(input: {
        clientId: string;
        name: string;
        description: string;
        redirectUris: string[];
    }): Promise<void> {
        const result = await this.db.prepare(
            "UPDATE oauth_apps SET name = ?, description = ?, redirect_uris = ? WHERE client_id = ?"
        ).bind(input.name, input.description, JSON.stringify(input.redirectUris), input.clientId).run();
        if (!result.meta.changes) throw HttpError.createNotFound("OAuth application not found");
    }

    async listAdminGrants(clientId?: string) {
        const query = `SELECT g.client_id, a.name AS app_name, a.status AS app_status,
                g.firebase_uid, g.email, g.student_id, g.scopes, g.granted_at, g.revoked_at
            FROM oauth_grants g
            INNER JOIN oauth_apps a ON a.client_id = g.client_id
            WHERE (? IS NULL OR g.client_id = ?)
            ORDER BY g.granted_at DESC LIMIT 500`;
        const { results } = await this.db.prepare(query).bind(clientId ?? null, clientId ?? null).all<any>();
        return results.map(row => ({
            clientId: row.client_id, appName: row.app_name, appStatus: row.app_status,
            firebaseUid: row.firebase_uid, email: row.email, studentId: row.student_id,
            scopes: safeJsonArray(row.scopes), grantedAt: row.granted_at, revokedAt: row.revoked_at
        }));
    }

    async revokeAdminGrant(clientId: string, firebaseUid: string): Promise<void> {
        const now = new Date().toISOString();
        await this.db.batch([
            this.db.prepare("UPDATE oauth_grants SET revoked_at = ? WHERE client_id = ? AND firebase_uid = ? AND revoked_at IS NULL")
                .bind(now, clientId, firebaseUid),
            this.db.prepare("UPDATE oauth_authorization_codes SET consumed_at = ? WHERE client_id = ? AND firebase_uid = ? AND consumed_at IS NULL")
                .bind(now, clientId, firebaseUid),
            this.db.prepare("UPDATE oauth_consent_requests SET consumed_at = ? WHERE client_id = ? AND firebase_uid = ? AND consumed_at IS NULL")
                .bind(now, clientId, firebaseUid),
            this.db.prepare("UPDATE oauth_access_tokens SET revoked_at = ? WHERE client_id = ? AND firebase_uid = ? AND revoked_at IS NULL")
                .bind(now, clientId, firebaseUid),
            this.db.prepare("UPDATE oauth_refresh_tokens SET revoked_at = ? WHERE client_id = ? AND firebase_uid = ? AND revoked_at IS NULL")
                .bind(now, clientId, firebaseUid)
        ]);
    }

    async getActiveApp(clientId: string): Promise<OAuthAppRow | null> {
        return await this.db.prepare(
            "SELECT * FROM oauth_apps WHERE client_id = ? AND status = 'active'"
        ).bind(clientId).first<OAuthAppRow>();
    }

    async authenticateClient(clientId: string, clientSecret: string): Promise<OAuthAppRow> {
        const app = await this.getActiveApp(clientId);
        if (!app || !constantTimeEqual(await sha256(clientSecret), app.client_secret_hash))
            throw HttpError.createUnauthorized("Invalid OAuth client credentials");
        return app;
    }

    private async authenticateKansukeClient(clientId: string, clientSecret: string): Promise<OAuthAppRow> {
        const app = await this.authenticateClient(clientId, clientSecret);
        if (!app.server_only)
            throw HttpError.createForbidden("Kansuke session bridge requires a server-only OAuth application");
        return app;
    }

    async hasActiveGrant(clientId: string, firebaseUid: string, scopes: string[]): Promise<boolean> {
        const row = await this.db.prepare(
            "SELECT scopes FROM oauth_grants WHERE client_id = ? AND firebase_uid = ? AND revoked_at IS NULL"
        ).bind(clientId, firebaseUid).first<{ scopes: string }>();
        if (!row) return false;
        const granted = safeJsonArray(row.scopes);
        return scopes.every(scope => granted.includes(scope));
    }

    async grantAuthorization(input: {
        clientId: string;
        firebaseUid: string;
        email: string;
        studentId?: string;
        scopes: string[];
    }): Promise<void> {
        const now = new Date().toISOString();
        await this.db.prepare(
            `INSERT INTO oauth_grants
             (client_id, firebase_uid, email, student_id, scopes, granted_at, revoked_at)
             VALUES (?, ?, ?, ?, ?, ?, NULL)
             ON CONFLICT(client_id, firebase_uid) DO UPDATE SET
                email = excluded.email,
                student_id = excluded.student_id,
                scopes = excluded.scopes,
                granted_at = excluded.granted_at,
                revoked_at = NULL`
        ).bind(
            input.clientId, input.firebaseUid, input.email.toLowerCase(),
            input.studentId ?? "", JSON.stringify(input.scopes), now
        ).run();
    }

    async issueAuthorizationCode(input: {
        clientId: string;
        firebaseUid: string;
        email: string;
        redirectUri: string;
        scopes: string[];
        codeChallenge: string;
    }): Promise<string> {
        const code = randomToken("wapi_code_");
        await this.db.prepare(
            "INSERT INTO oauth_authorization_codes (code_hash, client_id, firebase_uid, email, redirect_uri, scopes, code_challenge, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
        ).bind(
            await sha256(code), input.clientId, input.firebaseUid, input.email.toLowerCase(),
            input.redirectUri, JSON.stringify(input.scopes), input.codeChallenge,
            isoAfter(AUTHORIZATION_CODE_TTL_SECONDS)
        ).run();
        return code;
    }

    private async userIdentity(clientId: string, firebaseUid: string, email: string) {
        // OAuth grant is the authoritative identity binding for this client.
        // Looking up members by local_id first can return a stale/different
        // member when a Firebase UID was previously linked to another record.
        const grant = await this.db.prepare(
            "SELECT student_id FROM oauth_grants WHERE client_id = ? AND firebase_uid = ? AND revoked_at IS NULL LIMIT 1"
        ).bind(clientId, firebaseUid).first<{ student_id: string }>();
        // Legacy grants may not have a student ID. In that case only use an
        // exact email match; never infer identity from a potentially stale UID.
        const member = grant?.student_id ? null : await this.db.prepare(
            "SELECT student_id FROM members WHERE lower(email) = ? LIMIT 1"
        ).bind(email.toLowerCase()).first<{ student_id: string }>();
        const studentId = grant?.student_id || member?.student_id;
        return {
            email: email.toLowerCase(),
            ...(studentId ? { studentId } : {})
        };
    }

    private async issueAccessToken(input: {
        clientId: string; firebaseUid: string; email: string; scopes: string[];
    }) {
        const accessToken = randomToken("wapi_at_");
        await this.db.prepare(
            "INSERT INTO oauth_access_tokens (token_hash, family_id, client_id, firebase_uid, email, scopes, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
        ).bind(
            await sha256(accessToken), randomToken("wapi_family_"), input.clientId,
            input.firebaseUid, input.email.toLowerCase(), JSON.stringify(input.scopes),
            isoAfter(ACCESS_TOKEN_TTL_SECONDS)
        ).run();
        return {
            access_token: accessToken,
            token_type: "Bearer",
            expires_in: ACCESS_TOKEN_TTL_SECONDS,
            scope: input.scopes.join(" "),
            user: await this.userIdentity(input.clientId, input.firebaseUid, input.email)
        };
    }

    private async issueTokenPair(input: {
        clientId: string;
        firebaseUid: string;
        email: string;
        scopes: string[];
        familyId?: string;
        familyExpiresAt?: string;
    }) {
        const accessToken = randomToken("wapi_at_");
        const refreshToken = randomToken("wapi_rt_");
        const familyId = input.familyId ?? randomToken("wapi_family_");
        const familyExpiresAt = input.familyExpiresAt ?? isoAfter(REFRESH_FAMILY_TTL_SECONDS);
        const scopes = JSON.stringify(input.scopes);
        await this.db.batch([
            this.db.prepare(
                "INSERT INTO oauth_access_tokens (token_hash, family_id, client_id, firebase_uid, email, scopes, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
            ).bind(await sha256(accessToken), familyId, input.clientId, input.firebaseUid, input.email.toLowerCase(), scopes, isoAfter(ACCESS_TOKEN_TTL_SECONDS)),
            this.db.prepare(
                "INSERT INTO oauth_refresh_tokens (token_hash, family_id, client_id, firebase_uid, email, scopes, expires_at, family_expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
            ).bind(await sha256(refreshToken), familyId, input.clientId, input.firebaseUid, input.email.toLowerCase(), scopes,
                new Date(Math.min(Date.now() + REFRESH_TOKEN_TTL_SECONDS * 1000, Date.parse(familyExpiresAt))).toISOString(),
                familyExpiresAt)
        ]);
        return {
            access_token: accessToken,
            token_type: "Bearer",
            expires_in: ACCESS_TOKEN_TTL_SECONDS,
            refresh_token: refreshToken,
            scope: input.scopes.join(" "),
            user: await this.userIdentity(input.clientId, input.firebaseUid, input.email)
        };
    }

    async exchangeAuthorizationCode(input: {
        clientId: string;
        clientSecret: string;
        code: string;
        redirectUri: string;
        codeVerifier: string;
    }) {
        const app = await this.authenticateClient(input.clientId, input.clientSecret);
        const codeHash = await sha256(input.code);
        const code = await this.db.prepare(
            "SELECT * FROM oauth_authorization_codes WHERE code_hash = ? AND client_id = ?"
        ).bind(codeHash, input.clientId).first<AuthorizationCodeRow>();
        if (!code || code.consumed_at || Date.parse(code.expires_at) <= Date.now())
            throw HttpError.createBadRequest("Authorization code is invalid or expired");
        const activeGrant = await this.db.prepare(
            "SELECT 1 AS active FROM oauth_grants WHERE client_id = ? AND firebase_uid = ? AND revoked_at IS NULL"
        ).bind(input.clientId, code.firebase_uid).first<{ active: number }>();
        if (!activeGrant) throw HttpError.createUnauthorized("OAuth grant has been revoked");
        if (code.redirect_uri !== input.redirectUri || !safeJsonArray(app.redirect_uris).includes(input.redirectUri))
            throw HttpError.createBadRequest("redirect_uri does not match the authorization request");
        if (!/^[A-Za-z0-9._~-]{43,128}$/.test(input.codeVerifier))
            throw HttpError.createBadRequest("Invalid PKCE code_verifier");
        const challenge = await sha256(input.codeVerifier);
        if (!constantTimeEqual(challenge, code.code_challenge))
            throw HttpError.createBadRequest("PKCE verification failed");

        const consumedAt = new Date().toISOString();
        const consumed = await this.db.prepare(
            "UPDATE oauth_authorization_codes SET consumed_at = ? WHERE code_hash = ? AND consumed_at IS NULL AND expires_at > ?"
        ).bind(consumedAt, codeHash, consumedAt).run();
        if (!consumed.meta.changes) throw HttpError.createBadRequest("Authorization code has already been used");

        return await this.issueTokenPair({
            clientId: input.clientId,
            firebaseUid: code.firebase_uid,
            email: code.email,
            scopes: safeJsonArray(code.scopes)
        });
    }

    async refresh(input: { clientId: string; clientSecret: string; refreshToken: string }) {
        await this.authenticateClient(input.clientId, input.clientSecret);
        const tokenHash = await sha256(input.refreshToken);
        const row = await this.db.prepare(
            `SELECT r.* FROM oauth_refresh_tokens r
             INNER JOIN oauth_grants g ON g.client_id = r.client_id AND g.firebase_uid = r.firebase_uid AND g.revoked_at IS NULL
             WHERE r.token_hash = ? AND r.client_id = ?`
        ).bind(tokenHash, input.clientId).first<RefreshTokenRow>();
        if (!row || row.revoked_at || Date.parse(row.expires_at) <= Date.now() || Date.parse(row.family_expires_at) <= Date.now())
            throw HttpError.createUnauthorized("Refresh token is invalid or expired");
        if (row.consumed_at) {
            // Reuse of a rotated refresh token indicates token theft; revoke its whole family.
            await this.db.batch([
                this.db.prepare("UPDATE oauth_refresh_tokens SET revoked_at = ? WHERE family_id = ? AND revoked_at IS NULL")
                    .bind(new Date().toISOString(), row.family_id),
                this.db.prepare("UPDATE oauth_access_tokens SET revoked_at = ? WHERE family_id = ? AND revoked_at IS NULL")
                    .bind(new Date().toISOString(), row.family_id)
            ]);
            throw HttpError.createUnauthorized("Refresh token reuse detected; reconnect the application");
        }

        const now = new Date().toISOString();
        const consumed = await this.db.prepare(
            "UPDATE oauth_refresh_tokens SET consumed_at = ? WHERE token_hash = ? AND consumed_at IS NULL AND revoked_at IS NULL AND expires_at > ?"
        ).bind(now, tokenHash, now).run();
        if (!consumed.meta.changes) throw HttpError.createUnauthorized("Refresh token has already been used");

        return await this.issueTokenPair({
            clientId: row.client_id,
            firebaseUid: row.firebase_uid,
            email: row.email,
            scopes: safeJsonArray(row.scopes),
            familyId: row.family_id,
            familyExpiresAt: row.family_expires_at
        });
    }

    async verifyAccessToken(token: string): Promise<OAuthUser | null> {
        const row = await this.db.prepare(
            `SELECT t.client_id, t.firebase_uid, t.email, t.scopes
             FROM oauth_access_tokens t
             INNER JOIN oauth_apps a ON a.client_id = t.client_id AND a.status = 'active'
             INNER JOIN oauth_grants g ON g.client_id = t.client_id AND g.firebase_uid = t.firebase_uid AND g.revoked_at IS NULL
             WHERE t.token_hash = ? AND t.revoked_at IS NULL AND t.expires_at > ?`
        ).bind(await sha256(token), new Date().toISOString()).first<any>();
        if (!row) return null;
        return {
            localId: row.firebase_uid,
            email: row.email,
            emailVerified: true,
            oauthScopes: safeJsonArray(row.scopes),
            oauthClientId: row.client_id
        };
    }

    async listConnectedApps(firebaseUid: string, email?: string, studentId?: string): Promise<ConnectedAppRow[]> {
        const normalizedEmail = email?.trim().toLowerCase() ?? "";
        const normalizedStudentId = studentId?.trim().replace(/^s/i, "").toUpperCase() ?? "";
        const { results } = await this.db.prepare(
            `SELECT a.client_id, a.name, a.description, g.scopes, g.granted_at, g.revoked_at
             FROM oauth_grants g INNER JOIN oauth_apps a ON a.client_id = g.client_id
             WHERE g.firebase_uid = ?
                OR (? <> '' AND lower(g.email) = ?)
                OR (? <> '' AND upper(ltrim(g.student_id, 'sS')) = ?)
             ORDER BY g.granted_at DESC`
        ).bind(
            firebaseUid, normalizedEmail, normalizedEmail,
            normalizedStudentId, normalizedStudentId
        ).all<ConnectedAppRow>();
        const unique = new Map<string, ConnectedAppRow>();
        for (const app of results) {
            const previous = unique.get(app.client_id);
            if (!previous || (previous.revoked_at && !app.revoked_at) ||
                (!!previous.revoked_at === !!app.revoked_at &&
                    Date.parse(app.granted_at) > Date.parse(previous.granted_at))) {
                unique.set(app.client_id, app);
            }
        }
        return [...unique.values()];
    }

    async revokeGrant(firebaseUid: string, clientId: string, email?: string, studentId?: string): Promise<void> {
        const now = new Date().toISOString();
        const normalizedEmail = email?.trim().toLowerCase() ?? "";
        const normalizedStudentId = studentId?.trim().replace(/^s/i, "").toUpperCase() ?? "";
        await this.db.batch([
            this.db.prepare(
                `UPDATE oauth_grants SET revoked_at = ?
                 WHERE client_id = ? AND revoked_at IS NULL
                   AND (firebase_uid = ? OR (? <> '' AND lower(email) = ?) OR (? <> '' AND upper(ltrim(student_id, 'sS')) = ?))`
            ).bind(now, clientId, firebaseUid, normalizedEmail, normalizedEmail, normalizedStudentId, normalizedStudentId),
            this.db.prepare(
                `UPDATE oauth_authorization_codes SET consumed_at = ?
                 WHERE client_id = ? AND consumed_at IS NULL
                   AND (firebase_uid = ? OR (? <> '' AND lower(email) = ?))`
            ).bind(now, clientId, firebaseUid, normalizedEmail, normalizedEmail),
            this.db.prepare(
                `UPDATE oauth_consent_requests SET consumed_at = ?
                 WHERE client_id = ? AND consumed_at IS NULL
                   AND (firebase_uid = ? OR (? <> '' AND lower(email) = ?) OR (? <> '' AND upper(ltrim(student_id, 'sS')) = ?))`
            ).bind(now, clientId, firebaseUid, normalizedEmail, normalizedEmail, normalizedStudentId, normalizedStudentId),
            this.db.prepare(
                `UPDATE oauth_access_tokens SET revoked_at = ?
                 WHERE client_id = ? AND revoked_at IS NULL
                   AND (firebase_uid = ? OR (? <> '' AND lower(email) = ?))`
            ).bind(now, clientId, firebaseUid, normalizedEmail, normalizedEmail),
            this.db.prepare(
                `UPDATE oauth_refresh_tokens SET revoked_at = ?
                 WHERE client_id = ? AND revoked_at IS NULL
                   AND (firebase_uid = ? OR (? <> '' AND lower(email) = ?))`
            ).bind(now, clientId, firebaseUid, normalizedEmail, normalizedEmail)
        ]);
    }

    async disableApp(clientId: string): Promise<void> {
        const now = new Date().toISOString();
        await this.db.batch([
            this.db.prepare("UPDATE oauth_apps SET status = 'disabled' WHERE client_id = ?").bind(clientId),
            this.db.prepare(
                "UPDATE oauth_grants SET revoked_at = ? WHERE client_id = ? AND revoked_at IS NULL"
            ).bind(now, clientId),
            this.db.prepare(
                "UPDATE oauth_authorization_codes SET consumed_at = ? WHERE client_id = ? AND consumed_at IS NULL"
            ).bind(now, clientId),
            this.db.prepare(
                "UPDATE oauth_consent_requests SET consumed_at = ? WHERE client_id = ? AND consumed_at IS NULL"
            ).bind(now, clientId),
            this.db.prepare(
                "UPDATE oauth_access_tokens SET revoked_at = ? WHERE client_id = ? AND revoked_at IS NULL"
            ).bind(now, clientId),
            this.db.prepare(
                "UPDATE oauth_refresh_tokens SET revoked_at = ? WHERE client_id = ? AND revoked_at IS NULL"
            ).bind(now, clientId)
        ]);
    }

    async revokeClientToken(input: { clientId: string; clientSecret: string; token: string }): Promise<void> {
        await this.authenticateClient(input.clientId, input.clientSecret);
        const hash = await sha256(input.token);
        const now = new Date().toISOString();
        await this.db.batch([
            this.db.prepare("UPDATE oauth_access_tokens SET revoked_at = ? WHERE token_hash = ? AND client_id = ?").bind(now, hash, input.clientId),
            this.db.prepare("UPDATE oauth_refresh_tokens SET revoked_at = ? WHERE token_hash = ? AND client_id = ?").bind(now, hash, input.clientId)
        ]);
    }

    /**
     * Resolve a Kansuke-authenticated university member. The caller must be the
     * registered confidential Kansuke application; email is supplied only by
     * its authenticated server-side session, never by the browser.
     */
    private async resolveKansukeMember(email: string, studentId?: string) {
        const normalizedEmail = email.trim().toLowerCase();
        const normalizedStudentId = studentId?.trim().replace(/^s/i, "").toUpperCase() ?? "";
        const validEmail = /^[^\s@]+@ge\.osaka-sandai\.ac\.jp$/.test(normalizedEmail);
        if (!validEmail && !normalizedStudentId)
            throw HttpError.createForbidden("A verified university email address or student ID is required");

        const byEmail = validEmail ? await this.db.prepare(
            "SELECT id, student_id, email, local_id, status FROM members WHERE lower(email) = ?"
        ).bind(normalizedEmail).first<KansukeMemberRow>() : null;
        const byStudentId = normalizedStudentId ? await this.db.prepare(
            "SELECT id, student_id, email, local_id, status FROM members WHERE upper(ltrim(student_id, 'sS')) = ?"
        ).bind(normalizedStudentId).first<KansukeMemberRow>() : null;

        if (byEmail && byStudentId && byEmail.id !== byStudentId.id)
            throw HttpError.createForbidden("Email and student ID identify different members");
        const row = byEmail ?? byStudentId;
        if (row) {
            if (row.status !== "active")
                throw HttpError.createForbidden("This web-api member is not active");
            return {
                // Firebase UIDが既に紐づいていればそれを再利用し、未連携ならOAuth専用IDを使う。
                // OAuth専用IDをmembers.local_idへ書き戻してはいけない。
                localId: row.local_id || `kansuke-member:${row.id}`,
                email: row.email.toLowerCase(),
                studentId: row.student_id
            };
        }

        // 名簿外の一般アカウントも、検証済み大学メールが一致する場合は利用できる。
        if (validEmail) {
            const account = await this.db.prepare(
                "SELECT firebase_uid, email, status FROM accounts WHERE lower(email) = ? LIMIT 1"
            ).bind(normalizedEmail).first<{ firebase_uid: string; email: string; status: string }>();
            if (account) {
                if (account.status !== "active")
                    throw HttpError.createForbidden("This web-api account is not active");
                return {
                    localId: account.firebase_uid,
                    email: account.email.toLowerCase(),
                    studentId: ""
                };
            }
        }
        throw HttpError.createForbidden("No active web-api member or account matches this Kansuke identity");
    }

    async createKansukeConsentRequest(input: {
        clientId: string;
        clientSecret: string;
        email: string;
        studentId?: string;
        redirectUri: string;
        state: string;
        codeChallenge: string;
        consentBaseUrl: string;
    }) {
        const app = await this.authenticateKansukeClient(input.clientId, input.clientSecret);
        const member = await this.resolveKansukeMember(input.email, input.studentId);
        if (!validateRedirectUri(input.redirectUri) || !safeJsonArray(app.redirect_uris).includes(input.redirectUri))
            throw HttpError.createBadRequest("redirect_uri is not registered for this application");
        if (input.state.length < 16 || input.state.length > 512)
            throw HttpError.createBadRequest("Invalid OAuth state");
        if (!/^[A-Za-z0-9_-]{43}$/.test(input.codeChallenge))
            throw HttpError.createBadRequest("Invalid PKCE code_challenge");

        const scopes = ["api"];
        const normalizedStudentId = member.studentId.replace(/^s/i, "").toUpperCase();
        const existingGrant = await this.db.prepare(
            `SELECT firebase_uid, scopes FROM oauth_grants
             WHERE client_id = ? AND revoked_at IS NULL
               AND (firebase_uid = ? OR lower(email) = ? OR (? <> '' AND upper(ltrim(student_id, 'sS')) = ?))
             LIMIT 1`
        ).bind(
            input.clientId, member.localId, member.email,
            normalizedStudentId, normalizedStudentId
        ).first<{ firebase_uid: string; scopes: string }>();
        if (existingGrant && safeJsonArray(existingGrant.scopes).includes("api")) {
            const code = await this.issueAuthorizationCode({
                clientId: input.clientId,
                firebaseUid: existingGrant.firebase_uid,
                email: member.email,
                redirectUri: input.redirectUri,
                scopes,
                codeChallenge: input.codeChallenge
            });
            const redirect = new URL(input.redirectUri);
            redirect.searchParams.set("code", code);
            redirect.searchParams.set("state", input.state);
            return { connected: true, redirectUrl: redirect.toString() };
        }

        const requestId = randomToken("wapi_consent_");
        await this.db.prepare(
            `INSERT INTO oauth_consent_requests
             (request_hash, client_id, firebase_uid, email, student_id, redirect_uri, state, code_challenge, scopes, expires_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
            await sha256(requestId), input.clientId, member.localId, member.email,
            member.studentId, input.redirectUri, input.state, input.codeChallenge,
            JSON.stringify(scopes), isoAfter(10 * 60)
        ).run();

        const consentUrl = new URL("/oauth/consent/", input.consentBaseUrl);
        consentUrl.searchParams.set("request_id", requestId);
        return { connected: false, consentUrl: consentUrl.toString() };
    }

    private assertKansukeConsentIdentity(
        row: OAuthConsentRequestRow,
        identity: KansukeConsentIdentity
    ): void {
        const requestEmail = row.email.trim().toLowerCase();
        const signedInEmail = identity.email.trim().toLowerCase();
        const requestStudentId = row.student_id.trim().replace(/^s/i, "").toUpperCase();
        const signedInStudentId = (identity.studentId ?? "").trim().replace(/^s/i, "").toUpperCase();
        const matches = row.firebase_uid === identity.firebaseUid ||
            (!!requestEmail && !!signedInEmail && requestEmail === signedInEmail) ||
            (!!requestStudentId && !!signedInStudentId && requestStudentId === signedInStudentId);
        if (!matches)
            throw HttpError.createForbidden("Kansukeで連携を開始した本人のweb-apiアカウントでログインしてください");
    }

    async getKansukeConsentRequest(requestId: string, identity: KansukeConsentIdentity) {
        const row = await this.db.prepare(
            `SELECT r.*, a.name AS app_name, a.description AS app_description, a.status AS app_status
             FROM oauth_consent_requests r
             INNER JOIN oauth_apps a ON a.client_id = r.client_id
             WHERE r.request_hash = ? AND r.consumed_at IS NULL`
        ).bind(await sha256(requestId)).first<OAuthConsentRequestRow & {
            app_name: string; app_description: string; app_status: string;
        }>();
        if (!row || row.app_status !== "active" || Date.parse(row.expires_at) <= Date.now())
            throw HttpError.createBadRequest("Consent request is invalid or expired");
        this.assertKansukeConsentIdentity(row, identity);
        return {
            application: { name: row.app_name, description: row.app_description },
            user: { email: row.email, studentId: row.student_id },
            scopes: safeJsonArray(row.scopes),
            expiresAt: row.expires_at
        };
    }

    async decideKansukeConsentRequest(
        requestId: string,
        approved: boolean,
        identity: KansukeConsentIdentity
    ) {
        const row = await this.db.prepare(
            `SELECT r.*, a.status AS app_status
             FROM oauth_consent_requests r
             INNER JOIN oauth_apps a ON a.client_id = r.client_id
             WHERE r.request_hash = ? AND r.consumed_at IS NULL`
        ).bind(await sha256(requestId)).first<OAuthConsentRequestRow & { app_status: string }>();
        if (!row || row.app_status !== "active" || Date.parse(row.expires_at) <= Date.now())
            throw HttpError.createBadRequest("Consent request is invalid or expired");
        this.assertKansukeConsentIdentity(row, identity);

        const consumedAt = new Date().toISOString();
        const consumed = await this.db.prepare(
            `UPDATE oauth_consent_requests SET consumed_at = ?
             WHERE request_hash = ? AND consumed_at IS NULL AND expires_at > ?`
        ).bind(consumedAt, row.request_hash, consumedAt).run();
        if (!consumed.meta.changes)
            throw HttpError.createBadRequest("Consent request has already been used");

        const redirect = new URL(row.redirect_uri);
        if (approved) {
            await this.grantAuthorization({
                clientId: row.client_id,
                firebaseUid: row.firebase_uid,
                email: row.email,
                studentId: row.student_id,
                scopes: safeJsonArray(row.scopes)
            });
            const code = await this.issueAuthorizationCode({
                clientId: row.client_id,
                firebaseUid: row.firebase_uid,
                email: row.email,
                redirectUri: row.redirect_uri,
                scopes: safeJsonArray(row.scopes),
                codeChallenge: row.code_challenge
            });
            redirect.searchParams.set("code", code);
        } else {
            redirect.searchParams.set("error", "access_denied");
        }
        redirect.searchParams.set("state", row.state);
        return { redirectUrl: redirect.toString(), approved };
    }

    async exchangeKansukeAuthorizationCode(input: {
        clientId: string;
        clientSecret: string;
        code: string;
        redirectUri: string;
        codeVerifier: string;
    }) {
        await this.authenticateKansukeClient(input.clientId, input.clientSecret);
        return await this.exchangeAuthorizationCode(input);
    }

    async kansukeGrantStatus(input: {
        clientId: string; clientSecret: string; email: string; studentId?: string;
    }) {
        await this.authenticateKansukeClient(input.clientId, input.clientSecret);
        const member = await this.resolveKansukeMember(input.email, input.studentId);
        const normalizedStudentId = member.studentId.replace(/^s/i, "").toUpperCase();
        const grant = await this.db.prepare(
            `SELECT 1 AS active FROM oauth_grants
             WHERE client_id = ? AND revoked_at IS NULL
               AND (firebase_uid = ? OR lower(email) = ? OR (? <> '' AND upper(ltrim(student_id, 'sS')) = ?))
             LIMIT 1`
        ).bind(
            input.clientId, member.localId, member.email,
            normalizedStudentId, normalizedStudentId
        ).first<{ active: number }>();
        const app = await this.getActiveApp(input.clientId);
        return { connected: !!grant, email: member.email, studentId: member.studentId, appName: app?.name ?? "" };
    }

    async revokeKansukeUser(input: {
        clientId: string; clientSecret: string; email: string; studentId?: string;
    }) {
        await this.authenticateKansukeClient(input.clientId, input.clientSecret);
        const member = await this.resolveKansukeMember(input.email, input.studentId);
        await this.revokeGrant(member.localId, input.clientId, member.email, member.studentId);
        return { connected: false };
    }

    async appForAuthorization(clientId: string, redirectUri: string, requestedScopes: string[]) {
        const app = await this.getActiveApp(clientId);
        if (!app) throw HttpError.createBadRequest("Unknown or disabled OAuth application");
        if (app.server_only) throw HttpError.createBadRequest("This OAuth application is server-only");
        if (!safeJsonArray(app.redirect_uris).includes(redirectUri))
            throw HttpError.createBadRequest("redirect_uri is not registered for this application");
        const allowed = safeJsonArray(app.allowed_scopes);
        const scopes = [...new Set(requestedScopes)];
        if (!scopes.length || scopes.some(scope => !allowed.includes(scope)))
            throw HttpError.createBadRequest("Requested scope is not allowed");
        return { clientId: app.client_id, name: app.name, description: app.description, scopes };
    }
}

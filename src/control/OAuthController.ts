import { HttpError } from "../util/HttpError";
import { OAuthService, validateRedirectUri } from "../util/service/oauth-d1";
import { createJsonResponse } from "../util/utils";
import { Permission } from "../util/permission";
import { IController } from "./IController";

interface AuthorizeBody {
    client_id?: string;
    redirect_uri?: string;
    scope?: string;
    state?: string;
    code_challenge?: string;
    code_challenge_method?: string;
    approved?: boolean;
    denied?: boolean;
}

export class OAuthController extends IController {
    public getParentPath(): string {
        return "oauth";
    }

    public constructor(path: string[]) {
        super(path[0] === "v1" ? path.slice(1) : path);
    }

    private get oauth(): OAuthService {
        if (!this.env?.DB) throw HttpError.createInternalServerError("Database not initialized");
        return new OAuthService(this.env.DB);
    }

    public async route() {
        switch (this.path[1]) {
            case ".well-known": return await this.metadata();
            case "apps":
                switch (this.path[2]) {
                    case "create": return await this.createApp();
                    case "list": return await this.listApps();
                    case "disable": return await this.disableApp();
                    case "update": return await this.updateApp();
                    case "grants": return await this.listAdminGrants();
                    case "revoke-grant": return await this.revokeAdminGrant();
                }
                break;
            case "authorize": return await this.authorize();
            case "token": return await this.token();
            case "revoke": return await this.revoke();
            case "kansuke":
                switch (this.path[2]) {
                    case "authorize": return await this.kansukeAuthorize();
                    case "consent":
                        switch (this.path[3]) {
                            case "details": return await this.kansukeConsentDetails();
                            case "decision": return await this.kansukeConsentDecision();
                        }
                        break;
                    case "token": return await this.kansukeToken();
                    case "status": return await this.kansukeStatus();
                    case "revoke": return await this.kansukeRevoke();
                    case "me": return await this.kansukeMe();
                }
                break;
            case "connected-apps":
                switch (this.path[2]) {
                    case "list": return await this.listConnectedApps();
                    case "revoke": return await this.revokeConnectedApp();
                }
                break;
        }
        throw HttpError.createNotFound("Endpoint not found");
    }

    private async metadata() {
        if (this.request?.method !== "GET") throw HttpError.createMethodNotAllowed("GET only");
        const issuer = this.url?.origin ?? "";
        const base = `${issuer}/v1/oauth`;
        return createJsonResponse({
            issuer,
            authorization_endpoint: `${base}/authorize`,
            token_endpoint: `${base}/token`,
            revocation_endpoint: `${base}/revoke`,
            response_types_supported: ["code"],
            grant_types_supported: ["authorization_code", "refresh_token"],
            code_challenge_methods_supported: ["S256"],
            scopes_supported: ["api"],
            token_endpoint_auth_methods_supported: ["client_secret_post"]
        });
    }

    private async readJson<T>(): Promise<T> {
        try {
            return await this.request!.json() as T;
        } catch {
            throw HttpError.createBadRequest("A valid JSON request body is required");
        }
    }

    private async requireFirebaseUser() {
        const auth = await this.resolveAuth();
        const user = auth.user;
        if (user.oauthClientId)
            throw HttpError.createForbidden("This operation requires a direct Firebase sign-in");
        if (!user.email || !user.emailVerified)
            throw HttpError.createForbidden("A verified email address is required");
        return user;
    }

    /** OAuthクライアントの登録。Client Secretは作成時に一度だけ返す。 */
    private async createApp() {
        if (this.request?.method !== "POST") throw HttpError.createMethodNotAllowedPostOnly();
        await this.requireFirebaseUser();
        const auth = await this.checkAuthAndPermission(Permission.MemberManage);
        const body = await this.readJson<{
            name?: string;
            description?: string;
            redirectUris?: string[];
            serverOnly?: boolean;
        }>();
        const name = body.name?.trim();
        const description = body.description?.trim() ?? "";
        const serverOnly = body.serverOnly === true;
        const redirectUris = body.redirectUris ?? [];
        if (!name || name.length > 100) throw HttpError.createBadRequest("name must be 1 to 100 characters");
        if (description.length > 500) throw HttpError.createBadRequest("description must be 500 characters or fewer");
        if (!Array.isArray(redirectUris) || redirectUris.length > 10 ||
            redirectUris.some(uri => typeof uri !== "string" || uri.length > 500 || !validateRedirectUri(uri)) ||
            new Set(redirectUris).size !== redirectUris.length ||
            redirectUris.length < 1)
            throw HttpError.createBadRequest(
                "OAuth apps require 1 to 10 valid redirectUris, including server-only apps"
            );

        const credentials = await this.oauth.createApp({
            name, description, redirectUris, createdBy: auth.user.localId, serverOnly
        });
        return createJsonResponse({
            success: true,
            ...credentials,
            warning: "The client secret is shown only once. Store it securely on the application's server."
        });
    }

    private async listApps() {
        if (this.request?.method !== "POST") throw HttpError.createMethodNotAllowedPostOnly();
        await this.requireFirebaseUser();
        await this.checkAuthAndPermission(Permission.MemberManage);
        return createJsonResponse({ success: true, apps: await this.oauth.listApps() });
    }

    private async listAdminGrants() {
        if (this.request?.method !== "POST") throw HttpError.createMethodNotAllowedPostOnly();
        await this.requireFirebaseUser();
        await this.checkAuthAndPermission(Permission.MemberManage);
        const body = await this.readJson<{ clientId?: string }>();
        return createJsonResponse({ success: true, grants: await this.oauth.listAdminGrants(body.clientId) });
    }

    private async revokeAdminGrant() {
        if (this.request?.method !== "POST") throw HttpError.createMethodNotAllowedPostOnly();
        await this.requireFirebaseUser();
        await this.checkAuthAndPermission(Permission.MemberManage);
        const body = await this.readJson<{ clientId?: string; firebaseUid?: string }>();
        if (!body.clientId || !body.firebaseUid)
            throw HttpError.createBadRequest("clientId and firebaseUid are required");
        await this.oauth.revokeAdminGrant(body.clientId, body.firebaseUid);
        return createJsonResponse({ success: true });
    }

    private async updateApp() {
        if (this.request?.method !== "POST") throw HttpError.createMethodNotAllowedPostOnly();
        await this.requireFirebaseUser();
        await this.checkAuthAndPermission(Permission.MemberManage);
        const body = await this.readJson<{
            clientId?: string;
            name?: string;
            description?: string;
            redirectUris?: string[];
        }>();
        const clientId = body.clientId?.trim();
        const name = body.name?.trim();
        const description = body.description?.trim() ?? "";
        const redirectUris = body.redirectUris;
        if (!clientId) throw HttpError.createBadRequest("clientId is required");
        if (!name || name.length > 100) throw HttpError.createBadRequest("name must be 1 to 100 characters");
        if (description.length > 500) throw HttpError.createBadRequest("description must be 500 characters or fewer");
        if (!Array.isArray(redirectUris) || redirectUris.length < 1 || redirectUris.length > 10 ||
            redirectUris.some(uri => typeof uri !== "string" || uri.length > 500 || !validateRedirectUri(uri)) ||
            new Set(redirectUris).size !== redirectUris.length)
            throw HttpError.createBadRequest("OAuth apps require 1 to 10 unique valid redirectUris");
        await this.oauth.updateApp({ clientId, name, description, redirectUris });
        return createJsonResponse({ success: true });
    }

    private async disableApp() {
        if (this.request?.method !== "POST") throw HttpError.createMethodNotAllowedPostOnly();
        await this.requireFirebaseUser();
        await this.checkAuthAndPermission(Permission.MemberManage);
        const { clientId } = await this.readJson<{ clientId?: string }>();
        if (!clientId) throw HttpError.createBadRequest("clientId is required");
        await this.oauth.disableApp(clientId);
        return createJsonResponse({ success: true });
    }

    /**
     * 認可コードを発行する。approved=false は同意画面用のアプリ情報を返し、
     * ユーザーが確認した後に approved=true で再送する。
     */
    private async authorize() {
        if (this.request?.method !== "POST") throw HttpError.createMethodNotAllowedPostOnly();
        const user = await this.requireFirebaseUser();
        const auth = await this.resolveAuth();
        const body = await this.readJson<AuthorizeBody>();
        const clientId = body.client_id?.trim();
        const redirectUri = body.redirect_uri?.trim();
        const state = body.state;
        const challenge = body.code_challenge;
        if (!clientId || !redirectUri || !state || state.length < 16 || state.length > 512)
            throw HttpError.createBadRequest("client_id, redirect_uri and a 16-512 character state are required");
        if (!validateRedirectUri(redirectUri))
            throw HttpError.createBadRequest("redirect_uri must use HTTPS (localhost HTTP is allowed for development)");
        if (body.code_challenge_method !== "S256" || !challenge || !/^[A-Za-z0-9_-]{43}$/.test(challenge))
            throw HttpError.createBadRequest("PKCE S256 code_challenge is required");

        const requestedScopes = (body.scope ?? "api").split(/\s+/).filter(Boolean);
        const app = await this.oauth.appForAuthorization(clientId, redirectUri, requestedScopes);
        if (body.denied === true) {
            const callback = new URL(redirectUri);
            callback.searchParams.set("error", "access_denied");
            callback.searchParams.set("error_description", "The user denied the authorization request");
            callback.searchParams.set("state", state);
            return createJsonResponse({ success: true, redirectUrl: callback.toString() });
        }
        const alreadyGranted = await this.oauth.hasActiveGrant(clientId, user.localId, app.scopes);
        if (!alreadyGranted && body.approved !== true) {
            return createJsonResponse({
                success: true,
                consentRequired: true,
                application: { name: app.name, description: app.description },
                scopes: app.scopes,
                user: { email: user.email }
            });
        }

        if (!alreadyGranted) {
            await this.oauth.grantAuthorization({
                clientId,
                firebaseUid: user.localId,
                email: user.email!,
                studentId: auth.member?.studentId ?? "",
                scopes: app.scopes
            });
        }
        const code = await this.oauth.issueAuthorizationCode({
            clientId, firebaseUid: user.localId, email: user.email!, redirectUri,
            scopes: app.scopes, codeChallenge: challenge
        });
        const callback = new URL(redirectUri);
        callback.searchParams.set("code", code);
        callback.searchParams.set("state", state);
        return createJsonResponse({ success: true, redirectUrl: callback.toString() });
    }

    /** OAuth 2.0 token endpoint: authorization_code / refresh_token. */
    private async token() {
        if (this.request?.method !== "POST") throw HttpError.createMethodNotAllowedPostOnly();
        const contentType = this.request.headers.get("Content-Type") ?? "";
        let body: Record<string, string> = {};
        if (contentType.includes("application/x-www-form-urlencoded")) {
            const form = await this.request.formData();
            for (const [key, value] of form.entries()) if (typeof value === "string") body[key] = value;
        } else if (contentType.includes("application/json")) {
            body = await this.readJson<Record<string, string>>();
        } else {
            throw HttpError.createBadRequest("Content-Type must be application/x-www-form-urlencoded");
        }

        const clientId = body.client_id;
        const clientSecret = body.client_secret;
        if (!clientId || !clientSecret) throw HttpError.createBadRequest("client_id and client_secret are required");

        let result;
        switch (body.grant_type) {
            case "authorization_code":
                if (!body.code || !body.redirect_uri || !body.code_verifier)
                    throw HttpError.createBadRequest("code, redirect_uri and code_verifier are required");
                result = await this.oauth.exchangeAuthorizationCode({
                    clientId, clientSecret, code: body.code,
                    redirectUri: body.redirect_uri, codeVerifier: body.code_verifier
                });
                break;
            case "refresh_token":
                if (!body.refresh_token) throw HttpError.createBadRequest("refresh_token is required");
                result = await this.oauth.refresh({
                    clientId, clientSecret, refreshToken: body.refresh_token
                });
                break;
            default:
                throw HttpError.createBadRequest("Unsupported grant_type");
        }

        return new Response(JSON.stringify(result), {
            status: 200,
            headers: {
                "Content-Type": "application/json",
                "Cache-Control": "no-store",
                "Pragma": "no-cache",
                "Access-Control-Allow-Origin": "*"
            }
        });
    }

    private async revoke() {
        if (this.request?.method !== "POST") throw HttpError.createMethodNotAllowedPostOnly();
        const body = await this.readJson<{ client_id?: string; client_secret?: string; token?: string }>();
        if (!body.client_id || !body.client_secret || !body.token)
            throw HttpError.createBadRequest("client_id, client_secret and token are required");
        await this.oauth.revokeClientToken({
            clientId: body.client_id, clientSecret: body.client_secret, token: body.token
        });
        return createJsonResponse({ success: true });
    }

    /**
     * Kansuke専用のサーバー間連携。Kansuke側で既存セッションを確認し、
     * ユーザーが明示的に許可した後にだけ呼び出す。
     */
    private async readKansukeClientBody() {
        const body = await this.readJson<{
            client_id?: string; client_secret?: string; email?: string; student_id?: string;
        }>();
        if (!body.client_id || !body.client_secret || (!body.email && !body.student_id))
            throw HttpError.createBadRequest("client_id, client_secret and email or student_id are required");
        return body;
    }

    private async kansukeAuthorize() {
        if (this.request?.method !== "POST") throw HttpError.createMethodNotAllowedPostOnly();
        const body = await this.readJson<{
            client_id?: string;
            client_secret?: string;
            email?: string;
            student_id?: string;
            redirect_uri?: string;
            state?: string;
            code_challenge?: string;
            code_challenge_method?: string;
        }>();
        if (!body.client_id || !body.client_secret || (!body.email && !body.student_id) ||
            !body.redirect_uri || !body.state || !body.code_challenge ||
            body.code_challenge_method !== "S256")
            throw HttpError.createBadRequest(
                "client credentials, user identity, redirect_uri, state and S256 PKCE are required"
            );
        const consentBaseUrl = this.env?.SITE_ORIGIN || `https://${this.env?.SITE_DOMAIN || "osu-denken.net"}`;
        const result = await this.oauth.createKansukeConsentRequest({
            clientId: body.client_id,
            clientSecret: body.client_secret,
            email: body.email ?? "",
            studentId: body.student_id,
            redirectUri: body.redirect_uri,
            state: body.state,
            codeChallenge: body.code_challenge,
            consentBaseUrl
        });
        return createJsonResponse({ success: true, ...result });
    }

    private async requireKansukeConsentIdentity() {
        const auth = await this.resolveAuth();
        const user = auth.user;
        if (user.oauthClientId)
            throw HttpError.createForbidden("A direct web-api sign-in is required to approve Kansuke");
        if (!user.email || !user.emailVerified)
            throw HttpError.createForbidden("A verified web-api email address is required to approve Kansuke");
        return {
            firebaseUid: user.localId,
            email: user.email,
            studentId: auth.member?.studentId ?? ""
        };
    }

    private async kansukeConsentDetails() {
        if (this.request?.method !== "GET") throw HttpError.createMethodNotAllowed("GET only");
        const identity = await this.requireKansukeConsentIdentity();
        const requestId = this.url?.searchParams.get("request_id") ?? "";
        if (!requestId) throw HttpError.createBadRequest("request_id is required");
        const result = await this.oauth.getKansukeConsentRequest(requestId, identity);
        const response = createJsonResponse({ success: true, ...result });
        response.headers.set("Cache-Control", "no-store");
        response.headers.set("Pragma", "no-cache");
        return response;
    }

    private async kansukeConsentDecision() {
        if (this.request?.method !== "POST") throw HttpError.createMethodNotAllowedPostOnly();
        const identity = await this.requireKansukeConsentIdentity();
        const expectedOrigin = this.env?.SITE_ORIGIN || `https://${this.env?.SITE_DOMAIN || "osu-denken.net"}`;
        const origin = this.request?.headers.get("Origin") ?? "";
        try {
            if (!origin || new URL(origin).origin !== new URL(expectedOrigin).origin)
                throw HttpError.createForbidden("Consent decisions must come from the web-api consent site");
        } catch (e) {
            if (e instanceof HttpError) throw e;
            throw HttpError.createForbidden("Consent decision origin is invalid");
        }
        const body = await this.readJson<{ request_id?: string; approved?: boolean }>();
        if (!body.request_id || typeof body.approved !== "boolean")
            throw HttpError.createBadRequest("request_id and approved are required");
        const result = await this.oauth.decideKansukeConsentRequest(body.request_id, body.approved, identity);
        const response = createJsonResponse({ success: true, ...result });
        response.headers.set("Cache-Control", "no-store");
        response.headers.set("Pragma", "no-cache");
        return response;
    }

    private async kansukeToken() {
        if (this.request?.method !== "POST") throw HttpError.createMethodNotAllowedPostOnly();
        const body = await this.readJson<{
            client_id?: string;
            client_secret?: string;
            grant_type?: string;
            code?: string;
            redirect_uri?: string;
            code_verifier?: string;
        }>();
        if (!body.client_id || !body.client_secret)
            throw HttpError.createBadRequest("client_id and client_secret are required");

        if (body.grant_type !== "authorization_code")
            throw HttpError.createBadRequest("Kansuke token endpoint only supports authorization_code");
        if (!body.code || !body.redirect_uri || !body.code_verifier)
            throw HttpError.createBadRequest("code, redirect_uri and code_verifier are required");
        const result = await this.oauth.exchangeKansukeAuthorizationCode({
            clientId: body.client_id,
            clientSecret: body.client_secret,
            code: body.code,
            redirectUri: body.redirect_uri,
            codeVerifier: body.code_verifier
        });
        return new Response(JSON.stringify(result), {
            status: 200,
            headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "Pragma": "no-cache" }
        });
    }

    private async kansukeStatus() {
        if (this.request?.method !== "POST") throw HttpError.createMethodNotAllowedPostOnly();
        const body = await this.readKansukeClientBody();
        const result = await this.oauth.kansukeGrantStatus({
            clientId: body.client_id!, clientSecret: body.client_secret!,
            email: body.email ?? "", studentId: body.student_id
        });
        return createJsonResponse({ success: true, ...result });
    }

    private async kansukeRevoke() {
        if (this.request?.method !== "POST") throw HttpError.createMethodNotAllowedPostOnly();
        const body = await this.readKansukeClientBody();
        const result = await this.oauth.revokeKansukeUser({
            clientId: body.client_id!, clientSecret: body.client_secret!,
            email: body.email ?? "", studentId: body.student_id
        });
        return createJsonResponse({ success: true, ...result });
    }

    /** OAuthアクセストークンに紐づく本人のweb-apiアカウント情報。 */
    private async kansukeMe() {
        if (this.request?.method !== "GET") throw HttpError.createMethodNotAllowed("GET only");
        const auth = await this.resolveAuth();
        return createJsonResponse({
            success: true,
            member: {
                id: auth.member.id,
                studentId: auth.member.studentId,
                email: auth.member.email,
                name: auth.member.name,
                status: auth.member.status,
                roleBits: auth.member.roleBits,
                permissions: auth.permissions,
                permissionNames: Object.entries(Permission)
                    .filter(([key, value]) => Number.isNaN(Number(key)) && typeof value === "number" &&
                        value !== 0 && (auth.permissions & value) === value)
                    .map(([key]) => key),
                accountOnly: Boolean(auth.accountOnly)
            }
        });
    }

    private async listConnectedApps() {
        if (this.request?.method !== "POST") throw HttpError.createMethodNotAllowedPostOnly();
        const user = await this.requireFirebaseUser();
        const auth = await this.resolveAuth();
        const apps = await this.oauth.listConnectedApps(user.localId, user.email, auth.member.studentId);
        return createJsonResponse({
            success: true,
            apps: apps.map(app => ({
                clientId: app.client_id,
                name: app.name,
                description: app.description,
                scopes: JSON.parse(app.scopes),
                grantedAt: app.granted_at,
                connected: !app.revoked_at
            }))
        });
    }

    private async revokeConnectedApp() {
        if (this.request?.method !== "POST") throw HttpError.createMethodNotAllowedPostOnly();
        const user = await this.requireFirebaseUser();
        const auth = await this.resolveAuth();
        const { clientId } = await this.readJson<{ clientId?: string }>();
        if (!clientId) throw HttpError.createBadRequest("clientId is required");
        await this.oauth.revokeGrant(user.localId, clientId, user.email, auth.member.studentId);
        return createJsonResponse({ success: true });
    }
}

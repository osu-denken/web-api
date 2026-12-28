# Kansuke OAuth consent flow

Kansuke keeps its existing Google OIDC login and `kansuke_session`. It is registered as a confidential, server-only OAuth app. The Kansuke backend identifies the signed-in user from its own session and asks web-api to create a short-lived consent request. The browser then visits the first-party consent page on `osu-denken.net`.

No Firebase login is required on the consent page. The identity is supplied by Kansuke's authenticated backend, then matched against an active web-api member by university email or student ID.

## Migrations

Apply the D1 migrations in order, including:

- `0009_oauth_server_only_apps.sql`
- `0010_oauth_consent_requests.sql`

## Register Kansuke

A web-api administrator with `MemberManage` permission creates the app:

```http
POST /v1/oauth/apps/create
Authorization: Bearer <Firebase ID token>
Content-Type: application/json

{
  "name": "Kansuke",
  "description": "セントラル＿カンスケ AIアシスタント",
  "serverOnly": true,
  "redirectUris": [
    "https://central.osu-denken.net/api/v1/auth/web-api/callback",
    "http://127.0.0.1:8000/api/v1/auth/web-api/callback",
    "http://localhost:8000/api/v1/auth/web-api/callback"
  ]
}
```

Store the returned `clientId` and `clientSecret` in the Kansuke server's environment. The secret must never be sent to the browser or committed to Git.

## Flow

1. Kansuke validates the current user's existing Google OIDC session.
2. Kansuke sends the verified email (and student ID derived from the university email) to `POST /v1/oauth/kansuke/authorize`, together with its client credentials, registered callback URI, state and S256 PKCE challenge.
3. web-api resolves an active roster member by university email or student ID; if no roster member matches, it can resolve an active standalone account by university email. If there is no active grant, it creates a random, one-time consent request that expires after ten minutes and returns the consent page URL.
4. The consent page shows the app name, the matched email/student ID, and the requested access. The user explicitly approves or declines.
5. On approval, web-api creates the per-user grant and a short-lived authorization code, then redirects to Kansuke's callback with the original state.
6. Kansuke validates state and exchanges the code with `POST /v1/oauth/kansuke/token` using its client secret and PKCE verifier.
7. Kansuke's existing web-api client uses the access token for the user's existing web-api operations. When the short-lived token expires, it requests another token; web-api only issues it while the user's grant remains active.

If the user has already granted access, the authorization endpoint skips the consent page and returns a fresh callback URL directly.

## Consent endpoints

- `POST /v1/oauth/kansuke/authorize`: confidential client creates a consent request.
- `GET /v1/oauth/kansuke/consent/details?request_id=...`: public, short-lived request details for the consent page.
- `POST /v1/oauth/kansuke/consent/decision`: one-time approve/deny operation. It accepts browser requests only from the configured first-party `SITE_ORIGIN`.
- `POST /v1/oauth/kansuke/token`: exchanges an authorization code or reissues an access token for an already-authorized user.
- `POST /v1/oauth/kansuke/status`: checks whether the user has an active grant.
- `POST /v1/oauth/kansuke/revoke`: revokes the user's grant and associated tokens.

## Identity and permissions

- Kansuke never accepts an email or student ID from the browser as proof of identity. It reads the identity from its existing server-side Google OIDC session.
- web-api matches the supplied university email or student ID against an active member. If both resolve to different members, the request is rejected. Active standalone accounts can also match by verified university email.
- The consent page displays the resolved web-api identity before the user approves.
- OAuth access tokens are associated with that member's existing web-api identity. Every API request still runs web-api's normal permission checks.
- The connected-apps section in the web-api portal lists and revokes Kansuke grants by Firebase UID or verified email.
- Revoking from either Kansuke settings or the web-api portal immediately invalidates the grant and its tokens.


## Knowledge API

Kansuke can use the same knowledge base as the member portal. Use the **current user's** Kansuke OAuth access token for every request; the server-only client secret and central agent token are not substitutes for a user's permissions.

- `GET /v1/knowledge/list?path=wiki` — list Markdown files and folders.
- `GET /v1/knowledge/search?q=...` — full-text search.
- `GET /v1/knowledge/get?path=wiki/...` — read a Markdown document.
- `POST /v1/knowledge/create` — create a Markdown document.
- `POST /v1/knowledge/update` — update a document using the SHA returned by `get`.

Send `Authorization: Bearer <user access token>`. The access token must include the existing `api` scope. web-api resolves the token's member and checks the current `KnowledgeView` / `KnowledgeEdit` permissions on every request. A read-only member receives `403` for create/update; an executive or a member with the individual `KnowledgeEdit` grant can write.

The agent should expose these operations as user-facing knowledge tools and preserve the caller's OAuth token for the duration of the request. Never use a shared administrator token to perform edits on behalf of a member. If no user token is available, ask the user to connect Kansuke to web-api first.

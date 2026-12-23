# OAuth 2.0 Connected Applications

The web-api can issue user-bound OAuth access tokens to registered applications. OAuth tokens do not grant the application's own permissions: every API request is resolved to the linked member/account and checked against that user's current web-api permissions.

## Security model

- Confidential clients only. Keep `client_secret` on the application's server.
- Authorization Code flow with PKCE S256.
- Authorization codes expire after 5 minutes and are single-use.
- Access tokens expire after 1 hour.
- Refresh tokens rotate on every use, expire after 30 days (with a 90-day absolute family lifetime), and are revoked on detected reuse.
- Tokens are stored only as SHA-256 hashes.
- Revoking an application's grant immediately invalidates its access and refresh tokens.
- OAuth access tokens use the same `resolveAuth()` path as Firebase ID tokens. A user's current member/account status and permissions are evaluated on every API request.
- The initial scope is `api`. This permits the application to call the API as the user; it does not bypass endpoint-level Permission checks.

## Register a confidential application

An administrator with `MemberManage` calls:

```http
POST /v1/oauth/apps/create
Authorization: Bearer <Firebase ID token>
Content-Type: application/json

{
  "name": "Kansuke",
  "description": "AI assistant",
  "serverOnly": true,
  "redirectUris": []
}
```

The response contains `clientId` and `clientSecret`. The secret is returned only once. Store it as a server-side secret in the client application. For a server-session bridge such as Kansuke, set `serverOnly: true` and `redirectUris: []`; this client cannot use the browser redirect authorization flow. Browser-based OAuth clients must leave `serverOnly` false and register exact-match redirect URIs (HTTPS, except localhost development).

Other administrator endpoints:

- `POST /v1/oauth/apps/list`
- `POST /v1/oauth/apps/disable` with `{ "clientId": "..." }`

Disabling an app revokes its active access and refresh tokens.

## Authorization Code + PKCE

The user's browser must reach a trusted web-api consent screen. That first-party screen authenticates the user with Firebase, displays the requesting app and scopes, and calls the authorization endpoint below. A client application must not collect or forward the user's Firebase ID token.

First request (to display the consent details):

```http
POST /v1/oauth/authorize
Authorization: Bearer <Firebase ID token>
Content-Type: application/json

{
  "client_id": "wapi_app_...",
  "redirect_uri": "https://kansuke.example.jp/api/v1/auth/web-api/callback",
  "scope": "api",
  "state": "<random-state>",
  "code_challenge": "<BASE64URL(SHA256(code_verifier))>",
  "code_challenge_method": "S256"
}
```

If the user has not granted the requested scope, the response contains `consentRequired: true`, application details, requested scopes, and the authenticated email. The first-party consent screen asks the user to approve. After explicit approval, it repeats the request with `approved: true`. Previously granted scopes do not require repeated approval. A user can revoke the grant at any time.

The approved response contains `redirectUrl`; redirect the browser to that exact URL. It contains a short-lived authorization code and the original state.

The client backend exchanges the code:

```http
POST /v1/oauth/token
Content-Type: application/x-www-form-urlencoded

grant_type=authorization_code&
client_id=wapi_app_...&
client_secret=...&
code=...&
redirect_uri=https%3A%2F%2Fkansuke.example.jp%2Fapi%2Fv1%2Fauth%2Fweb-api%2Fcallback&
code_verifier=...
```

The response contains `access_token`, `refresh_token`, `token_type`, `expires_in`, and `scope`.

## API calls

Use the access token exactly like a Firebase bearer token:

```http
Authorization: Bearer wapi_at_...
```

The API resolves the token to the user's Firebase UID and email, then re-evaluates the user's current permissions. The token cannot elevate permissions.

## Refresh

```http
POST /v1/oauth/token
Content-Type: application/x-www-form-urlencoded

grant_type=refresh_token&
client_id=wapi_app_...&
client_secret=...&
refresh_token=...
```

Replace both the access token and refresh token with the newly returned pair. A refresh token must never be reused after rotation.

## User controls

- `POST /v1/oauth/connected-apps/list` lists applications connected to the signed-in user.
- `POST /v1/oauth/connected-apps/revoke` with `{ "clientId": "..." }` revokes that application's access.

## Revocation

A client can revoke one of its tokens:

```http
POST /v1/oauth/revoke
Content-Type: application/json

{
  "client_id": "wapi_app_...",
  "client_secret": "...",
  "token": "wapi_at_... or wapi_rt_..."
}
```

## Discovery

`GET /v1/oauth/.well-known` returns the supported endpoints and OAuth capabilities.


## Kansuke server-session bridge

Kansuke keeps its existing Google OpenID Connect login and `kansuke_session` cookie. It does not ask the browser to send a student ID or email to web-api, and it does not require Firebase Authentication in Kansuke.

The registered confidential Kansuke backend uses its client credentials over HTTPS to call these server-to-server endpoints:

- `POST /v1/oauth/kansuke/authorize` — after the signed-in user explicitly presses the consent button in Kansuke, send `client_id`, `client_secret`, and the email read from Kansuke's authenticated server session. The email must exactly match an active web-api member. This creates the user's grant.
- `POST /v1/oauth/kansuke/status` — returns whether the current session's member has an active grant.
- `POST /v1/oauth/kansuke/token` — issues a user-bound bearer token only when an active grant exists.
- `POST /v1/oauth/kansuke/revoke` — revokes that member's grant and all of its active tokens.

These endpoints are intended only for the registered confidential server application. Never call them from browser JavaScript, never expose the client secret, and never accept an email/student ID from the browser as the identity. Kansuke must derive the email from its validated `kansuke_session` after Google OIDC has verified the university email.

The bridge matches a verified `@ge.osaka-sandai.ac.jp` email against an active `members` row. An optional `student_id` can be sent as a second consistency check. The resulting OAuth token uses the matched member's existing web-api permission resolution; the application does not receive elevated permissions.

This is a first-party trusted-client bridge rather than a browser-based OAuth redirect flow: the user's consent is collected in Kansuke, whose server session is the identity authority. Client credentials must therefore remain exclusively on the Kansuke server.

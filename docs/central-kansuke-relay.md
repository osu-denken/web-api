# Central Kansuke Relay API

Central Kansuke はローカルで動作し、外部から受信接続を受け付けない。ローカルエージェントが web-api へ outbound HTTPS polling を行い、web-api に登録された依頼を取得する。

## Client API

### Create request

`POST /v1/central-kansuke/requests`

- Authentication: web-api OAuth access token with `api` scope
- Required permission: `MemberView`
- Email verification: required
- Body: `{ "message": string, "conversation_id"?: string }`
- Message length: 1–4,000 characters
- Rate limit: 20 requests per account per hour
- Returns HTTP 202 with `request_id`, `status`, and `expires_at`

### Get result

`GET /v1/central-kansuke/requests/:request_id`

Only the account that created the request can read its status and result. Status values are `queued`, `processing`, `completed`, `failed`, and `expired`. Queued requests expire after 10 minutes; once claimed by the local agent, processing is allowed to finish.

## Local agent API

These endpoints are reserved for the Central Kansuke agent and require `Authorization: Bearer <CENTRAL_KANSUKE_AGENT_TOKEN>`.

- `GET /v1/central-kansuke/agent/poll`: atomically claims one queued job.
- `POST /v1/central-kansuke/agent/complete/:request_id`: returns a completed or failed result.

Configure `CENTRAL_KANSUKE_AGENT_TOKEN` as a Cloudflare Worker Secret. Set the exact same random value as `KANSUKE_WEB_API_AGENT_TOKEN` in Central Kansuke's local `core/.env`. Never commit either secret.

Apply the new D1 migration before deploying the Worker. Central Kansuke must be running with Google OIDC enabled and the local agent token configured.
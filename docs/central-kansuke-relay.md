# Central Kansuke Relay API

Central Kansuke はローカルで動作し、外部から受信接続を受け付けない。ローカルエージェントが web-api へ outbound HTTPS polling を行い、web-api に登録された依頼を取得する。

## 初回セットアップ（web-api管理者）

1. Central Kansukeを動かすPCで `python -c "import secrets; print(secrets.token_urlsafe(48))"` を実行し、長いランダムトークンを生成する。値はパスワードと同じ秘密情報として扱う。
2. web-apiリポジトリのルートで `npm ci` を実行し、Cloudflareにログインする（初回のみ `npx wrangler login`）。
3. `npx wrangler secret put CENTRAL_KANSUKE_AGENT_TOKEN` を実行し、手順1のトークンを入力する。`wrangler.jsonc` やGitには保存しない。
4. `npx wrangler d1 migrations apply members --remote` で本番D1 `members` にマイグレーションを適用する。
5. `npm run deploy` でWorkerをデプロイする。
6. Central Kansukeの `core/.env` に `KANSUKE_WEB_API_URL=https://api.osu-denken.net` と `KANSUKE_WEB_API_AGENT_TOKEN=<同じトークン>` を設定し、Central Kansukeを再起動する。

ローカル側の詳細な手順・起動ログ・トラブルシューティングは [Central Kansuke側の設定ガイド](https://github.com/osu-denken/central_kansuke/blob/main/docs/web-api-agent.md) を参照。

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

Only the account that created the request can read its status and result. Status values are `queued`, `processing`, `completed`, `failed`, and `expired`. Queued requests expire after 10 minutes. Processing jobs are not subject to that queue expiry; if a job remains unupdated for 45 minutes, the agent may claim it again to recover from a crashed worker.

## Local agent API

These endpoints are reserved for the Central Kansuke agent and require `Authorization: Bearer <CENTRAL_KANSUKE_AGENT_TOKEN>`.

- `GET /v1/central-kansuke/agent/poll`: atomically claims one queued job or reclaims a processing job whose lease is older than 45 minutes.
- `POST /v1/central-kansuke/agent/complete/:request_id`: returns a completed or failed result.

## Security

- Central Kansuke does not need a public inbound port, port forwarding, or a tunnel.
- The agent token is stored only as a Cloudflare Worker Secret and in the local `core/.env`; never commit it.
- Creating a request requires OAuth authentication, verified email, and `MemberView` permission.
- The local agent matches the requester's email against the active local roster before invoking the existing Kansuke chat flow.
- No arbitrary shell execution endpoint is exposed.
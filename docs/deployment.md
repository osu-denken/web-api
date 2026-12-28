# デプロイ

## 通常のデプロイ

このリポジトリの Cloudflare Workers へのデプロイは、Cloudflare と GitHub リポジトリの連携によって自動化されている。

1. 変更を GitHub の連携対象ブランチへ push する。
2. Cloudflare がリポジトリの変更を検知し、設定されたビルド・デプロイ処理を実行する。
3. Cloudflare ダッシュボードの Worker `api` の Deployments で実行結果を確認する。

通常の変更では、手動で `wrangler deploy` を実行する必要はない。デプロイに失敗した場合は Deployments のログを確認する。

> 自動デプロイの接続先ブランチやビルド設定は Cloudflare 側の Git integration に保持されている。リポジトリ内の GitHub Actions workflow がデプロイを担当しているわけではないため、設定を変更するときは Cloudflare ダッシュボード側を確認すること。

## 手動デプロイ

自動デプロイを利用できない場合や、明示的に手動でデプロイする場合は、ローカル環境で以下を実行する。

```bash
pnpm install
pnpm deploy
```

Wrangler の認証が済んでいることを確認する。通常の開発フローではこの方法を使わない。

## 環境変数・シークレット

本番環境の環境変数、Secrets、KV、D1 などのリソース設定は Cloudflare 側で管理する。認証情報やシークレットをリポジトリへコミットしないこと。

設定項目の一覧とローカル開発時の設定方法は [README の「シークレットと環境変数」](../README.md#シークレットと環境変数) を参照。

## D1 マイグレーション

Worker のコードデプロイと D1 のマイグレーション適用は別の作業として扱う。マイグレーションを追加した場合は、内容を確認したうえで必要に応じて本番 D1 へ適用する。

```bash
npx wrangler d1 migrations apply members --remote
```

マイグレーションの適用状況や対象データベースを確認せずに実行しないこと。

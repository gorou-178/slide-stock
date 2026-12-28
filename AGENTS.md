# AGENTS.md

SpeakerDeck / Docswell / Google Slides の公開スライドをURL入力のみでストックできる個人向けWebサービス。Cloudflare 基盤。

## コミュニケーション

- 回答は日本語、日時・曜日はJST（UTC+9）。変数・関数名と実装するエラーメッセージは英語にし、エラーの説明は日本語で行う。
- 結論・結果を先に示し、技術的な理由を簡潔に説明する。複雑な内容には図を使い、単純な回答は短くする。
- コマンド・設定キー・識別子はバッククォートで囲み、参照するファイルにはリンクを付ける。
- やることを述べた後に否定の但し書きを足さない。「言い換える・具体化する」の意味で「開く」を使わない。
- 確認が必要な判断には、選択肢・推奨案・影響を提示する。依頼範囲内の軽微で可逆的な改善は進める。
- 指示された手段に重要な改善余地があれば、実行前に代替案・根拠・トレードオフを示す。目的・範囲・重要な制約や権限を推測で変更しない。

## 実装・検証

- 実装・検証・開発ツールの操作前に[開発ルール](docs/agent-guides/development.md)を読む。
- 既存のコードとデータを保護し、無関係な変更を巻き込まない。
- 変更に応じて実際の結果をテストする。完了報告には変更ファイル・実施した検証と結果・残る制約を含め、未実施の検証を成功と表現しない。
- 「変更不要」「問題なし」と判断する場合も確認した根拠を示す。不確実な内容は事実と推測を区別する。
- パッケージやライブラリを提案するときは採用理由と代替案を添える。
- Web取得で本文を読めない場合は、推測せずユーザーに本文の共有を依頼する。

## シークレット・外部操作

- APIキー、トークン、パスワード、秘密鍵、Cookie、接続文字列をコード・文書・ログ・回答へ記録しない。環境変数か承認された管理基盤を使う。
- 認証情報ファイルは必要なものだけ、目的と対象を示して事前確認してから読む。環境変数全体や未加工のレスポンスを表示せず、機密値は`[REDACTED]`に置換する。
- サンプルは架空の値とし、`.env.example`には変数名と説明だけを記載する。偶発的に発見したシークレットは場所と影響を報告し、削除・失効・ローテーションは確認を得る。
- 外部発信・公開の前に[外部発信手順](docs/agent-guides/external-communication.md)を読む。コミット・送信前には対象へのシークレット混入を確認する。
- Git操作が必要な場合は[Git運用](docs/agent-guides/git.md)を読む。プロジェクトがGitを使わない場合は適用しない。

## 学習・文書

- 応答前に、訂正・再発した失敗・確定した好みから、検証済みで再利用できる学びがあるか確認する。圧縮の前後にも未反映の学びを一度確認する。
- 学びがある場合や、今後も適用するルールの保存を依頼された場合は[学習手順](docs/agent-guides/learning.md)に従う。通常のファイル保存・修正反映の依頼をルールの恒久化と解釈しない。
- 要件・設計・運用が変わる場合は正本の文書も更新する。文書の追加・更新時は[文書管理ガイド](docs/README.md)を読む。

## gstack

Web閲覧はすべて `/browse` スキルを使用する（`mcp__claude-in-chrome__*` ツールは使わない）。

利用可能なスキル:
- /plan-ceo-review — プロダクト方向性のレビュー
- /plan-eng-review — アーキテクチャ設計レビュー
- /review — コードレビュー（CI通過バグを発見）
- /ship — テスト・ローカルコミット・push手順の引き継ぎ（エージェントはpushしない）
- /qa — ブラウザでの自動QAテスト
- /careful — 破壊的コマンドの事前警告
- /freeze — 変更範囲を1ディレクトリに制限


## Tech stack

- **Frontend**: Astro (TypeScript) → Cloudflare Pages (static output)
- **API**: Cloudflare Workers (`worker/index.ts`)
- **DB**: Cloudflare D1 (SQLite)
- **Metadata**: Worker内でoEmbedメタデータを同期取得（Cloudflare QueuesはMVPで不使用）
- **Auth**: Google OIDC → HMAC-SHA256 署名 Cookie セッション
- **Test**: Vitest (`@cloudflare/vitest-pool-workers`) + Playwright (E2E)

## Setup

```bash
npm install
npm run db:migrate:local   # D1 ローカルDB初期化
npm run db:seed            # テストデータ投入
```

## Dev servers

フロントエンドと Worker は別プロセスで起動する:

```bash
npm run dev          # Astro dev server (port 4321, /api/* → 8787 にプロキシ)
npm run dev:worker   # Wrangler Worker (port 8787)
```

## Testing

```bash
npm test             # Vitest 単体テスト (Cloudflare Workers pool)
npm run test:watch   # Vitest watch モード
npm run test:e2e     # Playwright E2E (Chromium, port 4321 自動起動)
```

- 単体テストは `worker/**/*.test.ts` に配置（テスト対象と同階層）
- E2E テストは `e2e/` に配置
- テスト設定: `vitest.config.ts`（D1 マイグレーション自動適用）、`wrangler.test.toml`
- CI: PR → main で GitHub Actions 実行

## Project structure

```
src/                    # Astro フロントエンド
  components/           #   .astro コンポーネント
  layouts/              #   BaseLayout.astro
  lib/                  #   api-client.ts (typed fetch ラッパー)
  pages/                #   ルーティング (index, login, stocks, stock-detail)
worker/                 # Cloudflare Workers API
  handlers/             #   auth, stocks, memo (+テスト)
  lib/                  #   oembed, provider, HTTP response (+テスト)
  middleware/            #   session-auth, test-auth-bypass (+テスト)
  index.ts              #   メインルーター
migrations/             # D1 SQL マイグレーション
e2e/                    # Playwright E2E テスト
docs/                   # 仕様書 (frontend-spec, backend-spec, architecture-spec, data-model-spec, workflow)
tasks/                  # タスク管理 (TASKS.md = SSOT)
public/                 # 静的ファイル (_headers, _redirects)
```

## Code style

- TypeScript strict mode (フロントエンド: `astro/tsconfigs/strictest`, Worker: `strict: true`)
- ESNext modules (`"type": "module"`)
- フォーマッタ/リンター: 明示的な設定なし（エディタのデフォルトに従う）
- 関数エクスポートは named export を使用

```typescript
// ✅ Good
export function detectProvider(url: string): Provider | null { ... }
export async function handleGetStocks(req: Request, env: Env, userId: string): Promise<Response> { ... }

// ❌ Bad
export default function(...) { ... }
```

## Git workflow

- コミットメッセージ: `type(scope): description`
  - 例: `feat(stocks): add cursor pagination`, `fix(auth): validate redirect URI`, `test(memo): add upsert test`
- `git push` は人間のみ（エージェントはローカル commit のみ）
- PR → main で CI、main push で Cloudflare へ自動デプロイ

## Do's and Don'ts

### Do
- 小さな単位でコミットする（意味のある差分ごと）
- テストを書いてから実装する（テスト対象と同ディレクトリに `.test.ts`）
- 仕様書は `docs/` を参照する
- `tasks/TASKS.md` を作業指示のSSOTとして扱う

### Don't
- `git push` しない
- `.dev.vars` や Secrets を含むファイルをコミットしない
- `wrangler.toml` の `database_id` に本番値をハードコードしない
- `TEST_MODE` を本番環境で有効にしない（CALLBACK_URL が本番ドメインの場合は自動無効化される）

## Security

- セッション Cookie: `HttpOnly`, `Secure` (HTTPS時), `SameSite=Lax`, HMAC-SHA256 署名
- `auth_state` Cookie にも `Secure` フラグを適用
- oEmbed `embed_url`: ドメインバリデーションあり（`docswell.com` のみ許可）
- iframe: `sandbox="allow-scripts allow-same-origin"` + `loading="lazy"`
- レスポンスヘッダー: `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, CSP, HSTS
- stocks テーブル: `UNIQUE INDEX (user_id, canonical_url)` で重複防止

## References

- 文書索引・管理規則: [docs/README.md](docs/README.md)
- Claude Code向け入口: [CLAUDE.md](CLAUDE.md)
- フロントエンド: [docs/frontend-spec.md](docs/frontend-spec.md)
- バックエンド: [docs/backend-spec.md](docs/backend-spec.md)
- アーキテクチャ: [docs/architecture-spec.md](docs/architecture-spec.md)
- データモデル: [docs/data-model-spec.md](docs/data-model-spec.md)
- 開発ワークフロー: [docs/workflow.md](docs/workflow.md)

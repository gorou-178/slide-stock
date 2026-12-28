---
type: Agent Configuration
title: エージェント設定の構成と検証
description: このプロジェクトで共有する指示、手順、Claude Code設定の配置先と確認方法
---

# エージェント設定の構成と検証

## ファイルの役割

| 配置先 | 用途 |
| --- | --- |
| `AGENTS.md` | CodexとClaude Codeで共有するプロジェクト固有の常時指示 |
| `CLAUDE.md` | `AGENTS.md`を参照するClaude Code向け入口とClaude Code固有の指示 |
| `docs/README.md` | 文書の索引、正本の優先順位、更新規則 |
| `docs/agent-guides/` | 作業条件に応じて参照する開発、Git、外部発信、学習の手順 |
| `.claude/settings.json` | リポジトリで共有するClaude Codeの権限とフック |

存在しないユーザー設定、ステータスライン、ナレッジ台帳を前提にしない。新しい設定ファイルや文書を追加する場合は、目的、参照元、既存の正本との違いを明示する。

## 読み込みと正本

- Codexは`AGENTS.md`、Claude Codeは`CLAUDE.md`経由で共通指示を読む。
- 回答形式、シークレット管理、プロジェクト固有の禁止事項は`AGENTS.md`を正本とする。
- 開発、Git、学習、外部発信の詳細は`docs/agent-guides/`を正本とする。
- 現行の要件と設計は`docs/*-spec.md`を正本とし、詳細は[文書管理ガイド](../README.md)に従う。
- 必要時に読む手順を`CLAUDE.md`や別のルールファイルへ重複して記載しない。

## 権限と承認

- `.claude/settings.json`の共有権限は、実在するコマンドとプロジェクトの禁止事項に合わせる。
- 設定上の許可は、`AGENTS.md`や各手順の禁止事項を解除しない。
- `npm test`などを許可する場合は、`package.json`のスクリプト内容と実行先を確認する。スクリプトを変更した場合は許可範囲も確認し直す。
- 外部発信の承認条件は[外部発信手順](external-communication.md)、Git操作は[Git運用](git.md)に従う。
- エージェントによる`git push`、リポジトリや参照の削除、force pushは許可しない。

## 配置後の検証

1. JSONとシェルの構文、Markdownの相対リンクを確認する。
2. `CLAUDE.md`から`AGENTS.md`、`AGENTS.md`から必要時参照の手順へ到達できることを確認する。
3. [文書管理ガイド](../README.md)の一覧と実在する仕様書を照合する。
4. `AGENTS.md`、`CLAUDE.md`、`docs/workflow.md`、`docs/agent-guides/`のGit、外部発信、ブラウザ操作の規則に矛盾がないことを確認する。
5. 権限設定は静的に検査し、破壊的操作や外部送信を検証目的で実行しない。

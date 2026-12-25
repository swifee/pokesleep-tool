# pokesleep-tool server

pokesleep-tool のセルフホスト用ストレージサーバー。ボックス（ポケモン一覧）と
タイムライン設定などの kv を SQLite に保存し、PC / スマートフォン間で共有する。
あわせて、Muse などのエージェントがボックス登録や推奨チームの書き戻しを行うための
エージェント API を提供する。

- 依存パッケージなし（Node.js 標準ライブラリのみ: `node:http` + `node:sqlite`）
- Node.js 22.5 以上が必要（`node:sqlite` のため。24 LTS 推奨。
  22.x / 23.x では ExperimentalWarning が出ることがある）
- ユーザーは2人固定（id=1「A」、id=2「M」）。人間用 API に認証はなく、tailnet 内からの
  アクセスを前提とする。**公開インターネットに晒さないこと。**
  名前は新規 DB 作成時にシードされる（`INSERT OR IGNORE`）。既存 DB の名前は
  再起動では変わらないので、変更したい場合は DB の `users.name` を直接更新する。

## 有効化（デフォルトはオフ）

フロントエンドのサーバー同期は**デフォルトでオフ**。通常の clone / build では
従来どおり localStorage のみで動作し、同期サーバーへの通信もユーザー切り替え
UI の表示も行わない。有効化するには、ビルド時に環境変数を設定する。

```sh
VITE_SERVER_SYNC=1 npm run build
```

（`.env.local` に `VITE_SERVER_SYNC=1` と書いてもよい。`.env.local` は
git-ignored。`scripts/deploy-vps.sh` はデプロイビルド時に自動で設定する。）

あわせて、このサーバーを設置し（下記デプロイ手順）、フロントエンドと同一
オリジンの `/pokesleep-api/*` で到達できるようにする。

有効化したビルドでも、各端末ではデフォルト無効。端末ごとに UI（メニューや
ボックス画面の「サーバー同期を有効化」）でユーザー（A / M）を選んで明示的に
有効化したときだけ同期する（選択は localStorage に保存）。正本にしたい端末で
先に有効化すること。サーバーに既にデータがあるユーザーを選ぶと、ローカルを
上書きする前に確認ダイアログが出る。無効化も UI からでき、サーバー側データは
残る。

**注意**: 人間用 API には認証がない。tailnet 内など閉じた環境でのみ使うこと。
公開インターネットに晒すと、誰でもボックスや設定を読み書きできてしまう。

## 起動

```sh
cd server
# ユーザーごとに専用トークンを分ける場合（推奨）
AGENT_TOKEN_USER_1=<A用トークン> AGENT_TOKEN_USER_2=<M用トークン> npm start

# 全ユーザー共通トークンを使う場合（併用も可）
AGENT_TOKEN=<生成したトークン> npm start
```

環境変数:

| 変数 | 既定値 | 説明 |
| --- | --- | --- |
| `PORT` | `3002` | listen ポート |
| `HOST` | `127.0.0.1` | listen アドレス |
| `DB_PATH` | `server/data/pokesleep.db` | SQLite ファイルのパス（親ディレクトリは自動作成） |
| `AGENT_TOKEN` | （未設定） | 全ユーザー共通のエージェント API Bearer トークン |
| `AGENT_TOKEN_USER_<id>` | （未設定） | 指定ユーザー（例: `AGENT_TOKEN_USER_1`, `AGENT_TOKEN_USER_2`）専用の Bearer トークン。他ユーザーへの操作は 403、`/api/agent/log` は自ユーザーの履歴のみ返す |

`AGENT_TOKEN` と `AGENT_TOKEN_USER_<id>` がすべて未設定だとエージェント API は 503 を返す。
同じトークン文字列を複数の変数に重複設定した場合は起動時にエラーとなる。
トークンは十分に長いランダム文字列を生成して使う（例: `openssl rand -hex 32`）。
実値をリポジトリにコミットしないこと。

## テスト

```sh
cd server
npm test
```

`node:test` でインメモリ DB / 一時 DB のサーバーを起動して API を検証する。
テストファイルはリポジトリ直下の vitest に拾われないよう `*.test.js` という
名前を避けている（`test/api.js`）。

## API

リクエスト / レスポンスは JSON。エラーは `{ "error": "..." }` 形式で、
バリデーションエラー 400、存在しないユーザー / アイテム 404、
ボディ 1MB 超過 413。`data` / `value` は不透明な文字列として保存する
（中身の形式はフロントエンド側の責務）。

### 人間用 API（認証なし、tailnet 内前提）

| メソッド | パス | 説明 |
| --- | --- | --- |
| GET | `/api/health` | `{ ok: true }` |
| GET | `/api/users` | `{ users: [{ id, name }] }` |
| PUT | `/api/users/:id` | `{ name }` で名前変更 |
| GET | `/api/box?user=1` | `{ items: [{ id, data }], needsInit }` |
| POST | `/api/box/items` | `{ user, data: [string] }` → `{ ids: [string] }` |
| PUT | `/api/box/items` | `{ user, entries: [{ id, data }] }`。存在しない id があれば 404 で何も更新しない |
| DELETE | `/api/box/items` | `{ user, ids: [string] }` 論理削除。未知の id は無視 |
| GET | `/api/kv?user=1` | `{ entries: { key: value }, initialized }` |
| PUT | `/api/kv` | `{ user, entries: { key: value \| null } }`。`null` は削除 |

`needsInit` は「そのユーザーのボックスがまだ一度も初期化されておらず、空」のとき
`true`。初回同期でクライアントがローカルのボックスを POST すると初期化済みになる
（空配列の POST でも初期化済みになるので、ローカルが空の端末も先に同期できる）。
2台目以降は `needsInit: false` を見てサーバー側を正として取り込む想定。

kv の `initialized` は「kv が1件でもある」とき `true`。

### エージェント API（Bearer トークン必須）

`Authorization: Bearer <トークン>` が必要。トークン不一致は 401、
ユーザー限定トークン（`AGENT_TOKEN_USER_<id>`）で別ユーザーへアクセスすると 403、
トークンが1つも未設定のときは 503。

| メソッド | パス | 説明 |
| --- | --- | --- |
| GET | `/api/agent/box/items?user=1` | `{ items: [{ id, data, updatedAt }], needsInit }` |
| POST | `/api/agent/box/items` | `{ user, data: [string] }` → `{ ids }` |
| PUT | `/api/agent/box/items` | `{ user, entries: [{ id, data }] }` |
| DELETE | `/api/agent/box/items` | `{ user, ids: [string] }` 論理削除 |
| GET | `/api/agent/kv/:key?user=1` | `{ key, value \| null, version, updatedAt }`（未登録は `value: null, version: 0, updatedAt: null`） |
| PUT | `/api/agent/kv/:key` | `{ user, value: string \| null }`。`null` は削除。更新後の状態を返す |
| GET | `/api/agent/log?limit=100` | `{ log: [...] }` 新しい順。limit は 1〜1000 に丸める。ユーザー限定トークン時は自ユーザーのログのみ返す（`?user=` での絞り込みも可） |

キーに `/` を含める場合は URL エンコードする（例: `/api/agent/kv/team%2Fsettings`）。

エージェントの全書き込みと人間用 API の書き込みは `agent_log` テーブルに
記録される（`actor` は `agent` / `user`、`detail` は件数・id・キーなどの
要約 JSON で、data 全文は含めない）。

#### TeamTimeline 関連の主な KV キー（Muse 等のエージェント向け）

`GET/PUT /api/agent/kv/:key` で読み書きできる TeamTimeline の主な設定キーと
リサーチ報酬・最適化関連フィールドは以下のとおり。

- `PstTeamTimelineConfig`:
  - `simulationDays` / `startDayOfWeek` / `initialEnergy` / `seed` / `pityProc`
  - `researchRewardSettings`:
    - `isResearchRankMax` (`boolean`): リサーチランク上限（ON でリサーチEXPを 1:1 でゆめのかけらへ変換）
    - `researchDreamShardMultiplier` (`number`): 睡眠リサーチゆめのかけら追加倍率（こううんのおこう等。ホリデー系イベントの 2倍とは乗算で合算）
    - `skillDreamShardMultiplier` (`number`): メインスキル由来ゆめのかけら追加倍率（イベントの `dreamShard` 倍率とは乗算で合算）
    - `researchExpMultiplier` (`number`): 睡眠リサーチEXP倍率
    - `drowsyPowerMultiplier` (`number`): ねむけパワー倍率
- `PstTeamTimelineBonusSettings`:
  - `event`: `"holiday 2026"` などのイベント名。`holiday 2026` 指定時は睡眠リサーチのゆめのかけら ×2 およびゆめのかけらゲット系スキル ×2 が自動適用される。
- `PstTeamTimelineQuickSimOptimizerV1`:
  - `totalCount` / `maxCountByIngredient`: 初期食材最適化の上限設定
  - `objective`: `"ep" | "dreamShards" | "researchExp"`（自動シミュ最適化の目的。既定値 `"ep"`）
- `PstTeamTimelineQuickSimPatternsV1`:
  - 名前付きパターンの一覧。各パターンの `entries` に上記キー一式がスナップショット保存される。

## デプロイ手順案（VPS + Caddy + systemd）

既存の tailnet 内サイト（Caddy）に `/pokesleep-api/*` としてぶら下げる想定。

1. リポジトリを VPS に配置し、Node.js 22.5 以上を用意する。
2. トークンを生成し、`/etc/pokesleep-api.env` に
   `AGENT_TOKEN_USER_1=<A用トークン>` / `AGENT_TOKEN_USER_2=<M用トークン>`
   （または共通の `AGENT_TOKEN=<生成したトークン>`）と書いて `chmod 600` する。
3. [`deploy/pokesleep-api.service`](deploy/pokesleep-api.service) の
   パス（`WorkingDirectory`, `ExecStart` の node の場所、実行ユーザー）を
   環境に合わせて直し、`/etc/systemd/system/` に置いて
   `systemctl enable --now pokesleep-api`。
   DB は `StateDirectory` により `/var/lib/pokesleep-api/pokesleep.db` に置かれる。
4. [`deploy/Caddyfile.snippet`](deploy/Caddyfile.snippet) を既存サイトの
   ブロック内に貼り、Caddy を reload する。
   `handle_path` がプレフィックスを剥がすので、フロントエンドからは
   `/pokesleep-api/api/box?user=1` のように呼ぶ。
5. 動作確認: tailnet 内から
   `curl https://<サイト>/pokesleep-api/api/health` が `{"ok":true}` を返すこと。

バックアップは DB ファイル（WAL モードなので `-wal` / `-shm` も含めるか、
`sqlite3 <db> ".backup <file>"`）を定期的に取る。

## 設計メモ

- ボックスアイテムの id はサーバー発行の UUID。削除は論理削除
  （`deleted_at`）で、行は残る。
- `box_state.version` はボックスへの書き込みごとに増える（将来の競合検出用）。
  kv の `version` はキーごとに更新のたびに増える。
- 並び順は `sort_order`（追加順）→ `rowid`。
- CORS は同一オリジン前提だが、念のため `Access-Control-Allow-Origin: *` と
  OPTIONS に対応している。

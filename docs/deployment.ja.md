# GenzoRoom 導入ガイド

[English](deployment.md) | 日本語

このガイドでは、GitHub Container Registry(GHCR)で公開されているGenzoRoomの正式版Dockerイメージを使用した導入方法を説明します。

GenzoRoomは単一コンテナで動作し、Docker Composeを使って導入できます。

Docker版は従来のJPEG WebGPU／CPU現像経路を使用し、RAW現像には対応していません。LightCraft NativeはDockerイメージのビルド・起動に不要です。Windows Desktop版は独立したデータベースを使う開発・検証対象であり、このガイドはWindowsインストーラーの一般配布や両プラットフォーム間の編集データ共有を案内するものではありません。

## v0.5.0への更新

**更新前に：** 出力処理の終了と編集内容の保存を確認してください。コンテナを停止して永続化データをバックアップします（[更新とバックアップ](#更新とバックアップ)を参照）。Composeファイルもv0.5.0に対応するものへ更新し、`.env` またはPortainerの環境変数に `GENZOROOM_ALLOWED_CIDRS` を設定してください。v0.5.0から必須となり、未設定・空欄・不正な値ではコンテナが起動しません。

更新後のBackendがデータベースを開くと、SQLiteのスキーマがv10へ移行されます。既存の保存先とImmichのURL・ユーザーを維持することで同じプロファイルが使われます。v10に対応しない旧版へ戻す場合は更新前のバックアップを復元してください。この更新のためにImmich上の原本を変更する必要はありません。

## 必要条件

- Docker Engine / Docker Compose v2
- Linux amd64(x86-64)のDockerホスト
- GenzoRoomコンテナから接続可能なImmichサーバー
- 必要な権限を設定したImmich APIキー
- GenzoRoomにアクセスするためのWebブラウザー

現在、Arm64環境は動作確認・サポート対象外です。

## Immich APIキー

Immichにログインし、「アカウント設定」→「APIキー」からGenzoRoom専用のAPIキーを作成してください。  
作成時には、以下のアクセス権限を設定してください。

| 権限 | 用途 |
| --- | --- |
| `user.read` | 接続認証の確認 |
| `asset.read` | 写真情報の取得 |
| `asset.view` | サムネイル・プレビュー表示 |
| `asset.download` | JPEGオリジナルの取得 |
| `asset.upload` | 現像済みJPEGの登録 |
| `asset.delete` | 確認済みのゴミ箱移動 |
| `album.read` | アルバムの閲覧・出力とSTACK管理での現在の所属取得 |
| `albumAsset.create` | 現像済みJPEG、STACKのCOVER、解除した写真をアルバムへ追加 |
| `albumAsset.delete` | STACK処理成功後に通常の非COVERをアルバムから外す |
| `tag.read` | タグ情報の取得 |
| `tag.create` | GenzoRoomタグの作成 |
| `tag.asset` | 写真へのタグ設定・修復 |
| `stack.read` | STACK情報の取得 |
| `stack.create` | STACKの作成 |
| `stack.update` | STACKの更新 |
| `stack.delete` | STACKの解除・削除 |

`server.about` は任意です。許可すると、設定画面などでImmichのバージョン情報を表示できます。

アルバム所属の写真を出力すると、GenzoRoomは元写真の所属アルバムを取得し、現像済みJPEGを各アルバムへ追加してからSTACKを作成・更新します。これにより、Reload後もアルバム内に表示されるSTACKのCOVERを維持します。アルバムに所属していない写真は従来どおり出力します。アルバム追加が1件でも失敗するとSTACK化前に出力を停止します。アップロード済みJPEGや、先に追加できたアルバムへの所属は残る場合があります。保存済み編集内容が変わっていない状態で再試行すると、別の出力Assetを作らないよう同じExport時刻を再利用します。

アルバム所属の取得には `album.read`、JPEGの追加には `albumAsset.create` が必要です。`album.create` では追加操作を許可できません。また、設定したImmichユーザーが元写真の各アルバムを所有しているか、編集者権限を持っている必要があります。所属アルバムの取得に失敗した場合はUpload前に停止します。`albumAsset.create`の権限不足やアルバムへのアクセス権不足があると、追加操作が失敗しSTACK作成前に停止します。

### STACK管理のアルバム正規化

STACK管理には `album.read`、`albumAsset.create`、`albumAsset.delete` が必要です。関係する全memberの現在の所属アルバムを取得し、和集合へ最終COVERを追加してからSTACKを処理します。成功後、通常の非COVERをそのアルバム群から外します。通常離脱する写真は元STACKの所属を保持し、STACK全体の解除では全写真へ所属を展開します。ゴミ箱予約Assetは所属を保持し、既存の安全確認後に通常ゴミ箱へ送ります。アルバム所属がなければアルバムへの書き込みは行いません。

所属取得や事前追加に失敗すると対象STACKの書き込みを止めます。処理後のアルバム操作失敗はログへ記録し、STACK成功は維持します。一時的な重複表示や展開未完了が残る場合があります。次回のSTACK操作では最新の所属を再取得します。所属履歴やDBミラー、送信後Undo、再起動をまたぐ自動復旧は追加しません。同期対象は設定ユーザーから取得できるアルバムに限ります。所有者はアルバム内の写真を外せますが、編集者は共有可能な写真に限られます。`album.update` や `album.delete` の追加は不要です。

Immich v3.3.3のネイティブなアルバム画面では、所属とSTACK構造が正常でもSTACKアイコンが表示されない場合があります。これはImmich側の表示動作であり、GenzoRoomでは補正しません。

GenzoRoomが行うゴミ箱移動はImmichの通常のゴミ箱機能を使用します。STACK編集中はRAW写真も他の形式と同じ条件で明示的に予約・確認してゴミ箱へ移動できます。現在のCOVERや新たに追加する写真は予約できません。写真の完全削除は行いません。

## 環境変数

| 変数 | 内容 |
| --- | --- |
| `IMMICH_URL` | GenzoRoomコンテナからアクセスできるImmichのURL |
| `IMMICH_API_KEY` | GenzoRoom専用のImmich APIキー |
| `GENZOROOM_PERSIST_ROOT` | 編集データを保存するホスト側ディレクトリ |
| `GENZOROOM_IMAGE_TAG` | 使用するDockerイメージのタグ。通常は `latest` |
| `GENZOROOM_ALLOWED_CIDRS` | 必須。nginxで許可する接続元ネットワークをカンマ区切りで指定 |
| `GENZOROOM_PORT` | ホスト側の公開ポート。標準は `3190` |

設定例：

```env
GENZOROOM_IMAGE_TAG=latest
GENZOROOM_PORT=3190
# 説明用のアドレスです。実際の接続元に置き換えてください。
GENZOROOM_ALLOWED_CIDRS=192.0.2.0/24,2001:db8::/64
GENZOROOM_PERSIST_ROOT=/path/to/genzoroom

IMMICH_URL=http://immich-server:2283
IMMICH_API_KEY=your-immich-api-key
```

## 接続元の制限

Docker版は単一ユーザー向けで、アプリのログイン機能はありません。接続を許可した端末からは、設定したImmich APIキーの権限で写真を閲覧・操作できます。共有LANでも信頼できる端末に絞り、可能ならIPv4は `/32`、IPv6は `/128` で1台ずつ指定してください。サブネットはネットワークアドレスと10進数のプレフィックス長を指定し、`.env` では空白を入れずにカンマで区切ります。未設定・空欄では起動できません。不正な値、ホスト部がゼロでないネットワーク、IPv4射影IPv6アドレス、`0.0.0.0/0` や `::/0` など単独または合算で一方のアドレス体系全体を許可する指定も拒否します。Composeは必須値の有無を、コンテナは起動時に内容を検査します。

nginxは全経路で直接の接続元を判定し、転送ヘッダーは使いません。DockerのNATやリバースプロキシで複数の端末が同じIPに見える場合、そのIPを許可すると全端末が通ります。ゲートウェイを許可する前に上流のファイアウォールやプロキシで制限してください。外部公開時は管理者が信頼できるプロキシで認証とTLSを必須にし、公開ポートへの直接接続を遮断してください。Docker内部ネットワークへの参加も信頼できるサービスに限ります。

1. 対応するComposeとイメージを組み合わせます。旧イメージでは変数が無視される可能性があります。開発版は更新したソースで初回に `docker compose -f docker-compose.yml build frontend` を実行します。
2. `.env` 変更後は配布版ならExport完了を待って `docker compose -f compose.release.yml up -d --force-recreate genzoroom`、開発版なら `docker compose -f docker-compose.yml up -d --force-recreate frontend` で再作成します。ネットワーク用overrideを使っている場合は同じ指定を併用します。再起動だけでは環境変数は更新されません。
3. 許可端末と拒否端末から `curl -i http://<ホスト>:3190/api/health` と `/` を確認します。nginxに到達した場合は許可側が200、拒否側が403です。`docker compose -f compose.release.yml logs genzoroom`（開発版は `frontend` のログ）で実際の接続元を照合します。両者が同じIPに見える場合は上流で区別できるまで公開しないでください。

## 永続化データ

GenzoRoomは、編集レシピ、History、出力キュー、出力処理の状態をSQLiteに保存します。

データベースとサムネイルキャッシュは、正規化したImmich URLとImmichユーザーUUIDから決まるプロファイルごとに分離されます。

```text
/genzoroom/profiles/<profileId>/data/genzoroom.db
/genzoroom/profiles/<profileId>/cache/thumbnails/
```

Dockerでは `/genzoroom` をホスト側のディレクトリへbind mountしてください。

```yaml
volumes:
  - type: bind
    source: ${GENZOROOM_PERSIST_ROOT}
    target: /genzoroom
    bind:
      create_host_path: false
```

ホスト側のディレクトリは事前に作成し、コンテナ内のUID/GID `10001:10001` が書き込みできるようにしてください。

新規導入時はGenzoRoomがプロファイル用ディレクトリ、データベース、キャッシュを作成します。同じサーバー・ユーザーのAPIキーを更新しても、保存領域は維持されます。

v0.3.0以前から更新する場合も、既存の `/genzoroom` bind mountと公開ポート設定を維持してください。v0.4.0は新しいプロファイル別パスを使用します。旧Recipe、History、保存receipt、出力キュー、開発除外情報は自動移行されず、旧保存先に残ります。自動削除もされません。旧サムネイルキャッシュ形式には互換性がなく、必要に応じて再生成されます。Immich上の原本、出力済みJPEG、Stack、Albumには影響しません。Immich URLまたはユーザーを変更すると別プロファイルになり、編集データも分離されます。

同じデータベースを複数のGenzoRoomコンテナから同時に使用しないでください。

## Immichへの接続

`IMMICH_URL` には、GenzoRoomコンテナからアクセスできるImmichサーバーのURLを指定します。

LAN内のアドレス、HTTPSのURL、同じDockerネットワーク上のサービス名など、利用環境に応じて設定してください。

同じDockerネットワーク上のImmichへ接続する場合は、必要に応じてGenzoRoomをそのネットワークに参加させてください。

## Docker Composeによる導入

### 1. 設定ファイルの準備

リポジトリから以下のファイルを取得します。

- [compose.release.yml](../compose.release.yml)
- [.env.example](../.env.example)

`.env.example` を `.env` として用意し、Immichの接続情報、イメージタグ、データの保存先、必須の `GENZOROOM_ALLOWED_CIDRS` を設定してください。Portainerの環境変数欄に入力する場合はカンマ区切りの値をそのまま入力し、引用符で囲まないでください。使用するリリースに対応したComposeファイルを使います。

保存先ディレクトリの作成とアクセス権限の設定も済ませてください。

### 2. コンテナの起動

設定ファイルのあるディレクトリで実行します。

```sh
docker compose -f compose.release.yml config --quiet
docker compose -f compose.release.yml pull
docker compose -f compose.release.yml up -d
```

### 3. ブラウザーからアクセス

標準設定では、以下のアドレスにアクセスします。

```text
http://<ホストIP>:3190
```

公開ポートを変更した場合は、そのポートを指定してください。

GenzoRoomの設定画面で、BackendとImmichの接続状態を確認できます。

## 更新とバックアップ

GenzoRoomの編集レシピや出力キューなどは、永続化ディレクトリに保存されています。

更新する場合は、出力処理が終了していることと、編集中の変更が保存されていることを確認してください。

**バックアップ時はコンテナを停止し、`GENZOROOM_PERSIST_ROOT` に指定したホスト側のディレクトリ全体をコピーしてください。** または保持するすべてのプロファイルの `profiles/<profileId>/data/` ディレクトリ全体をプロファイル名を維持したまま保存します。旧版の保存先が残っている場合はそのデータも保全してください。

SQLiteはWALモードを使用するため、`genzoroom.db` 単体ではなく、存在するWAL/SHMファイルも含めて保存します。サムネイルキャッシュは再生成できます。

更新時には同じ永続化ディレクトリを使用します。コンテナを再作成しても、保存先が維持されていれば編集データを引き続き利用できます。

スキーマv10への移行後は、v10に対応しない旧版を移行済みデータベースに接続しないでください。旧版へ戻す場合はコンテナを停止し、更新前のプロファイルデータ全体を元の場所に復元してください。ダウングレード用の移行処理はありません。

## 動作確認

導入後は、以下の動作を確認してください。

1. GenzoRoomの画面が表示される。
2. BackendとImmichの接続状態が正常である。
3. ギャラリーにImmichの写真とサムネイルが表示される。
4. JPEG写真を暗室で開いて編集できる。
5. 編集内容が保存され、再度開いた際に復元される。
6. 許可端末から画面と `/api/health` に接続でき、拒否端末はnginxに到達した場合にHTTP 403が返る。[接続元の制限](#接続元の制限)を参照してください。

接続確認用のAPIも利用できます。

```text
http://<ホストIP>:3190/api/health
http://<ホストIP>:3190/api/immich/status
```

## トラブルシューティング

### GenzoRoomが起動しない、またはHTTP 403が返る

対応するCompose設定とコンテナのログで `GENZOROOM_ALLOWED_CIDRS` を確認してください。設定が正しくても接続できない場合はnginxが認識している実際の接続元IPを確認します。全アドレスを許可したり、複数端末で共有するNATやプロキシのIPを安易に許可したりしないでください。環境変数の変更後はコンテナを再作成します。

### Immichに接続できない

`IMMICH_URL` がGenzoRoomコンテナからアクセス可能か確認してください。

あわせて、`IMMICH_API_KEY` の値と必要な権限、Dockerネットワークの設定を確認してください。

### 写真が表示されない

Immichとの接続が正常でも写真が取得できない場合は、`asset.read`、`asset.view` などのAPI権限を確認してください。

STACK管理や出力機能で問題がある場合は、対応する `stack.*`、`asset.upload`、`tag.*` などの権限も確認してください。

### データベースを使用できない

`GENZOROOM_PERSIST_ROOT` の指定先、bind mount、UID/GID `10001:10001` のアクセス権限を確認してください。

既存データを使用する場合は、正しい `/genzoroom/profiles/<profileId>/data/genzoroom.db` が参照されていることも確認してください。ImmichのURLやユーザーを変更すると別のプロファイルが選択されます。

### WebGPUを利用できない

WebGPUには対応するGPU、ドライバー、ブラウザーとセキュアコンテキストが必要です。

通常はHTTPSまたはlocalhostで利用できます。LAN内のHTTP接続でも、ブラウザーの開発者向け設定で例外を登録すると利用できる場合があります。

WebGPUを利用できない場合もCPUで編集できます。

## 停止・削除

コンテナを停止・削除する場合は、以下のコマンドを使用します。

```sh
docker compose -f compose.release.yml down
```

bind mountしているホスト側のデータは残ります。

GenzoRoomの編集履歴や出力キューも削除する場合は、必要なバックアップを取得したうえで、ホスト側の保存ディレクトリを別途削除してください。

---

GenzoRoomの機能については[README](../README.ja.md)を参照してください。

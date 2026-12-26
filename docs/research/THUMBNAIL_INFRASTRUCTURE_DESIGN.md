# サムネイル基盤再設計

> **現行仕様** P1〜P6、A1〜A5、P7の確定結果は末尾の「P7完了記録」を参照する。以下の初期節には当時の計画・監査時点の記録が含まれ、後続工程で置換された案や未確定事項を現行仕様として扱わない。

2026-11-19（Asia/Tokyo）。初回監査対象コードは `bad7e48eafb356cfecf07994345765d1f5910bb1`。その後のP1実機検証でWindows版・Docker版のSTACK管理およびGalleryにおけるサムネイル欠落をImmich本体でも同一写真で再現した。Immichのサムネイル生成ジョブで「欠落」を実行し、234件のジョブ完了後に全サムネイルが表示されたことから、今回の直接原因をImmich側のサムネイル欠損と特定した。欠損が発生した理由は未調査である。以下では監査で確認した実装、合意済み表示仕様、これから選定する設計、計測で決める事項を区別する。

## 1. 目的と対象

Gallery、STACK管理、Export管理、暗室フィルムストリップ、アルバム、カレンダー、診断画面で使うサムネイルの取得、表示、再利用、無効化を一貫して扱う。通常サムネイル、保存済みRecipeに基づく補正済みサムネイル、Immersive Previewの代理画像を整理し、既存の生成スケジューラとディスクキャッシュを中心に表示整合性を改善する。

既存の補正済み画像生成、Asset単位の保存領域、原子的なファイル公開、デバウンス予約、保存と公開の順序制御を土台として使う。独自のFrontend取得キュー、仮想スクロール、新規ディスクキャッシュは前提にしない。通常／補正済み表示を共通の表示部品・URL解決・状態通知で扱う案を基本にする。

## 2. 証拠と確度

| 区分 | 内容 |
|---|---|
| 確認済み事実 | Gallery、STACK、Exportの写真カードは共通の `thumbnailUrl()` または `PhotoCard` を使う。写真一覧は対象カードをDOMに展開し、一覧の大半は `loading="lazy"` を指定する。STACK候補も全メンバーを展開し、上段・下段に独立スクロール領域がある。暗室フィルムストリップは全画像を展開し、`loading` 指定がない。 |
| 確認済み事実 | 通常サムネイルは `/assets/{id}/thumbnail` からImmichのサムネイルを取得する。補正済み表示は `/assets/{id}/rendered-thumbnail`。取得GET自身は生成を開始せず、生成依頼POSTと保存通知が既存スケジューラを動かす。 |
| 確認済み事実 | 補正済み画像は最大辺1024pxのJPEGで、Asset ID単位のファイルとして最大1 GiBのBackendディスクキャッシュに保存される。古い生成時刻から容量整理し、読取りでは時刻を延長しない。 |
| 確認済み事実 | 保存Recipeの変更は60秒デバウンスで生成予約され、暗室の写真移動・終了などは保存後に即時予約を送る。生成ワーカーは1つで、保存・Resetと公開の順序をロックで保護する。完了をFrontendに通知する仕組みはない。 |
| 確認済み事実 | 初回監査時、Windows LocalHostは画像を含む全レスポンスのCache-Controlを `no-store` に上書きしていた。P3で成功した通常画像／Previewに限りBackendの `private, no-cache` とETagを通す。Docker nginxはBackendへproxyし、画像用proxy cacheもCache-Control上書きも行わない。 |
| 実機確認 | 387枚・193件のSTACK候補を扱うケースで画像欠落がWindows版・Docker版のGalleryとSTACK管理で発生し、Immich本体でも同一写真で再現した。Immichの欠落サムネイル生成ジョブ234件の完了後に全画像が表示された。今回の直接原因はImmich側のサムネイル欠損。 |
| 未確定 | Immich側でサムネイル欠損が発生した理由。P1のFrontend／Backend診断機構は維持し、GenzoRoom側で別の欠落が発生した場合の障害境界を引き続き追跡する。 |
| 実測で判断 | DOM・画像デコードメモリ、ブラウザ同時接続・待ち時間、Backend event loop・ワーカープール・HTTP接続数、Immich応答時間、画面間キャッシュ再利用率。1,000枚以上の負荷試験で測る。 |

添付ログではBackendからImmichへの写真画像取得20件はHTTP 200で、同じAssetの詳細取得も観測された。初期ログだけでは欠落画像に対応付けられず原因は未確定だった。後続のWindows版・Docker版実機確認では、同一写真の欠落をImmich本体でも再現し、Immichの「欠落」サムネイル生成ジョブ234件の完了後に表示を確認した。**この事象の直接原因はImmich側のサムネイル欠損である。欠損理由は未調査。P1診断機構は、将来のGenzoRoom／通信／デコード障害の切り分けに備えて維持する。**

### P1完了記録

共通Frontendに画像source割当、要素解放、load失敗、natural寸法を記録する診断を追加し、通常・補正済み・PreviewのBackend画像ルートに受信、cache hit、fallback、応答／例外の診断を追加した。debugレベル時のみFrontend UUIDとBackendログを相関する。Windows版・Docker版の今回の欠落はImmich側と特定された。P1は完了。P2～P7の計画順序は維持する。

### P2実装記録

Backend lifespanが通常のImmich thumbnail／preview／asset detail GETおよびJPEG補正サムネイル生成で共有する `httpx.AsyncClient` を所有し、終了時に閉じる。Immich API keyは従来通りリクエストごとのヘッダーとして渡し、接続先のHTTPX poolはoriginごとに分かれる。原本streamingとExport書込みは既存の独立した接続・cleanup境界を維持する。Recipe資格判定と生成ワーカーから未使用のAsset detail取得を除去し、cache miss時は後続のImmich画像要求でAssetを確認する。生成予約と既存補正画像のcache hitでは、削除済みAssetの誤処理・誤配信を防ぐdetail確認を維持する。回帰テストでは呼出し側所有Clientが複数要求の間に開いたまま維持されることと、重複した詳細取得を行わないことを確認した。TCP接続再利用の実環境計測、接続待ち時間の比較、profile切替時の運用確認はP7の実機・負荷検証に残す。

### P3実装記録

| 画像種別 | 変更前 | 変更後 |
|---|---|---|
| 通常サムネイル | Backend `private, max-age=300`。Windows LocalHostは `no-store` に上書き。 | 両環境 `private, no-cache`＋強いETag。毎回Immichで現行Assetを確認し、内容一致時は304。 |
| 補正済みサムネイル | `private, no-store`。 | `private, no-store`を維持。P5公開版前に保存キャッシュを有効化しない。 |
| 補正済みサムネイルのFallback | `private, no-store`。 | `private, no-store`を維持。 |
| 通常Preview | Backend `private, max-age=300`。Windows LocalHostは `no-store` に上書き。 | 両環境 `private, no-cache`＋強いETag。 |
| Immersive Preview | `private, no-store`。 | `private, no-store`を維持。補正済み／Immich fallbackの混在URLを保存しない。 |
| 原本画像 | `private, no-store`。 | `private, no-store`を維持。streaming・Export経路も維持。 |
| 画像エラー | Windowsは `no-store`。Docker Backendでは全経路の明示保証なし。 | 両環境 `private, no-store`。 |

300秒からの変更理由は、fresh期間内に接続先・API key・ユーザーが切り替わった場合やAsset削除・権限変更後、ブラウザがBackendへアクセス確認せず古い画像を返すため。`no-cache`は画像本体をブラウザのprivate cacheに保持しながら再検証を必須にする。Backendは現在のImmich応答を先に得てからETagを比較するため、同じ内容なら304で画像本文を返さず、変化時は新本文、上流エラー時は現在のエラーとなる。ETagはmedia typeと画像内容から作り、秘密を含めない。

Windows Hostは通常サムネイル／Previewの成功200／304かつ画像Content-Type、Backendの許可済みCache-Control、ETagが揃う場合だけ両ヘッダーを通す。HTML、設定、認証、状態API、原本、補正済み、エラーは `no-store` を維持する。Dockerのfrontend／release nginx双方にproxy cacheやheader rewriteはなく、Backendヘッダーを中継する。P3ではP2のHTTPX shared clientへCookie-free transportを追加し、Cookieを送信せず、`Set-Cookie`を受け入れない。

P3の自動検証はBackendの画像Cache-Control／ETag／304／エラー応答、Windows Hostの画像ヘッダー反映・非画像およびエラーのno-store、HTTPX shared clientのCookie非保持・再送なし、Docker nginxのCache-Control中継構成を対象とする。Recipe保存・Reset後も補正画像が `no-store` のままfallback／最新cache内容を返すことを関連API回帰テストで確認する。Windows WebView2とDocker実ブラウザでの再検証・profile変更・ユーザー切替は未実施であり、P7の手動確認に残す。P4以降には着手していない。

### P3追加監査記録：F1 未捕捉例外とF2 streaming

**F1**：通常のreturned 4xx／5xxはResponseを通るためCache-Control middlewareで保護できるが、未捕捉例外はFastAPIの外側の `ServerErrorMiddleware` が500を生成するため、内側の `call_next()` middlewareではレスポンスへ到達できなかった。共通Backendに未捕捉例外handlerを追加し、asset image pathでは既定の汎用本文 `Internal Server Error` に `private, no-store` を付ける。非画像の500本文・状態・ヘッダーは従来の既定動作を維持する。handlerは例外を再throwしないが、Starletteの `ServerErrorMiddleware` が送信後に元例外を再throwするため、Uvicorn側のエラー記録と失敗伝播は維持される。例外文や認証情報は応答へ含めない。

**F2**：実行環境のStarlette 1.7.0で `BaseHTTPMiddleware.call_next()` の実装を確認した。本文を全量メモリへ読み切るのではなくmemory channel経由で順次yieldするが、task groupとdisconnect監視で全HTTP responseを包んでいた。画像エラー制御をPure ASGI middlewareへ置換し、asset image path以外は元の `receive`／`send` をそのまま下位appへ渡す。画像pathでもresponse-startだけを検査し、body chunkや送受信例外には介入しない。

原本の所有境界は変更していない。`ImmichOriginal.chunks()` のfinallyが上流ResponseとHTTPX clientをcloseし、正常完了時の `StreamingResponse` BackgroundTaskも従来どおり実行される。追加ASGI回帰テストで先頭chunkが後続chunk生成完了前に送出されること、クライアントdisconnect後にstream generatorがcloseされることを確認した。上流ReadTimeout時の例外伝播とResponse／client解放は既存の `test_midstream_timeout_releases_connections` で再確認する。開発用roundtrip streamingはasset image middleware対象外であり、既存回帰テストで本文の連結順とCache-Controlを維持することを確認する。

## 3. 現行の取得・表示経路

| 画面・機能 | 表示画像・取得先 | 現行挙動と留意点 |
|---|---|---|
| Galleryの最近・お気に入り・アルバム内・カレンダー日別 | 共通PhotoCard。既定は補正済みGET。 | 全カードDOM展開。画像はlazy。画面更新時の `view` は補正済みURL用で、生成公開版ではない。 |
| STACK管理 | 補正済みOFFはImmich thumbnail、ONは補正済みGET。 | 全候補メンバーを展開。画像はlazy。候補分類の再描画でカードの親・keyが変わればimgが差し替わる可能性がある。 |
| Export管理 | 補正済みGET。 | 全Queue行・Stackメンバーを展開しlazy。カード情報の詳細取得は画像GETとは別。 |
| 暗室フィルムストリップ | 補正済みGET。 | 全選択画像のimgが即時取得対象。アクティブ位置へスクロールするが、画像取得優先度の制御はない。Recipe変更revisionは表示画像URLへ結び付いていない。 |
| アルバム一覧・カレンダー月 | Immich thumbnail。 | 代表画像のみ。画像はlazy。カレンダーは画像が有効な日付に限定される。 |
| Immersive Preview | 補正表示ONでは補正済みキャッシュ、未生成・欠損時はImmich Preview。OFFではImmich Preview。STACKのOFFはImmich thumbnail。 | 一度に現在の1画像を表示。GETは生成予約を行わない。通常カードと画像サイズ・用途が異なるので、共通化はURL選択と更新通知までにする。 |
| 暗室Viewer・ナビゲーター・ルーペ | ライブ編集Preview、Before画像、RAW Crop/Region surface等。 | 編集中の表示画像。保存済みサムネイルとは所有・更新タイミングが異なるため、一覧サムネイルの共通部品へ統合しない。 |
| Export処理 | Immich原本をBackendが取得しLightCraft等の出力処理へ渡す。 | 一覧表示用サムネイルではない。原本保護とExportのデータフローを維持する。 |

主な実装位置は [thumbnailUrl.ts](../../frontend/src/thumbnailUrl.ts)、[PhotoCard.tsx](../../frontend/src/PhotoCard.tsx)、[StackManagementPage.tsx](../../frontend/src/StackManagementPage.tsx)、[ExportManagement.tsx](../../frontend/src/ExportManagement.tsx)、[Filmstrip.tsx](../../frontend/src/Filmstrip.tsx)、[AlbumCard.tsx](../../frontend/src/AlbumCard.tsx)、[HomeCalendar.tsx](../../frontend/src/HomeCalendar.tsx)、[ImmersivePreview.tsx](../../frontend/src/ImmersivePreview.tsx) である。

## 4. キャッシュ・接続・ライフサイクルの現状評価

### Backend生成と永続キャッシュ

JPEG生成は保存Recipeを読み、Immich Previewを取得し、縮小後にGenzoRoomのRecipeを適用する。WindowsのRAW生成は原本の一時コピーと独立LightCraftセッションからJPEGを作る。どちらも現行 `ThumbnailCache.store(asset_id, content)` の契約へ保存する。LightCraftの現像解釈やPreviewアルゴリズムはGenzoRoomで再実装しない。

`ThumbnailScheduler` はAsset単位の予約・重複抑止、単一ワーカー、生成中の無効化、キャッシュ公開、終了時の予約破棄を持つ。Recipe保存、Reset、RAWのHistory操作と生成公開は `mutation_lock` で順序づける。この生成・公開の境界は維持する。

キャッシュはプロセス毎・ストレージプロファイル毎に存在する。Dockerでは `/genzoroom/cache/thumbnails`、Windowsでは選択プロファイルのLocalAppData領域となる。TTLやFrontendへの公開通知はない。1GiBのディスク上限はブラウザのデコード済み画像メモリや転送中バッファを制限しない。

### Immich通信

P2後、通常画像・Preview・詳細取得・JPEG補正サムネイル生成はBackend lifespan所有の `httpx.AsyncClient` を共有する。P3ではそのClientのtransportでImmich Cookie送受信を止めた。原本streamingとExport書込みは引き続き独立している。Recipe資格判定と生成ワーカーから不要な詳細取得は除去済み。補正GET cache hitと生成予約ではAsset存在・権限を確認し、通常画像のETag再検証では現在のImmich画像を取得してから304可否を決める。

P2ではlifespan所有の共通接続再利用を実装し、通常画像・Preview・詳細取得の呼出しで共有する。P3でブラウザ再検証時にImmichの現行Asset応答を確認し、Asset削除・権限変更や接続切替後に旧画像を無検証で返さない条件を定義した。原本streaming、Export書込みは独立したままとし、各Immich要求の接続先とAPI keyはリクエスト単位で指定する。接続上限はHTTPX既定値を維持し、大量画像の同時要求・待ち時間をP7で実測して見直す。

### ブラウザキャッシュと認証境界

P3後の通常 `/thumbnail` と `/preview` は両環境で `private, no-cache` と強いETagを返す。ブラウザはprivate cacheに画像本体を保存できるが、次の表示時にBackendへ再検証し、Backendは現在のImmich接続先・資格情報で画像を取得して比較する。同一内容なら304で画像本文の再転送を避け、変更なら新しい本文とETagを返す。Asset削除・権限変更・接続先やユーザーの切替後にfreshなブラウザ応答だけで旧画像を返さないため、既存の300秒fresh期間は採用しない。

補正済みGET、そのfallback、Immersive Preview、原本は `private, no-store`。P5のAsset公開版管理がなく同じURLの画像内容が変わるため、補正結果をブラウザへ保存させない。Windows LocalHostは通常画像／Previewの成功200／304だけBackendの許可済み `private, no-cache` を通し、HTML、設定、認証、状態API、原本、補正済み、エラーは `no-store` を維持する。Docker nginxにproxy cacheやCache-Control上書きはなく、Backendヘッダーをそのまま通す。ETagはmedia typeと画像内容のSHA-256であり、秘密・Assetの認証情報を含まない。

共有HTTPX clientはImmichのCookieを送信せず、`Set-Cookie`も取り込まない。Immich API keyは既存通りBackendの各要求ヘッダーにのみ置かれ、URL・ETag・診断ログへ含めない。Frontendに画像バイトキャッシュや独自共有機構は追加しない。再検証のたびにImmich画像GETは発生するため、P3が削減するのはBackendからブラウザへの同一画像本文の再転送である。接続再利用と実トラフィックの影響はP7で測る。

## 5. 合意済み補正サムネイル表示仕様

表示状態はAsset単位の最新公開結果を参照する。補正済み表示OFFは従来通り通常サムネイルを使い、補正生成状態でURL・画像を置き換えない。

| 状態 | 表示画像 |
|---|---|
| 未現像 | Immichサムネイル |
| 初回生成待ち | Immichサムネイル |
| 再生成待ち | 前回の補正済みサムネイル |
| 生成完了 | 最新の補正済みサムネイル |
| Reset保存完了 | Immichサムネイル |
| 生成失敗 | 最後に正常生成された画像。存在しなければImmichサムネイル |
| キャッシュ消失 | Immichサムネイル |

生成完了はAsset単位でFrontendへ伝わり、該当Assetの表示だけを自動更新する。タブ再入場や手動更新を完了通知の代わりに要求しない。画面遷移中に通知が届いても、次の表示は最新公開版を解決する。URLの公開版keyや状態APIの形、通知にSSE・WebSocket・ポーリングのどれを使うかは未確定であり、P1計測と既存通信方式を踏まえP5で選ぶ。

生成状態と公開済み成果物は区別する。新Recipe保存が完了したことを、補正済み画像の生成完了として扱わない。生成失敗時に最後の成功画像を残す仕様とキャッシュ消失時のImmichフォールバックは合意済みだが、現在の単一ファイルキャッシュでは生成失敗前の画像を残せる一方、容量追い出し後の旧版を復元できない。Resetは保存成功後に補正画像を無効化する。非デフォルト再保存では旧版を保持して新生成を待つ。

## 6. 工程計画

工程の順序P1～P7は合意済み。P1はWindows固有経路の切り分けから始めず、Docker・Windowsに共通するFrontend img生成からBackendルートとImmich応答、ブラウザデコードまでを優先して計測する。P3ではWindows固有のHTTPキャッシュも引き続き改善する。

### P1：診断ログ追加・サムネイル欠落原因の特定

**目的**：Windows版・Docker版で再現する欠落の停止境界をAsset単位で特定する。

**実装範囲**：Frontend共通表示経路に、表示モード、安定した画面／セッション識別子、img load/error、自然寸法、Asset ID、更新世代を記録する診断を追加する。Backend共通の画像ルートで、要求到達、保存状態判定、キャッシュhit/miss、フォールバック種別、Immich結果、応答時間と結果を既存構造化ロガーで観測する。必要ならCDP Networkの要求発行・待機・完了・失敗・キャッシュ情報を採取する手順を決める。

**依存関係**：なし。現行ログのプライバシー規則とFrontend／Backendロガーを再利用する。

**維持する既存仕様**：通常・補正済みURL契約、GETは生成しない、Recipe／History本文や認証情報をログへ出さない、ログ失敗で表示動作を変えない。

**受入条件**：WindowsとDockerの双方で387枚相当を再現し、欠落AssetについてDOM可視化、ブラウザ要求、Backend到達、Immich取得、Frontend画像decodeの最終観測点を説明できる。少なくとも一つの失敗・中断ケースでも診断が相関する。1,000枚表示でログ量が有界であり、通常ログに画像本文や資格情報がない。

### P2：Backend HTTP接続再利用・不要なAPI呼び出し削減

**目的**：サムネイル表示によるImmich往復時間、接続作成、不要な詳細API呼び出しを減らす。

**実装範囲**：Backend lifespanが所有するHTTPクライアント／接続プールを導入または既存クライアント構成へ統合する。短命の画像レスポンスを確実にcloseし、接続先・認証profileの分離を維持する。補正済みGETと生成における詳細取得のうち、保存状態判定やAsset資格に必要な部分を特定し、重複問い合わせを除く。

**依存関係**：P1で通信境界・接続待ちを記録できること。

**維持する既存仕様**：Immich資格情報はBackendだけに置く。timeout、HTTP status、Content-Type検証、原本streamingのcloseとキャンセル後cleanupを保つ。補正画像生成とExportの処理責任は分離する。

**受入条件**：同一接続先の連続画像取得でHTTP接続再利用が確認できる。キャッシュヒット時の不要詳細要求が削減される。クライアントshutdown、要求失敗、キャンセル後も応答streamが残らず、接続先切替後に別プールの資格が混ざらない。実測で同時要求と待ち時間の改善を示す。

### P3：HTTPキャッシュ制御の適正化

**目的**：認証・接続先境界を守りながら、画面間で同一サムネイルをブラウザが安全に再利用できるようにする。

**実装範囲**：通常thumbnail／Previewに内容ETagとprivate revalidationを使う。補正済み／Immersive／originalはP5までno-storeを維持する。Backend画像エラーもno-storeとする。Windows LocalHostは許可済み通常画像ヘッダーだけを通し、Docker nginxはBackendのCache-Controlを変更しない。共有HTTPX clientはImmich Cookieを保存・再送しない。

**依存関係**：P1で配信経路を確認し、P2で接続・資格境界を整理する。実装完了。実機ブラウザのCache revalidationはP7で検証する。

**維持する既存仕様**：共有proxyへユーザー画像を漏らさない。通常画像はprivate cacheに保持し、Asset状態・権限は再検証する。P5の公開版管理前に補正済み画像をcacheしない。Windows認証・Origin制御を弱めない。

**受入条件**：同一画像の再検証で304となり、異なる画像は新本文となる。エラー・削除Assetにキャッシュ本文を返さない。Windowsでは通常画像の許可済みヘッダーだけが反映され、他レスポンスはno-store。Docker nginxがBackend headerを変更せず共有proxy cacheを行わない。HTTPXにCookieが保持・再送されない。補正済み画像はno-storeを維持する。実機profile変更とブラウザ再検証はP7で確認する。

### P4：Frontendサムネイル表示コンポーネント共通化

**目的**：画像URL選択、遅延読み込み、load/error、失敗表示、表示世代の採用規則を一箇所で扱う。

**実装範囲**：Gallery、STACK、Export、Filmstrip等の一覧用表示を共通部品または共通hookへ移行する。通常表示／補正済み表示の選択、アクティブ・可視画像の優先、失敗状態の回復操作、Asset単位の公開版更新を統合できる責任境界を設計する。Immersiveは同じURL解決・公開版通知を使えるが、大きい画像向けの表示コンポーネントは分離を許容する。

**依存関係**：P1で欠落境界を特定し、P3でURLとcache制御を定義する。P5の公開版通知と接続するためAPIを合意する。

**維持する既存仕様**：Alt、Format badge、選択・ドラッグ操作、各画面のアスペクト比、STACKの補正OFF、Galleryの選択とフィルタリングを保つ。ネイティブlazy loadingを基本とし、P1が必要性を示さない限り独自取得キューや仮想スクロールを導入しない。

**受入条件**：対象画面が共通表示状態機械に従い、画像成功・失敗・表示変更を診断できる。再描画・画面遷移をまたぐ同一Asset画像が安全に再利用され、画面固有の機能テストで既存操作を保つ。

### P5：補正済みサムネイルの公開版管理・自動更新

**目的**：画像の最新性を画面別revisionでなく、Asset単位の生成・公開結果で管理する。

**実装範囲**：スケジューラの生成予約・成功・失敗・Reset・キャッシュ消失をFrontendへ反映できる公開版識別子と状態を設ける。保存Recipe revisionと最後に正常生成した公開成果を区別する。生成完了時に同Assetを表示する全コンポーネントを無効化し、自動再取得させる。実行中再保存時は古い生成物を既存のpublication fenceで破棄し、古い版が最新として公開されない。

**依存関係**：P2で不要なAsset詳細問い合わせを整理し、P3で版付きURLとcache policyを定め、P4の共通表示部品へ接続する。

**維持する既存仕様**：単一ワーカー、60秒デバウンス、暗室からの即時依頼、GET非生成、原子的なファイル置換、mutation lock、Reset後の旧出力無効化、最後の正常生成画像を残す表示仕様。

**受入条件**：表「合意済み補正サムネイル表示仕様」の全状態を確認する。生成完了で同Assetだけが自動更新し、同じ画像を出す他画面も画面遷移なしで更新される。Recipe変更・Reset・生成中再保存・失敗・容量追い出し・削除後も古い成果物を最新として公開しない。

### P6：暗室フィルムストリップの動的更新

**目的**：多数の選択画像が並ぶストリップで初期取得負荷を抑え、現在編集中Assetの保存済み画像を自動反映する。

**実装範囲**：フィルムストリップ画像へ遅延読み込みを適用し、アクティブ画像の読み込みを優先する。編集中操作ごとにサムネイル生成や表示更新は行わない。写真移動時の現行保存・即時生成依頼と、P5のAsset公開版通知を使い、完了後は該当Assetだけを更新する。

**依存関係**：P4の共通表示部品とP5のAsset公開版管理。

**維持する既存仕様**：生成完了を待たずに次の写真へ移動できる。Recipe保存・写真移動時の即時生成依頼、History/Undo/Redo、Filmstripの横スクロールとアクティブ項目可視化を維持する。ストリップ専用の更新機構を設けない。

**受入条件**：初期表示でオフスクリーン画像を一斉取得しない。アクティブ写真は優先して表示される。写真移動は生成完了を待たず、生成完了後は該当Asset画像だけが自動更新する。編集中の逐次生成依頼が増えない。

### P7：大量画像での総合検証・完了監査・文書追随

**目的**：共通基盤を387枚と1,000枚以上で検証し、欠落・表示整合性・資源使用を受入基準に照らして完了判定する。

**実装範囲**：Windows版とDocker版でGallery、STACK、Export、Filmstrip、Album、Calendarを対象に低速／高速スクロール、タブ遷移、再入場、失敗からの回復、通常／補正表示を検証する。Frontend DOM数、ブラウザ画像要求とdecode、メモリ、Backend処理時間・同時数、Immich要求数、cache hit率を記録する。確定したユーザー向け仕様があればREADME両言語を同期し、技術設計は本書または既存architectureに追随する。

**依存関係**：P1～P6の実装と、それぞれの受入条件が成立していること。

**維持する既存仕様**：原本保護、Immich資格情報の秘匿、Recipe・Historyの整合性、Export queue動作、開発エンジンごとの責務境界を維持する。

**受入条件**：387枚および1,000枚以上で可視カードの画像欠落が再現せず、発生したエラーも利用者が復旧でき、ログで停止境界を説明できる。補正画像状態表を全遷移で満たす。画像取得量とメモリ・待ち時間を記録し、仮想スクロール等の追加が必要かは実測結果から判断する。Windows実機、Docker実機確認はそれぞれの担当者が行い、未実施を完了扱いしない。

## 7. 未確定事項と判断ゲート

| 項目 | 現時点の扱い | 判断する工程 |
|---|---|---|
| 欠落の正確な境界 | P1で実機確認済み。Windows・Docker双方の同一写真がImmich本体でも欠損し、「欠落」生成ジョブ234件完了後に表示。直接原因はImmich側サムネイル欠損。欠損理由は未調査。 | P1完了 |
| ブラウザlazy loadingを置き換える必要性 | 独立スクロール領域や全DOM展開は既知だが、根本原因とは未証明。 | P1の原因とP7の負荷測定後 |
| HTTP clientの所有範囲・接続上限 | P2で通常画像・Preview・詳細GET・JPEG補正サムネイル生成にlifespan共有clientを導入。P3でImmich Cookie非送信・Set-Cookie非保持を追加。原本streamingとExport書込みは分離。接続上限はHTTPX既定値で、実負荷計測後に判断する。 | P7で評価 |
| 詳細API問い合わせの省略可否 | Recipe判定／生成ワーカーとcache miss時の重複detail取得をP2で除去。生成予約とcache hitのAsset存在確認は維持。実機Immich通信量の比較は未実施。 | P2完了／P7計測 |
| ブラウザ画像キャッシュのprofile分離 | P3でfresh cacheを避け、各表示で現行Immich接続先／資格情報による再検証を行う。ETagは画像内容のみから導出する。 | P3完了／P7実機確認 |
| Asset公開版の伝達方式 | 版付きURL＋現在状態の読取りを基本にし、pushか他の既存通知方式かは未決定。 | P5 |
| 旧成功画像の保持と容量整理 | 最新成功版を失敗時まで保持する。別世代を併存する場合の容量・削除ルールは未確定。新規キャッシュ機構を先行導入しない。 | P5の必要性評価、P7実測 |
| 大量表示でDOM仮想化が必要か | 1,000枚を含む実測値が判断材料。合意として導入を前提にしない。 | P7 |

## 8. 維持・共通化・置換の方針

| 分類 | 対象 |
|---|---|
| 維持 | 既存JPEG/RAW補正生成、LightCraftへのRAW処理委譲、Asset単位ディスクキャッシュ、単一生成ワーカー、デバウンス／即時生成依頼、mutation lockによる公開順序制御、Reset無効化、原子的ファイル置換、ImmersiveのPreview fallback。 |
| 共通化 | 一覧サムネイルのURL解決、lazy/eager優先度、load/errorと回復表示、Asset公開版の購読と更新、共通ログ項目。通常画像と補正画像を同じUI状態処理で扱う。 |
| 見直し・置換 | P2で要求毎のImmich画像Clientと補正済みGET／生成の不要なAsset詳細取得を置換済み。P3でWindowsの一律no-storeを許可済み通常画像／Previewの再検証cacheへ置換済み。残る対象は画面別 `view` revision、Filmstripの全画像即時要求。 |
| 導入を保留 | 独自Frontend取得キュー、仮想スクロール、新規ディスクキャッシュ。P1の原因特定とP7の計測が必要性を示した場合だけ、別の判断根拠を記録する。 |

P1・P2・P3の実装記録と自動テスト結果を追記済み。P3のWindows LocalHostとDocker nginx構成はコード／設定テストで確認したが、Windows WebView2とDocker実ブラウザでのCache revalidation、プロファイル切替、負荷計測は未実施。これらはP7の手動検証に残す。

## 9. P4実装記録

### 確定仕様・変更内容

P4の対象画面は既にP1の`ThumbnailImage`を使っていたため、各画面に別の画像部品を増やさず、共通部品に状態管理・失敗回復・URL解決を加えた。`ThumbnailImage.tsx`が画像要素の状態・診断・再試行を所有し、`thumbnailUrl.ts`の`thumbnailSourceUrl(assetId, rendition, revision?)`がAsset IDから通常サムネイル、補正済みサムネイル、Preview、Immersive PreviewのURLを解決する。既存`thumbnailUrl()`は補正済みURL用の互換ラッパーとして同じ解決処理を使う。STACKの補正表示OFFとCalendar APIの代表URLのように既存URLをそのまま使う経路は明示的な`src`指定を保つ。

| 画面／経路 | P4の利用方法 |
|---|---|
| Gallery Recent／Albums内一覧／Calendar内一覧／Favorites | `PhotoCard`を通じて共通部品を利用。補正済み表示と既存`thumbnailRefreshKey`を`rendered-thumbnail`とrevisionとして解決し、lazyを維持。 |
| STACK管理 | 共通部品を継続利用。補正表示ONはAsset ID＋既存revisionから補正済みURLを解決、OFFはAssetのImmich URLを維持。Format badge、COVER、選択、STACKドラッグ制御を保持。 |
| Export管理 | 共通部品から補正済みURLを解決し、既存Export画面revisionとlazyを維持。表示GETは生成を起動しない。 |
| 暗室フィルムストリップ | 共通部品からAsset IDで補正済みURLを解決。現在のアクティブ画像に`fetchPriority=high`を付ける。P6前の現行読込範囲は変えず、lazy導入・可視範囲最適化は保留。 |
| アルバム代表画像 | Asset IDから通常サムネイルURLを解決し、lazyを維持。 |
| カレンダー代表画像 | Backendが返す既存URLとAsset IDを使用し、lazyを維持。URL自体を再構成せず、Backend契約を保つ。 |
| Immersive Preview | 共通部品のURL・状態・診断を使用し、`preview`／`immersive-preview`の切替をAsset IDから解決。大画像表示固有のレイアウトは`ImmersivePreview`に残し、eager/highで読み込む。 |

### 状態遷移・イベント保護

表示状態はAsset ID・解決URL・任意の公開版識別子・手動再試行番号を単位に`loading`、`loaded`、`failed`へ遷移する。`data-thumbnail-state`で画面テストと開発者診断から状態を識別できる。ソース／公開版が変わると新しい画像要素に切り替え、古い要素のload/errorイベントは現在の要求keyとの照合で捨てる。アンマウント時は未完了要求をP1の`image.elementReleased`で記録する。ブラウザの`img`要素を外した後に独自Abortやキューを追加せず、世代照合で遅延イベントの状態汚染を防ぐ。

読み込み失敗時は画像枠内に控えめな再取得アイコンを表示する。画像要素をクリック、またはフォーカスしてEnter／Spaceを押すとその要素だけを再マウントし、同じURLを再要求する。操作イベントは親へ伝播しないため、Galleryの選択、STACK構成／選択、Export操作を変えない。他Assetの要素key・URLは変わらない。自動Retryはなく、GETから補正サムネイル生成を起動しない。再試行ごとにP1診断IDが新しくなり、URLは診断ログへ記録しない。

### P5接続境界と維持仕様

`ThumbnailImageProps.publicationVersion?: string | number | null`を追加し、将来Asset単位の公開版識別子が変わった際に、対象Assetの画像要素のみを再評価できる。P4では公開版の通知・購読、状態管理、公開版をURLやHTTP cache keyへ適用する処理は実装していない。既存のGallery／STACK／Export `view` revisionは残し、置換はP5まで行わない。補正画像HTTP cache policyもP3契約のまま維持する。

補正サムネイル生成予約、Recipe保存／Reset、保存順序制御、Asset単位ディスクキャッシュ、原子的置換と無効化には変更なし。標準lazy loading、各画面レイアウト・アスペクト比・badge／overlay、選択・複数選択・ドラッグ、Stack補正OFF、Gallery filter、Filmstripアクティブ表示・scroll、Preview fallbackを維持した。

### 検証結果

- 共通表示部品・URL helper、PhotoCard、STACK、Export、Filmstrip、Gallery Albums／Calendar、Gallery Preview、暗室関連のFrontend回帰テスト11ファイル411件が成功。
- Frontend TypeScriptチェックとProduction buildが成功。既存のbundle size warningとReact Routerの`use client` directive warningは出力された。
- Frontend全テストは4329件中4188件成功、2件skip、139件失敗（4ファイル）だった。うち`ExportEngineDiagnostics.test.tsx`の2件はP1由来のThumbnailImage診断ログが従来の「ログが空」というテスト想定と競合したため、Export固有ログのみ空であることを検査するよう意図を維持して更新し、単独テストを含むP4関連11ファイル411件が成功した。残る失敗には`RawPointColorControls.test.tsx`の`raw.setPointColorRangeIndex is not a function`があり、単独実行でも再現した。ほかの失敗もP4対象外のRAW調整ファイルで発生した。RAW調整領域は本変更外であり、Frontend全体の再実行はしていない。
- P1診断ログは共通部品内で維持し、URL・認証情報を記録しない。サーバー側生成APIを追加せず、再試行もGETのみであることを既存URL／画面テストで確認した。
- WebView2／Dockerでの実画像障害時の手動回復、画面間のブラウザHTTP cache hit、1,000枚負荷、メモリ・待ち時間はP7の実機検証に残す。

P4は実装完了。P5の公開版通知・Asset単位更新、P6のFilmstrip読込範囲最適化、P7の大量画像実機検証は未着手。

### P4追加監査記録：Retry操作の独立性・アクセシビリティ・回帰比較

#### F1/F2 確定仕様と実装

失敗画像そのものを`role="button"`にする方式を廃止した。`ThumbnailImage`は失敗時に共通のRetry用`button`を生成し、各画面が用意する`data-thumbnail-retry-host`へPortalで配置する。DOM上でカード操作ボタンの兄弟となるため、Gallery／Export／STACK／Filmstrip／Immersive Preview／Album／Calendarの既存アクションボタンとインタラクティブ要素が入れ子にならない。失敗画像は操作対象でなくなり、カードのレイアウトと画像枠を維持する。

Retry操作は失敗した画像の`attempt`だけを進め、正常AssetのURL・key・選択状態は変更しない。クリックはdetailが1を超えるイベントで再取得を開始せず、click／dblclick／pointer／Enter／Spaceの伝播を共通ボタンで抑止する。再取得開始後500msは同じRetryボタンを`aria-disabled`状態で残す。この間の連続クリックやダブルクリックが、loadingへの再描画後に背後のカード操作として処理されることを防ぐ。自動Retryは行わず、画像GETから生成を開始しない。

捕捉フェーズのGallery／Export／STACK処理はRetry targetを無視する。アプリ全体のショートカット判定では共通`isNativeEditingTarget`がRetry controlをローカル操作として除外する。STACKのドラッグ・dropとImmersive Previewのクリック移動もRetry上では実行されない。正常画像に対するカードclick／dblclick、選択、COVER変更、Filmstrip移動、Preview起動、ショートカットは従来どおり。

キーボードRetryはボタンにフォーカスしてEnter／Spaceで実行できる。再取得中はフォーカスをRetry controlに保持し、成功時またはRetry controlを外すsource/publicationVersion変更時に同じhost内の`data-thumbnail-action`へ戻す。再取得が失敗した場合はRetry controlを表示し、再試行可能状態を保つ。公開版識別子のP5向けinterfaceと現行画面別revisionは維持した。

対象hostはGallery／Exportカード、StackPhoto、Filmstrip項目、Immersiveの写真領域、AlbumCard、Calendar日付セルおよびDeveloper診断候補に配置した。Album／Calendarは操作ボタンを包むhostを追加したため、該当するDOM位置を前提にした既存テストselectorも新しい構造に合わせた。

#### F3 Frontend全体テスト比較

同じWindows環境・Frontend依存関係・`npm test`を用い、実装前のclean `355b61f` worktreeと修正後ツリーを比較した。実装前のテスト定義からはRetry関連12件のテストを追加し、表示DOM変更に伴うselector／SSR属性順序の期待値を更新している。

| 状態 | Test Files | Tests |
|---|---:|---:|
| 実装前 `355b61f` | 7 failed / 168 passed (175) | 150 failed / 4174 passed / 2 skipped (4326) |
| Retry修正後 | 3 failed / 172 passed (175) | 137 failed / 4199 passed / 2 skipped (4338) |

失敗テスト名を比較した結果、修正後だけに現れた失敗は0件で、残る137件は実装前と同一のRAW関連テストだった。失敗ファイルとエラー境界は以下のとおりであり、P4外のRAW実装・テストは変更していない。

- `AnshitsuRawPreview.test.tsx`：84件。DOM lookupの`null`／`undefined`参照（例：`closest`、`click`、`dispatchEvent`、`disabled`等）。失敗テスト名とエラー内容はいずれもbaselineと一致。
- `RawPointColorControls.test.tsx`：50件。`TypeError: raw.setPointColorRangeIndex is not a function`（`RawAdjustmentControls.tsx:103`）。
- `RawVignetteControls.test.tsx`：3件。同じ`setPointColorRangeIndex`欠落エラー。失敗名は「persists independent RAW panel folds and selections across remount and asset changes without edit operations」「uses desired amount for dependents and preserves values/mode while inactive in ja」「… in en」。

baselineだけで失敗していた13件（`AnshitsuPage.test.tsx`のFilmstrip属性順序1件、`PhotoCard.test.tsx`のSSR属性順序1件、`ExportEngineDiagnostics.test.tsx`の診断ログ期待2件、`ExportManagement.test.tsx`のlogger mock由来9件）は修正後に成功した。SSR属性順序テストはDOM構造に依存しない判定へ変更し、ログテストはP1 ThumbnailImage診断記録とExport固有ログを区別した。共通診断レベル取得はlogger mockが`getLevel`を提供しない場合にも画像処理を失敗させない。

#### 検証結果・残存事項

- Retry／親操作の関連回帰テスト8ファイル335件が成功。Gallery／Homeのhost追加で更新したDOM selectorを含む2ファイル108件も成功。
- 単クリック、detail付き連続click／dblclick、capture handler、Enter／Space、フォーカス復帰、source/publicationVersion変更、アンマウントを共通コンポーネントテストで確認。Gallery選択とPreview、Export選択、STACKの遅延COVER変更、Filmstrip／Immersiveのキーボード移動に対する独立性を個別テストで確認。
- `npm run build`（`tsc --noEmit`を含む）成功。既存の大きいbundle、React Router `use client`警告あり。
- `git diff --check`はコミット前に実施する。
- DOMイベントと自動テストで確認したが、Windows WebView2／Docker実ブラウザでの実操作確認は未実施。これはユーザー側の手動検証に残す。

この追加監査記録は上記「状態遷移・イベント保護」と以前のP4全体テスト数値を補足・更新する。P5以降の作業範囲は変わらない。

## P5実装記録：補正済みサムネイルのAsset単位公開版管理

### 確認済みの既存仕様

- Recipeの保存とサムネイル生成は別の処理であり、既存の単一ワーカー、60秒デバウンス、即時生成依頼、`mutation_lock`、生成中Reset／再保存時のpublication fence、JPEGの原子的ファイル置換を維持した。
- 生成成果物は既存のAsset単位`.jpg`キャッシュへ保存する。1GiB上限と最古成果物からの容量整理は変更していない。新規の永続キャッシュ、Recipe schema変更、永続Job queueは追加していない。
- Windows Desktopは選択中の接続profileごとにDB・サムネイル保存先を分離する。Dockerはデプロイ単位の保存VolumeとImmich環境変数を使う。両環境で通知・公開版の実装は共通Backend／Frontendを使う。

### 公開状態と所有境界

保存Recipe revisionと画像公開版を区別する。公開状態の所有者はBackendであり、Recipe revisionは既存SQLite store、公開成果物は既存`ThumbnailCache`、生成中の予約／実行状態は既存`ThumbnailScheduler`が管理する。Frontendは通知・状態snapshotを保持する表示用storeで、生成状態の所有者にはならない。

| 情報 | 所有者・保存先 | 意味と更新条件 |
|---|---|---|
| `recipeRevision` | JPEG edit storeまたはLightCraft raw recipe store | Recipe保存revision。生成完了を意味しない。未保存は`null`。 |
| Scheduler state | Backend process内の既存Scheduler | `reserved`／`queued`／`running`／`failed`／`reset`等の現在状態。プロセス再起動後は成果物とRecipeから状態を再構成する。 |
| `publicationVersion` | 既存キャッシュ`.jpg`の`st_mtime_ns` | Recipe revisionとは独立した画像identity。原子的置換の直前に前版より大きい時刻値を設定し、プロセス再起動後もファイルから同じ値を得る。公開成功時だけ変化する。キャッシュなし・Reset・未現像は`null`。 |
| SSE `generationId`／`sequence` | Backend process内の通知Hub | 接続中の通知順序とプロセス再起動を識別する。永続状態ではなく、切断・順序飛びは状態snapshotで修復する。 |
| Frontend publication snapshot | 共通Frontend module store（Asset ID単位） | 表示中AssetのRecipe revision、状態、publicationVersionを保持し、同Assetの全表示を更新する。画像データやbyte cacheは保持しない。 |

ファイルmtimeを公開版として使うのは、既存ディスクキャッシュを置き換えず、追加DB／sidecarを作らず、生成物と同時に原子的に確定し、再起動後も読めるidentityを持たせるためである。Recipe保存、予約、生成開始、失敗ではmtimeを変えない。生成中は前の正常ファイルと公開版を維持する。

### 状態遷移と表示契約

- Recipe未保存は`recipe_missing`、既定値として保存済みの状態は`recipe_default`、Recipe読取不可は`recipe_unknown`。保存済みRecipeがある場合、キャッシュ版の有無とScheduler stateを別々に返す。
- 初回生成の予約／Queue／実行中は公開版なしでImmich通常サムネイルを表示する。初回成功時に`.jpg`を原子的に置換し、そのmtime identityを`published`通知する。
- 再生成の予約／実行中／失敗では以前の正常なファイルとidentityを維持する。再生成成功時のみ版が変わる。失敗状態はFrontend状態snapshotに出るが、既存表示画像のURLは変わらない。
- Resetは既存保存の確定後にキャッシュを無効化する。Reset通知は常にpublicationVersion `null`とする。ファイル削除が失敗してもReset状態を通知し、Recipeが既定値ならGETは古い補正画像を配信しない。
- 容量整理で消えたAssetには`cache_missing`を通知し、状態snapshotでは公開版なしとなる。Backend再起動後もRecipeとファイルの存在／mtimeから現在状態を復元する。キャッシュ消失はImmich通常画像へ戻る。
- GETは通常どおりキャッシュ読み出しまたはImmich fallbackだけを行い、生成を予約・開始しない。STACK補正表示OFFと通常サムネイルmodeはpublication購読・URLに影響されない。

### Backend通知・Frontend購読

新しい外部通信基盤は導入せず、同一OriginのSSEを1接続だけ共有する。Backend `ThumbnailPublicationHub`はbounded fanoutを行い、queue overflow時は個々の古いイベントを無制限保持せず`resync`イベントへ畳み込む。Docker nginxは該当SSE routeだけproxy buffering/cacheを無効にする。Windows LocalHostは認証済み同一Origin APIとして同じrouteを中継し、SSE本文をバッファリングしない。

Frontendは`ThumbnailImage`からAsset単位で購読し、表示中IDを25msでまとめて最大1,000件ずつ`POST /thumbnail-publications/status`へ問い合わせる。購読hookを安定化し、状態更新ごとの再購読を防ぐ。状態照会は同時に1 batchだけを実行し、処理中に到着した追加Assetを次のbatchへまとめる。コンポーネントごとのpollingやAssetごとのHTTP status requestはない。SSEの`generationId`／`sequence`で重複・古いeventを捨て、連番の欠落も検出する。open／再接続、Backend世代変更、sequence gap、queue overflow、protocol不一致時は表示中Assetのbatch snapshotを再取得し、切断中の変更を同期する。状態snapshotは`private, no-store`。

公開版変更は共通`ThumbnailImage.publicationVersion`へ接続し、補正済みthumbnail／Immersive PreviewのAsset URLに`publication` queryを付ける。Recipe保存／予約では旧URLを維持し、公開成功・Reset・cache eviction時のみ対象AssetのURLを更新する。同AssetのGallery／STACK／Export／Filmstrip／Immersive等の表示は同一storeを購読し、それぞれ追随する。別Assetおよび通常画像modeのimg elementは再作成しない。初期batch sync前に既存成果物を見つけたversionなしGETは、正確なURLへ307 redirectし、無版URLへ画像内容を返さない。これにより初期fallback取得を避け、ブラウザcache keyと公開版内容を一致させる。

### URL・HTTP cache契約と接続profile

| 取得状態 | URL／配信 | Cache-Control |
|---|---|---|
| 通常サムネイル／Preview | 既存URL | `private, no-cache`とETag。認可・Asset状態を毎回再検証する。 |
| Immich fallback、補正画像未生成、Reset、cacheなし | 通常URLへのfallback | `private, no-store`。エラーも非cache。 |
| 公開版あり、版なしの初期取得 | `307`で同一pathの`?publication=<version>`へredirect | redirectは`private, no-store`。画像bytesは含まない。 |
| 補正済みthumbnail／Immersive Previewの公開cache hit | `?publication=<file mtime ns>` | `private, no-cache`と内容ETag。ブラウザは画面間で保存内容を再利用できるが、Backend再検証なしのfresh応答にはしない。 |
| 古い／存在しない公開版を指定 | `409`、no-store | 旧公開内容を返さない。FrontendはSSEまたは再接続snapshotで現在版へ同期する。 |

P3のCookie非保持HTTPX client、認証profile、Asset存在／アクセス確認、304再検証条件を維持した。補正cache hitの応答前にもAsset確認を行い、削除・権限変更で古いブラウザcacheを304として再利用させない。秘密情報はURL、publication identity、状態API、診断ログに含めない。Windows LocalHostは正常なprivate/no-cache画像かつETagを持つimage responseだけBackend cache policyを通し、Fallback・error・status API・SSE・設定／HTMLはno-storeを維持する。Docker nginxはSSE以外のcache headerを上書きしない。

### 暗室および画面別revision

Recipe保存と既存の即時生成依頼の順序、写真切替・暗室終了時の依頼、生成完了を待たず次写真へ移動する動作を変更していない。Draft／slider更新から生成を起動しない。Reset完了通知で通常画像へ戻し、Filmstrip専用更新経路は追加していない。Filmstripの読込範囲・優先順位最適化はP6に残す。

Gallery／STACK／Exportで補正画像の再取得を強制していた画面別`view` revision state／props／URL queryを削除した。Galleryの手動更新はAsset一覧など現在の画面データを再取得するが、publicationVersion不変の画像URLを変更しない。画像更新はAsset単位の公開版通知に集約した。P4のRetry、自動Retryなし、選択状態／Stack構成を変えない動作は維持する。

### 実装・検証結果

主な変更はBackendの`thumbnail_publication.py`、`thumbnail_cache.py`、`thumbnail_scheduler.py`、`edit_store.py`、`raw_recipe_store.py`、`main.py`、Windows LocalHostのcache response allow rule、Docker／release nginxのSSE中継、Frontendの`thumbnailPublicationApi.ts`／`thumbnailPublication.ts`／`ThumbnailImage.tsx`とGallery／STACK／Exportのrevision除去である。P1診断、P2 client reuse、P3 error/ETag/cache boundary、原本・Export stream cleanupを保持した。

| 検証 | 結果 |
|---|---|
| Backend公開版／cache／scheduler／API／Windows LocalHost／RAW lifecycle／edit status | 147 passed、15 subtests passed。Python 3.14 repository `.venv`で実施。 |
| Frontend公開版・URL・Gallery／STACK／Export／Retry関連 | 6 files、308 tests passed。 |
| TypeScript・Frontend production build | `npm run build`成功（`tsc --noEmit`を含む）。既存の大きいbundleとReact Router `use client`警告あり。 |
| 全Frontend（P4 baseline `7886537`、同じVitest設定・Node・依存関係） | baseline: 4,199 passed／137 failed／2 skipped（4,338）。P5後: 4,199 passed／138 failed／2 skipped（4,339）。差分は`AnshitsuRawPreview.test.tsx`の1テストがP5全体実行時に5秒timeoutとなったこと。該当テストをbaseline/current双方で単独実行すると両方成功したため、全体実行時の時間揺れと判断し、再現性のあるP5回帰は確認されなかった。P4報告のbaseline 137件と同一条件のbaseline再実行は一致した。 |
| Vitest failing test files | `AnshitsuRawPreview.test.tsx`、`RawPointColorControls.test.tsx`、`RawVignetteControls.test.tsx`。Baseline/currentの両方で同じ3 files。current全体実行の1件の追加timeoutは単独再実行で再現せず、他の失敗名はbaselineと一致。 |

Windows WebView2、Docker実機、Immich実サービス、大量画像でのメモリ／通信量の実機測定は行っていない。これらとFilmstripの1,000枚規模実表示はP7およびユーザー側の実機確認に残す。`git diff --check`はcommit前に実行する。

## P5追加監査対応

| 項目 | 原因と対策 | 回帰確認 |
|---|---|---|
| F1 通知順序 | 部分取得のsequenceをSSE全体の受信位置に使うと取得対象外の通知を落とす。SSEの受信位置を欠落検出に使い、状態適用は購読中のAssetごとのsequenceで判定する。接続の再open・世代変更で実行中の照会を中断し、差し替え前の結果を破棄する。欠落・overflowは共有の一括照会へ戻す。 | 1,001 Assetの分割、別Assetの遅着通知、同一Assetの古いsnapshot、旧世代の遅着を検証。 |
| F2 照会失敗 | 失敗したbatchを放置すると再接続まで同期できない。購読中IDを共有の待機集合に戻し、500ms／1秒／2秒で最大3回再試行する。照会は常に1本。成功・購読解除で該当状態を外し、再openで再試行予算をリセットする。 | 一時失敗、連続失敗後の停止、再接続による成功を検証。 |
| F3 キャッシュ消失 | imgのerrorではHTTP statusを取得できない。版付き画像の失敗時に該当Assetだけ一括照会へ追加し、版が消えれば通常画像へ、新版があればそのURLへ切り替える。版が同一ならP4の手動Retryを使う。Immersiveの通常Previewへのfallbackを維持する。 | 外部削除、読取り失敗、他AssetのDOM維持、部分的な容量整理失敗を検証。 |
| F4 保持と解放 | 最後の購読を外したAssetのsnapshot、sequence、再試行状態を破棄し、未購読通知は保存しない。画面切替の短い空白を吸収する1秒の猶予後にSSEを閉じ、リスナーを解除する。Backendはactive／queue／deadlineを既存の構造で管理し、終端診断は直近1,024 Assetに限定する。1回の照会上限1,000件と同程度で、永続公開版の復元には使わない。 | 大量購読後の解放、未購読通知、照会の中断、共有接続の再openを検証。 |
| F5 Reset | 旧JPEGの物理削除前に既存キャッシュ内に公開無効化マーカーと旧版の時刻を永続化する。版照会と画像配信の双方がマーカーを尊重する。保存済みRecipeが既定値のまま処理が中断された場合も、再編集時は旧JPEGを先に無効化する。新規成果物の原子的置換後にマーカーを外し、置換前にファイルシステム上の時刻が旧版より進んだことを確認する。 | 削除拒否、再起動、再編集と生成失敗、旧版GETの409、通常画像へのfallback、時計値が同じ場合の新版識別を検証。 |

容量整理では削除不能なファイルを記録して残りの候補を処理し、実際に消えた全Assetを通知する。ファイルを開けない場合や空のファイルは版なしとし、直近1,024件の配信時読取り失敗は状態照会でもファイル全体を再確認する。無効化マーカーは旧JPEGの版を記録する小さなメタデータで、次の正常公開まで保持する。

実機確認にはWindows WebView2およびDockerでの再接続と開いている画面での表示復旧が残る。削除不能ファイルが多い場合は一時的に1GiBを超えることがあり、次回の容量整理で再試行する。

Backend関連は150件・15サブテスト成功。最後のRAW復旧ガード変更後は該当44件を再実行し成功。Frontend関連は6ファイル265件成功。最終Frontend全体は4,201成功、138失敗、2 skipだった。P4の137件との差分はP5時にも記録した `places all RAW optics controls after NR, uses readback History flags and preserves independent sections` の5秒タイムアウトで、今回も単独実行では成功した。他の失敗は既存のRAW 3ファイルにあり、サムネイル関連の失敗はなかった。TypeScriptチェックと本番ビルド、`git diff --check`は成功。

## P6実装記録：暗室Filmstripの読み込み優先度

Filmstripの全AssetでP4共通の`ThumbnailImage`とP5のAsset公開版購読を維持する。アクティブAssetには`loading="eager"`と`fetchPriority="high"`を指定し、その他は`loading="lazy"`と`fetchPriority="auto"`を指定する。`activeAssetId`の変更では既存img要素の属性だけを更新し、URL・Asset identity・publicationVersionを変えないため、優先順位の移行だけで取得済み画像を再取得しない。横スクロール時の取得範囲はブラウザー標準lazy loadingに任せる。

表示範囲外Assetも既存の共有SSE／状態同期に購読したままなので、公開版更新は当該AssetのURLにだけ反映される。ResetはP5の通常画像fallbackに従う。Filmstrip独自の通知、取得キュー、先読み、仮想スクロールは追加しない。Recipe保存、写真切替・暗室終了時の即時生成依頼、非ブロッキング移動、History、横スクロール、アクティブ写真の自動可視化、手動Retryを維持する。

`Filmstrip.test.tsx`はP6時に約436行の既存回帰テストを誤って置き換えていた。P6 commitのdiffは38 insertions／430 deletionsで、新規テスト追加だけを確認して既存テスト維持を見落とした。前回の全体比較報告も失敗名を中心に照合し、このテストファイルの全件数・成功テストの保持を検証できていなかったため、同一件数という誤った結論になった。今回`c04fe66`から既存ファイルを復元し、読み込み優先度移行・img要素・URL維持のテスト1件を追加した。既存テスト内容は削除・無効化していない。

復元した`Filmstrip.test.tsx`はbaseline 47件すべて成功し、復元後は48件すべて成功。`Filmstrip.test.tsx`、`AnshitsuPage.test.tsx`、`ImageViewer.test.tsx`は175件成功した。全Frontend同条件比較はbaseline 4,201 passed／138 failed／2 skipped、復元後4,204 passed／138 failed／2 skippedだった。失敗テスト名138件と正規化後のエラー本文はすべて一致し、新規失敗・解消失敗はなかった。既知のRAWテスト137件に加え、全体実行でtimeoutとなる1件もbaseline/current両方で同じ失敗だった。TypeScriptチェックと本番build、`git diff --check`が成功した。

単体テストは画像属性を検証するが、実際にブラウザーが何件の画像を取得するかは検証しない。WebView2でのlazy loading、横スクロール距離・速度と取得件数、初期取得数、アクティブ切替時の待ち時間、画像要素の再取得数、メモリ使用量はP7の大量画像実測で確認する。

## P5追加回帰対応：Windows終了時のSSE切断

Windows Desktopのclose requestでは、Frontendが保存ガードを完了して`closeResult`を返した後にTauriがBackend shutdownを開始する。P5の共有EventSourceは画面遷移用の1秒猶予で維持され、closeResult前に停止していなかった。WebView2破棄とHTTP disconnectがshutdown開始に追いつかないと、Uvicornが開いているSSE responseの終了を待ち、終了UIがBackend終了待ちのままになる経路があった。SSE購読以外のRecipe保存・Export終了待機には変更を加えていない。

保存ガード成功または明示Discard完了の後、Frontendは共有EventSource listenerを解除し、`close()`で自動再接続を止め、状態取得fetchをabortし、再同期・Retry・idle timerを解除する。終了フラグ中の再購読は無効化する。Hostからclose-cancelledが返る場合はSSEを再作成して購読中Assetの状態を再同期する。保存失敗時はEventSourceを止めず、Retry可能状態を維持する。BackendのSSE generatorはHTTP disconnect/cancellation時の既存finallyでsubscriber queueを解放する。

Frontendのclose順序、保存失敗時の維持、shutdown cancel時の再開、終了中の再購読抑止、状態要求のabortを自動テストで確認した。BackendではSSE response iterator終了時にsubscriberが解放されることを確認した。Frontend関連42件、Backend関連84件、TypeScriptチェック、本番build、`git diff --check`が成功した。Windows EXEでの終了時間実測はユーザー環境で未確認。

## 総合監査対応 A1：SSE終了ライフサイクル

F-01では、`closeResult`返信の拒否処理がrequestId所有確認前にSSEを再開していた。現在の`pending`が返信元requestIdと一致する場合だけ再開・失敗遷移を行う。古い要求の遅延拒否は新しい終了要求にも共有SSEにも作用しない。遅延拒否回帰テストで新規状態取得を含む再開が発生しないことを確認する。

F-03では、終了中の購読を捨てず、共有listener集合に追加・削除する。停止中はEventSource・状態取得を作らず、unsubscribeは通常どおりAssetの最後のlistener・snapshot・sequence・retry状態を整理する。終了キャンセル時はtransportを1本だけ作り直し、その時点で残る購読Assetだけをまとめて再同期し、購読者が0件なら再接続しない。画面遷移猶予の既存idle timerや通常の再購読契約は維持する。

F-02では、UvicornがASGI lifespan shutdownへ進む前に、既存HTTP taskの終了を待つことが停止の詰まり点だった。`ThumbnailPublicationHub.begin_shutdown()`を共通停止機構とし、登録済みsubscriber queueをwakeしてSSE generatorを終端させると同時に、新しいSSE購読を拒否する。generatorの`finally`がqueueを解除する。Docker用`run_server.py`のUvicorn ServerはHTTP drain直前に同じBackend停止関数を呼ぶ。Windows `LocalServer`もsuper shutdown前に同じ関数を呼ぶ。Frontendのclose時停止は既存どおり先行し、hostが終了を取り消した場合はF-03の状態再同期で復旧する。Recipe保存・Discard判定、Export Runtimeの待機、単一thumbnail workerの終了順・契約は変更していない。Supervisorのnginx先行停止、Backend停止、子プロセスreapと既存deadlineは維持し、timeoutを短縮していない。

実Uvicornをloopback socket上で起動し、公開SSEを保持したまま停止させるBackend統合テスト、停止中の新規購読拒否・queue解放テスト、Frontendの遅延拒否および停止中購読/解除/再開テストを追加した。限定Backend回帰は88件成功し、Export Runtimeの完了待機とThumbnailSchedulerのactive生成終了を個別に確認する2件も成功した。Frontend関連は10件成功。Frontend全体の最終再実行は4,205成功・137失敗・2 skipで、失敗は既知のRAWテスト3ファイル（AnshitsuRawPreview 84、RawPointColorControls 50、RawVignetteControls 3）に限られた。先行実行ではAnshitsuRawPreviewに追加の1件timeoutが出たが、最終再実行では再現せず、P4既知baselineの137件と一致した。新規サムネイル／終了ライフサイクル失敗はなかった。TypeScript・本番build・`git diff --check`は成功。

Windows LocalServerとUvicornの実socket停止統合は自動テスト済み。Docker daemonが利用できない環境のため、nginx経由でSSEを保持した実コンテナ停止とSupervisorからBackend lifespan到達までの結合確認は未実施であり、実機確認が必要。Container起動構成テストではrelease imageが`run_server.py`を使うこと、nginx設定とSupervisor経路が保たれていることを確認する。

## 総合監査対応 A2：公開状態取得・通知I/O・状態同期期限

### F-04：一括公開状態取得

JPEGの公開状態取得は、`asset_edit_states`からAsset ID、version、processing version、現在のRecipe、source identity、revisionだけを読む。History JSONのSELECT、デコード、snapshot全体の復元は行わない。補正有無は従来どおり現在Recipeの`has_non_default_recipe`で判定し、形式・source identity検証は維持する。Historyのみが非defaultで現在RecipeがdefaultのAssetは、従来と同じく未補正として扱う。

RAWはAssetごとのHistory復元を止めた。要求Assetの現行LightCraft engine tupleをまとめて読み、保存receiptは最大900件単位、fingerprintがない旧Recipeに必要なbaseline settingsのみをまとめて取得する。レシート・Recipe identity・schema・baselineの検証と既存のfingerprint／baseline eligibility判定契約を維持する。Export等のHistory利用経路は従来の復元を維持する。DB schema・永続状態は追加していない。

公開状態APIは最大1,000 AssetずつDB／キャッシュを読み、mutation lock外で取得する。読み取り前後のHub generation／sequenceを比較し、recipe save・Reset・公開・evictionの通知が交差したbatchは最大3回読み直す。連続更新が続く場合のみ、飢餓を避けるため短いmutation lock内で一貫した最終snapshotを取得する。単純にlockを外した混在snapshotは返さない。1,000件超のFrontend要求は既存のbatch分割で処理する。

ローカル比較（Windows、同じPython 3.14環境、1,000 JPEG Asset、各Assetに15件のHistoryをDBへ直接seed、3回実行）では、History JSON列は合計24,374,000 bytesだった。修正前の保持済みbaseline計測は中央値2,402.94ms／Python peak traced allocation 417,050 bytes、修正後は137.30ms／中央値peak 300,894 bytes（各run 295,966～309,686 bytes）。修正後SELECTで処理した対象文字列列の推定合計は926,000 bytesで、History列の復元を除いた。所要時間は約17.5倍、tracemalloc peakは約28%減った。SQLiteの実ディスクpage I/O量を計測した値ではなく、Docker／実機の待ち時間比較でもない。mutation lock外の時間はDB取得時間全体に相当し、同時保存の待ちを同期的に発生させない。競合中は再試行・最終fallbackの時間が加わる。

### F-05：通知経路からの同期ディスクI/O除去

生成bytesの一時ファイル作成・書込・flush・fsyncはthreadpoolで行い、cache RLockをpayload書込中に保持しない。mutation lock内ではReset fence確認後にthreadpool上のcache RLockで原子的置換し、置換したtempのmtimeから公開版をその場で確定する。確定版をschedulerから公開イベントへ直接渡し、通知のための`cache.version()`再読込をしない。生成予約・開始・失敗など公開版を変更しない通知は版フィールドを省略し、Reset／evictionは明示的nullを通知する。容量整理はmutation lock外のthreadpoolで実行し、eviction通知時に現行stateを短いlock内で再確認する。Reset済みAssetは無効状態を維持し、生成・予約・実行中の状態は公開成果物のevictionで誤って置き換えない。

これにより、画像生成payload書込・fsync・容量走査・削除をmutation lock内で待つ時間を除いた。公開置換と公開イベントの順序、およびcache RLock／mutation lock／publication fenceの役割は維持した。意図的に遅らせたtemp書込の間にHealth応答とRecipe保存が進み、古い生成結果が保存後に公開されないテストを追加した。成功通知のversionが置換成果物と一致し、schedulerの状態通知からversion用ディスク照会が呼ばれないことも検証する。容量整理で旧公開ファイルが消えた場合、以前のgeneration stateが`failed`であっても実際の配信可否を優先し`cache_missing`を通知する。

### F-09：状態同期batchの処理期限

Frontendの共有状態照会1 batchに15秒のdeadlineを設定した。HTTP fetchとdeadline／購読解除・Backend世代変更AbortをPromise競争させるため、AbortSignalに応答しないfetch wrapperでも後続batchと他Assetの同期が永久に止まらない。timeoutは従来の500ms／1秒／2秒、最大3回の共有Retryへ接続する。意図的AbortはRetryに数えず、timeout時に遅れて届く旧応答はstream generation／Asset sequence確認で適用しない。deadline timerとAbort listenerは全終了経路で解除する。

15秒はWindows LocalHostとDocker内nginx／Uvicornのlocalhost経路で、最大1,000 AssetのDB・cache状態取得にcold start余裕を持たせつつ、無応答を長時間保持しないための初期上限である。両環境のcold cache・負荷時p95/p99処理時間はまだ実測していないため、製品上の閾値としては保守的な設計値であり、P7の負荷計測後に必要なら見直す。Retry間隔・回数、同時batch数1、コンポーネント単位pollingなしは変更しない。

### A2検証結果・残存事項

Backendの公開状態API／scheduler／cache／RAW lifecycle／Recipe store関連は206 tests passed。新規ケースはHistory列非取得、RAW History復元回避と従来eligibility同値、1,000件一括状態取得、状態照会とRecipe保存のsequence競合、slow cache prepare中のHealth／保存受付、版再照会なしの通知、およびeviction状態である。Windowsのasyncio socketpair初期化が通常sandbox内で停止したため、AGENTS指定のPython 3.14 `.venv`で同じBackend回帰コマンドを許可されたprivileged実行で完了した。

Frontend公開版同期のfocused testsは5 passed。全体テストは4,207 passed／137 failed／2 skipped（4,346 tests）で、A1 baselineの4,205 passed／137 failed／2 skipped（4,344 tests）から、新規2テストは成功し、失敗件数・既知失敗名は不変だった。失敗は`AnshitsuRawPreview.test.tsx` 84件、`RawPointColorControls.test.tsx` 50件、`RawVignetteControls.test.tsx` 3件の既知RAW群で、エラーはRAW UI mockに`setPointColorRangeIndex`がないことによるもの。A2のサムネイル関連新規失敗はない。TypeScriptとFrontend production buildは成功。buildには既存の大きいbundle／React Router `use client`警告がある。

実機のWebView2・Dockerにおける最大batch応答時間、Backend event loop latency、subscriber/SSE応答の負荷下計測は未実施。Windows/Docker間の実動作、Immich実サービスを含めた負荷時性能と15秒deadlineの妥当性をP7で計測する。今回はA2に限定し、A3およびP7の実装・負荷検証には着手していない。

## 総合監査対応 A2追加：公開状態取得のrevision整合性

### F-04a：公開通知sequenceとDB mutation sequence

公開状態取得はRecipe revisionも返すため、SSEに現れないHistory-only保存も読取り競合として検出する必要がある。公開通知の`sequence`は画像状態変更専用として維持し、`ThumbnailPublicationHub`にプロセス内の内部mutation sequenceを分離して追加した。状態APIはgeneration ID・公開sequence・mutation sequenceを読取り前後で比較する。mutation sequenceはFrontendへ送らず、SSEイベントも発行しない。

JPEGの保存関数はRecipe変更有無と永続状態revision変更有無を別々に返す。新しいsaveIdによるRecipe／History保存ではmutation sequenceだけを進め、Recipe変更時だけ既存schedule／Reset処理で公開sequenceを進める。同一saveIdの再送はDB revisionを変えず、どちらのsequenceも進めない。A2のmutation lock縮小は維持し、DB／cache読取りはlock外、保存commitと内部sequence更新は既存mutation lock内とする。

RAWは既存`mutate_raw_edits`のmutation lock内で、操作前後の保存Recipe revisionを比べる。Recipe保存とHistory commit／cursor移動による新規revisionは内部sequenceを進める。現在Recipeが変わった場合だけ従来の生成scheduleを行い、History-only変更は公開sequence、公開版、生成予約、画像URLを変更しない。同一saveId replayはrevision不変のため内部sequenceも進めない。操作前の任意状態読取りに失敗した場合は、確定済み操作後の再同期を失わないよう内部sequenceを保守的に進めることがあるが、Frontend向け通知や画像再取得は発生しない。

競合テストは状態取得中のJPEG History-only保存とRecipe変更、同一saveId再送を分けて検証する。RAWでもRecipe変更、History-only commit、同一saveId replayを比較し、revision・内部mutation sequence・公開sequence・deadline・公開版がそれぞれの契約どおりであることを確認する。History-only保存による生成呼出しとImmich画像取得がないことも確認する。

### F-04b：RAW recipeRevision契約

公開状態APIの`recipeRevision`契約を次のように固定した。

| 値 | 意味 | 状態／公開版 |
|---|---|---|
| `null` | 保存Recipeなし（現行状態を判定できる保存行なし） | `recipe_missing`、公開版なし |
| `0` | 保存Recipe行はあるが、現行LightCraft engine tupleに一致するRecipeなし | `recipe_default`、公開版なし |
| 1以上の安全な整数 | 現行engine tupleのRecipe revision | Recipe／cache状態に応じた通常状態 |

Frontendはnullまたは0以上のsafe integerのみを受理する。0は`recipe_default`かつ公開版nullの場合に限定し、負数、小数、文字列、safe integer上限超過、0と矛盾する状態／公開版は引き続き拒否する。旧engine Recipeを現行Recipeとして編集済み扱いせず、既存のRAW export eligibilityと互換性判定は維持する。これにより旧engine Assetを含む正常なbatch全体の拒否と不要Retryを防ぐ。

Backendでは未保存、旧engineのみ、現行engine未補正、現行engine補正済みを含む1,000 Asset batchを検証する。Frontend API parserは同じ4状態を1,000件batchで受理し、invalid revisionと不整合な`0`の組合せを拒否する。publication同期storeの回帰テストでは旧engine sentinelを取り込んでもRetryを発生させない。

### 追加監査対応の検証結果

Backend関連回帰は190 passed（thumbnail API／publication／RAW thumbnail lifecycle／RAW Recipe store）。Frontend公開状態API／同期テストは13 passed。TypeScriptチェックとproduction buildは成功し、`git diff --check`も確認する。Frontend全体は4,214 passed／138 failed／2 skipped（4,354 tests）。A2 baselineの4,207 passed／137 failed／2 skipped（4,346 tests）に対し、新規8テストのうち7件が成功した。既知RAW失敗群は継続しており、`RawPointColorControls.test.tsx` 50件、`RawVignetteControls.test.tsx` 3件に変化はない。

全体実行では`AnshitsuRawPreview.test.tsx`の既知失敗84件に加え、「places all RAW optics controls after NR, uses readback History flags and preserves independent sections」が5.264秒でtimeoutし同ファイルは85 failedとなった。このテストを単独再実行すると成功した。変更対象外のRAW UIテストにおける全体実行時の時間揺れとして切り分け、RAWテスト基盤は変更していない。公開状態API、revision契約、追加8テストの失敗はない。既知RAW UI mockの代表的エラーは`raw.setPointColorRangeIndex is not a function`。buildには既存の大きなbundleとReact Router `use client`警告がある。

## 総合監査対応 A2追加修正：RAW保存連携の整合性

### F-04a-1：保存commitと内部mutation sequence

RAW Recipe保存は内部専用の`_return_state_changed`結果を返せるようにした。通常の保存API応答は従来どおりで、同一save IDの再送は`False`、新規commitは`True`としてmutation sequence更新の判定に使う。History保存は既存の`replayed`、削除は実削除件数を利用する。DB操作が例外終了した場合は内部sequenceを更新しない。

確定した状態変更は、保存後状態の再読取りやキャッシュ保守より先に、既存mutation lock内で内部sequenceへ一度だけ記録する。保存後の状態読取りが失敗しても保存応答を失敗扱いにせず、Frontend向け公開sequence／SSEは別の表示変更が確定した場合にのみ更新する。結果から変更有無を判定できない将来の操作については、読取り成功時のrevision差分を使い、読取りにも失敗した場合のみ保守的に一度記録する。

回帰テストは状態取得APIのDB読取りを止めた間にRAW保存を完了させ、内部sequenceの変化を検知して再読取りすることを確認する。保存後状態読取り失敗ではDB保存成功・内部sequence更新・公開sequence不変・同一Receipt再送での二重計上なしを検証する。

### F-04a-2：Recipe遷移とReset通知

RAW後状態が既知の未補正（`exportEligible=False`）の場合、Resetは永続状態変更に加えてRecipe内容またはeligibilityの遷移があるときだけ行う。未補正のままのHistory-only commitは内部mutation sequenceのみ更新し、Reset／公開sequence／画像版／生成予約を変えない。同一save ID replayは永続revisionを変更しないため、内部sequence・Reset・予約・公開通知を変えない。

補正済みから未補正へのHistory cursor移動では既存Resetを行い、未補正から補正済みへの移動では既存生成予約を行う。eligibilityが不明な変更は通常画像fallbackを維持し、 stale cacheを表示しないよう安全側のResetを行う。Reset失敗時にも`scheduler.reset`のterminal通知と`*.reset` publication fenceを保持し、確定済み保存を失敗させない。History-only変更で不要なReset通知を抑止することは必要な物理／論理キャッシュ無効化を省略する理由にしない。

検証では初回default／edited Recipe、補正済み・未補正History-only、同一save ID再送、補正状態間のUndo／Redo遷移、eligibility不明、保存前／保存後読取り失敗、DB失敗、Reset時の物理削除失敗、公開状態取得との並行を個別に確認する。

追加監査対応のBackend回帰は275 passed（RAW thumbnail lifecycle／RAW Recipe store／thumbnail API／RAW History API／Windows RAW API）。Frontend全体テストは4,214 passed／138 failed／2 skipped（4,354 tests）。A2追加時baselineの4,214 passed／138 failed／2 skippedと同じ件数で、既知RAW UI失敗が継続した。全体実行時に`AnshitsuRawPreview.test.tsx`の既知RAW UIテストが5.05秒でtimeoutしたが、同テスト単独では1 passed／140 skipped。`RawPointColorControls.test.tsx` 50件と`RawVignetteControls.test.tsx` 3件の既知失敗も継続し、代表原因はmockに`raw.setPointColorRangeIndex`がないこと。今回Frontendコードは変更しておらず、公開状態API／F-04bにも変更はない。TypeScriptチェックとFrontend本番buildは成功。buildには既存の1MB超bundle警告とReact Router `use client` module directive警告がある。`git diff --check`は成功。

## A3-P2：Windows／Docker共通ストレージ分離

永続ストレージを接続先プロファイル単位に統一する。Profile IDはImmich URLを共通の正規化規則（scheme／hostの正規化、末尾path separator除去）で処理し、Immichが返すユーザーUUIDと組み合わせたバージョン付き入力のSHA-256で決定する。API Keyは識別入力に含めないため、同一URL・同一ユーザーでのキー再発行後も保存領域を維持する。URLまたはユーザーUUIDが異なると別Profile IDになる。URL変更は別プロファイルである。同一URL・同一UUIDのままImmichサーバーDBを交換するケースは識別できず、推定しない。

Windows／Dockerとも、配置先ルートの下を次の形で使用する。

```text
<deployment-root>/profiles/<profileId>/data/genzoroom.db
<deployment-root>/profiles/<profileId>/cache/thumbnails/
```

Recipe、History、保存receipt、Export Queue、開発除外情報はDBに、補正済みサムネイルとReset fence markerは同一Profile IDのthumbnail cacheに所属する。Export Runtimeは同じProfile IDのDBを使うBackend lifespanが所有し、別プロファイルのDB／Cacheを同時に開かない。プロファイル切替はRuntime起動前に行う。storageモジュール読込後の選択にも対応するため、永続化モジュールのDB pathを共通切替関数で更新する。

Docker entrypointは環境変数で接続先とAPI Keyが両方与えられた場合、永続Runtime import／初期化の前にImmich `/api/users/me` からユーザーUUIDを確定し、Profile IDを設定する。未設定なら永続データなしで接続設定可能なBackendを起動し、片方のみの設定や接続／識別失敗では永続ストレージを初期化しない。WindowsはCredential Managerの保存情報または既存の診断接続経路から同じ識別を行う。接続未設定・確認失敗時はProfile IDを解除してDB／Cache／Export Runtimeを初期化せず、LocalHostとセッション認証を維持して接続設定画面を利用可能にする。Windowsのランダムprofile生成とDockerの共通ルート直下DB／cache運用は廃止した。

この切替は破壊的変更であり、既存のルート直下DB、Windowsの旧ランダムprofile領域、旧Docker共有cacheは探索・fallback・自動移行しない。旧データは残置され、新しいprofile領域からは見えない。必要な既存データの保全は利用者が別途行う。接続先またはユーザー変更時には新しいprofileを使うため、以前のprofileのRecipe／History／Queue／cacheは混入しない。同一Asset UUIDでもProfile IDが違えばDB／cache pathが分離される。

関連検証はBackend Python 3.14 `.venv`で82 passed（profile決定性、API Key非依存、URL／ユーザー分離、同一Asset IDのprofile間分離、DB／cache／Export Queue、未設定時のRuntime抑止、Docker起動選択、Windows接続選択／import後path切替）。Windows LocalHostの`--no-browser`起動・graceful shutdownは1 passed。`--desktop`の統合起動テストはready待ちで失敗したため未解決として扱い、Desktop handoffを含む実機確認は未実施である。release Smoke Testは起動時のsynthetic profileを用いた新しいDB／cache path assertionへ追随したが、Docker release Smoke Test全体は実行していない。Frontendは未変更のためFrontend test・型チェック・buildは実行していない。

## A3-P3：画像配信のAsset認可境界

公開版なしURLに対する307 redirectの前に、既存の`require_immich_asset()`を呼び、Immich `GET /api/assets/{assetId}`で現在のAssetアクセスを確認する。公開版付きURLのcache hitでも、画像本文やETag／304応答を作る前に同じ確認を維持する。Immersive Previewは通常の補正済み画像と共通の公開cache helperを使うため、redirect・cache hitの認可順序も共通で保護される。Fallback時はImmich thumbnail／preview endpoint自身がアクセスを検証するため、追加のAsset detail要求は発生しない。認可エラーは既存の上流エラー契約で返し、画像経路middlewareが`Cache-Control: private, no-store`を付ける。認可失敗時に画像bytes、publication URL／redirect、ETag／304は返さない。

キャッシュされる画像を返す個々の要求についてAsset認可を再確認する。版なしURLの307と、その後の版付き画像要求は別HTTP要求であり、アクセス権は要求間に失効し得るため、それぞれで確認が必要となる。確認は既存の共有Immich read clientとAsset detail APIを再利用する。画像キャッシュHIT・条件付き要求以外にImmich API呼出しを追加せず、公開状態一括取得・SSEにAsset単位のdetail照会は追加しない。したがって1,000 Assetの状態取得やSSE fanoutのAPI要求数は増えない。版なしredirectに限り、従来なかった1 detail要求を追加する。

認可上の製品境界は画像本文の配信時点である。GenzoRoomは単一利用者連携を前提とし、公開状態一括APIは現在のbatch方式、SSEは共有接続とFrontend側Asset filteringを維持する。Recipe revision、publication version、生成状態などのメタデータについてAsset単位のImmich認可は行わず、SSE購読者ごとの認可も行わない。Windowsでは既存のLocalHost session認証を維持する。Dockerは利用者が管理するネットワーク公開範囲を境界とし、Docker独自認証、RBAC、multi-user／Asset別SSE購読、認可cacheは導入しない。Asset UUIDと状態metadataはこの単一利用者境界内で露出し得る情報として扱い、権限の失効後も画像経路でImmichが拒否することを保証する。接続profile変更時のDB／cache分離はA3-P2のProfile IDが担う。

Backendの`tests/test_thumbnail_api.py`を対象に、認可成功時redirectと版付きHIT、版付きETag再検証の304、rendered thumbnail／Immersive Preview双方の認可失敗、失効時にredirect・本文・304を返さないこと、error no-store、通常画像fallbackを確認する。Frontend契約は変更せず、Frontend検証は行わない。

## 総合監査対応 A4：Cache永続化と公開版識別

現行仕様（総合監査C-4）ではV2ヘッダーに確定Recipeの指紋も含める。Nativeは原本・engine識別情報と設定、JPEGはcurrentRecipeを対象とし、Historyとrevisionは除外する。再起動後の公開状態照会時に、照会対象の編集済み・公開画像あり・生成状態なしのAssetだけを比較する。指紋不一致またはV1で不明なら最終成功画像を保ったまま60秒予約する。画像GETや起動時の全件生成は行わない。以下はV1導入時の記録。

補正済みthumbnail cacheを、JPEG本文の前にmagic/versionと小文字hex 32桁のUUIDv4 publication IDを格納する単一ファイル形式へ変更した。公開版IDは生成準備時に新規発行され、JPEG本文と同じ一時ファイルのfsync・原子的置換で永続化される。Backend再起動後も現在のIDはファイルから復元できる。再生成、eviction後の再生成、Reset後の再生成は新しい128-bit UUID値となるため、壁時計やmtime精度に公開版の同一性を依存させない。mtimeは容量整理の古い順判定にのみ残す。header bytesも従来どおり1GiB cache上限に算入し、公開中の画像bytesは配信時にheaderを除去する。

旧mtime由来の公開版と旧raw-JPEG cache形式には互換性を持たせない。Cache initialize時に旧形式／不正形式のAsset JPEGを派生データとして削除し、Immich通常thumbnailからのfallbackと既存生成要求で再作成する。公開版APIとSSEの`publicationVersion`は32桁の小文字hex文字列となり、Backend URL検証およびFrontend snapshot／SSE検証も同形式に限定する。古い形式のURLは無効なpublicationとして拒否される。DB schemaと保存Recipeは変更しない。Reset markerはAssetごとの同じpathを維持するが、mtime値は不要となり空sentinelに変えた。

Reset markerは物理削除失敗時だけ必要となる。Reset処理はまずmarkerをfsyncし、その後JPEGを削除し、JPEG削除成功後にmarkerを削除する。JPEG削除失敗時はmarkerを残し、再起動後も旧成果物を読まない。容量整理でfenced JPEG自体が削除された場合も同markerを削除する。成功済み削除後にプロセス停止してmarkerだけ残った場合は、初期化時に対応JPEGがないことを確認してmarkerを整理する。失敗後に新生成が成功した場合は、新JPEGを原子的に置換した後でmarkerを削除するため、旧成果物は再公開されない。

正常生成の原子的置換、再生成中の旧成果物保持、単一worker、Asset単位SSE、Recipe revisionとの分離、Cache hit／ETag／認可順序は維持した。破壊的影響は旧派生JPEGと旧mtime URLが再利用されず、旧形式cacheは初期化時に削除されること。永続編集データは触らず、通常画像fallbackと既存スケジューラが必要な画像を再生成する。

Backendのcache／scheduler／SSE／thumbnail API／RAW thumbnail lifecycle関連テストは127 passed。正常生成と再生成、再起動後ID維持、Reset成功後のmarker除去、削除失敗後のmarker維持と再起動、eviction後の同Asset再生成、mtime巻き戻し、生成中競合、版付き画像取得を確認した。Frontendのthumbnail URL／共通画像／公開状態API・SSE関連テストは32 passed。TypeScriptとFrontend production buildも成功。buildには既存の大きなbundleとReact Router `use client` directive警告がある。`git diff --check`は成功。全体テスト、Docker Smoke Test、実機確認は未実施。

## P7完了記録：総合監査・限定修正

### P7-1 最終総合監査

基準Commit `85cf78258cd27d03fdd153b9cfc9fe81e10493aa` の静的監査で、修正対象Findingを2件確認した。P7-01はRAW Recipe保存後の補助読取り失敗で生成予約・Reset連携が失われ、実行中の旧Recipe結果が公開され得る経路。P7-02は公開イベント後、容量整理や一時ファイル後処理中の状態取得が同じAssetを`running`として返し、Frontend状態が`published`から戻り得る経路だった。どちらも個別の過去工程を再掲する監査ではなく、相互作用から特定した具体的な状態不整合である。

### P7-2 修正結果

`put_raw_recipe()`はDBトランザクションで確定した現行Recipe、revision、eligibilityをライフサイクル内部結果として返す。History初期化・追加・Undo／Redoも同様にトランザクション内の状態を返し、RAW編集データ削除は削除行数と空の現行状態を返す。共通`mutate_raw_edits()`はこれらを利用して内部mutation sequence、予約、生成無効化、Resetを行うため、Recipe／History変更後の補助DB再読取りに依存しない。保存APIの外部応答とHistory receiptは従来の形式を保ち、同一save ID再送やHistoryのみの変更から不要な生成・公開通知を行わない。

P7-02では、生成成果物の原子的公開が確定すると、容量整理・一時ファイル後処理中にworkerが後処理所有を続けても、一括状態APIは完了状態を返す。次の生成が予約されたAssetは`queued`または`reserved`を優先する。単一worker、job所有、終了待機、Frontend sequence比較は維持した。

### P7-2追加監査修正

初回の昇格Backendテストで`put_raw_recipe()`の保存応答に内部eligibilityを含めてしまう契約回帰を発見した。内部ライフサイクル状態を保存応答と分離し、通常応答形式を維持した。History系の保存操作も同じ内部契約を利用する。P7-02の後処理中および後続予約中の状態遷移テストを追加した。

### 検証記録

- P7-2基礎修正：BackendのRAW thumbnail lifecycle、scheduler、thumbnail API関連63 passed。Python 3.14 `.venv`を指定Backend作業ディレクトリから昇格実行した。
- P7-2 RAW History追加修正：RAW History lifecycle、scheduler、History API関連118 passed。Python 3.14 `.venv`で昇格実行した。
- P7-2未使用Frontend関数削除時：関連Frontendテスト7 passed、TypeScriptを含むFrontend production build成功。再利用対象の成功結果であり、P7-2追加修正ではFrontendを変更していないため再実行していない。
- 各完了時の`git diff --check`は成功。全体テスト、厳密な性能測定、Docker release Smoke Testはこの文書追随作業では実施していない。

### 実機確認・残存観察

Windows版・Docker版はユーザーが実使用した範囲で動作確認済みであり、サムネイル取得速度の体感改善、暗室の写真切替後の補正済みサムネイル自動更新、Windows EXEの正常終了が確認された。A5はコード上の要求経路を調査し、初期表示を待たせず現状維持とした。HTTP要求数・転送量・表示遅延を揃えた厳密な性能測定は未実施。仮想スクロールは導入していない。

実機確認中、暗室でRecipe変更後に別写真へ移動した際、画像読込み失敗が一度発生した。再現せず、対応ログも取得されていないため、原因および今回の改修との関連は不明である。経過観察とし、本工程の修正対象には含めない。

### 廃止・置換した実装

旧WindowsランダムProfile ID、Docker共通DB／cache配置、mtime由来のpublication ID、旧raw-JPEG cache形式、画面別thumbnail revisionによる更新、画面ごとの重複画像表示状態管理は廃止または置換した。Windows／Docker共通の接続profileストレージ、UUIDv4 publication、共通`ThumbnailImage`、共有HTTPX read client、共有SSEと状態一括取得に統合した。仮想スクロール、独自画像取得キュー、Frontend画像バイトcache、新規ディスクcacheは導入していない。


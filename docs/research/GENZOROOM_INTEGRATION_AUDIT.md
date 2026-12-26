# GenzoRoom 総合統合監査 ｜ LightCraft v0.24.0 追随後

**総合判定　FAIL**　Critical 0 件、High 6 件、Medium 3 件、Low 0 件。

最優先は RAW 原本のゴミ箱保護と、競合時の意図しない Immich 書込みの防止である。移植時に確認された通常の Native 接続は今回の監査でも有効な証拠だが、再起動・競合・部分成功をまたぐ下表の条件は別に評価した。9 件すべてが v0.24.0 で発生したという意味ではない。

| 領域 | High | Medium | 今回の証拠 |
|---|---|---|---|
| A　Native | A-1 旧 engine の凍結ジョブ再開 | なし | ファイルハッシュ、実装、移植記録、模擬 worker 境界 |
| B　Immich | B-1 RAW 判定漏れ、B-2 重複先への先行書込み、B-3 成立しない Stack の Album 追加 | B-4 Native Retry の重複（既知） | 上流固定版、実装、模擬通信での要求と所属 |
| C　共通・配布 | C-1 診断と通常の保存先共有、C-2 Docker 公開範囲 | C-3 旧タブからの保存、C-4 更新予約消失 | 接続の代役での ID 照合、実装・配布定義 |
| D　統合 | A〜C と同一事象を再計上しない | 同左 | 3 経路を時系列に追跡。実機での通し検証は未実施 |

処理効率は各領域の末尾に根拠を、D に計測の優先順位を示す。

## 判定の前提

- 対象は main の **`6c04cff149dba1cc9b274e34865fe01f4013a79b`**。開始時はクリーンな main、移植実装 `24cf30835f97ac35b84f37e8c73fc3c62063446a`。実リモート HEAD・refs/heads/main はともに前者。GitHub 比較の共通祖先は後者で、進み 2・遅れ 0。指示どおり `git pull --ff-only origin main` で同期した。差分は CHANGELOG と開発ノートだけ。行番号は同期後のソースを指す。
- **静的確認**は制御・データの流れと既存テストの照合。**今回の検証**は別記した読取・隔離実行のみ。**移植記録**は当時の実行結果。**未確認**を合格数に含めない。Critical は広範・不可逆の重大な損害、High は意図しない外部書込みやデータ整合性の破綻、Medium は条件付きの機能障害や回復コスト、Low は限定的な不整合とした。効率の優先度は障害の重要度と分けた。
- 正本は [AGENTS](../../AGENTS.md)、[architecture](../architecture.md) の現行節（特に 7–72、127 以降、907 以降、2177–末尾）、[manifest](../../native/lightcraft/manifest.json)、[統合契約](lightcraft/LIGHTCRAFT_INTEGRATION_CONTRACT.md)、[更新ガイド](lightcraft/UPDATE_GUIDE.md) と実装。[事前調査](lightcraft/LIGHTCRAFT_V024_INTEGRATION_RESEARCH.md) は更新前の仮説、[移植記録](lightcraft/LIGHTCRAFT_V024_PORT_RESULT.md) と [開発ノート](../development-notes.ja.md) 冒頭は実績。旧 Phase の Recipe 単独保存、RAW 専用経路、旧スコープ形式を現行要件には使わない。
- [README](../../README.md)・[日本語版](../../README.ja.md)、[CHANGELOG](../../CHANGELOG.md)、導入・運用文書も照合対象とした。GitHub の [Issue 検索](https://github.com/Ikuo-310/genzoroom/issues?q=is%3Aissue) で参照できたのは閉鎖済み #1（旧構造監査）、#2（複数補正時の旧 Preview 性能）、#3（Basic 整理）。以下の指摘に直接対応するチケットはこの範囲では見当たらない。各項で設計上の既知事項と区別する。

## A　Windows Desktop と LightCraft

### 接続から保存までの確認

| 境界 | 静的確認と証拠 |
|---|---|
| 成果物 | upstream `3fce8cc399e982319f362c7d819221fd1b379562`、正式 patch 1 本・21 targets。Backend の `lightcraft_artifact.py:59–126` は明示変数（空を含む）優先、Windows 非 frozen のみ p3 → p1 → 完全版 → 短縮版を探索。最初の既存候補の検証失敗を次候補で隠さない。receipt の commit・patch・各契約・実 SHA を検査。Frontend は `frontend/src/lightcraftEngine.ts` の生成値を使用。schema と実応答の probe は build 側の責務。 |
| 起動・停止 | 以下 Backend 名は `backend/` 配下。`lightcraft_runtime.py:203–239,323–425,440–529,553–585` は検査と世代別の子プロセスを管理。終了は stdin、stderr、wait、終了期限、回収後の一時領域削除を分離。`lightcraft_mcp.py:117–159,187–228,251–337` は id、result/error、isError、初期化版を検査。送信前の待ち時間超過と送信後の不確定を区別。画像の structuredContent があれば第2 text の JSON と照合し、重複分だけ除去。Region plan の構造化値は残す。 |
| 所有権・障害 | `windows_raw_api.py:528–730,2004–2129,2189–2252` と `lightcraft_raw.py:875–975,1107–1131,1243–1324,3475–3589`。Workspace、Document と選択中 handle、Native resident は寿命が異なる。Close と全体の Release／明示 Discard を分離。退役 ID が未知なら同期を失ったと判断。写真往復には保存設定と選択世代を使う。障害後は失効した ticket を採用せず再初期化する。[Filmstrip 設計](lightcraft/FILMSTRIP_SESSION_OPTIMIZATION.md) と `tests/test_lightcraft_raw.py:2214,2336,2449–2545,2812` を照合。 |
| 表示・操作 | `frontend/src/ImageViewer.tsx:207–234,597` と `rawTargetCoordinates.ts:4–25` は向きによる軸交換と flip・矩形・角度の逆変換を経て正規化点を渡す。WB 候補と適用は `lightcraft_raw.py:2550–2623` で別操作。Crop 編集面、Region の幾何 ID、Before の対応を同一視しない。Curve／Mixer／Point Color は interaction、最新 sequence、baseline revision を照合（同 1349–2266,3128–3158）。取消・まとめ処理の例は同テスト 1473,1624,1909,2015。光学補正を含む座標精度の目視は未確認。 |
| スコープ | `useRawDocument.ts:429–513,571–634` は Draft／Full、復号後の所有権、通常画像と Scope の同時採用を管理。`AnshitsuPage.tsx:197–205,1197–1200,1256` は Viewer と同じ Region 表示選択から Histogram（Curve 背景も共用）、Waveform／Parade、Vectorscope を渡す。Before は表示できる同側の画像に従う。Crop・Sharpen・範囲表示中は同一文書 After の直近通常値を保持する仕様。特殊画像自身の分布ではない。`useRawDocument.test.tsx:328` 以降の古い Before・写真切替条件、`test_lightcraft_raw.py:1396,2684` と整合。 |
| 確定 | `rawRecipeSave.ts:719–769,919–1025` の flush、固定 saveId の再試行と現在値照合、`windows_raw_api.py:1358–1402,1602–1690,1974–2024` の未確定・復旧判定、`raw_recipe_store.py:845–961` の BEGIN IMMEDIATE、期待 revision、receipt、Recipe と History の同時更新を追跡。Undo／Redo／Jump は cursor 移動。途中からの新規変更は Redo を切り、no-op は保持する。保存失敗時に過去の ack だけで離脱成功にしない。明示 Discard は未保存分を放棄。保存済み履歴を消す Reset は別処理で、Asset 単位の旧 tuple も削除対象（同 465–490）。`test_raw_history_store.py:135–224,291–320` と照合。 |
| 再開と出力 | 通常 Open は asset・原本 hash・engine・schema で照合。原本不一致は拒否、同じ原本で旧 engine だけなら行を保持し import defaults から復旧待ち（`windows_raw_api.py:2026–2080`）。保存済みサムネイルは別 Session に restore して Full。新規 Export は現行 tuple から Start 時点を固定し、別 Native で hash と merge 前提、出力前後の readback を検査（`raw_recipe_store.py:242–293`、`raw_thumbnail_generator.py:42–63`、`raw_export_artifact.py:316–399`）。未確定 Draft、保存後の最新サムネイル、過去の凍結出力は時点が違う。復旧時には下記例外がある。 |

正式 patch は Whole／Region、Geometry descriptor 2、WB 候補、特殊表示、Resident、Histogram 1／Waveform 2／Vectorscope 1 の接続に使われる。今回の照合で、これらを無条件に純正機能に置換できる根拠や、移植後も残る画像応答形式の破綻は見つからない。設定解釈・現像・GPU 内部処理の再検証はしていない。

なお、子プロセスの ready と現像への利用許可は別である。`backend/lightcraft_runtime.py:394–397` で artifact がないまま ready になる場合がある。編集は `lightcraft_raw.py:875–899`、Export は `raw_export_artifact.py:348–355` でも成果物を確認する。この検査は現在の EXE に対するもので、凍結 Recipe 側の照合は別途必要になる。

### A-1　High　更新前に中断した Native Export が現行 engine で再処理される

- **条件**　同一プロフィールに v0.20.0 の active run が残り、接続設定のある Windows が v0.24.0 で再起動する。未開始の単なる Queue 行は別。旧版でも `raw-lightcraft-v1`（移植親と現行 `raw_recipe_store.py:198`）。
- **経路**　`windows_local.py:92–94,330–343` → `main.py:164–200` → `export_runtime.py:134–148,181–200`。再取得時は `export_runtime_store.py:80–105,405–425` が凍結内容の形式を検査し、encoding／registering も waiting に戻す。`raw_recipe_store.py:46–64,414–420` は版文字列の形式だけを検査。`export_runtime.py:234–238,270–288` は raw／jpeg を比較するが、Native へ渡るのは設定と原本 hash 等で、旧 engine の版・commit は消える。通常 restore の `lightcraft_raw.py:2932–2955` と判定が異なる。
- **影響**　原本と設定の readback が通ると、更新前に確定したジョブを別 engine で生成し、ユーザーの再選択なしに Immich 登録・COVER 更新へ進める。同じ設定値でも処理の同一性は保証されない。readback 不一致等で失敗する場合もある。実データの誤登録は観測していない。
- **今回の隔離検証**　指定 venv の Python 3.14.5、backend 作業ディレクトリ、`-B`。DB 接続をメモリ内の行の代役にし、旧版と旧 commit、schema 1、既存 DEFAULT fixture の active／waiting 1件を実 `_read_run` → `_process_item` へ渡した。LightCraft 選択時に生成代役 1 回、登録代役 1 回、保存代役は transition 2 回と complete 1 回。DB・実 EXE・Immich は不使用。起動と reclaim は静的追跡。既存 `tests/test_raw_export_runtime.py:154–195,284–302,330–334` は異種経路、Reset 後の凍結復旧、旧版の新規拒否を別々に扱う。
- **既知事項・方向**　[事前調査 §6](lightcraft/LIGHTCRAFT_V024_INTEGRATION_RESEARCH.md#6-編集永続化出力への波及) の未確認条件。移植で新設されたと断定しない。再生成直前に凍結 tuple の適合を確認し、不適合は当該 item を失敗として保持する。ユーザーが現行設定で再投入できるようにし、他項目の回復を妨げない。旧版の waiting／encoding／registering から登録 0 件を回帰条件とする。

- **第2段階・修正済み（独立レビューはE節参照）**　修正前の隔離DBで旧版の waiting が取得処理へ進むことを再現。新規受付と同じ engine 名・manifest の version／upstream commit・settings schema を、復旧時にも凍結Recipeと照合する。waiting／encoding／registering と4項目の単独不一致を組み合わせた12件で、不適合itemの詳細・原本取得、Native生成、登録は各0件。同じrunの適合itemは完了。不適合は Queue と run item に failed として残し、item のエラーは `unsupported_processing_version`。旧Recipe・History・凍結記録を保持し、現行設定保存後の明示Retryを確認した。中断前の登録成否は確定できず、既存出力は削除しない。

### A の効率と証拠の限界

- **実測の再利用**　[移植記録 26–51 行](lightcraft/LIGHTCRAFT_V024_PORT_RESULT.md) の locked MCP 22＋19、Engine 1、CLI probe、Sharpen CPU／RX 580 DX12 再確認、adapter 後の Backend 420、実接続 23、追加 Undo／Redo・再読込 3（JPEG・Pixel DNG・Pentax DNG）。Frontend 17 ファイルは 840 成功・3 timeout 後に対象 3 件成功、型検査・build 成功。初回 Backend 7 失敗・1 skip の解消経緯を含め実行単位は重複する。今回再実行していない。ユーザーの通常起動・操作確認も全条件の実機受入には含めない。
- **今回の読取**　正式 patch の SHA-256 は `d2c98129d27b55074e14df52e1a64858f4d9197ea830c1618fdca15a8b5f2b7f`。`.tmp/lightcraft-0.24.0/target-genzoroom/release/` の EXE は `9142c91f1ac9c876a777ff170cf45b692890a42464a3f3088732500f9a3778aa`、隣接 receipt は `6264c479227c8773d20aad3a973003757285f9c66a7599417e3d3d2d2d5b2b78`。各ファイルは記録と一致。現在の環境変数での起動は未検証。
- **転送量**　移植時の合成 2048² CPU 例は PNG 12,589,329 B、MCP 行 17,236,028 B。ここからの算出では PNG の Base64 だけで 16,785,772 文字。通常 Whole の Waveform 65,536 B と Vector 264,196 B は計 439,648 文字（接頭辞除外）。Backend からは Base64 を再送せず、Histogram 4,100 B を含む固定 333,832 B と PNG を合わせてこの例で 12,923,161 B。特殊 Whole の HTTP は PNG のみ。Region は別契約。全実画像の平均値ではない。
- **処理とコピー**　正式 patch 571–589 行で通常画像から Waveform と Vector を同時集計。`lightcraft_raw.py:545–580,630–664,3302–3315` で Base64 復号、CRC 用 slice、Pillow verify と load。`windows_raw_api.py:1338–1343` の join、`rawApi.ts:206–224,916–951` のチャンク保持後の全量コピー、DataView から各配列への展開、PNG の subarray から Blob 化、`useRawDocument.ts:454–464` で表示用復号と文書再確認が続く。subarray 自体は view。画像検査や再確認には破損・失効の検出目的がある。
- **要求と再描画**　表示キー重複抑制、pending 差替え、Before より After 優先、送信済み取消・採用直前の照合あり（`useRawDocument.ts:429–439,571–600`、`lightcraft_raw.py:826–844,3060–3077,3186–3232,3334`）。実行中の MCP は結果破棄でも完走し得る。Scope の MAG・resize は密度画像を再利用（`WaveformGraph.tsx:102–122,167–213`、`VectorscopeGraph.tsx:46–64,147–157`）。切替ごとの再取得は見当たらない。
- **無駄が明確な箇所**　保存済みサムネイルも通常 Full を要求し Scope を受けるが、`raw_thumbnail_generator.py:34–63` は PNG のみ再デコード、RGB 化・JPEG 化する。1 枚ごとに子プロセス起動・終了、原本コピーもある。100 枚なら未利用の 2 種の Base64 部分だけで約 44 MB（算出）。表示同期を要しない出力から計測する価値がある。GPU 転送量、ピーク RSS、破棄率、実機レイテンシ、CJK 描画は未測定。[旧性能調査](lightcraft/RAW_PREVIEW_INTERACTION_PERFORMANCE.md) の値を新版に外挿しない。


## B　Immich、原本保護、書き戻し

### 契約・正常系・障害境界

- **版と権限**　[導入ガイド](../deployment.ja.md) 21–61、[配布検証](../release-validation.md)、[STACK ガイド](../guides/stacks.ja.md)、architecture 1055–1059,1522–1530 を参照。v3.2.4 は API 照合の基準、v3.3.1 は不完全な Stack 応答の調査例、v3.3.3 は非 COVER JPEG の Export 後に Album 実所属と表示を確認した既存事例。全機能の対応版範囲を保証する記録ではない。今回は v3.3.3 の [検索 DTO](https://github.com/immich-app/immich/blob/v3.3.3/server/src/dtos/search.dto.ts#L359)、[Stack controller](https://github.com/immich-app/immich/blob/v3.3.3/server/src/controllers/stack.controller.ts)、[service](https://github.com/immich-app/immich/blob/v3.3.3/server/src/services/stack.service.ts#L21-L54)、[repository](https://github.com/immich-app/immich/blob/v3.3.3/server/src/repositories/stack.repository.ts#L64-L110)、[Album service](https://github.com/immich-app/immich/blob/v3.3.3/server/src/services/album.service.ts#L172-L179) も読んだ。API キーの Stack 操作権限とユーザーが対象 Asset を更新できることは別条件。共有写真が見えても Stack 作成や Album 追加・除去を保証しない。実 Owner／Editor、共有解除、権限変更を伴う試験は未実施。
- **接続**　`backend/connection_identity.py:18–78` は URL 正規化、redirect 無効、users/me の UUID と 401／403 等を区別。`windows_connection.py:109–157,174–245` は別 URL に既存キーを流用せず、資格情報の参照を切替え、再起動時に保存したユーザーと照合。同一 URL・UUID のキー更新ではプロフィールを維持する。接続テストの user.read 成功だけで asset.view／download／upload／delete、Album、Tag、Stack の操作可否は判定できない。
- **原本と公開**　`immich.py:1390–1454,1553–1610`、`main.py:425–438,910–993,1021–1057`。原本は GET、非キャッシュのストリーム。現像済み画像は保存状態と Immich 詳細取得を確認し、publication 不一致は 409、配信直前に版を再確認。表示 miss は Immich 画像で代替。ETag は再検証用で、原本を置換する処理は見当たらない。Native には `raw_source.py:32–48,118–188` の専用コピーを渡す。同じ Workspace での再利用はローカル指紋によるため、取得済み内容の共有解除直後の失効までは保証しない。Export・サムネイルは一時コピーを分離する。
- **候補と送信**　`frontend/src/stackCandidateDetection.ts:92–142` は ID 重複と既存 Stack を除き、同名系列（RAW＋JPEG 等）を優先。残りは時刻・カメラ・利用可能な GPS を群全体で照合。候補だけでは送信しない。`stackWrite.ts:8–60` と `backend/stack_write.py:17–67,179–236,250–269,325–360,394–515` は重複、隔離対象、期待構成、COVER、所属変更を検査。COVER のみは PUT、再編は DELETE → POST。明示予約した元メンバーでは元 COVER も現非 COVER なら対象。追加メンバー・現 COVER は UI で除外。Trash は再読後、対象 ID 限定、force=false。タイムアウトや Trash の 5xx は unknown になり得る。Stack 成功とは別結果。RAW 例外は B-1。
- **Album**　`stack_write.py:271–324,362–394` は操作前の実所属の和集合を取得し、COVER と単独離脱先に先行追加。解消時は解放先へ展開し、通常の最終非 COVER を除去、Trash 予約は保持する。`immich.py:453–521` で個別 duplicate／not_found と HTTP エラーを区別。後処理失敗は警告のみで Stack 成功を維持する明示仕様（導入ガイド 55 行、`tests/test_stack_albums.py:169–193`）。展開漏れや重複が残り得る。後続確認は Gallery 件数でなく実所属を使う。
- **Export**　`export_runtime_store.py:165–218,405–468`、`export_runtime.py:116–220,229–304` は Start で保存済み状態を固定、worker 所有権と item 遷移を管理。Stop は処理中の完了を待ち、残りを解放。中断時は凍結 run を再取得、明示 Retry は現時点の設定で再投入。`immich_export.py:44–86,93–256` は系列名を cursor 検索、Album と元 Stack の確認、JPEG・撮影時刻・Favorite 等の送信、Tag、Album、COVER 化と応答の全構成照合、非 COVER の除去を行う。Tag 件数 0 は `immich_tags.py:21–30` が詳細で再確認。登録前段の不成立は失敗、COVER 確定後の除去失敗は警告。外部 API 全体のロールバックはない。

### B-1　High　Immich が扱う一部 RAW を通常のゴミ箱へ送れる

- **条件・根拠**　[Immich v3.3.3 の RAW 一覧](https://github.com/immich-app/immich/blob/v3.3.3/server/src/utils/mime-types.ts#L4-L35) にある 3FR・IIQ・RWL・ORI 等が `backend/immich.py:56–81,258–265` にない。一覧・詳細も同じ分類（691,1437）。`frontend/src/immichStackDraft.ts:14–18` と `stackWrite.ts:27–29` は is_raw に依存し、`backend/stack_write.py:238–248,477–490,510–514` も同じ拡張子判定を繰り返す。
- **今回の隔離検証**　`tests/test_stack_trash.py:13–95` の MockTransport で非 COVER の元メンバーを予約し、事前・最終詳細のファイル名を同じ拡張子に設定。DNG は blocked・Asset DELETE 0 件。上記 4 種は各 1 件の force=false を観測し、模擬応答で success。実ファイルを削除していない。
- **影響・既知事項**　予約・確認操作は必要だが、保護対象の原本が Trash に移り得る。完全削除要求ではない。復旧猶予はサーバー設定に左右される。[Immich の期限処理](https://github.com/immich-app/immich/blob/v3.3.3/server/src/services/asset.service.ts#L295-L308) と [Trash 指定](https://github.com/immich-app/immich/blob/v3.3.3/server/src/services/asset.service.ts#L385-L392) を参照。AGENTS の RAW 保護に抵触し、既存 DNG 試験（同 104–108）では検出できない。
- **方向**　RAW 判定の対応表を更新し、削除可否は不明形式を含め安全側に限定する。写真の Native 受理可否とは分離し、通常／元 COVER の両方で UI と最終送信 0 件を確認する。

- **第3段階・修正済み（独立レビューはE節参照）**　ユーザー承認により、形式で通常Trashを禁止する旧仕様を廃止。候補検出や形式分類は維持した。元Stackに所属していた現在の非COVERだけを明示予約し、送信確認後に元構成・所有・解除結果・未Trashを検査する。DNGと元COVERのDNGで予約IDだけへの `force: false` を確認。現COVER、追加メンバー、所有不一致、既にTrashの対象を拒否。模擬の実所属で予約対象のAlbum維持、未予約RAWのStack残留とTrash要求対象外を確認した。単独離脱やExportからTrashは発生しない。Immich側の保持期限には注意が必要。

### B-2　High　別 Stack の重複 Asset に Tag と Album が先に付く

- **条件・根拠**　生成物が既存の別 Stack 所属 Asset と重複し、Upload が 200／duplicate を返す。[Immich は同一ユーザーの checksum で既存 ID を返す](https://github.com/immich-app/immich/blob/v3.3.3/server/src/services/asset-media.service.ts#L203-L216)。`backend/immich_export.py:145–162` は source 自身だけを除外して Tag・Album を書き、170–198 行で別 Stack を拒否する。
- **今回の隔離検証・影響**　`tests/test_immich_export.py:50–148` の Remote に重複 bytes、別 Stack、元 Album 1 件を用意。実 registrar は例外終了し Stack 更新 0 件。模擬の tags と album_members の双方に既存出力 ID が残った。意図しない整理変更に加え、書込み可能な共有 Album なら既存 Asset の公開先が増える可能性がある。共有先での閲覧は未検証。
- **既知事項・方向**　同 286–293 行の競合テストは Stack 変更だけを検査。既知の途中成功と異なり、開始時点の Stack にも競合がある。duplicate ID 判明直後、Tag／Album の前に既存所有関係と隔離対象を確認する。同一 Stack の再開を維持し、競合時は Tag・Album 書込みも 0 件とする。

- **第1段階・修正済み**　duplicate の返却直後と Stack 処理直前に最新一覧を再取得し、元・出力の隔離、所有関係、元 Stack の ID・メンバー集合・COVER を照合する。MockTransport で既存競合、Upload 中の競合、隔離、構成変更は Upload 以外の書込み 0 件、Tag・Album 実所属不変を確認。同一 Stack の再開では Album 確保後に COVER を変更。照合と書込みは非原子的で、Album 追加後の競合では失敗を返し、先行した Tag・Album を削除しないことも確認した。

### B-3　High　成立しない Stack 作成でも別 Stack の Album に写真が追加される

- **条件・根拠**　候補 A＋B を編集中に B が別 Stack B＋C に入り、その解放操作がない。`backend/stack_write.py:193–204,292–303,310–323` は最新所有者を取得済みでも B＋C の Album を合算して A に追加する。349–352 行で初めて membership_dependency により拒否する。通常の create に Trash 用の期待構成はない（`frontend/src/stackWrite.ts:49–55`）。
- **今回の隔離検証・影響**　`tests/test_stack_albums.py:17–71` の模擬実所属で A∈X、B∈Y、既存 B＋C の状態から create(A,B) を実行。結果は blocked、Stack 数 1 のまま、Album PUT 2 件、A∈Y が新たに成立した。送信対象外の Stack 由来の Album が共有されていれば意図しない公開につながり得る。模擬の生の所属を確認した。
- **既知事項・方向**　後処理の警告許容とは別。開始時点で解放計画のない所属を先行追加前に除外し、関連する再編を止める。正当な循環移動は維持し、外部編入時に書込みなしを検証する。正当な解放予定があって実際の DELETE が失敗した場合の部分成功は別途残る。

- **第1段階・修正済み**　最新所有者に解放操作がない場合は Album 取得前に拒否。移動元と移動先に不成立を伝播し、解放予定だけを根拠に片側を変更しない。MockTransport で上記 A＋B と依存再編の拒否時に対象の書込み 0 件、Album 実所属不変を確認。独立操作、循環移動、元 COVER 移動、離脱、Trash、実際の解放失敗を含め B-2 と合わせて関連 5 ファイル 261 件合格。外部変更はロックできず、Album 追加や DELETE が途中で失敗すれば先行分が残り得る。実際の解放結果を再判定し、未解放メンバーを使う操作は blocked とする。自動復元は行わない。

### B-4　Medium　Native 登録途中の失敗後、Retry で出力が重複し得る（既知 R-01）

`backend/export_runtime_store.py:205–217,417–425,434–468`、`export_runtime.py:270–301`、`immich_export.py:138–169`。Upload が成立して応答喪失、Tag／Album 失敗等で登録完了を確定できない場合、明示 Retry は新たな凍結と生成を行う。JPEG の同じ Queue・revision・設定等に対する登録失敗時刻の再利用を Native には適用しない。bytes が変われば以前の出力と重複判定されず、Album や Stack に複数出力が残り得る。architecture 71 行で既知。凍結時刻を保持する再起動復旧とも区別する。`tests/test_immich_export.py:331` の JPEG 収束例を Native に外挿できない（`tests/test_raw_export_runtime.py:271,551`）。ユーザーに既登録の可能性を示し、既知の出力 ID がある場合の再開条件を先に整理する。実サーバーでの頻度は未確認。

- **第4段階・B-4 修正済み・独立レビュー待ち**　SQLite v10でNative Upload直前にQueue・凍結item・原本と出力のハッシュ・出力サイズ・元Stack構成を記録し、応答検証後に出力IDを確定する。ID不明（旧DBの登録中・登録失敗も含む）はRetry／再起動でも取得・生成・送信を止める。ID既知なら同じQueue・凍結内容・時刻、両Assetの内容、所有者、Trash状態、元Stackまたは意図した完了構成を確認し、登録だけを再開。A-1とB-2の検査を維持する。
- **検証と制約**　隔離DBとMockTransportで16件。応答喪失、Tag／Album／Stack失敗、Stack成功後の応答喪失、再起動、既存出力、明示Retry、編集変更、再投入、旧DBを含む。同一試行は生成・Upload各1回、競合時の再開書込み0件。送信直前の停止でも不明扱いになる。外部API間の後発競合・部分成功は残り、厳密な一回性は保証しない。削除・巻戻しは行わない。Immichを確認してからQueueを外し再追加する新規出力は重複し得るため日英UIで警告する。

### B の効率

| 静的に追える処理 | 影響と検討順 |
|---|---|
| `raw_source.py:73–99,126–134,158–180`、`immich.py:1565–1568` | Windows の初回取得は 64 KiB ごとに Thread 開始、空き容量問合せ、追記 open／close。64 MiB なら書込だけで 1,024 回ずつ（算出、同時実行数ではない）。専用 worker とまとめ書きの効果を優先計測。キャンセル、容量制限、partial の確定、終了時 join は維持する。 |
| `export_runtime.py:74–82,240–249`、`raw_thumbnail_generator.py:70–76`、`immich.py:1586–1599` | Export と Native サムネイルは各々、詳細取得直後に original helper 内でも詳細を 1 回取得。選択・サムネイル・Export 間で原本を別取得する。まず同一処理内の二重 GET を整理する余地。プロフィール・権限・原本世代をまたぐ共有は別問題。 |
| `immich_export.py:105–136,158–170,216–225`、`stack_write.py:292–303,386–388` | 通常の Export 1 件ごとに全 Stack 一覧 2 回、元メンバー N 件の Album 取得 N 回、和集合 M 件の追加 M 回、最終非 COVER K 件の除去最大 K×M 回。未所属も個別に照会する形になる。Stack 管理側は batch 内で取得済み所属を再利用。大規模ライブラリでは Album 単位の一括化と個別結果照合を優先評価。前後の Stack 取得には競合検出目的がある。 |
| `useStackCandidateDetection.ts:6–45`、`main.py:935–992` | EXIF は対象別、重複排除・並行数 4・世代制御あり。現像済み画像で版なし URL から 307 をたどるとキャッシュ読取と Immich 詳細確認が両リクエストで発生。既知の版を直接使う場合は 1 往復。認可を省略せず版なし経路の利用率を測る。 |
| `export_runtime.py:248–278`、`raw_export_artifact.py:331–346,393–409` | Native では bytearray → bytes の瞬間に原本 2 個分相当が重なり、一時入力へ書き出し、出力を再読して JPEG を組み立てる。bytes 同士の変換を毎回追加コピーとは数えない。直列 worker と finally で寿命を限定。プロセス強制断後の残骸・ピークメモリは未測定。 |


## C　共通基盤、Docker、配布境界

### 確認できた分離

- **選択**　`backend/storage.py:22–24`、`main.py:748–751` → `frontend/src/developmentPolicyApi.ts:3–17`、`useDevelopmentEngine.ts:6–19`、`AnshitsuPage.tsx:110–143,194–205,239–250,1117–1119,1189–1202`。Windows の lightcraft は可用性と独立。未取得・不正な policy を JPEG とみなさない。Native 不調時の暗黙移行は通常 UI、保存済み状態参照、Export のいずれにも見つからない。Windows で共通 API が存在することと現像時にそれを選択することは別。`tests/test_storage.py:39–87`、`test_raw_export_runtime.py:131–224`、`developmentPolicyApi.test.ts:6–24` と照合。
- **Windows**　`windows_local.py:78–126,167–231,321–350` の loopback、Host／Origin、単回 bootstrap、HttpOnly・SameSite Cookie の先に RAW と共通 API がある。`desktop/src/backend_process.rs:1–101,228–257` は子を Job に所属させ、通常は管理コマンドで停止。`windows_managed.py:41–63` は処理中の出力と終了取消を扱う。`windows_runtime.py:12–25` の LOCALAPPDATA 以下で開発 WindowsPoC と frozen は保存先と資格情報名を分離。`desktop/packaging/backend.spec:18` は manifest を同梱、`build.ps1:30–34` は外部指定 EXE を検査。Windows 安定版同梱の証拠とは扱わない。
- **Docker**　`Dockerfile.release:1–42`、`compose.release.yml:1–22`、`release/nginx.conf`、`release/supervisor.py:9–66`、`backend/run_server.py:14–60` を照合。配布用は単一コンテナ、Python 3.14、非 root 10001、権限削減、3190、/genzoroom の bind、Backend は内部 loopback。Native の EXE・manifest は不要（`lightcraft_artifact.py:9–16`）。未設定はプロフィールなし、片方だけ設定・識別失敗時は起動を拒否。終了は SSE を HTTP drain 前に閉じ、worker 等を回収する。supervisor は 60 秒、Compose は 75 秒。長い転送中は強制停止と次回復旧の可能性が残る。開発用 2 コンテナと区別。`.github/workflows/publish-image.yml:94–123` の linux/amd64 と smoke 後の配布、`release/smoke-test.sh:53–59` の保存先を静的照合。
- **データ**　`storage.py:38–79,115–128`、`edit_store.py:258–263,332–377,475`。同じ配置ルートでは正規化 URL＋ユーザー UUID に対応する profiles 配下を使い、未設定時は DB を開かない。Windows／Docker の独立した配置ルートを前提とする。JPEG と Native の保存テーブルと読出し選択は別。UI 設定やブラウザーのキャッシュは DB とは別の寿命。プロフィール分離には C-1、C-3 の限界がある。
- **JPEG の保存と表示**　`useAssetEdits.ts:59–61,140–168,308–360`、`AnshitsuPage.tsx:721–746` は Asset 別の未保存状態、応答不明時の同一リクエスト再送、保存中の追加編集と離脱を調停。`main.py:672–740`、`edit_state.py:107–123,183`、`edit_store.py:398–438` はサイズ、形式、ID、履歴と cursor、期待 revision、saveId を確認し一括保存する。競合は 409。JPEG の初期値復帰は未開始・失敗した Queue 行を整理し、active run は維持する。`AnshitsuPersistence.test.tsx:798,861,881` の不確定保存・競合を照合。
- **操作**　`editShortcuts.ts:64–72`、`shortcutDisplay.ts:32–43` と `ScopePanel.tsx:56–102` の実行可否・入力中・IME・repeat 制御を確認。Native 側は表示とコマンドを投影する（`desktop/src/scope_menu.rs:342–396`）。Docker の Scope は Histogram。README 英 20,53,131 行・日 18,54,127 行、[英語導入](../deployment.md)・[日本語導入](../deployment.ja.md) 冒頭、CHANGELOG Unreleased 28 行は Windows 検証中、Docker JPEG 専用の点で一致する。実キーボード、メニューのフォーカス復帰、WebView、NAS、配布物の動作は未確認。

### C-1　High　Windows の診断起動で通常の編集 DB と未完了 Export を開く

- **条件・根拠**　同じ Windows 配置種別で通常接続と同じ URL・ユーザーを診断指定する。`desktop/src/main.rs:97`、`backend_process.rs:75` → `backend/windows_local.py:304,330–343` → `windows_connection.py:210–225,231–245`。手動起動もこの経路。診断は設定元を切り替えるが、両方とも同じ決定的な profile_id を返す。保存先は `windows_runtime.py:12–21` と `storage.py:49–53`。
- **今回の隔離検証**　資格情報ストア・identify をメモリ内で代替し、同一の架空 URL・UUID で実 `load_windows_connection` の environment と saved を実行した。両方エラーなし、profile ID 一致。実資格情報・DB・外部接続は不使用。`tests/test_windows_connection.py:209–225` も決定的 ID を期待する。
- **影響・既知事項**　[手動起動 3 行](../windows-local-poc.md)、[Tauri 40,85 行](../windows-tauri-poc.md)、architecture 1915 行、CLI help の一時・空プロフィールという説明と矛盾。隔離と思って起動すると通常の編集内容・キャッシュが対象になり、active run があれば `main.py:200` で明示 Start なしに復旧し得る。実 DB での再開は試していない。別 URL・別ユーザー間の ID 衝突ではない。
- **方向**　まず診断起動を隔離手段として案内しない。通常と共有する仕様なら既存 run の扱いも明示し、隔離を要件にする場合は通常 DB を開かないことと自動登録 0 件を確認する。

- **第2段階・修正済み（独立レビューはE節参照）**　同一URL・ユーザーで通常の未完了runを用意し、修正前は管理下の診断・手動起動の双方で取得処理へ進むことを再現。診断時は認証後に毎回32バイトの乱数を64桁の小文字16進IDとし、既存の保存先検証を通す。実 lifespan と隔離SQLite・模擬接続で、各モード連続2回ともDB・キャッシュ分離、空のQueue、取得・登録0件、通常run・設定・資格情報不変を確認した。終了後も診断データは残るが次回は再利用しない。接続先Immichへの操作自体は隔離されない。

### C-2　High　Docker の単一ユーザー前提が公開ポートの利用条件に反映されていない

- **条件・根拠**　`compose.release.yml:4–6` はホスト IP を限定しない。[Docker の既定動作](https://docs.docker.com/engine/network/port-publishing/#setting-the-default-bind-address-for-containers) では全ホストアドレスが対象。`release/nginx.conf:26–39,72–80`、`backend/main.py:220–222,425–438,489–499,789–791` は Windows の LocalHost 認証を経ず、設定された Immich 接続で処理する。
- **影響・既知事項**　architecture 17 行の単一ユーザー前提は、ポートへ到達できる利用者を信頼できる場合に限り成立する。第三者が到達できる構成では、設定ユーザーの権限での画像閲覧や書込みをアプリ利用者ごとに制限できない。Immich 側の Asset 認可は設定キーに対するもの。README.ja.md 194 行と導入ガイドの接続案内だけではこの制約が分かりにくい。実際の外部到達性・被害は未確認。
- **方向**　配布前に許可する接続元と認証の責任を明記する。信頼できる利用者に公開範囲を絞り、必要な構成では認証付き入口を使う。公開範囲が既に限定された環境とはリスクを分ける。

- **第3段階・修正済み（独立レビューはE節参照）**　単一ユーザー向けのまま、開発・配布の両Docker版で `GENZOROOM_ALLOWED_CIDRS` を必須化。非root起動時にIPv4／IPv6のネットワークを正規化し、未設定・空・不正値・全域許可を拒否。nginxは転送ヘッダーを信用せず、接続元に基づき全locationの前で許可外に403を返す。模擬環境で複数CIDR・両アドレス体系・偽装ヘッダーを確認。ホストのポート公開設定は維持し、NATやプロキシによる接続元の集約は運用側で検証する。共有ゲートウェイの一括許可を避け、外部公開には認証付き入口と直接接続の遮断が必要。

### C-3　Medium　Docker の接続先変更後、開いたままの旧タブから新プロフィールに保存できる条件がある

- **条件**　同じブラウザー起点の Docker を URL／ユーザー変更で再起動。以前のタブに JPEG 編集が残り、再接続後の保存先に同じ Asset ID の行がなく期待 revision が 0、または行の revision が偶然一致する。
- **根拠・影響**　`frontend/src/useAssetEdits.ts:59–61,308–360`、`editStateApi.ts:115–121` は以前の snapshot と revision、saveId を送る。`backend/main.py:694–723`、`edit_state.py:107–123`、`edit_store.py:398–425` にロード元プロフィールの照合はなく、新しい DB に旧編集の行を作る、または同じ共有 Asset の編集を更新し得る。revision 不一致は競合になる。`thumbnailPublication.ts:123–127,165–167` の世代再同期は保存処理には及ばない。静的に追跡した条件であり、実タブの再現は未実施。
- **既知事項・方向**　`test_storage.py:49–87` の保存ディレクトリ分離とは別。接続変更時は編集を確定して古い画面を閉じる運用を明記し、ロード元が変わったときの保存停止と再読込を検討する。

- **第4段階・C-3 修正済み（独立レビューはE節参照）**　JPEG編集GETの識別値を編集画面で固定し、再試行も同じ値で送信する。欠落・変更時はDB処理前に409で拒否し、再読み込みを案内。別URL／別ユーザーそれぞれで未登録と同一revisionを検証し、新DB・Queueに変更なし。元プロフィールで同一saveIdの再送成功。Frontend 167件、Backend 112件と41サブテスト、型チェック・ビルド合格。実タブ操作は未実施。

### C-4　Medium　サムネイル更新待ちでの終了後、以前の公開画像が残る

- **第4段階・C-4 修正済み（独立レビューはE節参照）**　生成元Recipeの指紋を公開UUIDと同じファイルで確定。再起動後の公開状態照会で、照会された編集済み画像のうち指紋不一致またはV1の公開済み画像だけを再予約する。未照会画像・未生成画像の一括生成はしない。JPEG／NativeのR1公開→R2保存→予約消失、同一設定、Reset、生成中の再編集、失敗時の旧版保持を隔離DB・模擬生成で確認。関連173件合格。容量整理の既存テストは非同期の削除通知まで待つよう修正。実機での再起動確認は未実施。

- **条件・根拠**　非初期値 R1 の公開後、異なる非初期値 R2 を保存し、再生成開始前に終了する。`backend/thumbnail_scheduler.py:13–55,81–88,165–172` の 60 秒予約・待機列はメモリだけに存在し終了時に破棄される。`thumbnail_cache.py:177–212` の保存ヘッダーは公開 UUID であり生成元 revision を含まない。`main.py:588–606,935–992` は再起動後に R2 と R1 の公開 ID を同時に返せる。
- **影響・既知事項**　再オープンと新規 Export は R2 でも、次の生成契機まで Gallery 等は R1 を表示し得る。[サムネイル設計 117,544–552 行](THUMBNAIL_INFRASTRUCTURE_DESIGN.md) の生成中・失敗時の最終成功画像保持は仕様。ここでの問題は再起動で待機情報が消え、表示 GET では再予約されないこと。`tests/test_thumbnail_scheduler.py:184` と `test_raw_thumbnail_lifecycle.py:609` は待機破棄を確認する。Reset 時の失効処理とは異なる。
- **方向**　最後の成功画像を維持しつつ、生成元と現在の設定に差がある対象の再予約方法を検討する。History のみの変更を無条件に再生成しない。実機での残留時間は未測定。

### C の処理効率

`useJpegOriginal.ts:9–52` は Preview 選択中もアクティブな JPEG 原本を先読みし、ICC 読取りと即時切替に使う。写真変更で abort・URL 解放するが、再訪時は no-store で取り直す。高速送りや低帯域で転送量を計測したい。`AdjustedImage.tsx:40–109,122–149` は表示元と処理経路の一致を確認し、フレーム単位でまとめる。GPU 障害時は復号済み画素を CPU で再利用する。これは Docker JPEG 内の動作である。

`adjustmentGpuClient.ts:20–43` の入力は初回に転送し pending を集約。`webgpuAdjustmentRenderer.ts:102–166` は入力配列の変換、補正後の全画面バッファコピー、map、slice、unmap を行い、CPU で Histogram 集計と Canvas 反映を行う。24 MP の RGBA8 は 1 面 96 MB（算出）。毎回の readback と CPU 走査は大画像ほど計測価値がある。unmap 後に画素を保持するコピーには理由がある。Native 側も通常 Whole は CPU で扱える画像から集計・PNG 転送するが、GPU 常用・重複 upload は立証していない。ローカル v0.24.0 checkout の `crates/gpu/src/render.rs:78–96,655–697` には入力再利用もある。CPU／GPU 経路別の転送時間・常駐量は未測定。


## D　写真選択から Immich 反映までの縦断判定

以下は A〜C の実装、既存実行記録、今回の限定検証を接続した追跡である。実サーバーで一連の操作を通した結果ではない。

| 段階 | Windows RAW（DNG） | Windows 非 RAW（受理された JPEG） | Docker JPEG |
|---|---|---|---|
| 選択 → 取得 | Asset ID で原本を取得、専用コピーに保存し Native import | 同じ経路。is_raw=false でも Native が可否を判断 | JPEG 判定後に Immich Preview と選択中の原本を取得。原本は表示選択・ICC にも利用 |
| 現像 → Preview | Native 設定、Kelvin WB、操作中 Draft、確定時 Full、必要に応じ Region | Native の WB scale に応じて相対表示。Before／After、3 スコープは RAW と共通 | 表示元と Recipe に対応する WebGPU／CPU 結果と Histogram を同時採用 |
| 確定 → 再オープン | History で Recipe と cursor を確定。原本 hash と engine tuple の一致後に restore | JPEG 用の旧保存状態に切替えず同じ Native History を復元 | JPEG snapshot に currentRecipe、History、cursor、sourceIdentity。再読込時に検証・復元 |
| サムネイル | 保存済み Recipe → 別 Native Session → Full → JPEG | 原本と Native Recipe から同じ手順 | 保存済み Recipe → Immich Preview → Backend 描画 → JPEG。原本表示との解像度差は仕様 |
| Queue → Export | 保存確認後に ID を投入。Start で固定し hash 検査後に一時 JPEG を生成 | 同じ raw-lightcraft-v1。現在の Native 選択と JPEG 向け処理種別を混ぜない | 同じく Start 時に固定。原本を再取得し Backend の decode_jpeg → JpegRenderer → artifact |
| 登録 → 確定 | 以下の共通 Registrar。重複時は B-2、失敗後は B-4 | RAW と同じ。非 RAW でも B-4 は残る | 同じ Registrar。条件を満たす登録失敗の Retry は時刻を再利用するが、外部処理の厳密な一回性はない |

**どの時点の設定か。** `frontend/src/AnshitsuPage.tsx:267–324` は編集中の対象を保存し、未訪問の写真は保存済み状態から判定する。Queue の ID 登録と `backend/export_runtime_store.py:171–218` の Start は別時点。例えば R1 で登録、R2 で Start、R3 で再編集した場合、出力は R2、再オープンは R3、サムネイルは最後に生成成功した版になる。通常表示を確定させ同じ保存設定の生成が完了した時点で比較する必要がある。設定一致を画素一致の証拠にはしない。

**共通 Registrar と永続化。** `backend/export_runtime.py:80–95,229–304` と `immich_export.py:93–256` を通り、単独なら出力を先頭に新規 Stack、既存なら現在の primary を使って引継ぎ、同じ Stack の重複なら必要時だけ COVER 変更。既存の Album への追加は COVER 化に先行する。応答の出力 ID・COVER・構成を検査した後、`export_runtime_store.py:271–314` が worker、現在位置、更新件数を検査し、成功行の Queue 除去と結果を同じトランザクションで確定する。Immich 成功とローカル commit の間には中断可能な区間がある。

### 領域をまたぐ異常系

| 事象 | 到達点と残るリスク |
|---|---|
| 写真 A の応答中に B へ移動、Before／Region 到着順が逆転 | Native は generation・文書・revision・表示対象、JPEG は sourceKey・処理経路・Recipe で採用を制限。旧処理の計算時間は回収できない場合がある。保存失敗時は切替を止める（`AnshitsuPage.tsx:701–746`）。 |
| 保存応答喪失、他操作と競合、明示破棄 | 同じ要求を再確認し、新しい変更と区別する。CAS 競合を成功扱いしない。明示破棄は DB に既に到達した保存の取消ではない。別プロセスのプロフィール変更は C-3。 |
| 写真切替と生成競合、既定値復帰 | `thumbnail_lifecycle.py:18–84`、`thumbnail_scheduler.py:38–72,114–135` の mutation_lock と invalidated が旧生成の公開を抑止。公開 UUID と保存 revision は独立し、再起動で予約が落ちる場合は C-4。 |
| 原本取得失敗、形式不受理、Native 故障 | 取得・生成の失敗は登録前に止まる。Native 原本 hash 不一致は source_kind_mismatch、生成失敗は encoding_failed 等。Docker の GPU 障害は JPEG 内で再描画。Native 失敗に対する Docker 代行はない。 |
| 登録中の外部変更・権限不足 | Tag や Album 先行追加の失敗は Stack 更新に進まないが、それまでの外部変更は残る。所属判定の順序は B-2／B-3。後段の除去失敗・解消後の展開失敗は警告に留まり、登録結果だけで Album 正常化を判定できない。Trash の成否も別（`StackManagementPage.tsx:173–207`）。 |
| Timeout、Stop、正常終了、強制断 | `useExportManagement.ts:150–193` は Retry 開始の応答不明と再取得を扱う。Stop と Windows 管理終了は現在処理と待機分を区別。Docker lifespan は worker を待つ（`main.py:204–218`）。期限を超えた強制断後は再生成され得る。復旧と明示 Retry は別で、未完了登録は A-1／B-4、診断起動は C-1 にも関係する。 |

### 重複整理と優先度

1. **原本と外部書込みを先に守る。** B-1 の RAW 保護、B-2 と B-3 の「競合を判定してから所属を書き換える」順序を優先する。後二者は原因が似ているが、対象はそれぞれ Upload で返った既存 ID と、操作前から別 Stack にあるメンバー。別々の回帰条件が必要。
2. **自動復旧の適用範囲を限定する。** A-1 は凍結時の engine、C-1 は起動時のプロフィール。組み合わさると診断だけのつもりで旧版ジョブを再開し得る。B-4 は正しい engine とプロフィールでも起こる再生成時の既知問題。C-2 は配布・運用で先に解決すべき独立の信頼境界。
3. **再接続と派生画像の一貫性を改善する。** C-3 は保存先、C-4 は表示する公開版。C-4 だけを理由に Recipe や原本が破損したとは判断しない。ここまでで指摘は 9 件。複合条件を新しい件数として加算しない。

### 効率改善の検討順

実装上の反復回数と転送量から見た**計測の優先順位**で、実測による速度順位ではない。

| 優先 | 対象と理由 | 効果を判定する指標 |
|---|---|---|
| 1 | Windows の初回原本取得と連続 Preview。64 KiB ごとの起動・ファイル操作は写真サイズに比例。普通の Whole では多 MB 級 PNG の Base64、検査、連結、再復号が Draft にも反復する。固定 Scope より画像本体が大きい実測例がある。 | 取得から初画面までの時間、スレッド起動数、採用 1 枚あたりの要求・破棄数、MCP／HTTP bytes、復号時間、ピークメモリ |
| 2 | 大規模な Immich ライブラリでの連続 Export と Stack 管理。全 Stack の反復取得、Album の積に比例する除去、原本直前の二重詳細取得。高遅延環境では 1 より優先し得る。 | 1 件あたりの API 別回数・応答量、待ち時間、部分失敗率。認可・競合検出・各 ID の結果検査を維持 |
| 3 | サムネイルで使わない Scope と写真ごとの Native 起動・原本再取得、Docker の原本先読みと大型画像の GPU readback。利用形態で寄与が変わる。 | 生成 1 枚あたりの原本・Scope bytes、起動時間、生成待ち、GPU→CPU 待ち、Histogram 算出時間 |
| 後回し | MAG や表示切替の描画微調整、既に集約される要求のさらなる最適化、純正スコープ化・patch 再設計。現在の証拠だけでは費用対効果を示せない。 | 実機で繰返し再現できるボトルネックがある場合に見直す |

### 証拠と未確認事項

- **今回実施**　Git 基準・履歴差分、文書・実装・既存テスト・Issue・上流固定版の静的照合、3 ファイルの SHA-256、A-1／B-1〜3／C-1 の限定検証。実行は指定 Windows venv の Python 3.14.5、作業場所 backend、インメモリの代役と MockTransport に限定した。B の初回は最後の fixture 引数名が誤っていたため、修正した検証入力で再実行し、RAW 名を 2 回の詳細取得で統一した。いずれも製品テストの合格件数には含めない。
- **再利用**　A 記載の実 EXE・Frontend・Backend の移植記録、ユーザーの通常操作、v3.3.3 の既存 Album 事例。`tests/test_lightcraft_v020_thumbnail_live.py:34–116,125–202` は保存設定、出力、元 bytes 不変、一時出力の回収等を検査する。旧版名のファイルでも移植記録の実行対象。実 Immich の全登録経路を検査する試験ではない。
- **未実施**　今回は監査文書だけのため製品テスト・型検査・build の再実行、Native 再構築、配布 Docker smoke、NAS、ブラウザー・Windows 操作を行っていない。実写真・本番 Immich・DB への変更、旧環境の整理もしていない。プロセス強制断、共有権限の実変更、ネットワーク遅延を含む性能測定は未確認。
- **独立レビュー後の受入候補**　隔離環境で旧 run の再生成抑止、RAW 予約不可、競合時の Tag と Album の実所属不変、通常と診断の起動先、古いタブと再起動後の表示を優先する。Windows 実機では RAW／JPEG の写真往復、Crop と WB の位置、比較・特殊表示解除後の Scope、保存失敗と再開。Docker では JPEG の GPU／CPU 切替と保存・登録、信頼できる接続元への限定を確認する。本番写真を検証材料にしない。

**総合判定は FAIL。** v0.24.0 の既存接続実績は有効だが、原本保護の例外と意図しない外部変更を模擬境界で確認した。通常経路の単体合格だけでは出荷可と判断できない。製品修正や最適化には着手せず、Dot／ユーザーによる独立レビューを待つ。

## E　修正工程と独立レビュー記録（2026-12-26）

ここまでの A〜D は監査実施時の基準 `6c04cff149dba1cc9b274e34865fe01f4013a79b` に対する記録であり、初回の指摘・判定を履歴として維持する。以降は対応状況を次表と工程別記録に反映する。各工程で実装・検証・Commit／Push、Dotによる独立レビューを行い、修正範囲外や未確認事項は残す。修正途中の個別PASSは総合監査全体のPASSを意味しない。

### 対応状況

| ID | 初回重要度 | 対応状況 | 対応方針・確認事項 |
|---|---|---|---|
| A-1 | High | 修正・独立レビューPASS | 凍結engine不一致を取得前に拒否。3中断状態で生成・登録0件、適合itemの復旧を確認 |
| B-1 | High | 修正・独立レビューPASS | 承認済み仕様変更。RAWも明示予約と確認で通常Trashへ移動。COVER・元所属・解除検査とAlbum保持を確認 |
| B-2 | High | 修正・独立レビューPASS | 既知の重複先所有競合をTag／Album書込み前に拒否、後発競合はStack書込み直前にも照合 |
| B-3 | High | 修正・独立レビューPASS | 既知の解放依存不成立を先行Album書込み前に拒否、依存元・先への伝播と独立操作の継続 |
| B-4 | Medium | 修正・独立レビューPASS（B-4a残存リスクをユーザー承認） | Retry／再起動の再送防止を静的確認。Queue解除・Undo後の新規出力に伴う重複は許容 |
| C-1 | High | 修正・独立レビューPASS | 診断ごとに新規プロフィール。同一接続先でも通常runの復旧・登録0件を確認 |
| C-2 | High | 修正・独立静的レビューPASS（開発版NASで許可・拒否確認） | 両Docker版で接続元CIDR必須。nginxの許可・403を確認。開発版NASの許可・拒否を確認。配布版・他の接続経路は別途確認 |
| C-3 | Medium | 修正・独立レビューPASS | プロフィール変更後の旧タブからの保存を防止 |
| C-4 | Medium | 修正・独立レビューPASS | 終了・再起動でのサムネイル更新予約消失と古い公開画像の残留を防止 |

初回 Critical 0／High 6／Medium 3／Low 0。独立静的レビューはHigh 6件・Medium 3件の全9件完了。B-4aはユーザーが残存リスクとして承認した。**修正後の総合判定は条件付きPASS（2026-12-27）**。初回のFAILは履歴として維持する。配布DockerイメージのBuild／Smoke、実環境の受入確認は未実施のため、本判定は配布リリースの承認ではない。

### 第1段階：B-2・B-3修正と独立レビュー

実装Commit [`e70bf05b68eaa31d42335b85aad608ddd5182fcc`](https://github.com/Ikuo-310/genzoroom/commit/e70bf05b68eaa31d42335b85aad608ddd5182fcc)（親 `7dbb201111edfa4d24de8e7637e2fc42c5f6d407`）。Codexは関連Backendテスト5ファイル計261件成功、差分チェック成功、実リモートHEAD一致、worktree cleanと報告した。

DotはGitHub上で実リモートHEADと差分7ファイル（Backend実装2・テスト2・文書3）を確認し、変更後の制御フロー・追加テストを独立に静的照合した。

- B-2：重複Upload後の `checked_stacks()` がTag／Album前に元・出力の隔離と所有、元StackのID・メンバー集合・primaryを検査する。既存の書込み後再検査も維持。追加テストは既存／Upload中の別Stack競合、隔離、構成・primary変更、後発競合、同一Stack再開を区別し、拒否時の実所属不変・Upload以外の書込み0件を確認する。
- B-3：既存所有者の解放計画がない操作を事前にblockedとし、接続した移動元・先に不成立を伝播する。最終所属の重複を許さない既存batch検査、正常な循環移動、実際の解放結果による最終判定を維持。追加テストは別Stack所属、依存再編、移動先不成立時の移動元DELETE抑止、無関係な操作の継続と実Album所属不変を確認する。

両指摘の対象範囲は独立静的レビューPASS、追加Findingなし。検査と外部API書込みは非原子的であり、後発競合、Album処理・解放の途中失敗による部分変更は残り得る。既存の部分成功に関する記録を維持し、無条件の自動削除・復元を行わない。Dot自身によるテスト再実行、実写真・本番Immich・ブラウザーでの操作は未実施。

### 第2段階：A-1・C-1修正と独立レビュー

基準 `4a38655e`。Python 3.14.5 で Windows 起動・Storage・Export・Recipe／History 関連524件を選択。初回522件合格。RAWリセットのDB失敗テストは期待503に対し502、単独再実行で合格（初回原因未特定）。Smoke用SQLite検査はサンドボックスの一時パスの `#` でURIを開けず、通常の一時領域で単独合格。実資格情報テスト1件を除外。`--check-runtime` のオフライン・非永続性も確認。実アプリ起動、本番Immich、実写真、配布物での手動検証は未実施。独立レビューは以下に記録する。

実装Commit [`5cf6f03182e250d8f5f4ece9ea0c7cabc43da446`](https://github.com/Ikuo-310/genzoroom/commit/5cf6f03182e250d8f5f4ece9ea0c7cabc43da446)。Dotは実リモートHEAD、親基準からの変更10ファイル（実装3・テスト2・文書5）と追加テストをGitHub上で静的照合した。

- A-1：`current_export_engine()` で現行manifest由来のengine version／commitと既存のNative settings schemaを一元化し、通常のExport選択・サムネイル状態参照と凍結itemの復旧に共用。原本取得前のengine不一致拒否を確認した。追加テストはwaiting／encoding／registeringと4 identity項目の組合せ12件を含み、不適合itemの生成・登録なし、同run内の適合itemの成功、旧Recipe／History／凍結記録の保持と明示Retryを検査する。
- C-1：認証後の診断／手動起動で毎回 `secrets.token_hex(32)` による新規profile IDを採用し、通常起動の決定的IDを維持。既存の保存先検証と起動経路を再利用する。追加テストは管理下／手動の各モードについて、通常と同一接続先での独立DB・キャッシュ、空Queue、通常run不変、復旧・登録0件、連続起動のID分離と保存済み資格情報維持を検査する。

両指摘の対象範囲は独立静的レビューPASS。既登録か不明な過去のImmich出力を自動削除しない。診断データは終了後も残るため、今後の容量整理では診断専用の識別・安全な整理方法を検討する。機械的なprofile削除は行わない。RAWリセット検査の初回失敗は単独再実行成功であるが原因未特定として残す。Dot自身のテスト再実行・実機起動は未実施。

### 第3段階：B-1・C-2修正と独立レビュー

基準 `85552b6f`。Frontend関連244件、TypeScript、production build合格。Python 3.14の関連376件は修正後の対象再実行を含め合格。既存のキャッシュ検査はSSEの明示的な `proxy_cache off` まで拒否したため、キャッシュ有効化を検出するよう修正した。開発・配布のCompose展開、両Immich network override、配布Smokeのシェル構文を確認した。

WSLの一時領域で非root nginx 1.30.9を使用。起動スクリプトの出力先とnginxのパス、worker数、待受をテスト用に変更し、両構成で `nginx -t`、IPv4／IPv6の許可元のUI応答、許可外の各11経路（UI・API・画像・SSE・長時間処理等）の403、転送ヘッダー偽装、Smoke追加分の拒否検査を確認した。Dockerデーモン停止中につきイメージビルド・コンテナ起動・実ブリッジ経由の疎通と配布Smoke全体は未実施。CIと実環境での確認を残す。NAS・実写真・本番Immich・ブラウザーは未使用。独立レビューは以下に記録する。

実装Commit [`f7e7cf6ac5a19138bdfb7b82796449b740c1fe2e`](https://github.com/Ikuo-310/genzoroom/commit/f7e7cf6ac5a19138bdfb7b82796449b740c1fe2e)。Dotは実リモートHEAD、親基準からの30ファイルの変更、Frontend・BackendのTrash契約、Docker起動とnginx設定、回帰テスト、導入文書をGitHub上で静的照合した。

- B-1：ユーザー承認の仕様変更。Frontendの `canReserveStackTrash` とBackendの `asset_state` からRAW固有条件のみ解除した。元所属・非COVER・明示予約、最新Asset状態と解除結果の検査、`force: false`、Album所属の保持は維持。RAW分類・現像方式・原本直接編集の禁止に変更なし。AGENTS.mdの該当規則と関連説明も更新された。
- C-2：開発・配布Composeで同じ `GENZOROOM_ALLOWED_CIDRS` を必須とし、両imageが共通の `frontend/nginx_start.py` を起動時に使用する。CIDRの厳密な検証・正規化、重複／隣接範囲の集約後の全域拒否、未設定／不正値時の起動拒否、非rootでの設定生成を照合した。両nginxはsocket接続元で判定する `geo` とserver段階の403を共用し、個別locationや転送ヘッダーによる例外は設けない。開発版Backendは公開portなし、配布版Backendはloopback。設定変更は再ビルド不要で再作成時に適用する。

対象範囲は独立静的レビューPASS。Codexの関連テスト・WSL nginx検証とDotの静的照合を区別する。実Docker imageのbuild・起動・配布Smoke、NASでの許可元／拒否元の識別は未確認のため、実配備の受入を別途確認する。開発版ではCIDRの内容検査をFrontend起動時に行うため、不正値でFrontendが停止しても独立したBackendは起動し得る。既存Exportの状態は再作成前に確認する。NATによって複数端末が同じ接続元に見える環境では上流の制限が必要であり、外部公開時は認証と直接経路遮断が利用者の責任となる。Dot自身のテスト再実行・デプロイは未実施。

**開発版DockerのNAS実配備確認（2026-12-26、ユーザー報告）：** PortainerのGit管理画面で `52d0d4b`（main）と `docker-compose.yml`、アプリの接続情報でBackend接続済み・Immich v4.0.1接続済みを確認。許可されたLANのPCからUIにアクセスでき、FrontendコンテナのConsole内から `http://127.0.0.1:3190/api/health` にwgetで接続した結果、許可リスト外の接続元にはHTTP 403 Forbiddenが返った。これは開発版の実配備での許可・拒否の確認であり、両サブネットの全端末、IPv6、外部プロキシ経由、配布用単一imageの網羅的な検証ではない。Dot自身によるNAS操作は行っていない。

### 第4段階：C-3・C-4修正と独立レビュー（B-4は継続課題）

- C-3実装Commit [`ce11a5926174a8d9fa18c2ddf81e5b8a0af1ec39`](https://github.com/Ikuo-310/genzoroom/commit/ce11a5926174a8d9fa18c2ddf81e5b8a0af1ec39)（親 `313b526c62a4872cb07dea5e081c86e2ff3c7c12`、13ファイル）。Codex記録ではFrontend 167件、Backend 112件と41サブテスト、型チェック・ビルド合格。Dotは `edit_profile_scope()` が設定済みprofile IDから導出する値をGETヘッダーで返し、PUT時にDB／scheduler処理より前に照合すること、Frontendが最初のscopeを固定し、再取得・写真切替・saveId再送で別profileへ付け替えないことを確認。別URL・別ユーザーの未登録／同一revision・欠落scopeの拒否、元プロフィールでの同一saveId再送、UIのprofile_changed案内の回帰を静的照合した。これは古いタブの誤保存防止であって認証ではない。
- C-4実装Commit [`98ba5cfd7e78cea51a13dd92d2314979c051a85d`](https://github.com/Ikuo-310/genzoroom/commit/98ba5cfd7e78cea51a13dd92d2314979c051a85d)（親 `ce11a5926174a8d9fa18c2ddf81e5b8a0af1ec39`、12ファイル）。Codexは関連173件合格を記録。DotはV2ヘッダーに生成元Recipeの指紋とpublic UUIDを画像bytesと同じ一時ファイルに保存し、既存の原子的な公開手順を維持することを確認。公開状態照会時に要求された編集済み・既存画像あり・生成状態なしのAssetだけを比較し、旧V1または指紋不一致を一度予約する。JPEGのcurrentRecipe、Nativeのidentityと設定を指紋とし、Historyのみの変更やrevision更新を直接の再生成条件にしない。既存のmutation lockによる旧生成破棄、Reset、最後の成功画像の維持、反復pollによる予約延長を防ぐ条件、JPEG／Native各5条件の再起動テストを静的照合した。容量整理イベント待ちのテスト修正は公開後に行う非同期prune通知を待つもので、製品処理の検査を取り除く変更ではない。

両Commitの実リモートと連続する親基準、限定変更範囲を確認し、C-3・C-4の独立静的レビューはPASSとする。Dot自身でテスト再実行や実機ブラウザー・Docker再起動検証はしていない。B-4はCodexがUpload応答不明と出力ID取得後の失敗の区別を調査中、利用制限により停止した。現行実リモートにはB-4の確定修正はない。ローカルの途中変更の有無は次の開始前に確認すること。総合判定はB-4が未確定のためFAILを維持する。

### 第4段階：B-4独立レビュー（2026-12-27）

実装Commit [`39eca89a9c14ae9df7f17e8831a45e18d22b2ed7`](https://github.com/Ikuo-310/genzoroom/commit/39eca89a9c14ae9df7f17e8831a45e18d22b2ed7)（基準 `11783cb8e34c4a0f365f5f46e1e3b839c978c7d2`、21ファイル）。Dotは実リモートHEADと比較差分、関連するQueue・Runtime・Registrar・UI・DB移行・Smokeの実装および回帰テストを静的照合した。SQLite v10の送信前記録・応答後ID確定、worker所有権と外部POSTの順序、同一Queue／凍結内容／時刻の照合、原本・既存出力のハッシュ／出力サイズ／生存・所有者／Stack照合、B-2のTag／Album前の再検査、成功時のQueue削除に伴う記録削除を確認。JPEGの時刻再利用は維持。模擬通信16ケース、Backend 571件、Frontend 122件、型チェック・ビルド、Smoke内SQL個別実行はCodexの報告であり、Dot自身の実行ではない。

**追加指摘 B-4a：Queue解除・Undoによる未確定記録の消失（Medium、静的確認）。** `backend/edit_store.py` 229・545–556行で既知／不明のUpload記録はQueue削除に連動して消失する。これは明示的な新規出力のために必要な操作だが、`frontend/src/useExportManagement.ts` 224–263行は失敗itemを警告なしに解除し、同315行のUndoは通常enqueueで新Queueを作る。その結果、Undoで元に戻したつもりでもUpload状態は消失し、通常Startで警告なく再生成・再送し得る。GalleryPage.tsx 1153・1200・1237行とAnshitsuPage.tsx 290行にも直接解除経路がある。現行の警告はStart／Retry確認に限られ、解除・復元前には表示されない。既存出力がある場合の重複が発生し得るため、通常のQueue解除と既知／不明Upload記録の明示破棄を区別し、後者は事前に日英で警告・確認する。Undoで記録を失った通常Queueを暗黙に復元しない（当該itemをUndo対象外にする等、既存通常QueueのUndoを維持する最小の方法）。複雑な復旧機構や自動削除は追加しない。再現テストは隔離DB・模擬通信で実施し、既知／不明、解除キャンセル、明示解除、新規出力、通常QueueのUndo、各UI経路を確認する。

B-4は本来のRetry／再起動防止処理を静的確認した。上記の解除・Undo経路については当初レビュー保留とした。

**ユーザー判断（2026-12-27）：** 発生する条件が限られ、再出力は別ファイル名の追加出力となるため重複を許容する。発生頻度の実測はしていない。意図した新規出力の通常のTag／Album／Stack登録（COVER更新を含む）は行われ得るが、この経路で元写真を上書き・自動削除する修正は行わない。B-4aの提案は採用せず、追加実装・追加テストは行わない。既存のRetry警告と送信記録の仕様を維持し、B-4aを承認済み残存制約として記録する。B-4独立静的レビューはPASS、初回9指摘すべての対応判断を完了とする。実機・本番Immich・NAS・配布Docker全体のSmokeは未実施。外部API間の厳密な一回性は保証しない。

### 後続工程の進め方

B-4は `11783cb` から再開し修正済み・独立レビュー待ち。関連Backend 571件（Export 305件、旧版移行1件、Storage・Recipe・History 265件）、Frontend 122件、型チェック、ビルド合格。旧版移行fixtureはv10の表を除外するよう修正。配布Smoke内のSQLは隔離DBで個別実行し合格。Docker全体、実機、実Immichは未検証。Dot独立レビューでB-4aを追加指摘したが、ユーザーが残存リスクを承認したため追加修正なしで確定した。総合監査の修正工程は終了する。配布版のリリース前に、現行profile別の保存先・SQLite v10・必須CIDRを反映した配布検証手順を整え、正確な候補イメージのCI Smokeと別Storageでの実配備受入を確認する。Preview等の性能最適化は別工程とし、実装範囲は各着手前にユーザーと確認する。

Immich v4.0.0の上流ソースもDotが追加静的照合した。[RAW分類一覧](https://github.com/immich-app/immich/blob/v4.0.0/server/src/utils/mime-types.ts) のraw mapの拡張子集合はv3.3.3と同じ。Immichの内部分類をそのままGenzoRoomのRAW保護条件とみなさない。また [Stack controller](https://github.com/immich-app/immich/blob/v4.0.0/server/src/controllers/stack.controller.ts) ではPATCHが現行標準、従来のPUTも同じupdate処理へ委譲する互換経路として残り、v5で削除する旨のTODOがある。今回の修正ではPUT→PATCH移行を行わない。v4系の実サーバー全APIの互換性・競合条件は網羅的に検証していない。旧バージョンでの検証結果は履歴として残す。

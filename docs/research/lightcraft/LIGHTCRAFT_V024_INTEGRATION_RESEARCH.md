# LightCraft v0.24.0 追随の事前統合調査

**判定：直接移植の設計は可能。正式パッチの削除・置換、製品への切替は保留。** この文書は開始時の main に対する静的調査と後続工程の提案である。現行の運用契約を変更しない。

最初に確かめるべき点は、実際に表示した画像の座標を取り出せること、同じ写真の設定を保存して復元できること、閉じた写真だけを安全に退役できることの三つ。v0.24.0 の標準 MCP だけではこの一連の操作は完結しない。一方、Waveform と Vectorscope の集計、WB の採色には独自実装を減らせる余地がある。

- **移植の基準線**は通常 Whole の画像と三つのスコープを一括採用する現行経路。先に接続の差を切り分け、速度改善やグラフの仕様変更を移植成功の前提にしない。
- **最適化の第一候補**は、表示する Whole の画素から必要なスコープだけを純正関数で作り、画像と一緒に渡す方式。切替の遅延を許容できるか、純正の格子と現行 UI が合うかを先に比較する。画面外の Desktop の処理を移植しても MCP の待ち時間が減るとは限らない。
- **先に直す必要がある接続点**に、Region probe の版固定、Resident 退役時の Engine 呼出し、実描画 Frame の伝播経路、MCP の入力検査と保存先検査がある。中間版を順に導入する理由は見当たらない。

## 1. 基準と根拠の読み方

| 項目 | 確認値 |
|---|---|
| [GenzoRoom main](https://github.com/Ikuo-310/genzoroom/tree/13ab0a4af2142f10dc94cacf3f38677b3552497e) | `13ab0a4af2142f10dc94cacf3f38677b3552497e`。開始時のローカル main、実 origin の HEAD と refs/heads/main が一致。作業ツリーは clean |
| [LightCraft v0.20.0](https://github.com/storytold/lightcraft/tree/192ff72923c39e6623f2c7ff67ab3a119deb8071) | `192ff72923c39e6623f2c7ff67ab3a119deb8071`。現行 manifest と公式 tag が一致 |
| [LightCraft v0.24.0 正式版](https://github.com/storytold/lightcraft/releases/tag/v0.24.0) | `3fce8cc399e982319f362c7d819221fd1b379562`。公式 tag、独立 checkout の HEAD、workspace 版を照合。nightly やリリース直前の main は使用していない |
| [manifest](../../../native/lightcraft/manifest.json) と [唯一の managed patch](../../../native/lightcraft/patches/0001-v0.20.0-whole-frame.patch) | `0001-v0.20.0-whole-frame.patch`、SHA-256 `bf4f348a545c83d46e3c80daa747aa8b0212479df558490441a3256946d36b4a`、20 targets・47 hunks・+1,904／−45、開発出力 `target-p1a-histogram` |
| 現行 Native 契約 | 2 は `geometryDescriptorContract`、`waveformContract`。1 は `wholeFrameContract`、`cropEditContract`、`beforeAfterContract`、`draftContract`、`regionContract`、`wbContract`、`pointColorRangeContract`、`sharpenPreviewContract`、`headlessResidentContract`、`histogramContract`、`vectorscopeContract` |

[開発指示](../../../AGENTS.md)、[更新ガイドの冒頭と責務索引](UPDATE_GUIDE.md)、[恒久統合契約](LIGHTCRAFT_INTEGRATION_CONTRACT.md)、[現行アーキテクチャ](../../architecture.md)の Windows common、Current LightCraft、Headless Resident、Current RAW Scope、Scope 操作の各節を優先した。[v0.20 移植記録](LIGHTCRAFT_V020_UPGRADE_PLAN.md)、[旧依存監査](LIGHTCRAFT_DEPENDENCY_AUDIT.md)、[Adaptive](RAW_ADAPTIVE_PREVIEW_DESIGN.md)、[Region](RAW_REGION_PREVIEW_DESIGN.md) は背景資料。旧 0002／0003、P1 の暫定契約、StageCache 診断、旧 Histogram header、単独 Recipe 保存 API を現行要件に含めない。調査時点に同目的の v0.24 文書はなかった。

### 実施した確認と限界

公式リポジトリを現行 checkout・resolver 候補外の独立した `.tmp/research-lc024-3fce8cc` に用意した。以降の上流パスは [この固定ツリー](https://github.com/storytold/lightcraft/tree/3fce8cc399e982319f362c7d819221fd1b379562) 基準、GenzoRoom のパスは上記開始 HEAD 基準。行番号は目印で、移植単位は関数と契約である。

1. `git ls-remote`、タグ間の祖先関係、[累積差分](https://github.com/storytold/lightcraft/compare/v0.20.0...v0.24.0)を確認。両端の `git diff --shortstat` は 1,547 ファイル、+432,091／−81,887。うち `crates/mcp` は 13 ファイル、+2,868／−197。[リリース記録](https://github.com/storytold/lightcraft/blob/3fce8cc399e982319f362c7d819221fd1b379562/docs/whats-new.md)とマージ差分を手掛かりに、対象経路を最終ソースまで追った。全変更行の監査は行っていない。
2. パッチの実ハッシュ、対象順、`@@` 数、`git apply --stat` を照合。隔離先の別 index に旧 SHA の tree を読み、`git apply --cached --check` は成功。新 SHA の clean tree に対する `git apply --check --verbose` は下表の **12 対象**で失敗。いずれも適用していない。文脈が合う対象にも型・意味の互換性保証はない。
3. ここまでが実行した Git・ファイル確認。以下の「現行」「上流」はソース、契約、テスト定義から読んだ事実。「候補」「期待」は推論である。ビルド、Native プロセス起動、probe、写真の現像、製品テスト、実機操作、実測は未実施。過去の合格記録を新バイナリの証拠に流用しない。

## 2. パッチをどこまで減らせるか

**標準で代替候補**は上流の関数または公開 API をそのまま使える単位。**薄い接続パッチが必要**は処理本体があり、要求や結果の取り出しだけが足りない場合。**現行責務を維持**は GenzoRoom が依存する振る舞いを接続側で引き続き保証する場合。**追加検証が必要**は実描画や型変更の影響で代替範囲がまだ決まらない場合。分類は今後の作業仮説で、パッチ廃止の承認を意味しない。

### 2.1 全対象と hunk の対応

`crates/` を省略。括弧内は対象内の hunk 数。「失敗」は上記の無変更チェック結果。「通過」はそのファイルに適用エラーが出なかったことだけを示す。

| 対象 | 文脈 | 分類と v0.24 での処置 |
|---|---|---|
| `Cargo.lock` (1) | 失敗 | 追加検証が必要。MCP の descriptor 用 sha2 を新 lock に解決し直す |
| `engine/src/cmd/develop.rs` (2) | 失敗 | 薄い接続パッチが必要。WB 候補と command 登録。純正の新しい採色を共有する |
| `engine/src/lib.rs` (1) | 通過 | 現行責務を維持。transient 限定の退役、参照破棄。挿入できても旧 `apply_through` 呼出しは不適合 |
| `engine/src/media/quick.rs` (1) | 通過 | 追加検証が必要。QuickJob の代替画像に実 Frame を捏造しない |
| `engine/src/media/render.rs` (4) | 失敗 | 現行責務を維持。cache、代替画像、画面用の空画像と通常の実結果を分ける。増えた生成箇所も確認 |
| `engine/src/slide_title.rs` (1) | 通過 | 追加検証が必要。TitleCompose の構築箇所は返却型変更時だけ追随 |
| `engine/src/tests.rs` (1) | 失敗 | 現行責務を維持。WB の active photo、範囲外、読み取り専用のテスト |
| `gpu/src/render.rs` (2) | 失敗 | 現行責務を維持。通常・deep に加え banded で最終出力の Frame を確認 |
| `mcp/Cargo.toml` (1) | 失敗 | 薄い接続パッチが必要。geometry ID の依存を workspace に合わせる |
| `mcp/src/headless.rs` (6) | 失敗 | 現行責務を維持。状態・初期化・import/release/retire と Whole／Region dispatch。描画部は標準 job に委譲 |
| `mcp/src/lib.rs` (1) | 失敗 | 薄い接続パッチが必要。追加 module 登録を必要なものに限定 |
| `mcp/src/preview.rs` (1) | 通過 | 現行責務を維持。`canonical_crop` と `frame_metadata`。上流の原寸情報の適用範囲は要検証 |
| `mcp/src/region_schema.json` (1) | 通過 | 現行責務を維持。標準 MCP に plan/render の schema がない |
| `mcp/src/tests.rs` (4) | 失敗 | 現行責務を維持。Resident、WB、schema marker、Whole・特殊表示・Region・scope の応答 |
| `mcp/src/tools.rs` (13) | 失敗 | 薄い接続パッチが必要。tool 定義・ヒント・引数転送・dispatch・応答組立。標準の型検査、path 保護を残す |
| `mcp/src/vectorscope.rs` (1) | 通過 | 標準で代替候補。密度計算は `Vectorscope::of`。格子・倍率・pack は別判断 |
| `mcp/src/waveform.rs` (1) | 通過 | 標準で代替候補。集計は `Waveform::of`。旧共有走査と固定形式の去就は §4 |
| `pipeline/src/geometry.rs` (1) | 通過 | 追加検証が必要。`native_size_at` の原本 grid と上流の field／method の差を確認 |
| `pipeline/src/lib.rs` (3) | 失敗 | 現行責務を維持。`Rendered`、CPU、deep の実 Frame。新しい診断 render の生成箇所を含める |
| `ui-egui/src/render.rs` (1) | 失敗 | 追加検証が必要。synthetic fixture の型追随だけ。Desktop scheduler を移植しない |

新規ファイルの「通過」は同名ファイルがない場合にも起きる。例えば `preview.rs` の参照先がコンパイルできるかは別問題。複数機能が同じ `tools.rs` 等を変更するため、hunk 数を機能ごとに重複加算しない。現行 `build.py` はパッチ間での target 重複を拒否する。責務の分割をそのまま複数パッチへの分割にしない。

### 2.2 実描画と操作ごとの公開境界

根拠は上流 [media/session.rs](https://github.com/storytold/lightcraft/blob/3fce8cc399e982319f362c7d819221fd1b379562/crates/engine/src/media/session.rs#L149-L252)、[media/render.rs](https://github.com/storytold/lightcraft/blob/3fce8cc399e982319f362c7d819221fd1b379562/crates/engine/src/media/render.rs#L583-L679)、[pipeline](https://github.com/storytold/lightcraft/blob/3fce8cc399e982319f362c7d819221fd1b379562/crates/pipeline/src/lib.rs#L355-L375)、[GPU](https://github.com/storytold/lightcraft/blob/3fce8cc399e982319f362c7d819221fd1b379562/crates/gpu/src/render.rs#L908-L926)、現行パッチの `headless.rs`／`preview.rs`／`tools.rs`、[Backend の送信側](../../../backend/lightcraft_runtime.py)と[受信側](../../../backend/lightcraft_raw.py)。

| 責務・判定 | 上流で利用できる処理 | 不足する契約・移植判断 |
|---|---|---|
| After Whole・Full の基本画像 **標準で代替候補** | `render_preview(id?,max_side?,format?)` → `render_photo` → `ui.render` → `Session::render_now`。現在設定・Crop 適用、選択を変えない。既定 1024、helper で 16〜4096 | 標準は画像と寸法等だけ。GenzoRoom の通常要求は Frame と scope も必要。基本画像だけの一致で Whole 契約全体を廃止できない |
| Before／After、Draft／Full **薄い接続パッチが必要** | `cmd/before.rs::before_settings` は import または指定した Before に現在の crop と orientation を合成。`beforeAfter.setBefore({source:"import"})` は状態を返す。`render_job(id,w,h,before,apply_crop)`、`RenderJob::draft` がある | `render_preview` に `before`、`quality`、`include_frame` がない。現行の `run → accept` と、実際の kind／quality、Before の 16 桁 fingerprint と geometry を返す。Before を After にコピーして戻す方法は履歴や失敗時の設定を壊す |
| Crop 編集 **薄い接続パッチが必要** | 同 job の `apply_crop=false`。編集 command は §6 | `crop_edit:true`、After 限定、uncropped bitmap と Frame、`cropEdit:true` が必要。通常画像との取り違え、Preview による保存設定の変更を拒否。旧 `display_mode` 経路を新規要件にしない |
| Geometry **現行責務を維持** | `Plan.frame`、`Plan.full`、`Frame.view` がある。標準 `Rendered` は image／histogram／deep。Engine の `RenderResult.frame` は画面用 `ScreenFrame` | 出力 PNG に結び付く幾何 Frame が MCP にない。CPU `render_impl`、GPU `Output::Image` の実経路から返す。deep の `Rendered::from_deep`、banded の結合結果、`curve_input::finish`、cache hit・UI fixture の構築漏れを点検。画面テクスチャや仮画像で代用しない |
| Region **薄い接続パッチが必要** | `region_job`／`region_job_before` → `region_job_of`、`PixelWindow`。読取範囲が成立しない場合は `None` もある | MCP に plan／render がない。plan は全体の寸法、render は実 window と PNG。両方で同じ geometry と side／quality を検証。不能時は Whole を残し再試行ループを作らない |
| WB **薄い接続パッチが必要** | `develop.wb` と `develop.wbPick` は変更を伴う。`develop.wbSample` は読み取り専用だが現在 WB 適用後の RGB％と size | auto／pick の未適用候補、identity と適用時の History が必要。標準の計算を読み取り専用で取り出す。詳細は下記 |
| Point Color **薄い接続パッチが必要** | `cmd/color.rs` の `pointColor.pick`／`delete` は編集。`pipeline/src/visualize.rs::Overlay::PointColorRange` と `with_overlay` は一時表示 | `point_color_range_index` は 0〜7、存在・Color 有効を確認、After Whole／Region render のみ。`pointColorRangeIndex` は適用時だけ。plan、Before、Crop と混ぜない |
| Sharpen **薄い接続パッチが必要** | `visualize.rs` のグレースケール、`SharpenDetail`、`SharpenMask`。overlay は独立 key、view cache を外す | `sharpen_preview` は grayscale／detail／mask。After Whole 限定、`sharpenPreview` を照合。通常画像、Region、Point Color、保存・履歴へ漏らさない |
| Histogram **薄い接続パッチが必要** | `Rendered.histogram` は標準。後述の Lab や曲線入力とは用途が異なる | RGB／luma と total → samples の公開、marker、pack が必要。特殊 Whole の Native metadata と HTTP 本体を区別 |
| Resident **現行責務を維持** | `Session::memory_report`、`media::cache::release_cold_sources`、`forget`、標準 import は存在 | 使用終了通知、退役を伴う import、確定 ID と部分結果を一体で返す標準 helper は見つからない。単なる source 解放では Photo と履歴参照が残る |

**Geometry の注意点。** [上流 Frame](https://github.com/storytold/lightcraft/blob/3fce8cc399e982319f362c7d819221fd1b379562/crates/pipeline/src/geometry.rs#L20-L53) の新しい `native_size` field は縮小前の未 Crop 寸法で省略可。同名の `native_size()` はその source の oriented grid で Crop 後の大きさを返す。現行 `native_size_at(original_w,original_h)` は軸交換を含め、原本 grid に Crop を写す。前二者だけでは同等性は未確認。[既往調査](REGION_GEOMETRY_DESCRIPTOR_INVESTIGATION.md)に従い、proxy の丸めを ID に混ぜず、source、原寸、native aspect、向き、canonical crop、flip、座標を動かす warp を識別し、ゲインだけの周辺減光は除く。

現行 plan は写真情報から `Frame::with_lens` を作る。上流の実描画は `pipeline::plan` の profile／upright 解決と `frame_for` の実画像依存 CA・制約処理を通る。両者の一致を仮定しない。実 Whole と Region のずれが再現する場合は Native の実計画から必要な座標だけ共有する。Region の `frame.view` は要求の x/y・全幅高と照合し、切り出し寸法を画像と突合する。Backend `windows_raw_api.py::_region` の kind／quality／revision 別の公開 ID と Native ID の対応も残す。公開 ID をそのまま別写真や別世代へ返送しない。

**WB の注意点。** 更新ガイドの責務表には `Frame::wb_source_point` とあるが、正式 patch の geometry hunk は `native_size_at` のみ。実際は Frontend の `rawTargetPoint` が表示から oriented source へ逆変換し、`wb_candidate` が Thumb の向きを反映して 5×5 を読む。[上流 develop.rs](https://github.com/storytold/lightcraft/blob/3fce8cc399e982319f362c7d819221fd1b379562/crates/engine/src/cmd/develop.rs#L1033-L1116) は pick に `wb_source_now(id,true)`、`wb_sample::actual_side`／`sample_point_with` と `auto_wb`、auto に Thumb と `negative::positive` を使う。既定の pick は 2560 px 基準の 25、指定は奇数 5〜101。旧固定窓を複製せず、候補では学習を抑える `wb_source_now(id,false)` 等を検討。初回 decode 前後でも settings と History が不変かテストする。従来の [WB 記録](WB_NATIVE_CONTRACT.md)より現行 `raw_white_balance.py` の schema・text fingerprint・echo 照合を優先する。

**Resident の注意点。** [現行設計の P2-4](FILMSTRIP_SESSION_OPTIMIZATION.md)では保存 checkpoint、画像処理、応答 lease 完了後に release。閉じた写真の選択を外し再利用可能にする。Native が圧迫時に解放済みの非 active 候補を選び、退役時は transient 限定、選択中・interaction 中・永続 library を拒否する。現行の `app.memoryBudget({mb:1024})` はセッションの総予算で、StageCache の指定ではない。`memory.rs::MemoryReport` の budget、cache_budget、engine_bytes、catalog は別量。退役の旧呼出し `apply_through(op, Catalog::apply)` に対して[新版](https://github.com/storytold/lightcraft/blob/3fce8cc399e982319f362c7d819221fd1b379562/crates/engine/src/lib.rs#L1474-L1494) は invalidate_reads と preserve_faces も受ける。新版のカタログ更新経路に合わせ、media、Before、selection、Undo／Redo、journal に退役済み ID を残さず他の写真を保持できるかを確認する。原本操作を含み得る Trash／削除 command への置換は不可。Backend は確定した ID のみ反映し、結果不明時に workspace と Session を再生成する。独自 LRU や固定枚数制限は設けない。

上流 `engine/src/import/types.rs::ImportReport` は imported／restored が ID 配列、duplicates と failed は別配列。現行パッチは先の二配列をまとめ、失敗・重複・先行退役の有無を status と errorCode に写す。退役後の import 失敗と、何も変更せず拒否した場合を同じエラーとして再送しない。原本コピーは Native が参照し得る期間、Backend の `RawSourceCache` が保持する。

## 3. Headless MCP の接続表

[CLI](https://github.com/storytold/lightcraft/blob/3fce8cc399e982319f362c7d819221fd1b379562/apps/lightcraft-cli/src/main.rs#L385-L435) の `mcp --headless --compact` を維持する。compact は既定、headless 明示は live 接続の選択を避ける意味がある。永続 library、GUI 接続、window 専用操作は不要。[server.rs](https://github.com/storytold/lightcraft/blob/3fce8cc399e982319f362c7d819221fd1b379562/crates/mcp/src/server.rs#L212-L248) の initialize は現行 `2025-06-18`、server 名 `lightcraft`、版は package 由来。通知後の `tools/list` と `tools/call` を照合する。

| 呼出し | 現行で依存する入出力 | 標準との差・検証点 |
|---|---|---|
| `command_run` | 文字列 id と object params → `engine.execute`。成功 object は text と structuredContent、配列等の形は別扱い | [tools.rs](https://github.com/storytold/lightcraft/blob/3fce8cc399e982319f362c7d819221fd1b379562/crates/mcp/src/tools.rs#L854-L908) の自動生成 `cmd_*` 用 repair をこの経路に期待しない。compact でも標準 command が呼べる。GenzoRoom の許可リストは維持 |
| import／選択／読取 | `library.select({ids,active,mode:"replace"})`、`photo.inspect({id})` の正整数 id・寸法・content_hash、`develop.get({id})` と `get_develop` | [Headless](https://github.com/storytold/lightcraft/blob/3fce8cc399e982319f362c7d819221fd1b379562/crates/mcp/src/headless.rs#L152-L189) と `cmd/query.rs` を参照。生の設定 text と structuredContent の一致、未知の追加情報、選択先を実応答で確認 |
| `render_preview` | 数値 id、max_side、format=png と §2 の追加引数。通常は image、JSON text、Waveform text、Vectorscope text の順。metadata と structuredContent の対応、非公開中間 field の除去 | 標準は image と JSON text の 2 content、structuredContent の outputSchema は幅・高さ必須、id／path は任意。独自引数は schema と転送の両方に追加。公開 `render_photo` の size／path、JPEG、screenshot に scope を混入させない |
| `render_region_preview` | id は十進文字列、region_contract=1、operation、target。共通 kind／quality／geometryId。plan は desiredLongEdge → nativeWidth/Height と fullWidth/Height を含む JSON。render は fullWidth/Height と window → PNG＋metadata | 標準にない。`_meta` の `genzoroom.geometryDescriptorContract=2`、Native schema と [Backend](../../../backend/raw_region_native_schema.json)、[HTTP schema](../../../backend/raw_region_schema.json) と [Frontend](../../../frontend/src/rawRegion.schema.json) の **二対**を個別に照合。HTTP の requestId、validRegion、context 等は別層 |
| `estimate_white_balance` | 十進文字列 id、wb_contract=1、operation=auto/pick、settingsFingerprint、requestId。pick のみ frame に kind／geometryId／maxSide／quality／x／y。応答は wbContract、identity、candidate の mode／scale／temp／tint | 標準にない。現行 helper は identity を検査して echo。fingerprint の再計算・revision の確認を行う Backend と、適用を確定する History の役割を維持 |
| `headless_release_photo`／`headless_retire_photo`／`headless_import_with_eviction` | 数値 id → released／retired。単一 paths → status、importedIds、retiredIds、該当時 errorCode。ok／rejected／partial_failure／unknown を区別 | 標準にない。直接 retire は Native 試験と区別し、製品 `_raw_headless` は release と import のみ許可。重複 path、ID 重複・交差、部分成功を検証 |

[tools.rs::check_args](https://github.com/storytold/lightcraft/blob/3fce8cc399e982319f362c7d819221fd1b379562/crates/mcp/src/tools.rs#L495-L616) は helper の型、必須、未知キー、配列等を検査し、違反が RPC invalid params になり得る。enum／oneOf／pattern／数値範囲は網羅しない。schema 表が `helper_tools(true)` 由来なので、`!has_ui` 限定の Resident は dispatch 側でも検査する。tool の `isError`、RPC error、切断・timeout、正常だが別 kind の応答を混同しない。[lightcraft_mcp.py](../../../backend/lightcraft_mcp.py) の上限と request id 照合を全 command 共通で緩めない。

`lightcraft_runtime.py::_raw_command` の 36 ID を上流 `engine/src/cmd` の文字列と照合し、35 件を検出。これは引数や実行成功の証明ではない。残る `photo.lensProfileInfo` は現行正式パッチにもなく、現行 Backend は非 transport エラーなら警告して続ける。`library.refreshLensProfiles`、`lens.databaseStatus`、`lens.downloadDatabase`、`photo.inspect` の存在だけでは同等の写真別表示を保証しない。旧 0003 を戻さず、現行の任意情報として扱う。

## 4. スコープを純正実装へ寄せる条件

### 4.1 どの画素を測るか

現行は [Scope 統合記録 §14〜16](SCOPE_INTEGRATION.md)、`backend/windows_raw_api.py::_preview_response`、[rawApi.ts](../../../frontend/src/rawApi.ts)、`AnshitsuPage.tsx::rawScopeData`、`ScopePanel.tsx`、`WaveformGraph.tsx`、`VectorscopeGraph.tsx` を照合。上流は [query.rs](https://github.com/storytold/lightcraft/blob/3fce8cc399e982319f362c7d819221fd1b379562/crates/engine/src/cmd/query.rs#L147-L303)、[raster/scope.rs](https://github.com/storytold/lightcraft/blob/3fce8cc399e982319f362c7d819221fd1b379562/crates/raster/src/scope.rs)、[UI の job](https://github.com/storytold/lightcraft/blob/3fce8cc399e982319f362c7d819221fd1b379562/crates/ui-egui/src/panels/scopes.rs#L360-L454)、[測定側](https://github.com/storytold/lightcraft/blob/3fce8cc399e982319f362c7d819221fd1b379562/crates/ui-egui/src/render.rs#L87-L169) を区別した。

- **標準公開 command** は `command_run` 経由の `photo.waveform`／`photo.vectorscope`。id、size（既定 512、64〜2048）、space、area、at、cells を受ける。`scope_query` は毎回 `render_job(id,size,size,false,true).with_space(...).run()`、`cache_source_read_only`。保存設定側の Crop 済み画像で、表示中の Before、任意の Draft、overlay、Region、ソフトプルーフへの指定はない。既定では要約のみ。cells=true で Waveform は counts と red/green/blue 各 counts、Vectorscope は gridSize と counts が付く。別呼出しで Whole の画素を指定する識別子はない。現行 Backend の許可リストにもない。
- **純正 Desktop** は専用の `Slot::Scopes` に長辺 512 の別 job を送り、interaction 中 Draft、表示編集・proof・space を反映。保持する ScopeFrame から選んだ plot を測り、測定待ちの間は同じ写真・色空間の直前結果も使う。Vectorscope は 1／2／4 倍も集計する。表示の考え方は参考になるが、GenzoRoom で直前の別 revision を新画像の測定として表示することは避ける。
- **推奨する接続位置**は現行パッチが通常 Whole の `rendered.image` を所有し、PNG にする前の地点。上流の `lightcraft-raster` は既に MCP の依存。そこで必要な関数だけ呼べば、同じ画素を使え、scope のための別現像・再 decode が不要になる。現行も同一画像で集計済みなので、短縮候補は不要な集計・転送・クライアント処理分に限られる。

| 種類 | 純正の機能と差 | 判断 |
|---|---|---|
| 通常 Histogram | `raster/src/histogram.rs` の RGB＋luma 各 256 u32、total。SDR の `of_srgb8` は面積で間引く。GPU にも histogram がある。`media/render.rs::develop_reporting` は HDR 編集時に SDR 画像と HDR 分布を返し得る | 純正集計を継続し metadata のみ接続。現行は samples と 4 配列を 4,100 B に pack。HDR の区間情報を失ったまま SDR と表示しない。対象入力で生じるか確認し、必要なら表示用 SDR 画素に純正関数を適用する案を比較 |
| Lab | `photo.labHistogram` は id／size／space、D65、L 101、a/b 各 256、total。選択 area 用の RGB Histogram ではない | 既存 RGB/Y の置換不可。追加 UI は保留 |
| Waveform | 現行は R/G/B/Y の順に列優先 128×64、低値から並べる飽和 u16 LE、幅不足時は列を複製。純正 `Waveform::of` は min(幅,256) 列×256 段、上が最大の行優先 u32。Y と RGB を同時生成し列合計・clip・上下限・色和も持つ | **集計は標準で代替候補**。直接 Uint16Array と解釈できない。新しい配列契約で幅、上下、列正規化、暗部・飽和を合わせる。Y Only は送信面を減らせるが関数内部の RGB 計算は残る |
| RGB Parade | 上流 `panels/scopes/waveform.rs::MODES` は Luma、RGB、R、G、B。独立 Parade はなく `tests/scope_tabs.rs` でも parade は不正値 | **現行 UI 維持**。RGB を三分割描画。追加計算・転送・専用 Native API は不要 |
| Vectorscope | 現行は 257² u32 LE、半径基準 0.625、中央 1 セル、75% 色標、123°、×5 は再描画。純正 `Vectorscope::of` は 160² u32、reach 0.6、上が +Cr、sRGB 肌色中心 127°、mean_color、skinShare 等。`zoomed_in` は測定範囲を変える | **集計は標準で代替候補**。偶数格子の中立点、色標・角度・半径・MAG の変換を一緒に決める。旧ガイドへの単純な引き伸ばしは不可。現行の緑の P98 対数濃度と ×5 操作は残し、×5 の解像感は別途受入 |
| Sampling | 現行 Waveform と Vector は幅最大 1024 の中央標本を共有、計 100 万以下、alpha 無視。純正 `for_each_sample` は約 100 万以下となる stride と行ずらしを使い透明画素を除く。二関数なら二走査 | 純正採用で旧 fixture のセル完全一致は期待しない。旧契約を名乗る間は既存回帰を維持。変更時は新版契約で向き、寸法、色標、既知の試験入力と UI を検証する |
| 色空間・範囲 | `with_space` は srgb／displayP3／adobeRgb／rec2020 を選択可能（scope query は ProPhoto を除外）。`engine/src/scope.rs::ScopeArea` は Crop 後の正規化 L,T,R,B。交差画素を含み `crop_with_bounds` は実測境界も返す。at は全体座標、範囲外は null | 最初は現行 sRGB。別空間の係数だけを sRGB 画素に当てない。範囲測定は独立の利用者選択が必要なため追随の条件にしない。表示高速化用 Region を自動で測定範囲にしない |

設定や画素を Backend／Frontend で再現像する案は採らない。集計だけ純正にして現行の描画補正・操作を残す。純正格子を旧格子に縮小すると、列やレベルの丸め、u16 飽和、色差平面の欠落が発生し得る。転送のための変換として採用する場合も意味の変更を明示する。代替の受入が済むまで旧集計を削除しない。

### 4.2 転送量と切替の選択肢

以下は **計算値**。密度のみ無圧縮、Base64 は `4 × ceil(bytes / 3)`、prefix・JSON・Histogram・PNG を除外。純正関数がこの binary を直接返すわけではない。

| 転送する密度 | bytes | Base64 文字 | 切替の性質 |
|---|---:|---:|---|
| 現行 WFM 4 面＋Vector | 329,732 | 439,648 | すべて即時。非表示分も常時集計 |
| 現行形式で WFM のみ／Vector のみ | 65,536／264,196 | 87,384／352,264 | 転送だけ選別すると共有走査の処理は残る |
| 純正 WFM 最大幅 Y のみ | 262,144 | 349,528 | RGB へ切替時に不足 |
| 純正 WFM 最大幅 RGB | 786,432 | 1,048,576 | Parade と共用。Y は別途必要 |
| 純正 WFM 最大幅 RGBY | 1,048,576 | 1,398,104 | WFM 内の操作は即時。現行 WFM の 16 倍 |
| 純正 Vector 1 格子 | 102,400 | 136,536 | 解像度と reach は変わる。拡大用の別格子は含まない |
| Histogram のみ、または density なし | 0 | 0 | 通常 Histogram の生成自体は標準描画に含まれる |

現行 HTTP は `application/vnd.genzoroom.raw-preview-v3`、`X-Raw-Png-Bytes` の境界で PNG、Histogram、WFM、Vector を順に分離。固定部 333,832 B、PNG 最大 17 MiB で合計 18,159,624 B。Native 行は Whole 24 MiB、Region render 13 MiB、一般 1 MiB、metadata 16 KiB、Whole probe stdout 26 MiB。**17 MiB の PNG は Base64 で 23,767,724 文字。純正 RGBY を足すと 25,165,828 文字で 24 MiB（25,165,824 B）を既に 4 B 超える。** 実際には envelope 等もある。標準 command の cells JSON も、最大幅 4 面 262,144 セルで数値と区切りだけでも大きく、object が pretty text と structuredContent に重複するため 1 MiB に収まる保証がない。

| 案 | 効果と費用 | 優先度 |
|---|---|---|
| 現行一括 | 新要求ゼロ。Draft・Before を含め固定費を毎回負担 | 移植の比較基準 |
| 表示中の種類のみ Whole に同梱 | Histogram 表示時は両走査不要、Vector 表示時は WFM 不要。WFM は Y／RGB／Parade の操作性を優先し一組で持つなら、解像度を限った pack や可逆圧縮と非圧縮時上限を要検討 | 第一候補。まず上限内の形式で比較。無条件の上限拡大を避ける |
| 同一 frame の不足分だけ後取得 | 画像再転送を省ける。Native に最終画像または測定用縮小画像と対応 token が必要。Before／After、退役、再起動での失効・メモリ負担が増える | 切替要求が多く、再描画待ちが問題になる場合だけ。縮小版は標本が変わる |
| 標準 command を別発行 | patch を最小化できるが再描画と直列待ち、別画素、JSON 容量の問題。カーソルごとならさらに増える | 独立した静止画測定や比較用。同期 Preview には採用しない |

選択方式の最小案は表示中の種類を次の Whole に同送し、静止中に不足分へ切り替えた場合のみ最新要求を一つにまとめて同じ表示条件で Whole を再要求する。要求中は操作を即反映し、未取得表示とする。測定待ちを許容できなければ一括方式を残す。旧 UI の「切替で要求なし」から変わるので、採用前に遅延と利用者判断が必要。Histogram はカーブ背景にも使うため、Scope 選択だけで外さない。サムネイル等、全く表示しない用途には明示的な省略が有効。

新形式なら manifest・receipt・tools/list marker と probe、MCP の content、Backend の decode、HTTP MIME／長さ・面種別・格子・型・並び、Frontend の `RawPreviewScopes` と parser を同時変更する。欠落と明示的な未要求を区別し、不正 payload を空の成功扱いにしない。追加の識別は既存の documentToken、asset／handle、generation、revision、kind、quality、geometry、画像の sequence、interaction 中の sequence に要求した種類を対応させる。単に revision が同じだけでは Draft 同士を区別できない。

**採用規則。** 画像と測定を一緒に公開。Before キーは表示可能な同じ Before を選び、Region 時も `selectRawRegionDisplay` の同じ側の Whole Surface に従う。Region のみの再描画で全画面分布を差し替えない。特殊 Whole（Crop／Sharpen／Point Color 範囲）は Native で Histogram metadata を残し 2 content、HTTP は PNG のみ。同一文書の After の直前通常 scope を保持し、それが空なら空。Curve、Targeted、Mixer、Point Color の Draft と Cancel 時の baseline、写真切替・終了時の破棄も画像に従う。`ScopePanel` のチャンネル、Y Only、WFM／Parade 共有 MAG、Vector 独立 MAG、Histogram Expanded、NumPad、`desktop/src/scope_menu.rs` の操作を継続する。

### 4.3 カーソルとカーブ入力

- **水平位置は低コストの採用候補**。純正 `panels/scopes.rs::marker` は測定フレームの `color_at` と実測範囲内の相対座標を使う。`scopes/waveform.rs::paint_marker` は x と Y または RGB の点を描く。GenzoRoom でも表示 Whole の Crop 後の相対 x を使える。Parade は各区画に写す。WB 用の原本への逆変換を重ねない。領域外、写真切替中、別 frame の保持中は隠す。
- **信号レベルと色位置は別途検証**。純正は `luma_in`、`chroma_in` と `scopes/vectorscope.rs::paint_marker` を使用。密度だけから特定の座標の色は復元できない。表示と同じ Whole の decode 済み sRGB 画素を必要時だけ読み、表示用座標へ写す案を先に試す。WebView の色変換、画素読出し待ち、MAG 時の位置を確認する。Region の高精細画素や一時 overlay の色を Whole 分布の点として混ぜない。正確に対応できなければカーソルの水平位置を示す縦線だけを残し、色の点は保留する。pointer move ごとの MCP は不要。
- **カーブ入力は有力だが別契約**。現行 `RawPointCurveControls` は現像後 Histogram の master=Y、他は該当 RGB。[純正 curve_input.rs](https://github.com/storytold/lightcraft/blob/3fce8cc399e982319f362c7d819221fd1b379562/crates/pipeline/src/curve_input.rs#L16-L99) は Crop 全体・最大辺 256、選択曲線より前だけを反映、float から bin 化する。V18 以降は曲線段階の ProPhoto 原色系で、出力画像の分布とは異なる。上流 `cmd/color.rs::targeted` もこの段階を参照するが Histogram は返さない。Desktop は `thumb_job().with_curve_input(...)` と専用 slot を使う。MCP に選択チャンネルの分布を返す薄い接続が要る。パネル表示時だけ低優先で取得し、写真・設定・チャンネル変更後の遅着を破棄。純正 key を使える場合だけ手前の設定が同じ間に再利用し、GenzoRoom に現像順序を実装しない。Before 表示・Cancel 時の扱いと追加待ちを確認するまでは現行の背景を維持する。

## 5. Preview 基盤の再評価

### 5.1 主要 PR の到達範囲

SHA は固定履歴内の merge（必要に応じ実変更 commit）を示す。PR の効果を Headless で実測した値ではない。

| PR・変更点 | ソース上の境界 | GenzoRoom への判断 |
|---|---|---|
| [#6398](https://github.com/storytold/lightcraft/pull/6398) `b4c77d190` | `ui-egui/src/region.rs`、`panels/detail.rs` と `panels/detail/window.rs`。mouse pan 中に既存 window を写真上の位置に保ち、停止後 0.25 秒まで再計画を保留。window GPU エラー処理も変更 | Desktop の操作。MCP に pan 状態はない。小移動の再利用は現行にもある。範囲をまたぐ移動時だけ改善余地 |
| [#6339](https://github.com/storytold/lightcraft/pull/6339) `5b7a93fbf` | GPU `to_texture` で histogram と全解像度の未書込数をまとめて readback | 画面用。PNG に必要な画素の読出しや stdio 転送は消えない |
| [#6638](https://github.com/storytold/lightcraft/pull/6638) `5944dd263` | `media/render.rs::develop_on_screen`、`gpu/src/render.rs`、`profile_hist.wgsl`。対応する matrix/TRC 表示補正付き Draft を texture に残し sRGB Histogram を得る | 共有 device の画面経路。MCP の `on_screen=false` には直結しない。モニター補正済み画素を sRGB として渡さない |
| [#5612](https://github.com/storytold/lightcraft/pull/5612) `15ee0f454` | `engine/src/lib.rs::dispatch/check_interaction_param`、`cmd/develop.rs`、`tests/interaction.rs`。置換・終了・未発行 serial を拒否 | Headless で使える。Begin の数値を保持して対象の更新／終了／取消に付ける候補。描画中断の機能はない |
| [#4732](https://github.com/storytold/lightcraft/pull/4732) `a550b73bc` | `cmd/library/specs.rs`。rotate／flip 等に明示的対象があれば未選択でも実行可 | Headless にも有効。選択が必要な WB や develop まで無選択で動くとは限らない。通常の select を一括削除しない |
| [#6626](https://github.com/storytold/lightcraft/pull/6626) `f88088a10` | `mcp/src/headless.rs::photo_or_active`。非 null の無効な id を active に読み替えない | 入口が異なる `render_photo` の id 解決と併せ、managed 分岐でも欠落・不正型・存在しない ID を区別 |
| [#6506](https://github.com/storytold/lightcraft/pull/6506) `86df0fe6a` | `gpu/src/backend.rs::instance_and_adapter_in` の Windows DX12 探索は 30 秒、遅着と再探索を制御。CLI は終了時に GPU gate を閉じ最大 2 秒待機 | compute と CLI は対象。device 作成・pipeline compile や要求全体の期限ではない。Backend の初回要求、preview 60 秒、shutdown 3 秒との実測が必要 |
| [#5875](https://github.com/storytold/lightcraft/pull/5875) `e876e47a4` | `engine/src/scope.rs` と `cmd/query.rs` に area、UI に選択と marker | command と raster は再利用可。選択 UI、割付、描画は別。§4 参照 |

ほかに [#5328](https://github.com/storytold/lightcraft/pull/5328) の Vector、[#5485](https://github.com/storytold/lightcraft/pull/5485) の RGB Waveform、[#5517](https://github.com/storytold/lightcraft/pull/5517) の色空間、[#4996](https://github.com/storytold/lightcraft/pull/4996) の curve diagnostic、[#6566](https://github.com/storytold/lightcraft/pull/6566) の targeted curve 近傍処理を確認対象とした。旧タグには `raster/src/scope.rs` と `pipeline/src/curve_input.rs` がなく、追加 commit はそれぞれ `2e66256a6`、`6f3819ab4`。Navigator の保持 `28d9b546d`、idle 時の StageCache 解放 `0c7b65474` は UI。小 JPEG のメモリ改善 `2ef119c3d` や GPU の band 分割 `41f13048d` は共通処理だが、実際に対象サイズ・入力で使われるかは未測定。

### 5.2 責務配分と最適化の順番

**Native は job の正しさと画像生成を所有する。** `Session::build_job` は Crop と要求サイズに応じて source level を選び、Before では独立の設定と source を使う。通常 `render_job` は stages と view_cache が None、on_screen が false。`loupe_job` は別途 view cache を設定し、Desktop は独自の slot、優先順、画面サイズ、StageCache を持つ。標準 job でも `develop_reporting → try_render` と CPU fallback、source の再利用はあり得る。キャッシュ済み縮小画像では実 Frame が取れない場合があり、単に loupe_job に差し替えない。標準のサイズ・負荷制限や fallback を迂回しない。

**Backend は一つの Session の設定、順序、送信済み結果を所有する。** `LightCraftRawSession._previews` は After の pending を Before より優先し、Native 呼出しと `_preview_readback` 後に lock を離す。decode・検証後にも `_ticket_current` が handle、epoch／sequence、requested と applied revision、interaction の最新・適用済み sequence を検査する。初回 `accept` で Native が設定を学習し得るため、readback の一律削除は避ける。`windows_raw_api.py` は画像 lease を最大 3 件に制限。古い仕事の棄却と送信済み処理の終了を区別し、保存や文書解放を先走らせない。

**Frontend は画面需要と最後に公開する組を所有する。** [useRawDocument.ts](../../../frontend/src/useRawDocument.ts) の `displayPreview → pumpDisplay → renderPreview` は実行中と最新待機を分け、ACK 後の Draft を許し、画像 decode 後にも `readRawDocument` と世代を確認。Whole は初期長辺 1024、[rawWholePreview.ts](../../../frontend/src/rawWholePreview.ts) が Fit／scale と DPR、原寸、2048 上限から 64 刻みで決める。需要が前回の 75% 超〜108% 以下なら再利用。一般操作中は選択済みサイズを保ち、終了時 Full で再評価。曲線 Draft の 512 上限と混同しない。

| 優先 | 比較する変更 | 期待と採用条件 |
|---|---|---|
| 1 | 同じ要求を節約する。未送信の古い要求を引き続き置換し、非表示 scope、Preview の一時ファイル往復、scope pack の個別コストを測る | 通常画質や Undo の順序を変えず待ちを縮められる。既に coalesce 済みの区間に別のキューを重ねない |
| 2 | 重い操作の Draft だけ長辺を一段下げる案を、現在の固定 side と比較。停止時には最新 view で Full を一度確定 | 正方形 2048→1024 なら出力画素は 1/4。入力 decode や処理時間が 1/4 になる保証はない。ブレ、切替、拡大 Detail・Sharpen の判読性と Full 到達時間で判断 |
| 3 | パン中は現在の validRegion 内を再利用。外へ出たとき同じ写真・revision・kind・quality・geometry・倍率で有効な交差部分だけ残して残りを Whole で見せる実験 | 境界のぼけ戻り軽減を期待。継ぎ目、Before ペア、座標誤差や保持量が悪化すれば現在の即時 clear を採用。複数タイル常駐は保留 |
| 4 | 再描画より転送が支配的と実測できた場合のみメモリ内 PNG 返却や別 transport を比較 | 同じ PNG 契約のまま一時書込・読出しを減らす案を先行。共有 GPU texture を Backend／WebView に渡す設計は別の device・プロセス間同期が必要で今回の対象外 |

Desktop [region.rs](https://github.com/storytold/lightcraft/blob/3fce8cc399e982319f362c7d819221fd1b379562/crates/ui-egui/src/region.rs) の Draft 予算 16 ms、縮小率 0.6、window の上限 6144（native）、静止待ち 250 ms は Desktop 内の判断。これらを MCP 往復込みの既定値に移さない。Backend に残る `_stage_mode` 等の旧入力検査は `_raw_preview` から現行 Native に制御を送っていない。StageCache の有効化、予算、GPU 選択、内部実行診断を公開要件に戻さない。

**Region の取り扱い。** `rawRegionAuto.ts` で判定する ρ は bitmap／必要画素（`rawWholeDensity` の返値の逆数）。開始は 0.85 未満、終了は 0.95 以上。180 ms 集約、全体長辺 256 刻み、context 16、prefetch 64。`rawRegionPlanner.ts`／`rawRegionContract.json` は grid 256、全体長辺最大 65536、window 辺 2048 かつ 2,097,152 画素以内、PNG 9 MiB。全体寸法は座標用であり全体をこの大きさで転送しない。plan で密度増加がなければ Whole。既存の `rebindRegion` は有効範囲内なら再描画・再 decode・URL 再生成なし。`rawRegionDelivery.ts` と `rawRegionOverlay.ts` が view／plan 世代を照合し、比較時は両側の全体寸法・window・quality が揃ってから表示する。先に Whole を残す復旧性を守る。

**Interaction とキャンセル。** 現行 Curve／Mixer／Point Color は `develop.beginInteraction` の数値結果を保存せず、独自 interactionId と sequence で管理し、end／cancel は空 params。v0.24 も serial 省略は許す。#5612 の serial は Session 内だけ有効なので、採用する場合は Begin の戻り値を Backend の既存 interaction に紐付け、update と end／cancel にだけ渡す。新しい操作への遅着書込を Native でも拒否できる。公開 ID の置換や History の二重化は不要。`develop.set` の一括 ids を単一操作のグループ化として使わない。

`server.rs` と `server/progress.rs` の進捗 hook は export 用。同期 render の途中停止を保証しない。UI の abort／cancel は未送信の置換・送信済みの採用禁止を中心にし、返答を回収する。送信後 timeout と結果不明な mutation は既存の Session 失効・再同期へ進める。操作の cancel、表示の不要化、workspace 明示破棄を区別する。

### 5.3 画像の費用と測定案

1. 現行 Native は RGBA8 から scope を得て私有 TempPng に encode、[image_result](https://github.com/storytold/lightcraft/blob/3fce8cc399e982319f362c7d819221fd1b379562/crates/mcp/src/tools.rs#L709-L798) が読み戻し、Base64 JSON 行へ変換する。JPEG 指定では PNG を再 decode して品質 88 で再 encode。単純な JPEG 切替では処理追加と画素差が生じ、現在の scope 除外条件にも触れる。変更時も標準 `check_save_path`、`check_write_target`、原本・XMP 防護、切断後の子プロセス回収と一時ファイル寿命を維持する。
2. Backend は JSON parse、Base64 decode、`_validate_png_body` の signature・CRC・IEND・寸法・単一 frame・Pillow verify/load、metadata と scope の固定長・padding 検査を実行。PNG は再 encode せず HTTP body に連結する。Frontend は上限付きで読み、DataView から scope を分離、Blob／URL／`Image.decode()`、実寸確認を経て採用。検証を丸ごと省くと破損画像を成功扱いする。まずコピー数と各段の時間を分ける。
3. RGBA8 換算の正方形 Whole 2048 は 16 MiB、Region 上限は 8 MiB。Before／After の二組で画素だけなら最大 48 MiB 相当。これは実 RSS ではない。PNG、Base64、JSON、結合前後の bytes、decode 中の旧新画像、Draft baseline、WebView／GPU、Native の source と作業領域は別。`RawPreviewUrls` の retain/release、stale decode と文書閉鎖後の残留を調べる。scope のための無制限なフレーム保持は避ける。
4. 後続で同じ Windows 機・同じ RAW と JPEG・同じ viewport／DPR を使い、旧版、移植直後、改善案一つずつを比較。初回／温間、Fit、連続ドラッグ、停止から Full、1:1、内外パン、Before、scope 連打、写真切替を分ける。既存の `nativeMs`、transport／validation、`preview.decoded`、要求／採用／破棄数に加え、ACK→表示、停止→Full、切替→正しい分布の中央値と p95、転送 bytes、ピークと静止後メモリを記録。Native 待ち時間を GPU 時間と呼ばない。追加計測は必要箇所だけに絞り、画像・設定本文・絶対パスをログに残さない。

## 6. 編集・永続化・出力への波及

### 6.1 Native settings と操作

[develop/src/settings.rs](https://github.com/storytold/lightcraft/blob/3fce8cc399e982319f362c7d819221fd1b379562/crates/develop/src/settings.rs#L164-L279) の `SCHEMA_VERSION` は両版とも 1、`Process::LATEST` は V7 → V28。途中に予約番号があり、schema、process、エンジン版、GenzoRoom の保存形式は独立。GenzoRoom は process を数値として保持し、連番の列挙、強制的な最新化、旧画像との画素一致試験を行わない。

| 照合点 | 静的な差・判断 | 後続確認 |
|---|---|---|
| `develop.get`／`develop.merge` | query は process に加えて infrared を明示し、欠落プロファイルに `profile.missing` を注記する。保存型は既定の negative／infrared 等を省く。merge は部分適用で、カメラ適合・WB・negative の処理を持つ | 読取専用の注記を編集値として無条件に再送しない。実際に round-trip を妨げる場合だけ adapter で区別。WB fingerprint は Native text の数値表記を保持する現行方式を実応答で確認。未知の保存可能な field を捨てない |
| 既存 controls | `develop/src/controls.rs` の宣言差分には optics.aiDefringe、lensBlur、channelMixer、negative 等の追加。従来 Mixer の 8 色と Channel Mixer は別。WB 温度の UI scale も Native の保存温度とは別 | `backend/raw_controls.py` の control ID→field、初期値、範囲、section toggle/reset、Calibration、Effects、Detail、Optics の代表操作を `develop.controls` と照合。新規 UI やマスク・修復は対象外 |
| Curve／Mixer／Point Color | `ToneCurve` の master／RGB、split、refine_saturation と PointColor の中心・調整・範囲、最大 8 は現行検査対象と対応。新版 `cmd/color.rs` は曲線・Mixer・Point Color を各処理段階で採色 | `develop.curve`、`curve.reset`、`develop.targeted({target,channel?,x,y,delta})`、pick/delete と readback を確認。曲線補間や色相選択を複製しない。固定 field 集合への追加が実際に拒否を生む場合のみ該当検査を見直す |
| Geometry／Crop | `develop/src/settings.rs::Crop` は geometry、aspect、flip_h/v。上流 `cmd/develop.rs` の set は rect／angle、drag は handle／from／to／start?／keepRatio?、straighten は angle と任意の開始時 from。最小 Crop や不正な from で拒否し得る | `backend/raw_geometry.py` の既存引数で set、drag、aspect／rotateAspect、reset、straighten、photo.rotate/flip を試す。縦横交換・直線補正・端点・拒否後の表示復帰を確認。Native の Crop 制約を UI で再計算しない |

### 6.2 保存と操作の一貫性

- [raw_recipe_store.py](../../../backend/raw_recipe_store.py) の identity は assetId、sourceContentHash、engineName、engineVersion、engineCommit、settingsSchemaVersion。新 commit では同じ写真・schema でも別の保存先になる。`lookup_raw_recipe` は同じ原本の旧 tuple を `engine_incompatible` とし、[windows_raw_api.py](../../../backend/windows_raw_api.py) は import defaults、incompatible 表示、新 tuple の未初期化 History を確認する。source_mismatch は別エラー。**更新後に旧編集がそのまま表示される前提を置かない。** 旧行を上書き・削除・自動変換しない。
- `LightCraftRawSession._restore` は `develop.reset({ids:[photo]}) → develop.merge({settings}) → develop.get`。全復元用 `complete_snapshot_for_merge` の Mixer／nr_outliers／point_colors 補完と部分編集の違いを守る。未知項目を含む復元後の整合性を確認し、操作のたびに全項目固定表を追加しない。Native の正規化と実際の保存欠落を切り分ける。
- 現行は History endpoint の transaction と receipt が保存単位。新 tuple で初期化、連続操作一件化、Cancel 無変更、Undo／Redo、cursor 移動後の分岐、再起動復元、session 再生成、saveId 再試行・競合、失敗後の移動抑止を試す。Native の Undo スタックを永続履歴にしない。コピー／貼付の選択範囲と対象写真固有の設定、import defaults への reset も確認する。DB migration や版の一律引上げは不要。

### 6.3 RAW／JPEG、Export、サムネイル、配布

- Windows は development engine が LightCraft の場合、RAW と Native が受理する非 RAW（JPEG を含む）が共通経路。拡張子だけで scope を切り替えない。上流 `crates/raw/Cargo.toml` の craft-raw、`codecs/src/jpeg.rs` の縮小 decode、`media/session.rs::build_job` の source 選択、`media/quick.rs` の source 情報が関係する。RAW と EXIF 回転 JPEG それぞれで寸法、content_hash、WB scale、初回 readback、全体と拡大を確認する。Windows の JPEG 原本と MCP の応答 format=jpeg は別。Docker は独立 DB と JPEG WebGPU／CPU、Histogram の既存経路で、Native を前提にしない。
- [raw_export_artifact.py](../../../backend/raw_export_artifact.py) は専用一時領域に原本のコピーと出力を分離し、XMP autoWrite 無効、import mode=add、選択・必要な hash 照合、reset/merge、設定の前後確認を行う。現行 `export` の id、path、format=jpeg、longEdge=0、quality=95、colorSpace=srgb、bitDepth=8、hdr=false、sharpen=none、metadata=none、addToPhotos=false は上流 helper の対象。新版は引数不正、書込先保護、失敗結果も確認する。`Headless::export` は複数件の全失敗をエラーとし、一部失敗では files 内にも結果がある。単一出力の所定ファイル、サイズ・JPEG／ICC・metadata、失敗時の未登録、子プロセス終了後の cleanup を確認。原本／sidecar への書込、意図しない移動・置換を許さない。
- Queue は保存済み状態の eligibility、凍結 Recipe と原本の対応、失敗・再試行、生成物の寿命と Immich 登録を GenzoRoom が管理する。旧 tuple だけの写真、更新前の待機ジョブを新 engine で暗黙に再解釈しない。既存ジョブの実挙動は未確認。更新前に隔離 DB で確認し、対応しないジョブが成功扱いされる場合は切替を止める。
- `raw_thumbnail_generator.py` は保存 Recipe を独立 Session に復元し、Full で長辺最大 1024 の PNG を得て JPEG 化する。通常 Whole の scope は利用しないので省略候補。旧世代キャッシュが残る場合の表示、保存・Undo・reset 後の無効化、遅着した旧生成結果の非公開を確認する。原本や編集データを削除して解決しない。

## 7. ビルドと成果物の境界

| 項目 | 新版で確認・変更が必要な箇所 |
|---|---|
| 依存と build | [workspace Cargo.toml](https://github.com/storytold/lightcraft/blob/3fce8cc399e982319f362c7d819221fd1b379562/Cargo.toml) は両版とも edition 2024、rust-version 1.95、wgpu 30。sha2 は 0.10→0.11。craft-libs は `ef61dfcc77558e2c2caea9664c19b35c31a54456` に多くの依存を集約し、色、現像、RAW、JPEG、TIFF、HEIF、crop geometry 等へ拡大。MCP に serde、serde_json raw_value、craft-mime、非 wasm に craft-control／automation。Network・lock・Windows toolchain での取得とリンクは未確認 |
| feature | `apps/lightcraft-cli/Cargo.toml` の既定に rawnind-model が追加。現行 build は `cargo build --release --locked --no-default-features -p lightcraft-cli`。既定 feature のバイナリと混同せず、モデルや HEIF 等の機能追加は行わない。実際の CLI 構成で probe する |
| source gate | [build.py](../../../native/lightcraft/build.py) の manifest、source_state、prepare。専用の独立した新 checkout と target で固定 commit・workspace 版、各 digest・ordered targets、clean→一回適用→累積差分、build 前後の不変を確認。部分・重複適用、未知の staged／untracked 差分、schema 対の不一致は停止。lock の変更も managed 対象 |
| 明確な版固定 | `build.py:479` の `probe_region` が initialize の version を **文字列 0.20.0 と直接比較**する。現行 `probe_whole_frame` から到達する。後続では spec の version を渡し、異なる版を拒否するテストを残す。`native/lightcraft/test_build_probe.py` の旧版 fixture、テストの絞込み名と実行件数も点検 |
| receipt と resolver | `build.py::receipt` と [lightcraft_artifact.py](../../../backend/lightcraft_artifact.py) は版、commit、patches、契約番号、実 EXE の binarySha256 を照合。Histogram 1／Waveform 2／Vector 1 の条件もコードにある。probe 前後の SHA 不変と全成功を条件に隣接 `lightcraft-cli.genzoroom.json` を発行し、`--binary` でも再検証。Backend の admission は receipt と実 SHA、機能別 schema／応答検査は各既存境界で行う |
| 起動・配布 | `GENZOROOM_LIGHTCRAFT_EXE` はキーがあれば空でも優先。Windows 非 frozen の開発 checkout だけが自動探索。現行契約条件なら新版では `.tmp/lightcraft-` に 0.24.0-p3、0.24.0-p1、0.24.0、0.24 の順、manifest の target/release 配下。最初の既存 EXE が不合格でも次へ逃げない。専用検証先は明示指定し現行候補を汚さない。`desktop/packaging/backend.spec` は manifest 同梱、`build.ps1` は指定 EXE を検証。frozen で開発パスを探さない |
| Frontend と資料 | 後続の正式更新でのみ `native/lightcraft/sync_identity.py` により `frontend/src/lightcraftEngine.ts` を生成し、Backend、保存 identity、配布物と同期。パッチ変更時に UPDATE_GUIDE の責務索引、関連契約と現行 architecture を追随させる。履歴の検証値は残す |

## 8. 後続工程と停止条件

実装は独立レビュー後に判断する。以下は実行計画であり、今回の合格記録ではない。

| 順序 | 最小限の試験と判断材料 | 停止条件 |
|---|---|---|
| 1. 固定版の標準接続を採取 | 隔離先で未改変 CLI を現行 feature で build。initialize、tools/list、command_list、import/select/inspect、get/merge、通常 render、scope query の要約、export を合成素材で採取。正式 resolver には登録しない | SHA／版・出所不明、lock 不成立、原本保護や明示対象の違反。標準にない機能は §2 の接続対象として記録 |
| 2. 必須接続を個別検証 | Frame→Whole／Before／Draft→Crop／Region、WB、overlay、Resident を検証。旧 scope 形式を比較基準にし、Native の既存 Whole・Region・WB・Point Color・Sharpen・Resident・scope tests を選択。`build.py` の実 CLI probes と schema 二対、意図した失敗応答、最大 payload を確認 | 空のテスト選択、部分適用、別 kind／品質、誤った Frame や window、未確定の退役、読取操作での設定変化、上限超過、receipt 不一致 |
| 3. Windows 接続と保存を通す | 以下の focused tests と実 EXE で RAW／JPEG、Before／After × Draft／Full、Crop・回転・flip・Optics、WB・targeted、写真往復、保存・再読込、Undo／Redo、Export とサムネイルを検証 | 古い画像・scope の採用、異なる写真への編集、復元欠落、競合／再試行破損、失敗済み出力の登録、原本・XMP 変更。Region 単発不能は Whole に戻し、常時不能なら受入保留 |
| 4. 改善案を比較して判断 | 同じ素材・操作で §4 と §5 の候補を一件ずつ比較。スコープ切替、最大容量、Before の組、×5 と色標、パン中の位置、終了時解放を確認。実機の見え方と操作は利用者が Windows で確認 | 効果不明、切替待ちや Full 到達の悪化、密度の意味・色・座標の不一致は当該案を保留。移植自体と別に判定 |
| 5. 正式切替の可否 | 置換単位ごとに実バイナリの schema、応答、fixture、実素材結果、契約差と残す責務を独立レビューに提示。承認された範囲だけ正式 patch を整理し、最終構成で再現・receipt・resolver を検証 | 実証または独立レビューが欠ける段階では正式 patch の削除・切替を行わない。旧 checkout／EXE と receipt の組を保全 |

### 回帰試験の選定根拠

- **Native／build** — `native/lightcraft/test_build_probe.py`（最大行・不正 envelope）、`point_color_range_probe.py`、`sharpen_preview_probe.py`、`build.py` の `probe_whole_frame`／`probe_whole_bytes`／`probe_region`／`probe_headless_resident`。既存 Rust tests の `whole_preview_reports_before_after_and_actual_quality`、`region_plan_and_render_use_engine_frame_and_standard_region_jobs`、WB read-only、Resident pressure・重複 path・永続 library 拒否を明示選択する。上流 `engine/src/tests/interaction.rs`、`tests/vectorscope.rs` は serial 拒否・area・space の参考。
- **Backend** — `backend/tests/` の `test_lightcraft_{patch,artifact,mcp,runtime,raw}.py`、`test_raw_adaptive_preview.py`（上限、並行 validation、lease、readback 失効）、`test_raw_region{,_delivery}.py`、`test_raw_geometry.py`、`test_point_color_range_api.py`、`test_windows_raw_api.py`。保存は `test_raw_recipe_{store,restore}.py`、`test_raw_history_{api,store}.py`、出力は `test_raw_export_{artifact,runtime}.py`、`test_raw_thumbnail_{generator,lifecycle}.py`。変更した境界を選び、指定の Python 3.14 .venv、backend 作業ディレクトリで実行する。
- **実バイナリ** — `test_lightcraft_v020_geometry_live.py` と `test_lightcraft_v020_thumbnail_live.py` の実例を新版用に照合。前者は nr_outliers、targeted、Mixer、Point Color、Before／Region、WB、後者は保存からサムネイル・Export。明示した `GENZOROOM_TEST_LIGHTCRAFT_EXE`、必要な素材と隔離 DB を使用。環境変数不足による skip、合成 DNG、実カメラ RAW、Windows の目視・操作確認を区別する。
- **Frontend** — `frontend/src/` の `rawApi.test.ts`、`rawWholePreview.test.ts`、`rawRegion{Auto,Delivery,Overlay,Planner,Schedule}.test.ts`、`AnshitsuRawPreview.test.tsx`、`ScopePanel.test.tsx`、両 Graph tests、`rawHistorySave.test.ts`。100 回の範囲外パンでの最新要求、decode 遅着、ペア不成立、空 baseline への Cancel、特殊 Whole 保持を再利用。選択転送を導入時は非表示→表示、切替連打と旧応答、面不足・転送破損、画像再要求数を追加。変更時は型チェックと製品 build も行う。

**判断保留。** 新版での GPU／CPU 別到達経路、初回 WB と geometry の整合、実 RAW と JPEG の再現性、既存 Queue・表示キャッシュの扱い、純正格子と現行 UI の受容性、選択転送の利益、許容遅延は未確認。現時点ではバイナリや保存形式を変更する根拠にしない。本調査の次は ChatGPT／Dot による独立レビューとする。

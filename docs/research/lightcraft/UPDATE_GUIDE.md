# LightCraft 更新・GenzoRoomパッチ管理

> **現行管理基準（main）:** LightCraft v0.24.0、固定upstream `3fce8cc399e982319f362c7d819221fd1b379562`。固定値、正式patchのdigest／targets／行数、Native契約番号は [`native/lightcraft/manifest.json`](../../../native/lightcraft/manifest.json) を正本とする。恒久的な責務・統合原則は[統合契約](LIGHTCRAFT_INTEGRATION_CONTRACT.md)、今回の移植結果は[移植記録](LIGHTCRAFT_V024_PORT_RESULT.md)を参照する。

## 現行更新手順

LightCraftを更新するときは既存source／checkpointを上書きせず、まだ存在しない専用パスへmanifestの`commit`と`version`に合うclean checkoutを用意する。現行正式ビルドのsource checkoutは原則として独立したGit repositoryとし、local cloneでは`--no-hardlinks`を使い、alternatesや一時checkout内のGit管理情報に依存させない。manifestにある全managed patchを一度ずつ適用し、実source差分がpatchの累積内容だけであることをbuild.pyで確認する。部分適用、重複適用、staged／untracked source、未知の差分、HEAD／version不一致は受け入れない。

```powershell
$source = Join-Path $PWD '.tmp/lightcraft-0.24.0'
$upstream = 'https://github.com/storytold/lightcraft.git'
$manifest = Get-Content -Raw native/lightcraft/manifest.json | ConvertFrom-Json
git clone --no-hardlinks $upstream $source
git -C $source checkout --detach $manifest.commit
.\.venv\Scripts\python.exe native/lightcraft/build.py --source $source --apply
.\.venv\Scripts\python.exe native/lightcraft/build.py --source $source --build
$exe = Join-Path $source "$($manifest.developmentTargetDir)\release\lightcraft-cli.exe"
.\.venv\Scripts\python.exe native/lightcraft/build.py --binary $exe
Get-FileHash -Algorithm SHA256 $exe
```

`$upstream`はLightCraft公式upstreamのclone URLを指す。`--apply`はmanifest／patch digest・ordered targets・upstream HEAD／versionを検証し、`git apply --check`後に適用する。`--build`はlocked MCP focused tests、release CLI build、生成EXE自身へのschema・応答probeを実行し、成功後に限って隣接`lightcraft-cli.genzoroom.json` receiptを発行する。現行probeはWhole／Crop／BeforeAfter／Draft／WB／Histogram／Waveform／Vectorscope、Region、Point Color、Sharpen、Headless Residentを対象とし、通常Wholeの4 contentと257×257 u32 Vectorscope binary、24 MiB応答行・26 MiB probe stdout上限を検証する。特殊Whole等は既存2 contentのままである。v0.24.0の画像応答に追加されたstructuredContentはWhole／Crop／Region renderのmetadataと照合する。合成入力のprobeと実RAW受入を区別する。`--binary`はmanifest・隣接receipt・実EXE SHA-256と実応答契約を再照合する。正確な対象や条件は現行[`build.py`](../../../native/lightcraft/build.py)を参照し、工程当時のprobe結果は履歴として扱う。

ビルドEXEと隣接receiptは必ず同じbuild世代の組として扱う。Windows開発checkoutでartifactを自動検出させるときは、manifestの`developmentTargetDir`に従う場所へ両方を配置する。現在は`target-genzoroom`であり、開発候補の形は`.tmp/lightcraft-<version-suffix>/<developmentTargetDir>/release/lightcraft-cli.exe`と隣接receiptである。resolver候補順は`.tmp/lightcraft-0.24.0-p3/`、`.tmp/lightcraft-0.24.0-p1/`、`.tmp/lightcraft-0.24.0/`、`.tmp/lightcraft-0.24/`。各候補で最初に存在するEXEを選び、そのartifact gateが不合格でも次候補へfallbackしない。`GENZOROOM_LIGHTCRAFT_EXE`環境変数のキーが存在すれば自動検出より優先され、空指定でも自動検出を止める。明示指定EXEも同じreceipt／SHA／manifest契約検証を受ける。resolverはWindows非frozen開発checkoutでのみ`.tmp`を探索し、frozen配布版では探索しない。

現行sourceを既存環境へ固定するときは、独立性も確認する。`git -C $source rev-parse --absolute-git-dir`と`--git-common-dir`が意図した保持領域にあること、`git worktree list --porcelain`で所有元が分かること、`objects/info/alternates`がないこと、`core.worktree`等に削除候補へのパスがないことを確認する。現行sourceを一時worktreeにリンクしたまま、その所有元を削除してはならない。worktreeを使う場合は所有元と保持・削除条件を明示して管理する。

次回更新では上流に同等機能があるかを責務別索引に沿って確認し、必要なGenzoRoom接続契約を満たす場合にのみ個別patchを廃止する。上流API名や構造体名の一致だけで廃止せず、LightCraft内部の現像式、CPU／GPU選択、cache・memory管理をGenzoRoom固有の移植要件にしない。関係するNative focused test、build.py probe、Backend／Frontendの接続境界テストを選び、全suiteや性能benchmarkへ自動拡大しない。

## 現行managed patch責務別索引

現行manifestは単一の正式patch [`0001-v0.24.0-whole-frame.patch`](../../../native/lightcraft/patches/0001-v0.24.0-whole-frame.patch)（21ファイル、54 hunk）を管理する。以下の機能群はパッチ内の全hunkを目的別に割り当てた索引である。記載順は責務であり、patch内固定行番号に依存しない。

| 責務・変更目的 | Native対象・変更 | 維持する契約／上流比較点 | 詳細・既存focused検証 |
|---|---|---|---|
| 実描画Frameの伝播 | `pipeline::Rendered`、CPU・banded・deep出力、curve_inputの中間結果、GPU `Output::Image`、Engine quick/render job、slide title、UI fixture | 実際に描画した結果に対応するFrame。CPU/GPUで同じ返却境界。fixtureのsynthetic resultはFrameなし | [Geometry descriptor調査](REGION_GEOMETRY_DESCRIPTOR_INVESTIGATION.md)、[旧版接続依存監査§6（現行移植判断の参考）](LIGHTCRAFT_DEPENDENCY_AUDIT.md#6-managed-patchの機能契約別分析)、`probe_whole_frame`、Engine geometry／Whole tests |
| Geometry IDと原本寸法 | `pipeline::Frame::native_size_at`、`mcp::preview::canonical_crop/frame_metadata`、MCP module、`sha2`依存（Cargo.toml／Cargo.lock） | Geometry descriptor 2、original-grid寸法、Whole／Regionで同じgeometry identity。cropは原本gridへ正規化 | [Geometry descriptor調査](REGION_GEOMETRY_DESCRIPTOR_INVESTIGATION.md#6)、[旧版接続依存監査§6（現行移植判断の参考）](LIGHTCRAFT_DEPENDENCY_AUDIT.md#6-managed-patchの機能契約別分析)、`probe_whole_frame`、Region probe |
| Whole／Before・After／Draft・Full | `mcp::headless`、`mcp::tools::{helper_tools,render_photo,image_result,call_tool}` | `wholeFrameContract:1`、`beforeAfterContract:1`、`draftContract:1`。標準Engine jobの実画像・kind・quality・frameとの対応。通常Wholeは4 content | [v0.20.0移植計画](LIGHTCRAFT_V020_UPGRADE_PLAN.md)の完了記録、MCP Whole tests、`probe_whole_frame` |
| Crop編集Preview | `mcp::tools` schema／dispatch、`mcp::headless` crop-edit経路 | `cropEditContract:1`、uncropped bitmapと通常Wholeのgeometry domain分離、通常whole rendering設定を変えない | Crop関連MCP tests、`probe_whole_frame`、[architecture Crop履歴](../../architecture.md) |
| Region plan／render | Headless Region dispatch、`region_schema.json`、`preview` metadata bridge | `regionContract:1`＋`geometryDescriptorContract:2`。plan／render schema、実window、同じWhole geometry。別応答契約 | [Region設計](RAW_REGION_PREVIEW_DESIGN.md)、[Geometry descriptor調査](REGION_GEOMETRY_DESCRIPTOR_INVESTIGATION.md)、Region tests／`region_probe.py` |
| 読み取り専用WB候補 | `engine::cmd::develop::{wb_candidate,specs}`、`Session::wb_source_now(id, false)`、`wb_sample::sample_point_with`、MCP helper／schema | `wbContract:1`。候補取得はread-only、identity echo、通常History操作で適用。pick座標はFrontendが原本向きの正規化座標に変換し、AutoはThumbを使用 | [v0.24.0移植記録](LIGHTCRAFT_V024_PORT_RESULT.md)、[旧WB Native契約](WB_NATIVE_CONTRACT.md)、WB Native/MCP tests、`probe_whole_frame` |
| Point Color範囲表示 | 既存OverlayをWhole／Region renderへ渡す`tools`／`headless`分岐とmetadata | `pointColorRangeContract:1`、Afterだけ、適用時だけindexをecho、通常Preview／planを変えない | [Point Color統合記録](POINT_COLOR_INTEGRATION.md)、Point Color MCP tests、`point_color_range_probe.py` |
| Sharpen一時可視化 | `tools` schema、`headless` Whole dispatch | `sharpenPreviewContract:1`、既存Overlayを一時After Wholeで使い、通常設定／Region／Historyを変えない | [Detail controls統合記録](DETAIL_CONTROLS_INTEGRATION.md)、Sharpen MCP tests、`sharpen_preview_probe.py` |
| Headless Resident解放・退役・Import | `engine::Session::retire_headless_photo`、`mcp::headless` lifecycle tools／state | `headlessResidentContract:1`。release／retire／import結果とconfirmed ID、部分・不明結果契約 | [Filmstrip Session Optimization](FILMSTRIP_SESSION_OPTIMIZATION.md#p2-4-lightcraft-resident自律入替の正式統合)、Engine/MCP Resident tests、`probe_headless_resident` |
| Histogram metadata | 既存`Rendered.histogram`を`tools` response metadataとschema markerへ公開 | `histogramContract:1`、RGB/Luma 256 binsとsample数。Native metadataは特殊Wholeにも残り、転送／pack有無とは別 | [SCOPE_INTEGRATION §14](SCOPE_INTEGRATION.md#14-p2実装完了完了監査記録2026-11-29)、Whole MCP tests、`probe_whole_frame` |
| RGBY Waveform | `mcp::waveform::Waveform::from_rgba8_with_vectorscope`の共有走査、`tools::render_photo` internal routing | `waveformContract:2`、normal headless PNG Wholeの第三content `genzoroom-waveform-v2:`、65,536 bytes／87,384 Base64 chars。RGBY全セルの旧結果fixture照合を含む。特殊Whole／Region／JPEG/public render_photoは含めない | [SCOPE_INTEGRATION §14](SCOPE_INTEGRATION.md#14-p2実装完了完了監査記録2026-11-29)、7既存waveform unit testsと回帰fixture、`probe_whole_bytes`／`probe_whole_frame` |
| RGB Vectorscope | `mcp::vectorscope::{Vectorscope::add,packed_le}`、`Waveform::from_rgba8_with_vectorscope`、`headless`から通常Wholeへの集計接続 | `vectorscopeContract:1`、schema marker `genzoroom.vectorscopeContract:1`、第4 content `genzoroom-vectorscope-v1:`。257×257 u32、行優先Little-endian、264,196 bytes／352,264 Base64 chars。Alphaを無視し、特殊Whole／Region／JPEG/public render_photoには含めない | `vectorscope::tests`、共有サンプリング・Waveform回帰、通常／特殊Whole binary probe。走査はWaveformと共用し、上流置換時は同じMCP位置・型・bin容量・例外経路のfocused testsとprobeが通ること。[P3統合・監査記録](SCOPE_INTEGRATION.md#15-p3-vectorscope実装完了監査2026-11-30) |
| Tests・schema・fixture・補助依存 | `engine/src/tests.rs`、`mcp/src/tests.rs`、`mcp/src/region_schema.json`、`mcp/src/lib.rs`、`mcp/Cargo.toml`、`Cargo.lock` | 上記契約のresponse assertions、schema markers、Region schema、test／runtimeで必要な固定済み`sha2`依存。各schema対は別契約として照合 | build.pyのNative test／実binary probes、Region schema照合。機能別リンク先に目的ごとの詳細あり |

#### 全patch target／hunkの責務割当

次表は正式patchにある全54 hunkを21 targetごとに照合した一覧である。対象関数・構造体と目的で分類し、行番号やpatch内の前後位置を移植判断のキーにしない。

| Patch target | Hunk | 責務・変更目的 |
|---|---:|---|
| `Cargo.lock` | 1 | Geometry descriptor生成に用いる既存workspace `sha2`依存のMCP解決 |
| `crates/engine/src/cmd/develop.rs` | 2 | 読み取り専用WB候補command／spec |
| `crates/engine/src/lib.rs` | 1 | Headless SessionのPhoto退役処理（apply_catalog経由） |
| `crates/engine/src/media/quick.rs` | 1 | quick代替画像はFrameなし |
| `crates/engine/src/media/render.rs` | 5 | キャッシュ、サムネイル、画面直送の代替結果はFrameなし |
| `crates/engine/src/slide_title.rs` | 1 | quick/render結果型のFrameフィールド追随 |
| `crates/engine/src/tests.rs` | 1 | `white_balance_candidate_is_read_only_and_bound_to_the_active_photo`：WB候補取得がread-onlyで、設定不変、active Photoへの結び付き、入力座標境界の拒否を検証 |
| `crates/gpu/src/render.rs` | 3 | GPU実render結果からpipeline Frameを伝播 |
| `crates/mcp/Cargo.toml` | 1 | descriptor hash用のworkspace `sha2`依存 |
| `crates/mcp/src/headless.rs` | 6 | Whole／Crop／Region描画dispatch、WB／overlay接続、Resident lifecycle |
| `crates/mcp/src/lib.rs` | 1 | preview／scope等のMCP module登録 |
| `crates/mcp/src/preview.rs` | 1 | 実Frame metadata、canonical crop、geometry descriptor |
| `crates/mcp/src/region_schema.json` | 1 | Native Region plan／render schema artifact |
| `crates/mcp/src/tests.rs` | 6 | MCP引数検査、tools/schema、Whole／WB／Region／overlay／Resident response tests |
| `crates/mcp/src/tools.rs` | 14 | Whole／BeforeAfter／Draft、Crop、Region、WB、Point Color、Sharpen、Histogram、Waveform、Vectorscope公開境界、Headless専用helperの引数検査 |
| `crates/mcp/src/vectorscope.rs` | 1 | BT.709 RGB差分から257×257 u32 density格子への集計とlittle-endian pack |
| `crates/mcp/src/waveform.rs` | 1 | 共通サンプリング走査でRGBY 128×64 u16とVectorscope u32を集計・pack |
| `crates/pipeline/src/curve_input.rs` | 1 | カーブ入力用中間結果にFrameなしを明示 |
| `crates/pipeline/src/geometry.rs` | 1 | `Frame::native_size_at`と原本寸法写像 |
| `crates/pipeline/src/lib.rs` | 4 | Rendered／CPU pipelineでのFrame保持と伝播 |
| `crates/ui-egui/src/render.rs` | 1 | synthetic UI render fixtureのRendered shape追随 |

合計21 targets／54 hunks。MCP Region schema hunkは`backend/raw_region_native_schema.json`と対になるNative／Backend境界である。これは`backend/raw_region_schema.json`と`frontend/src/rawRegion.schema.json`のBackend／Frontend境界とは別対で、build.pyも個別に照合する。

契約番号の現行一覧もmanifestを正本とする。contract 2は`geometryDescriptorContract`と`waveformContract`。contract 1は`wholeFrameContract`、`cropEditContract`、`beforeAfterContract`、`draftContract`、`regionContract`、`wbContract`、`pointColorRangeContract`、`sharpenPreviewContract`、`headlessResidentContract`、`histogramContract`、`vectorscopeContract`。RegionのNative／Backend schema対とBackend／Frontend schema対は別の接続境界であり、同一ファイルとして扱わない。

Geometry descriptorを上流機能で置換する場合の比較条件と既存調査は[Geometry descriptor調査§6](REGION_GEOMETRY_DESCRIPTOR_INVESTIGATION.md#6)を参照する。上流の標準機能で実際のFrame、Whole／Region geometry、原本座標、Region window、二つのschema境界を満たせるなら対応patchは廃止候補となる。必要条件はAPI名ではなく利用側契約で判定し、LightCraftのCPU／GPU内部実装や性能を管理しない。

## 履歴資料（現行手順ではない）

以下はv0.18.1以前およびv0.20.0導入時の研究・実装・検証記録である。記載された旧patch一覧、target名、SHA、probe内容、当時の未実装状態は履歴値であり、現行値や更新手順ではない。現行managed構成を判断するときは必ず上記の現行手順・索引とmanifestを使う。

RAW Preview統合はLightCraft v0.14.0で機能完了していた。Whole Draft/Full、Native geometry/DPR、Region/Pan/Zoom、Before/After、stale result handling、Recipe restore/RAW Reset、Smoke、Developer Diagnostics RAW Benchmarkを含む。当時の初回RAW open約2秒、cold first Region Plan約660ms（約99.96%がFull source初回生成）、同一document再Plan約0.25msおよび最適化候補の判断は[Region設計§18](RAW_REGION_PREVIEW_DESIGN.md#18-raw-preview機能完了と性能課題の扱い2026-10-26)に履歴として記録する。

現行v0.24.0のRegion Planは既にmetadata主体で、描画用Full sourceを読み込む前に寸法とGeometryの事前確認を返す（v0.20にも同系統の実装がある）。旧計測値を現行性能の根拠とせず、Plan成功と実画像生成を区別する。Whole Beforeの独立Geometry、操作別Draft／Full、StageCache非制御の現行契約は[architecture](../../architecture.md#current-lightcraft-v0240-managed-preview-connection)を参照する。

### 履歴：WB Native API Phase 1

このPhase 1記録は読み取り専用Native candidateの導入時点を示し、Frontend／History接続が未実装という当時の記述は現行状態ではない。P3最終工程で既存UI・History経路へ接続済み。現行契約、座標変換、自動検証、patch digest、EXE SHA／receiptは[移植計画のP3最終記録](LIGHTCRAFT_V020_UPGRADE_PLAN.md#p3最終工程wbスポイトポイントカーブ座標統合2026-11-10)と上記v0.20.0再現手順を参照する。[WB Native契約](WB_NATIVE_CONTRACT.md)はAPI設計の履歴・根拠として保持する。

### 履歴：標準更新方針（当時）

GenzoRoomは開発中のため、LightCraft更新の標準受入は変更に直接関係するfocused regressionに限定する。過去の研究文書やPhase記録は設計背景・当時の受入証跡・問題発生時の調査資料であり、記載された全試験を更新ごとに繰り返す手順ではない。

通常の更新では、次の項目を確認する。

- upstream tag／commitの固定と、更新に関係する差分の確認
- managed patchの追随、manifest／patch digest／targetsの更新
- Native focused testとbuild、および生成・採用する実binaryのprobe
- receipt、manifest tuple、実binary SHA-256の整合
- Before／Preview／Region contractとgeometry descriptorの整合
- CPU／DX12それぞれの基本描画
- persisted RAW Recipeのbest-effort restoreとRAW編集Reset
- RAW Viewer smoke testと短いWindows実機目視

必要なテストやprobeは、変更したNative contract、GenzoRoom adapter/API、Frontend接続点に絞る。これらの確認を満たすために不要なら、全Backend／Frontend test suite、全機能のbuildや追加監査へ広げない。

通常更新で自動的に再実行しない項目：

- 大規模performance benchmark、旧版対新版の詳細side-by-side、数%／数十ms差の性能評価
- RSS／VRAMの長時間測定、Pan大量trace、scheduler timing matrix
- rho／hysteresis、Region budget、StageCache budgetの比較
- 無関係なJPEG／Export／Home機能の全面回帰
- Computer Useによる長時間自動操作
- 旧LightCraftとのpixel-perfect／pixel-identical再現確認

これらは標準受入条件ではない。A2／P0／P2／B1／C1／C2／C3-Aなどに残る詳細benchmark、memory／GPU計測、高entropy PNG試験、大量Pan／Zoom trace、policy比較は各機能を導入した時点の証跡であり、毎回の更新では再実行しない。実装したNative contractそのものを変更した場合だけ、そのcontractに直接必要なprobeを選んで実施する。

追加調査は、明確な異常の兆候を確認した場合に、その影響範囲へ限定する。例は明らかな性能回帰、geometry／Preview位置ずれ、GPU fallback異常、OOM、RSS／VRAMの継続増加、hang、RAW画質の明確な破綻、contract mismatch、Recipe restore失敗、Viewer smoke failure。原因が未確定という理由だけで大規模benchmarkへ進まず、観測された問題を切り分けるためのfocused調査から始める。

前方互換性については、過去LightCraft versionとの完全互換、旧versionによる再現環境、multi-engine runtime、Recipe migration framework、過去Historyの完全再現、旧版とのpixel-identical出力を必須要件にしない。persisted RecipeはAsset ID、source content hash、engine name、対応settings schemaが合えば、保存settingsを現LightCraftへそのままbest-effort restoreする。engine version／commit差だけでは拒否しない。settingsを実際に読めない場合はRAW編集Resetで現行engineの初期状態から再開できればよい。将来、release安定期に入った段階で必要なら互換方針を再設計する。

新versionに有用な修正・改善があり、上記focused regressionに問題がなければ採用できる。旧versionより高速であることや、小さな性能差が改善していることは採用条件ではない。更新手順の正本はこのガイドであり、Phase文書や研究記録の全試験を毎回の要件として扱わない。

### 履歴：管理対象（当時）

| パッチ | 目的・変更対象 |
|---|---|
| `0002-v0.14-native-contracts.patch` | 現行v0.14用。MCPのBefore＋adaptive品質・frame・StageCacheおよび独立Region plan/render契約。pipeline/GPUの実Plan sidecarとbuffer計量、Engine/stand-inの戻り値追随、MCP/native fixtureを含む。全targets・digestはmanifestで管理 |
| `0001-native-before.patch` | 旧v0.10用。変更せず保持。`versions/0.10.0.json`が旧commit・digest・targetsを固定する |

### U3以降の管理と互換性

- `build.py`は固定HEADとupstream `Cargo.toml`のversion、patch digest/targets、source全diff、公開Before/Preview/Region各1、geometry descriptor 2、共有Region schema/fixtureを照合する。共有artifact検査をversionで省略しない。
- manifest更新後は `python native/lightcraft/sync_identity.py` でFrontendのstrict identityを生成し、`frontend/src/lightcraftEngine.ts`を手編集しない。Backendも同じmanifestを読み、Windows配布にも収録する。同期は回帰テストで検査する。
- `build.py --manifest native/lightcraft/versions/0.10.0.json --source <旧専用checkout> --build` で旧基準を再現できる。`--binary`にも同じ`--manifest`を指定する。旧patch・binary・隣接receiptを上書きしない。
- 永続Recipe復元はAsset ID・source content hash・`lightcraft`名・対応settings schema（現在は1）を照合し、engine version／commit差では拒否しない。settingsを現engineへそのままbest-effort restoreし、失敗はnative restore/readbackの実際の境界で扱う。成功後の新規保存は現tupleで別行として記録し、旧Recipeを事前変換・書換えしない。Historyと同一実行内snapshotのstrict ownershipは維持する。完全な将来画素互換は保証しない。schema/DB migrationはない。
- Settingsはready processのhandshake版と、実EXE SHA／manifest全patch tuple／隣接receiptが一致した場合だけLightCraft版を表示する。未接続、不正／欠落receipt、世代変更で推測表示しない。receipt読取りも既存のbounded daemon検査ownerに含める。
- RAW編集・Recipe tuple発行も検証済みartifactを必須とし、version文字列しか確認できないprocessへ固定commitを付与しない。不正／欠落receiptではRAW capabilityを無効にし、import前に拒否する。JPEG／Backend起動は独立して継続する。
- 新EXEは `.tmp/lightcraft-0.14/target-wb-phase1/release/lightcraft-cli.exe`、receiptは隣接 `lightcraft-cli.genzoroom.json`。Windows開発checkoutではenv未指定時に現在manifestの`developmentTargetDir`からこのmanaged candidateを探索する。候補は起動時に隣接receipt・実SHA・manifest tuple・contractをstrict検証し、一つでも一致しない場合RAW unavailableとなる。`GENZOROOM_LIGHTCRAFT_EXE`は旧版検証・別build・debug binary用の優先overrideで、override先も同じstrict検証を通す。
- `.tmp`探索は非frozenのWindows開発checkoutに限定する。配布版の通常runtimeへ持ち込まず、将来のbundled artifactも同じreceipt/manifest検証境界へ接続する。自動downloadや旧LightCraftの自動切替は行わない。

> **過去の導入記録／受入証跡:** 以下のA2／P0／P2／B1 probe詳細は、その契約・機能を追加した当時の検証記録であり、LightCraft更新時の標準受入として毎回実行するものではない。契約実装を変更する更新では、変更範囲に直接必要なprobeだけ選択する。

A2では同じpatchへadaptive契約1を統合した。`quality`／`preview_contract`／`stage_cache`と有限budgetの検証、headless job実行・typed metadata、CPU/GPUの実Planを返す`Rendered.frame` sidecar、原本gridへのnative寸法投影、stage保持bufferの計量を含む。`preview.rs`は新規のMCP helperであり、独立した現像／永続cache基盤ではない。変更対象一覧とSHA-256の正本はmanifest。新規依存はworkspaceですでに固定された`sha2`をMCPでも使うためのCargo.toml／lock追記のみで、upstream versionは変えない。

従来引数だけならFull・既存metadata形状を維持する。明示quality、preview_contract=1、stage_cacheのopt-inでは実quality／frame／stageCacheを返す。CPU/GPUアルゴリズム、`run/accept`とsource cache、Before import基準は維持する。stand-inの`Rendered.frame=None`は実geometryの証拠にしない。Beforeはnative `before_settings()`がcrop／orientationだけを現在値に揃え、Afterの手動歪曲補正等を転写しない。hash64はnativeの既存settings hashであり、画像checksumや暗号学的出自証明として扱わない。

## 再現可能な準備・ビルド

> **既存build toolの記録:** 以下のコマンド説明はpatch適用・artifact検証方法を示すもので、列挙されたPhase-era probe全体を通常更新で再実行する指示ではない。標準更新では上記の受入方針に従って変更に関係するfocused test／build／binary probeを選ぶ。build toolが内部で行う検査はそのtoolの実装動作として扱い、旧Phaseの詳細probeを別途重ねて実行しない。

1. 本家から上記commitの**未変更**checkoutを用意する。既存の利用者変更をreset／上書きしない。作業前にHEAD・statusを確認する。
2. GenzoRoomのリポジトリPythonから準備scriptを実行する（PowerShell例、`$source`は専用checkoutの絶対path）。

```powershell
$source = Join-Path $PWD '.tmp/lightcraft-0.18.1'
.\.venv\Scripts\python.exe native/lightcraft/build.py --source $source --apply
.\.venv\Scripts\python.exe native/lightcraft/build.py --source $source --build
.\.venv\Scripts\python.exe native/lightcraft/build.py --binary "$source\target-managed\release\lightcraft-cli.exe"
```

`--apply`は固定HEAD・パッチSHA-256・clean tracked sourceを検査し、`git apply --check`の成功後だけ適用する。新規管理sourceを完全diffへ含めるため、適用時は`--intent-to-add`を使用する。これは内容のstageではなく、`git diff --cached`が空である制約を維持する。管理外の未追跡sourceは引き続き拒否する。適用済みへの`--apply`はエラーにする。既に適用済みの場合は`--apply`を外す。検証時はsource diff全体が管理patchと一致することを確認し、不一致／部分適用／余分なtracked変更／staged変更／異なるHEADではbuildを中止する。失敗したpatchを無視してbuildする経路はない。管理patch以外のsource変更を残したまま配布しない。

`--build`は検証後に`cargo test --locked -p lightcraft-mcp -- --test-threads=1`、`cargo build --release --locked --no-default-features -p lightcraft-cli`を実行し、**生成したbinary自身**へMCP handshake／tools schema／synthetic PNG import／Beforeと省略時Afterのrenderを要求する。A2 probeはAfter/Beforeそれぞれの明示Draft/Full、品質省略＋契約1のFull、legacy metadataの完全形状、geometryId/native寸法/実PNG寸法、cache off/on/tiny budget、最終Fullの画像一致・settings不変と、不正quality/contract/cache引数の固定code拒否も検査する。成功時だけ隣接する`lightcraft-cli.genzoroom.json`を生成する。receiptはversion／本家commit／patch digest一覧／binary SHA-256／`beforeContract:1`／`previewContract:1`／`regionContract:1`を持つ。旧Before receiptだけではA2対応と認定しない。全工程は非zero exitで中止し、receiptを成功前に発行しない。

binaryの差替え検出には`--binary`を使う。現在のmanifest、receiptと実ファイルのSHA-256を一致確認した後、実binaryのschemaとrenderを再検査する。version文字列だけ、古いreceiptだけ、patchを適用したsourceだけではbinaryを承認しない。receiptは署名済みサプライチェーン証明ではなく、管理されたbuildとローカルファイルの照合記録である。

A5-P0以降のprobeは、追加でGPUを無効化し、CPUの1024px要求／512 MiBでcacheが適用・保持されること、反復とBefore/After、off/on Full PNG一致、settings不変、off切替時の解放を実binaryで確認する。CPU admissionは実sourceと既存bufferの容量・追加確保分から計算し、GPU／混在／情報不足は従来の安全側見積りを維持する。probeは合成PNGの契約検証であり、実RAWの性能・RSS／VRAM受入を代替しない。

A5-P2では実source／Planが得られるGPU／混在経路も実capacityと追加確保量で判定し、情報不足のみ旧保守式へ戻す。GPUの実capacity、host共有、CPU fallback分、旧新共存、pool余剰、別所有shared sourceの予約を含む。adaptive metadataのoptional `execution`を検証し、CPU P0 probeではCPU未試行の固定reasonも確認する。さらに独立したDX12 processで合成1280×963→1024pxのOFF/ON、Before、tiny budget、Full一致を検査する。available GPUではrenderごとのgpu_successを必須とし、adapter不在は明示skipとCPU結果検証に分ける。

P2検証済みEXEは`I:\code\genzoroom\.tmp\lightcraft-a5-p2\target\release\lightcraft-cli.exe`（隣接receipt付き）。旧A2/P0版は上書きしない。現行SHAと試験記録は[DX12調査§12](RAW_DX12_STAGE_CACHE_RESEARCH.md#12-a5-p2実装結果2026-10-24)を参照。開発用固定配置`.tmp/lightcraft/current`は、利用中EXE排他・backup・EXE/receipt一体切替の独立検証を要するため今回は導入しない。従来どおり明示的なEXE設定と`--binary`照合を使用する。

B1では同じ管理patchのPNG envelopeを17 MiBへ拡張し、GenzoRoomの2048px／2048²画素・MCP line24 MiB契約に揃えた。既存probeに加え、独立DX12 processで1536／2048要求の実PNG寸法、Before/After・Full ON/OFF、Draft→Full、tiny budget拒否後の描画継続を検査する。GPU無効でも2048を確認し、別の高entropy CPU2048²画像で5 MiB超のPNGと24 MiB以内のlineを実検査する。単なるMCP成功やHTTP 200では受入しない。

最新B1 EXEは`I:\code\genzoroom\.tmp\lightcraft-b1\target\release\lightcraft-cli.exe`、隣接receipt付き。SHA：`09d38369d4cbe0274fe363862d139097be063845f65a31a2bbd3931d4357a02e`。旧A2/P0/P2を上書きしない。`--binary`で実SHAとreceipt、schema、実寸と画像契約を再照合して使用する。安全上限と実機未確認事項は[適応型設計§20](RAW_ADAPTIVE_PREVIEW_DESIGN.md#20-a5完了とb1whole-frame表示解像度2026-10-24)を参照。

## 開発・Windows配布との接続

現行GenzoRoomはLightCraftをinstallerに同梱しない。Windows開発checkoutでは通常のDesktop起動時に現在manifest版のmanaged `.tmp` buildを自動検出し、`GENZOROOM_LIGHTCRAFT_EXE`は明示指定時に優先する。検出・overrideのどちらも実EXE SHAと隣接receipt、manifest、contractsの検証が必要。汎用Tauri開発buildにLightCraftを同梱したり、自動download／本家更新を追加したりしない。

`desktop/packaging/build.ps1`は`-LightCraftExe`または`GENZOROOM_LIGHTCRAFT_EXE`が指定されている場合、packaging開始前に`--binary`を必須実行する。失敗時は配布buildを続行しない。未設定の場合は従来の外部engineなしbuildが可能で、RAW Before対応binaryを含む配布とは扱わない。開発用`.tmp`探索はfrozen配布runtimeでは無効である。将来MCPを同梱する場合は、この検証済みbinaryとreceiptを一組としてstageし、bundle検証でも同じ`--binary`を実行する。未検証ファイルを直接copyする経路を作らない。

runtimeはMCPの`render_preview.inputSchema.properties.before.type == boolean`を世代ごとに調べ、Before応答の`kind`、native import fingerprint、geometry、PNG実寸を検証する。schema非対応やBefore基準を確認できないbinaryでは`beforeKey=null`とし比較操作を無効にする。After／RAW編集は従来どおり利用できる。対応schemaだけを持ち、AfterをBeforeとして返すbinaryは画像検証で拒否し、Beforeだけを失敗にする。runtimeのSHA-256診断とbuild receiptで未変更本家binaryと管理buildを識別する。全配布先で既知hashの登録を強制する方式には変更しない。

A2導入時点はnative契約までで、A3でGenzoRoom runtime／HTTP／Frontendの品質・geometry capability／strict metadata／schedulerを接続した。旧A5-P2設計のoptional execution・capacity計量・旧metadata互換に関する記述は当時の記録で、現行診断契約ではない。LightCraft v0.20.0の公開応答にない実行経路、fallback、内部cache、メモリ情報は収集・推定せず、旧診断形式との互換も維持しない。領域描画、最終解像度・容量・timeoutの受入と実RAW性能測定は別の確認範囲であり、synthetic probe成功と混同しない。

## 将来のエンジン更新

更新は次のfocusedな流れで行う。変更に直接関係しないsuite、benchmarkや旧版比較は標準手順に追加しない。

1. 新upstream version／tag／commitを固定し、関連差分とmanaged patchへの影響を確認する。
2. 専用のclean checkoutでmanaged patchを追随する。`git apply --check`を含め、部分適用・重複・余分なdiffがないことを確認する。本家の現像式を独自に移植しない。
3. manifestのversion／commit、patch digest／targetsを更新し、manifestをidentityの正本として保つ。
4. 変更に関係するNative focused test、build、実binary probeを行い、receipt／manifest tuple／actual binary SHAを照合する。Before／Preview／Region contractsとgeometry descriptorを確認し、CPU／DX12の基本描画を確認する。
5. GenzoRoom側の関連focused regressionを行う。RAW Viewer smokeは下記の単一commandで実行する（persisted RAW Recipeのbest-effort restoreとRAW編集Resetも含む）。変更が影響しない領域の全suiteは実行しない。
6. 短いWindows実機目視でPreview、Before／After、操作可能性を確認する。失敗や明確な異常があれば、観測された範囲だけ追加調査する。
7. focused regressionに問題がなく、有用な修正・改善がある新versionを採用する。旧versionより高速であることや画素完全一致は条件にしない。
8. 更新後のmanifest／receiptと変更した関連文書を揃える。旧Recipeの事前変換、旧engine切替やmigration frameworkは導入しない。

Resident管理、cache-pressure退役、Headlessの重複path照合はGenzoRoom管理patchがLightCraft内部で拡張している機能である。LightCraft更新時は、上流に同等のResident lifecycle／退役契約やpath lookupが入ったかを対象コードとfocused testsで照合し、必要な差分だけを移植する。既存patchを機械的に削除・重複適用せず、Headless API応答、退役済みID、再Import、path alias／missing-path契約を確認してmanifest・receiptへ反映する。FS-03-R1のsymlink参照先変更は既知の受容制約として扱い、具体的な実害がない限り更新範囲を広げない。

性能benchmark、RSS／VRAM長時間測定、Pan trace、scheduler timing matrix、budget policy比較などはこの標準フローに含めない。明確な回帰等の兆候がある場合だけ、原因を絞る追加調査として実施する。

### 旧checkoutと生成物の整理

新しい正式版への移行、必要な総合検証、関連文書の更新が完了したら、旧版checkout、完了済みPhaseのCargo target、パッチ適用確認用環境、旧Native binary、一時診断物、古い配布物を個別に整理候補として確認する。将来再利用する可能性や再構築時間だけを理由に物理環境を保持しない。研究成果、設計根拠、upstream commit、managed patch、監査・検証記録はGit管理下に残す。通常工程での圧縮アーカイブ作成は必須としない。

削除前には現行source／resolver／起動・build scriptからの参照とGit管理情報の依存を調べ、対象と影響を具体的に提示してユーザーの承認を得る。alternatesだけでなく、`.git`ポインタ、Git directory／common directory、worktree管理情報、`core.worktree`等の設定、junction／symlinkと必要なhard linkも確認する。削除後は保持したcheckoutでGit操作とsource検証を行い、現行Cargo target、Native binary／receipt、Desktop build cacheと最新配布物が保全されていることを確認する。

2026-12-08時点のp1 fallback receiptは、patch SHA `4201676eacbd2ffb91ef78da675cad06e36ba38abf3064579f62b666f89864d0`を記録し、現行manifestのmanaged patch SHA `bf4f348a545c83d46e3c80daa747aa8b0212479df558490441a3256946d36b4a`とは一致しない。これは今回の容量整理による回帰ではない。次回LightCraft更新時にfallbackの必要性、resolver候補順、現行manifestとの契約適合性、不要な旧binary参照の廃止可否を確認する。今回の整理工程ではresolver、receipt、manifest、Native binaryを変更していない。

容量整理で作成した一時保全アーカイブは`I:\archive\genzoroom\lightcraft-retired-workspaces-20261208.tar.gz`に保管している。次回LightCraft正式版への移行と総合検証が完了した時点で、削除可否をユーザーと確認する。このアーカイブは恒久保存や通常工程での作成義務を意味しない。

### RAW Viewer Smokeと任意のBenchmark

repository rootのPowerShellで実行する。Frontendの既存npm依存とrepository `.venv`が必要。

```powershell
.\.venv\Scripts\python.exe native/lightcraft/raw_preview_smoke.py
.\.venv\Scripts\python.exe native/lightcraft/raw_preview_smoke.py --json-out artifacts/raw-preview-smoke-YYYYMMDD.json
```

通常はcorrectnessのみ。実managed EXEのready・receipt／SHA・Preview／Region各contract 1・geometry descriptor 2を確認し、Viewer lifecycleはReact／Region fixture、Recipe復元・失敗後Resetは既存API統合fixtureで確認する。Nativeの全面render probeは重複しない。Draft／Fullのbitmap差は許容し、同revision／viewのgeometry・Native／Full寸法・aspect・表示scale／offset／Whole領域を照合する。ブラウザ実動作・実RAW画質の目視を代替しない。`--json`はstdoutへschemaVersion 1のJSON、短い結果はstderrへ出す。失敗はstageと固定codeで記録する。

JSONは更新時の任意の比較資料として保存できる。過去版とのJSON diffや速度比較は必須工程ではない。生成結果を自動commitしない。

RAW Preview Benchmarkは `/developer` → RAW Preview → RAW Viewerベンチマークで利用する正式なDeveloper Diagnostics。代表RAWのAsset UUIDとCPU／DX12を指定し、ウォームアップ1回＋測定3回で個別結果とmin／median／maxを取得する。既存Full JSON exportにも `rawPreview.viewer` として含まれ、RAW側exportも共通download方式を使う。Asset UUID・RAW path・Recipe・PNGはexportしない。性能回帰の疑い、またはViewer／transport等の改善評価時に任意で実行し、数値を更新の必須性能判定にはしない。

CLIでBackend adapter側だけを軽く測る場合は、同じSmokeへ `--benchmark --raw-file <代表RAW> --json-out <保存先>` を追加できる。これはNative／MCP／Backend経路の観測であり、Frontend decode／Viewer adoptは収集しない（JSONにも明示）。Viewer側を含む測定はDeveloper Diagnosticsを使う。Benchmarkの遅さや取得失敗はSmokeのcorrectness結果を変更しない。実行時間の上限はhang検出用で、性能threshold、旧版比較、長時間memory追跡やpolicy tuningは行わない。

## 上流に同等機能が入った場合

独自patchを削除する場合は、変更するcontractに直接関係する範囲で上流binaryのboolean Before schema、import基準、kind・fingerprint・geometry、PNG／After互換性をfocused regressionとbinary probeで確認する。契約名が異なる場合は最小のadapter変換で同じ保証を満たし、画像種別を推測しない。互換性確認後、manifestの`patches`を空にしてpatchを削除し、nativeの機能テストが上流側にあるかGenzoRoom管理のprobeで代替されることを記録する。clean upstream buildでもreceiptとactual binary SHAを照合する。patch不在を理由に能力検査を省かない。


## C1 Region検証の追加（2026-10-25）

> **過去の契約導入probe記録:** 以下のCPU／DX12、多数の入力境界、高entropy PNG、capacity／budget probeはC1のRegion機能導入時の受入証跡であり、将来version更新の標準要件ではない。Region contractまたは関連adapterを変更する場合に限り、変更した契約境界に必要なprobeを選択する。

固定upstreamは変更しない。同じ管理patchに `region.rs` とtests、C0のschema/contract/fixture artifactを含める。prepareはNative artifactがFrontend正本と一致すること、およびBackend schemaの一致を確認し、不一致ならbuildを中止する。既存Before/Whole tool schemaを拡張せず、独立 `render_region_preview` の `region_contract:1` を検出する。

`--build` は従来の全MCP試験・release build・B1 probeに続けて `region_probe.py` を実行し、成功後のみRegion contract入りreceiptを発行する。`--binary` も同じ実probeを行う。CPUと独立DX12 processで実Plan、Full/Draft、Before baseline、cache OFF/ON/tiny拒否後継続、Whole→Region→Whole、unknown schema/operation/version/oversized拒否、高entropy PNG、Full source選択、settings不変を確認する。GPU adapter不在は明示skipとする。このWindows実測ではDX12を実行した。probeはBackendのmethod-aware bounded transport/validatorを利用するため、repository Python環境とPillowが必要。

C1 EXE：`I:\code\genzoroom\.tmp\lightcraft-c1\target\release\lightcraft-cli.exe`、SHA-256 `2c7b7f01e366c56151dedffa0fc2b2af3496a035e3bba5a384a3fdcc1ac26812`。patch digest `e00ef2754b072076c54da746f145d7edbd87b331fa557f9ca38fd9b5948cc26e`。隣接receiptのupstream commit/digest/SHAとbefore/preview/region各contract1を実ファイルへ照合する。旧B1 EXE/receiptは変更せず残す。

C1初期Region budgetはPNG9 MiB / line13 MiB / metadata16 KiB / 2048軸・2,097,152 pixels。Whole17 MiB / 24 MiBとは分離する。実entropy PNG6,293,375 bytesの転送と超過拒否の境界試験を実施した。source/StagePool capacityをRSS/VRAMと混同しない。DehazeのWhole proxy由来差、実RAW memory peak、overlayの実機画質は別受入。詳細は[Region設計§12](RAW_REGION_PREVIEW_DESIGN.md#12-c1完了region-nativebackend2026-10-25)。現在のViewerはWholeのままで、C1 binaryの検証成功はC2の有効化を意味しない。

# Windows版スコープ統合調査（P0）

> **履歴資料。** 本文のP0調査・初期案と§13.2〜§13.9の設計候補は各工程当時の記録であり、現行仕様ではない箇所がある。確定済みのP2実装、完了監査、artifactおよびライセンスの最終記録は末尾の「P2実装完了・完了監査記録」を正とする。

調査日：2026-11-28（Asia/Tokyo）。GenzoRoom `main`、調査基準HEAD `340ce55a5778704c5fed9166b5f3bd87817962ae`。この表紙と§1〜§12はP0事前調査時点の記録であり、当時の未接続・未確定という記述を現行仕様として扱わない。§13.1はP1完了時点、§13.2以降はP2の設計・工程履歴。最終P2仕様と監査結果は§14を参照する。

## 証拠区分

| 区分 | 意味 |
|---|---|
| **確認済みの事実** | 指定commit、ローカル作業ツリー、既存テスト、managed patchから読める実装・契約。ソースの記載は実行確認を意味しない。 |
| **ソースからの推論** | 複数の実装境界から導く接続可能性、互換性、性能・複雑性の判断。実測値とは区別する。 |
| **実装提案** | P1／P2の候補。後続実装で決定・変更できる。 |
| **未確定・未確認** | 追加設計、ソース実行、実機確認が必要な事項。 |

このP0ではソース、patch、manifest、既存receiptの読み取りとcommit状態の確認を行った。製品コード、patch、manifest、バイナリ、既存プロジェクト文書は変更していない。テスト、ビルド、Native起動、GUI／ブラウザ操作、性能実測は行っていない。

## 1. 調査対象とソース状態

| 対象 | 調査基準 | 確認内容 |
|---|---|---|
| GenzoRoom | `main` / `340ce55a5778704c5fed9166b5f3bd87817962ae` | 開始・終了時の作業ツリーはclean。取得・更新・resetは行っていない。 |
| LightCraft upstream | `v0.20.0` / `192ff72923c39e6623f2c7ff67ab3a119deb8071` | 固定版のGit objectをソース根拠とした。現在の隣接checkout HEADは別commitのため、その状態を上流ソースとして混同していない。 |
| GenzoRoom managed patch | `native/lightcraft/patches/0001-v0.20.0-whole-frame.patch` | manifestに登録されたactive patchは1本。実SHA-256 `a72ebfa66ce04b3aea5232b8d5a665ab8a4e0a1e2e169a8deb6286639778f974`、18 targets、追加1,342行・削除38行がmanifestと整合。 |
| LightCraft artifact | 既存ローカルreceipt 2件 | 対応するEXE SHA-256はいずれもreceiptの`2e04fea8da7d84018baf7384043656af482a23986a1c63361f8200923e77eef7`と整合。実起動は行っていない。 |
| ChromaForge | `fd826150273fd0147389038fe69433e03a1e6978` | GitHub公開HEADを取得し、ソースファイルと導入commit履歴を固定SHAで参照した。 |

GenzoRoomのmanifestはupstream commit、LightCraft version、patch targets／digest、Previewを含む各Native契約versionの正本である。P0ではLightCraft更新も成果物再生成も行っていない。

## 2. GenzoRoom現行実装

### 2.1 JPEG Histogramの集計・表示

**確認済みの事実。** `AdjustedImage`はデコード済みRGBA8からBeforeを集計する。AfterはGPU描画出力、CPU Worker出力、または主スレッドCPU経路から集計し、描画に採用した結果と同じsource／Recipeを識別して通知する。Workerも同じ`collectHistogram`を呼ぶ。`collectHistogram`は全画素をR/G/B/Y′の各256 binに数える。Y′はsRGB値に対して丸めた係数`0.2126, 0.7152, 0.0722`を使う。

`AnshitsuPage`はAsset IDと画像source keyが現在のものに合う通知だけを採用し、Asset／source切替時に以前の集計を消す。`ScopePanel`はチャンネル表示、Y Only、Normal／Expandedを持ち、`HistogramGraph`は256binのSVGを描画する。ExpandedではP99を用いる。Scopeセレクターは現状Histogramだけである。

| 対象 | リポジトリ相対参照 |
|---|---|
| Histogram計算とデータ型 | [`frontend/src/histogram.ts`](../../../frontend/src/histogram.ts)、[`frontend/src/AdjustedImage.tsx`](../../../frontend/src/AdjustedImage.tsx)、[`frontend/src/adjustmentWorkerRuntime.ts`](../../../frontend/src/adjustmentWorkerRuntime.ts) |
| Scope UI／描画 | [`frontend/src/ScopePanel.tsx`](../../../frontend/src/ScopePanel.tsx)、[`frontend/src/HistogramGraph.tsx`](../../../frontend/src/HistogramGraph.tsx) |
| Asset/source所有とJPEG／Native分岐 | [`frontend/src/AnshitsuPage.tsx`](../../../frontend/src/AnshitsuPage.tsx)、[`frontend/src/ImageViewer.tsx`](../../../frontend/src/ImageViewer.tsx) |
| Scope高さ・ハンドル | [`frontend/src/scopeSizing.ts`](../../../frontend/src/scopeSizing.ts)、[`frontend/src/ScopeResizeHandle.tsx`](../../../frontend/src/ScopeResizeHandle.tsx)、[`frontend/src/style.css`](../../../frontend/src/style.css) |

### 2.2 Windows Native Previewと表示同期

**確認済みの事実。** `AnshitsuPage`はLightCraft利用時に`useRawDocument`のNative PNGをViewerへ渡す。`editable`はJPEG編集機能用の状態である。現状ScopePanelの`keyboardBlocked`にも`!editable`が使われるため、NativeでJPEG版Scope操作を有効にするには、ワークスペース全体のdialog／save／switch等のガードを保ちつつ、Native文書の可用状態に基づく判定へ変更する必要がある。

Native PreviewのHTTP応答はPNGとrevision、generation、token、serial、kind、quality、Frame等を持つ。Frontendは要求・文書所有権を検査してPNGをデコードし、遅着・古い世代・古いrevisionを破棄する。Beforeは独立要求系列で管理し、Before key、品質、サイズ等に結び付く。実効Before表示は永続Before/After状態とBackslash長押しを合わせてViewerが決める。Pan／ZoomはWhole要求サイズに影響する。Region表示はWholeを背景とし、必要なBefore/AfterのRegion bitmapを重ねる。

| 境界 | リポジトリ相対参照 |
|---|---|
| Native PNGと応答ヘッダー | [`backend/windows_raw_api.py`](../../../backend/windows_raw_api.py)、[`backend/lightcraft_raw.py`](../../../backend/lightcraft_raw.py) |
| MCP Preview要求と上限 | [`backend/lightcraft_runtime.py`](../../../backend/lightcraft_runtime.py)、[`backend/lightcraft_mcp.py`](../../../backend/lightcraft_mcp.py) |
| Frontend Preview検証 | [`frontend/src/rawApi.ts`](../../../frontend/src/rawApi.ts) |
| Whole／Before／Draft／Full lifecycle | [`frontend/src/useRawDocument.ts`](../../../frontend/src/useRawDocument.ts)、[`frontend/src/rawWholePreview.ts`](../../../frontend/src/rawWholePreview.ts) |
| Whole／Region画像所有 | [`frontend/src/rawRegionOverlay.ts`](../../../frontend/src/rawRegionOverlay.ts)、[`frontend/src/rawRegionDelivery.ts`](../../../frontend/src/rawRegionDelivery.ts) |
| ViewerのBefore／AfterとRegion合成 | [`frontend/src/ImageViewer.tsx`](../../../frontend/src/ImageViewer.tsx) |

### 2.3 リサイズ、キー、既存回帰テスト

Scope領域は暗室右パネル内で高さ15〜40%、初期30%の範囲で変更できる。値は`localStorage`へ保存する。ヘッダーにある既存selectを4種類のモードに拡張する案は追加確定仕様と一致する。

アプリケーションのキー割当は`frontend/src/editShortcuts.ts`の`shortcutBindings`に集約される。Histogramはテンキー1／2／3でRGB、テンキー0でY Only、テンキーDecimalで縦軸切替を行う。コンポーネントは`matchesShortcut()`を用い、defaultPrevented、IME、修飾キー、編集対象、dialog/menu、keyboardBlockedを確認する。`shortcutDisplay.ts`の`formatShortcut()`が表示用ラベルを組み立てる。Windows DesktopのNative menu handlerは主に設定・編集コピー／ペーストのイベントをWebViewへ中継し、Scope専用のNativeキー配送はない。

関連テストは以下に存在する。今回のP0では実行していない。

| 確認対象 | 既存テスト |
|---|---|
| Scope UI、既定表示、Y Only、軸表示 | [`frontend/src/ScopePanel.test.tsx`](../../../frontend/src/ScopePanel.test.tsx) |
| Histogram集計 | [`frontend/src/histogram.test.ts`](../../../frontend/src/histogram.test.ts) |
| JPEG集計とViewer表示同期 | [`frontend/src/AdjustedImage.test.tsx`](../../../frontend/src/AdjustedImage.test.tsx)、[`frontend/src/ImageViewer.test.tsx`](../../../frontend/src/ImageViewer.test.tsx)、[`frontend/src/AnshitsuPage.test.tsx`](../../../frontend/src/AnshitsuPage.test.tsx) |
| リサイズ・保存 | [`frontend/src/ScopeResizeHandle.test.tsx`](../../../frontend/src/ScopeResizeHandle.test.tsx)、[`frontend/src/scopeSizing.test.ts`](../../../frontend/src/scopeSizing.test.ts) |
| ショートカット・ヒント | [`frontend/src/editShortcuts.test.ts`](../../../frontend/src/editShortcuts.test.ts)、[`frontend/src/shortcutDisplay.test.ts`](../../../frontend/src/shortcutDisplay.test.ts)、[`frontend/src/shortcutHints.test.tsx`](../../../frontend/src/shortcutHints.test.tsx) |
| Native Draft／Full／Before／Asset switching | [`frontend/src/AnshitsuRawPreview.test.tsx`](../../../frontend/src/AnshitsuRawPreview.test.tsx)、[`frontend/src/rawApi.test.ts`](../../../frontend/src/rawApi.test.ts) |
| Backend Preview・MCP envelope | [`backend/tests/test_raw_adaptive_preview.py`](../../../backend/tests/test_raw_adaptive_preview.py)、[`backend/tests/test_lightcraft_mcp.py`](../../../backend/tests/test_lightcraft_mcp.py) |

## 3. LightCraft固定版の演算とNative API

### 3.1 既存Histogram

**確認済みの事実。** 固定upstreamのRaster `Histogram`はR/G/B/Lumaそれぞれ256 binの`Vec<u32>`とtotalを持つ。`Histogram::of_srgb8`は表示符号化RGBA8を規則格子で最大約100万サンプルまで間引く。CPU Pipelineの通常SDR renderとGPU renderの双方に既存Histogramがある。GPUの`wgsl/hist.wgsl`は出力RGBA8から同じ整数式でRGB・Luma binを作り、結果をGPU bufferで返す。CPU/GPU選択、fallback、画像データ、cacheはLightCraftが所有する。

RAW／非RAWともHeadless `render_preview`から`Session::render_job`を通り、現像済みの`Rendered`が生成される。managed patchの`ui.render`はBefore設定、Draft／Full、Whole／Crop Edit等を同じNative処理境界へ渡す。通常のSDRでBefore／After、Draft／Fullすべてに既存Histogramが付く構造である。

### 3.2 APIに含まれないデータ、HDR、診断表示

**確認済みの事実。** 現行MCP `render_preview` 応答には画像とmetadataがあるが、既存Histogram binsは返さない。managed patchで`Rendered.histogram`を生成した後にAPIへ追加することで、追加現像を要求せず転送できる。Region Native APIも現在はFrame／geometry等のRegion契約で、Scope集計を公開していない。

LightCraftのSDR Lumaは`(54R + 183G + 19B) >> 8`で、JPEG版Y′の係数・丸め方とは異なる。またLightCraft側は約100万サンプルへ間引く一方、JPEG版は画素全数を使う。これは表示サンプル定義の差であり、同じ画像でbin数の一致を要求できない。

HDR設定のFullでは`develop_reporting`がSDR renderのHistogramをHDR用小型renderのHistogramで置換する場合がある。HDR binsは同じ256 binでも意味・値域がSDR histogramと異なり、既存Graphの0〜255表示に直接流用できない。Draftでは別HDR計算を行わない。Display Profileや一部診断Overlayでは写真のHistogramがOverlay適用前の結果として保たれる。P1でどの集計段階を公開するかをAPI契約に固定する必要がある。

固定版LightCraft本体のRaster／Pipeline／GPU／MCP／Desktop UIに、今回対象とするWaveform、RGB Parade、Vectorscope計算・表示は見つからなかった。Desktop HistogramはRenderer内のPreview Histogramを再利用し、必要時はThumbnailへフォールバックする。P0でDesktop内部の画素結果やUIをGenzoRoomへ接続する経路は確認していない。

| 固定ソース | 範囲 |
|---|---|
| [Raster Histogram](https://github.com/storytold/lightcraft/blob/192ff72923c39e6623f2c7ff67ab3a119deb8071/crates/raster/src/histogram.rs) | `Histogram`構造、`of_srgb8`、flat words変換 |
| [CPU Pipeline](https://github.com/storytold/lightcraft/blob/192ff72923c39e6623f2c7ff67ab3a119deb8071/crates/pipeline/src/lib.rs) | `Rendered.histogram`とrender終段 |
| [Engine render](https://github.com/storytold/lightcraft/blob/192ff72923c39e6623f2c7ff67ab3a119deb8071/crates/engine/src/media/render.rs) | `develop_reporting`、CPU／GPU選択、HDR histogramの置換 |
| [GPU render](https://github.com/storytold/lightcraft/blob/192ff72923c39e6623f2c7ff67ab3a119deb8071/crates/gpu/src/render.rs)、[WGSL histogram](https://github.com/storytold/lightcraft/blob/192ff72923c39e6623f2c7ff67ab3a119deb8071/crates/gpu/src/wgsl/hist.wgsl) | GPU出力の集計・bins読み戻し |
| [Headless session](https://github.com/storytold/lightcraft/blob/192ff72923c39e6623f2c7ff67ab3a119deb8071/crates/engine/src/media/session.rs)、[MCP tool](https://github.com/storytold/lightcraft/blob/192ff72923c39e6623f2c7ff67ab3a119deb8071/crates/mcp/src/tools.rs) | `render_job`と`render_preview` API境界 |
| [Desktop Histogram](https://github.com/storytold/lightcraft/blob/192ff72923c39e6623f2c7ff67ab3a119deb8071/crates/ui-egui/src/panels/edit/histogram.rs)、[Desktop renderer](https://github.com/storytold/lightcraft/blob/192ff72923c39e6623f2c7ff67ab3a119deb8071/crates/ui-egui/src/render.rs) | Preview HistogramをUIへ渡す箇所 |

## 4. ChromaForge実装、差分、ライセンス

### 4.1 対象ソースと処理形式

調査対象はChromaForge commit `fd826150273fd0147389038fe69433e03a1e6978`。このcommitは公開repositoryの調査時HEADである。UIはRust egui、集計はRust Raster、GPU集計はWGSL/wgpu。

| 機能 | 入力・集計／データ形式 | 描画・主要関数 |
|---|---|---|
| Histogram | display-encoded RGBA8。RGB／Luma／Chromaは各256 binの`u32`、最大約1M点を規則格子でsample。Coverage maskは任意。 | `Histogram::of_srgb8_covered`。egui側`paint_plot`／`paint_plot_compact`でsoft bins・curve・fillを描画。Linear／Logarithmic scaleとrobust peak。 |
| Waveform | 同じRGBA8のsample位置とR/G/B値。128列×64段、RGB各planeを`u16` countで保持。列別sample数を補正。 | `waveform_tracks`は3 planeの重畳。`waveform_image`は98 percentileでdensityを正規化、加算色の小画像を作成しtexture化。 |
| RGB Parade | Waveformと同一のRGB plane・counts。新たな画素走査を必要としないデータ形状。 | `waveform_tracks`がplot幅を3区画に分け、各々R/G/B planeを表示。 |
| Vectorscope | RGBA8のRGBからinteger Cb/Cr座標。65×65 grid、`u32` count。Neutralは中央cell。 | `scope_cell`／`scope_uv`で座標。`paint_vectorscope`が非ゼロセルの98 percentile密度、リング、軸、彩度targets、123° skin-tone lineを描く。 |

Waveformの集計は各列でサンプルされたpixelのLuma/R/G/Bを階調64段へ加算する実装で、vectorscopeはCb/Crの固定係数でcellを求める。CPU実装がRaster側の基準になる。GPU `hist_k`はRGB/Luma/Chromaの1D binsに加えてscope gridと4-plane Waveformをbufferに保持する。UI／mode選択は`crates/ui-egui/src/panels/edit.rs`、描画は`crates/ui-egui/src/panels/histogram.rs`。Scaleは`crates/raster/src/histogram.rs::HistogramScale::height`でcountを線形またはlogarithmicに正規化する。

添付画像2の左右矢印UIは参考画像として扱う。調査commitの実装ではEdit panelの`histogram_display_menu`がmode／scaleを選ぶ。今回確定済み仕様はGenzoRoom既存プルダウンの再利用であり、矢印UIは移植対象外である。

| Source | 主な根拠 |
|---|---|
| [Raster histogram／scopes](https://github.com/emmertex/chromaforge/blob/fd826150273fd0147389038fe69433e03a1e6978/crates/raster/src/histogram.rs) | `of_srgb8_covered`、`bump_wave`、`scope_cell`、`scope_uv`、`Histogram` data |
| [egui scope rendering](https://github.com/emmertex/chromaforge/blob/fd826150273fd0147389038fe69433e03a1e6978/crates/ui-egui/src/panels/histogram.rs) | `paint_vectorscope`、`waveform_tracks`、`waveform_image`、histogram plots |
| [mode／scale menu](https://github.com/emmertex/chromaforge/blob/fd826150273fd0147389038fe69433e03a1e6978/crates/ui-egui/src/panels/edit.rs) | display menu、preview histogramと専用512px panel render |
| [GPU shader](https://github.com/emmertex/chromaforge/blob/fd826150273fd0147389038fe69433e03a1e6978/crates/gpu/src/wgsl/hist.wgsl)、[buffer assembly](https://github.com/emmertex/chromaforge/blob/fd826150273fd0147389038fe69433e03a1e6978/crates/gpu/src/render.rs) | `hist_k`、Waveform／Vectorscope buffer layout |
| [Mode regression tests](https://github.com/emmertex/chromaforge/blob/fd826150273fd0147389038fe69433e03a1e6978/crates/ui-egui/src/tests_histogram_modes.rs) | mode別描画、scale、waveform、paradeの確認 |

### 4.2 LightCraftとの共通性とコードの由来

**確認済みの事実。** ChromaForgeはLightCraftのforkで、表示符号化RGBA8、256-bin RGB/luma Histogram、規則格子sampling等の共通構造を持つ。スコープ機能はChromaForge側の開発commitに現れる。Vectorscopeの導入commitは`222b60a878a5030947aa40d15ede3ac80041494c`、Waveform／RGB Paradeは`273ae566f15545d124dbc4e7eff82c1d51550016`、GPU集計追加は`765720742c4c76384c4c0eb367bf89d807550009`。

現行ChromaForgeはRasterにCoverage mask・Chroma追加、GPU bufferにscope/wave各plane、eguiに表示機能を含む。GenzoRoomが使うLightCraft v0.20.0にはこれらのスコープ計算は存在しない。構造を参考に小規模演算を選択的に実装できる。Rust egui、Catalog／develop pipeline、一般UI、Cache／Renderer全体は取り込まない。

**P0時点のライセンス判断（履歴）。** ChromaForgeの固定commitはMITまたはGPL-3.0-or-laterを掲げる。`NOTICE`はfork由来コード等を記録し、対象のRaster Histogram／scope、対象WGSL、scope描画部分に対する別条件の記載は確認できなかった。後続P2実装でのコード由来の最終判断は§14.5に記録する。

| 根拠 | リンク |
|---|---|
| ChromaForge LICENSE／NOTICE | [LICENSE](https://github.com/emmertex/chromaforge/blob/fd826150273fd0147389038fe69433e03a1e6978/LICENSE)、[NOTICE](https://github.com/emmertex/chromaforge/blob/fd826150273fd0147389038fe69433e03a1e6978/NOTICE) |
| LightCraft license | [Cargo.toml](https://github.com/storytold/lightcraft/blob/192ff72923c39e6623f2c7ff67ab3a119deb8071/Cargo.toml) |
| GenzoRoom license／notice packaging | [`LICENSE`](../../../LICENSE)、[`desktop/packaging/collect_distribution_materials.py`](../../../desktop/packaging/collect_distribution_materials.py) |
| MIT条件 | [Open Source Initiative: MIT License](https://opensource.org/license/mit) |

## 5. 再利用性と機能別難易度

| Scope | P0見立て | 再利用／追加実装 |
|---|---|---|
| Histogram | 低 | Nativeの既存4×256 binsをPreview metadataで受け、JPEG版`ScopePanel`／`HistogramGraph`へ供給。UI、スケール操作、領域、リサイズを再利用。Luma定義とsampling表示は異なる。 |
| Waveform | 中 | ChromaForgeのRGB列×階調集計をWhole RGBA8から作り、密度を小画像へ描画。 |
| RGB Parade | Waveformと同時なら低〜中 | RGB平面をWaveformと共有し、描画を3列に分割。集計は共通化できる。 |
| Vectorscope | 中 | RGBA8上のCb/Cr変換、固定格子集計、Canvas上のdensity plot／rings／targets／skin lineを追加。 |

**ソースからの推論。** Histogram単独なら既存データがあり、他3種類用の抽象基盤は不要である。WaveformとParadeは同じ集計が必要なので一緒に実装する合理性がある。Vectorscopeの座標・描画は独立性が高い。P1で4種類すべてを完成させる必要はなく、段階実装が最小リスク・最小複雑性となる。

## 6. 推奨するNative／Backend／Frontend接続

### 6.1 Native／managed patch

**提案。** P1では既存`render_preview`応答に任意のHistogram metadataを追加する。Nativeで既に作られた`Rendered.histogram`を使い、初回契約はSDR RGB/Luma各256 countsとtotal/sample countとする。RGB値・サンプル数の範囲・field versionを定める。Wholeの追加現像は行わない。Before／AfterとDraft／Fullはそれぞれ対応する`render_job`結果と同期させる。

P1は4KBの固定長binsがあり、既存MCP metadata制限16KiB内で渡せる見込み。ただし既存metadata validationは許可キー集合を厳密に検査するため、Native schemaとBackend validatorを同時に拡張する必要がある。HDRではSDR binsの位置を確定し、既存GraphへHDR分布を誤表示しない。

P2の初期案はWholeの現像済みRGBA8からNative CPU側でRGB waveform planesとvectorscope gridを一度に集計する。LightCraftがGPU renderを選んだ後にPNG用readbackがあるため、Native側の追加画像renderは原則不要。GPUへ処理を追加するのはCPU追加走査の性能測定で必要性が示された場合とし、GenzoRoomはGPU backend／StageCache／memoryを独自管理しない。

### 6.2 Backend

**提案。** 既存`render_preview` MCP tool、Preview validator、`PreviewFrame`、Windows HTTP preview応答を延長する。P1の小さいbinsはbounded JSON metadataまたは既定の制限に収まるbinary headerが候補。P2は無圧縮密度データが既存MCP text metadata上限を超えるため、画像と集計を同じ応答に含めるbounded binary envelope／multipart等の候補設計が必要である。既存Preview画像とデータの所有ID・revision・generation・Before key・qualityを同じ応答に結び付ける。スコープだけの現像要求や別APIを作る理由は現状見つかっていない。

### 6.3 Frontend

**提案。** `RawFrame`に任意Scope dataを載せ、PNGと同じ候補・採用lifecycleで更新する。Asset切替、文書generation、revision、Before keyが変わった遅着値を破棄する。Before表示には対応するBefore binsを選択する。Whole imageが採用されるとscopeも同時に採用する。Region合成ではRegion tilesを再集計せず、表示中のWhole baseに属するscopeを使う。Zoom／Panで表示範囲が変わってもscopeはWhole imageに対応させる。

既存selectの選択肢をHistogram、Waveform、RGB Parade、Vectorscopeにする。JPEG版のHistogram controls、ショートカット、`ScopePanel`／Graph、header、scope sizingを再利用する。新しい3種類はCanvas 2Dのdensity imageと目盛り描画を候補とする。Scope選択は表示状態なのでRecipe／History／Undo・Redoに保存しない。

追加確定仕様に従いChromaForgeの矢印切替UIは実装対象外。Histogramの既存操作とキー割当は維持する。P2追加ショートカットの割当はこの調査では決定しない。既存テンキー割当との競合を避ける場合、候補は未使用の`Shift+H`だが、中央レジストリ、platform label、shortcut一覧、focus guardを含め別途確定する。

## 7. データ量と性能上の論点

以下は配列要素数からの概算で、性能計測値ではない。

| Data | 内部サイズ／preview 1枚 |
|---|---:|
| Histogram RGB+Luma 4×256×u32 | 4 KiB |
| Waveform/Parade共用 RGB 3×128×64×u16 | 48 KiB |
| Vectorscope 65×65×u32 | 約16.5 KiB |
| 3種類の全データ合計 | 約68.5 KiB（base64化で約91.4 KiB） |

P1は集計を再利用すれば計算増よりserialization、validation、frontend parsingが主となる。P2は最大約1M点sampleの追加走査、bin更新、転送・描画が加わる。既存NativeのWhole PNG上限17MiB、MCP Preview line上限24MiB、metadata text上限16KiBを考慮する。P2の配列をtext metadataへ直列化する方式は上限に収まらない。必要な格納・transportはスコープ応答に限って有界にする。メモリ保持は現行表示中Wholeと必要なBefore/Afterに限定する案であり、実際のframe lifetimeは実装で検証する。

すべての2D分布を毎回計算すると切替は即時だが、Histogramしか見ていない時もCPU集計する。選択中のみ集計すると処理を減らせる反面、切替時に同じrendered bitmapへアクセスでき、待ち時間中の表示と追加通信を適切に扱えることが条件となる。**提案**はP2初期試作でWaveform/Parade共通データとVectorscopeを一括集計し、Draft／Fullで実測してから最適化すること。Draft頻度とサンプル数はP0では決めない。

## 8. UI・ショートカットに関する提案

- Selectの初期値はHistogram。モード順はHistogram、Waveform、RGB Parade、Vectorscopeを提案。モード選択の永続化は今回は決定しない。選択状態をRecipe／Historyへ記録しない。
- HistogramはJPEG版の通常／拡大、R/G/B、Y Only、ヒストグラム表示、キー操作を保つ。Linux/macOS向けshortcut仕様も既存registryが担い、Windows WebViewでの物理テンキー動作を実機で確認する。
- WaveformはRGB重畳、RGB Paradeは3列表示、Vectorscopeは円形scope、Cb/Cr軸、skin-tone lineを候補とする。Linear／LogarithmicはChromaForgeの計数正規化を参考にできるが、P2で仕様決定する。
- Scope resize handleとpanel basisを再利用し、描画だけ既存Histogram Graphから分岐する。
- Histogramのショートカットは維持。Scope切替shortcutはP0で割り当てない。候補キーは追加時にcentral registryと一覧・フォーカス条件を一緒に確認する。

## 9. P1／P2実装候補ファイル

具体的な対象ファイルと分担は実装開始時に再確認する。下表は調査からの候補であり確定変更一覧ではない。

| 工程 | 主な候補 |
|---|---|
| P1 Histogram | Native patchの`crates/mcp/src/headless.rs`・`tools.rs`、`native/lightcraft/manifest.json`および既存build／receipt validation。Backend `lightcraft_runtime.py`、`lightcraft_raw.py`、`windows_raw_api.py`。Frontend `rawApi.ts`、`useRawDocument.ts`、`rawRegionOverlay.ts`、`AnshitsuPage.tsx`、`ScopePanel.tsx`。 |
| P2 Waveform／RGB Parade | P1のNative／Backend応答にbounded 2D dataを加える。NativeでRGB列・level bin生成。Frontendにscope mode選択とCanvas 2D／density画像描画を追加。既存scope領域とresize handleを使う。 |
| P2 Vectorscope | NativeにCb/Cr格子生成、同じ2D data transportを使う。FrontendにVectorscope renderingを追加する。Waveformと分割して実装可能。 |
| attribution | ChromaForge由来コードを採用する場合に、適用した断片の由来とMIT表示を配布third-party noticesへ追加。 |

README／CHANGELOG／architectureの更新はP0の作業対象ではない。機能完成後にユーザー向けREADME更新の必要性を判断する。

## 10. 必要最小限のテスト計画

P0では実施していない。実装時には変更境界に絞る。

1. Native managed patchのfixed HEAD適用、manifest digest／targets、schemaとreceipt、合成画像でのSDR Histogram。Draft／FullとBefore／Afterの応答tupleを確かめる。非RAWも同じPreview境界を通ることを確認する。
2. Backendのmetadata shape、bin数／数値型／上限、欠落フィールド、壊れた応答、stale revision、MCP Preview envelope sizeをfocused testする。
3. FrontendでNative histogram mapping、Preview採用と同時のscope更新、Before toggle／Backslash、Draft→Full、遅着・Asset switch・generation変更、Region base同期を確認する。JPEG Histogram・shortcuts・scope resize回帰を既存テストで確認する。
4. Frontend関連Vitest、TypeScript check、production build、`git diff --check`を実行する。Backend／Native変更があれば該当側のfocused test／buildも実行する。全suiteは影響範囲が必要性を示す場合に限る。
5. P2で合成gray・原色・横方向ランプを使い、Waveform列、Parade plane、Vectorscope中心と方向、density scale、Canvas小領域を検査する。追加render／通信なしで切替できるかテストする。

## 11. 未確定事項と実機確認

1. **HDR。** SDR Histogram binsをどのNative境界から取得し、HDR editでどの表示を維持するか決定が必要。既存0〜255 GraphへHDR Histogramを誤表示しない。
2. **Crop Edit。** Current Whole HistogramとCrop画像の表示領域が一致しない。P1はcrop edit中scopeを一時非表示とする案だが、確定していない。
3. **Diagnostic overlays／interaction previews。** シャープネスOverlay、Point Color Overlay、Curve／Mixer／Point Color draft previewそれぞれで、写真本体の分布を示すかoverlay結果を含む分布にするか決定が必要。現状診断Histogramはoverlay前の値を保つ境界がある。
4. **Region。** 初期仕様提案はWhole画像全体のscopeとし、Region tilesごとのscopeは集計しない。Region displayがWholeBefore／WholeAfterを採用した時に対応するscopeを保持できるか実装境界を確認する。
5. **Draft更新頻度。** すべてのDraftで2D集計するとCPU費用がある。性能計測前にthrottle／間引き頻度を確定しない。
6. **Native schema・transfer.** P1固定長HistogramはJSON metadataへの追加候補。P2密度配列は既存16KiB metadata上限を超えるため、有界binary envelopeの詳細方式が未決定。
7. **shortcut候補。** `Shift+H`は検討候補にすぎず割当未確定。KeyboardEvent.code、IME、NumLock、JISキーボード、入力欄・dialog／menuを含むWindows実機確認が必要。
8. **samplingと色定義。** LightCraftとJPEGで全画素／約1M sample、Y′係数が異なる。P1は各backend固有のnative Histogram表示とする提案であり、数値同一性は保証しない。
9. **実機性能・見た目。** Windows Desktop、RAW／非RAW、DX12／CPU fallback、Before／After、Draft／Full、zoom、Region、panel resizeについてGUIによる受入は未実施。P0の配列byte数は概算であり、時間・RSS・転送時間の測定ではない。
10. **ライセンス詳細。** 実際に移植するコード断片、著作権行、NOTICEの対応範囲をP2の対象選定時に再確認する。

## 12. P0結論と段階実装提案

**確認済みの事実。** JPEG Histogram UIと操作、Windows Native Preview lifecycle、Scope layout resizeはすでにある。LightCraft v0.20.0 Preview結果にHistogramが内在するが、現行Native API応答とGenzoRoom Windows Scopeは取得・表示を接続していない。Waveform／Parade／Vectorscopeの演算はChromaForgeに参考実装があり、固定LightCraftにはない。

**推奨。** P1はHistogramだけを完成させ、既存LightCraft集計をPreviewへ運び、JPEG版Scope UIとリサイズを利用する。P2でWaveformとRGB Paradeを共有集計として追加し、その後Vectorscopeを追加する。全4種類を一括必須にせず、P1で未使用の汎用scope基盤を設けない。この順序は既存実装の再利用度、Waveform／Parade間の集計共有、Vectorscopeの独立した変換・描画要件による推論である。

## 13. 後続工程記録

この節以降へP1／P2の実装、仕様決定、監査を時系列で追記する。P0本文・commit境界・調査対象SHAは履歴資料として維持する。

### 13.1 P1 — 実装・完了記録（2026-11-28）

> P1完了時点の仕様スナップショット。ここに記録した`X-Raw-Histogram` HTTP header契約はP2-B2で廃止済み。現行Whole HTTP契約は§14.2を参照する。

**現行仕様・確認済みの事実。** LightCraft v0.20.0 / `192ff72923c39e6623f2c7ff67ab3a119deb8071`の通常Whole Previewが生成する`Rendered.histogram`を再利用する。RAW／非RAW、Before／After、Draft／Fullの応答にRGB／Luma各256 binsとサンプル数を含める。Nativeは`histogramContract: 1`で公開し、Backendはbin合計とsamplesの一致を再検証せず、転送形式の基本検証を行う。

Backendは4,100 bytes（little-endian u32 × 1,025、R/G/B/Luma各256値とsamples 1値）へpackし、PNG Preview応答の`X-Raw-Histogram-Format: u32le-r256-g256-b256-luma256-samples-v1`と標準Base64の`X-Raw-Histogram`で送る。Frontend `rawApi.ts`が既存Preview応答で復号し、Lumaを既存Histogram型の`y`へ対応させる。画像と同じ採用判定・WholeSurface・RawState経路を利用し、別のHistogram要求・集計・再デコード・追加現像はない。

Draft／Full、Before／After、Backslash中のBefore表示に対応し、通常Curve／Mixer／Point Color Draftは採用PreviewのHistogramに同期する。Region表示では表示中のWhole画像に対応するHistogramを選択し、Regionタイル単体は集計しない。Crop編集中、シャープネスAltドラッグ中、Point Color範囲表示中は更新を止め、同じ画像の直前の有効値を保持する。画像切替では旧画像の値を残さない。

既存`ScopePanel`、`HistogramGraph`、Histogramプルダウン、RGB／Y Only／Normal／Expanded操作、サイズ変更・高さ保存、テンキー1／2／3／0／Decimalショートカットを再利用する。Docker版JPEGのHistogram処理・表示は維持する。Waveform、RGB Parade、VectorscopeはP2以降の未実装機能である。

Whole固有のmetadata／Histogram検証、Region固有metadata検証、共通PNG本体検証を分離した。共通本体検証はPNG signature／CRC／終端／寸法／サイズ上限／Pillow decodeを維持する。Regionは`image/png` MIMEを確認し、失敗を`raw_invalid_region_response`へ変換する。Whole用Histogram shimはない。

managed patchは`native/lightcraft/patches/0001-v0.20.0-whole-frame.patch`。18対象ファイルを維持し、累積差分は追加1,379行・削除41行（P1-A前は1,342／38、今回純増34行）。SHA-256は`4201676eacbd2ffb91ef78da675cad06e36ba38abf3064579f62b666f89864d0`。manifest、`build.py`契約確認、artifact receiptに`histogramContract: 1`を含む。upstream、LightCraft version、既存patch構成は変更していない。詳細な移植差分は[LightCraft v0.20 upgrade plan](LIGHTCRAFT_V020_UPGRADE_PLAN.md#histogram-contract-managed-patch-addition-2026-11-28)を参照。

実装工程はP1-A／B `52e30c8`、P1-C `254160f`、同期修正`d932df9`、Mixer競合`1bf084f`、破棄簡素化`361c43e`、Begin契約修正`e29ad76`、Region検証分離`f91bb31`、既存検証契約維持`7858c9b`、旧Recipe単体保存撤去`a153403`／`61a016c`、Cropテスト追随`acd8990`。Histogramと操作の回帰原因はHistogramではなく、`1fdaa3e`で加わったBegin応答への`sourceWbMode`必須判定だった。F6のMixer送信時判定は独立した予約済みPreviewの競合経路があるため維持した。

工程ごとのテスト件数は各実装報告に従い、異なるコード状態の件数を合算しない。実Native Region試験成功、Histogram関連focused test／Backend・Frontend focused test成功、manifestとpatch digest整合を確認済み。Windows Desktop実機はユーザー確認済み。Docker関連回帰テスト成功、Dockerコンテナ上の実行確認は未実施。SQLite Smoke Testの既存失敗はP1対象外。旧Recipe単体保存廃止に伴う旧エラーコードの残存表示分岐は今回の修正対象外。

### 13.2 P2-0 — 調査基準と設計判断（2026-11-29）

GenzoRoomの調査基準は `main` の `1f20eb14de898710aa9d1892f38f4406517ca8e9`。作業開始時のツリーはclean。§1〜§12はP0の履歴、§13.1はP1完了時の仕様として参照した。[v0.20移植計画](LIGHTCRAFT_V020_UPGRADE_PLAN.md)と[更新ガイド](UPDATE_GUIDE.md)に沿い、現行[manifest](../../../native/lightcraft/manifest.json)のLightCraft v0.20.0、固定commit `192ff72923c39e6623f2c7ff67ab3a119deb8071`、active patchのSHA-256 `4201676eacbd2ffb91ef78da675cad06e36ba38abf3064579f62b666f89864d0`を照合した。ローカル参照checkoutのHEADと改行を正規化した全差分は、固定commitと正式patchに一致した。ChromaForgeは `fd826150273fd0147389038fe69433e03a1e6978` のファイルを直接確認した。以下の「推奨」は後続工程向けの設計で、ソース確認、推論、実機未確認を区別する。

| 論点 | ChatGPT提示候補 | Codexの評価と推奨 |
|---|---|---|
| 集計位置 | Wholeの現像済みRGBA8 | 採用。共有 `ui.render` に処理を置き、PNGのheadless `render_preview` からだけ有効化する。共有ヘルパー全体に追加すると `render_photo` やRegion等にも契約が波及する。 |
| 集計仕様 | 規則格子、RGBの3面、約100万サンプル | 採用。幅128未満で固定格子に空白列が出る点と、極端な縦横比で一律のstrideが各軸の情報を落とす点を考慮し、軸別サンプル数と狭幅列の展開を定義する。 |
| MCP | WFM Base64を第三のcontentへ | 採用。既存のJSON textとは異なる固定接頭辞を持つ標準text contentを使う。内部側の一時値は既存metadataから取り除いてからシリアライズする。24 MiB枠を維持できる。 |
| HTTP | 同じbody内にPNG・Histogram・WFM | 採用。専用MIMEと `X-Raw-Png-Bytes` で境界を確定する。通常は3領域、特殊表示はPNG領域だけとし、要求と既存echoから判定する。 |
| 採用と描画 | P1の保持経路、Canvas 2D | 採用。HistogramとWFMを一対で扱い、既存の採用・復元箇所を追随する。表示補正はCanvas用に計算する。操作、初期scale、保存動作は§13.9で仕様確定を待つ。 |

### 13.3 Native集計

**確認済みの事実。** managed版の `crates/mcp/src/headless.rs::Headless::call` の `ui.render` 分岐（337行付近）は、`Session::render_job` → `job.run()` → `session.accept(&render)` → `render.rendered` → `write_image` と進む。CPU pipelineとGPU出力は `crates/pipeline/src/lib.rs::Rendered.image: Rgba8` に収束する。CPUとGPUの実装が持つdeep出力とは別に、ここで使うのは既存の表示用8-bit画像。RGBA8は `crates/raster/src/lib.rs` の `get(x,y)` で参照できる。`as_bytes()` は `Vec<u8>` を生成するので、全画素の複製を避ける集計には使わない。根拠は固定版の [Engine render](https://github.com/storytold/lightcraft/blob/192ff72923c39e6623f2c7ff67ab3a119deb8071/crates/engine/src/media/render.rs)、[CPU pipeline](https://github.com/storytold/lightcraft/blob/192ff72923c39e6623f2c7ff67ab3a119deb8071/crates/pipeline/src/lib.rs)、[GPU render](https://github.com/storytold/lightcraft/blob/192ff72923c39e6623f2c7ff67ab3a119deb8071/crates/gpu/src/render.rs)、[正式patch](../../../native/lightcraft/patches/0001-v0.20.0-whole-frame.patch)。

| 経路 | ソース確認と集計方針 |
|---|---|
| 通常Whole | RAW／非RAWは同じ出口。Beforeは既存 `before`、品質は `draft()/Full` の分岐を経る。全組み合わせで出力済みRGBA8を集計する。 |
| 操作専用Draft | Curve（通常／Targeted）、Mixer、Point ColorはBackendから同じ `render_preview` へ到達する。Point Colorの範囲表示付きだけを省略する。 |
| Region用Whole | Whole Surfaceの取得は `render_preview`。タイルとplanは `render_region_preview` → `ui.region` の独立経路で、タイルが範囲表示付きでもWFMを付けない。 |
| 特殊Whole | `crop_edit == true`、`sharpen_preview.is_some()`、`point_color_range_index.is_some()` を集計前に判定できる。index 0も省略対象。Native既存Histogram metadataは維持し、P2のHTTPではScope領域を送らない。 |
| 共有呼び出し | `crates/mcp/src/tools.rs::call_tool` の `render_preview` 分岐は `render_photo` ヘルパーに委譲する。`render_photo` 公開toolも同じヘルパーを呼び、`ui.render` はRemote GUI側の `crates/ui-egui/src/control.rs` にも実装がある。PNGかつheadlessの `render_preview` 専用の内部引数をヘルパー経由で渡す。JPEG変換、直接の `ui.render`、Remote GUI、公開 `render_photo`、Screenshotは既存出力を維持する。 |

**ソースからの推論。** PNG書き込み前の `&img` はCPU/GPUのいずれでも既に利用可能で、ピクセルの追加コピー・デコード・現像を伴わない。通常Wholeの全採用候補で先に集計しておけば、Histogram表示中も切替時に通信や現像が不要になる。同じNative toolを利用する縮小サムネイルや開発診断も通常Wholeとして集計される。まずこの負荷を測り、選択時集計やGPU集計は測定で必要性が判明した場合に検討する。Engineの現像処理、StageCache、GPU shaderは対象外。

**ChromaForgeの確認結果。** Rasterの `bump_wave` と `Histogram::of_srgb8_covered` はLuma/R/G/B各128×64、u16飽和で、strideは `ceil(sqrt(pixelCount / 1,000,000))`、横列は `floor(i * 128 / samplesAcross)`、階調は `floor(v * 64 / 256)`。任意のcoverage maskを利用できる。eguiの `waveform_tracks` はR/G/Bのみを選ぶ。関連テストは `the_waveform_places_tones_by_column`（左右、チャンネル、サンプル合計、pack round-trip）、`an_hdr_waveform_tops_out_at_sdr_white`、`a_flat_photo_draws_an_even_waveform_whatever_its_width`（300/517/1000pxの均一輝度）。P2ではWFM用Luma面・HDR専用ルート・coverage maskの追加は不要と判断した。現行PNGに現れる画素を数えるので、黒い補正境界も含まれる。根拠は [Raster集計とテスト](https://github.com/emmertex/chromaforge/blob/fd826150273fd0147389038fe69433e03a1e6978/crates/raster/src/histogram.rs#L616) と [egui描画とテスト](https://github.com/emmertex/chromaforge/blob/fd826150273fd0147389038fe69433e03a1e6978/crates/ui-egui/src/panels/histogram.rs#L544)。

**推奨集計。** 有効なRGBA8サイズを `w,h > 0` とする。 `nx = min(w, 1024)`、`ny = min(h, floor(1_000_000 / nx))` を用い、各軸のサンプル位置を `floor((2*i+1)*w/(2*nx))`、`floor((2*j+1)*h/(2*ny))` とする。中央取りの規則格子で、正方形2048pxでも100万点以内。細長い画像でも短辺を独立に維持できる。広い画像では列 `floor(i*128/nx)` へ加算する。 `nx < 128` ではi列に一度集計し、出力列cに `floor((2*c+1)*nx/256)` の集計列を最近傍で展開する。1px幅なら全出力列が同じ分布になる。この場合に出力列の和が元画素数を超えるのは表示幅を埋める仕様である。各RGB値の `v >> 2` を階調binとし、alphaは重みに使わない。カウンターは飽和加算。固定サイズの出力は、R/G/B → 左から右の列 → 黒から白のlevelの順にlittle-endian u16を連結する。セル先頭は `2 * ((plane*128 + col)*64 + level)`。計24,576セル、49,152 bytes。小画像、両方向の極端なアスペクト比、階調境界、通常境界内での加算、飽和helper、byte orderをA1で検証する。規則格子の周期模様への偏りやDraftとFull間の見え方はDで確認する。

### 13.4 Native MCPとBackend

**確認済みの事実。** `ToolResult.content` は `Vec<Value>`。`tools.rs::image_result`（565行付近）はPNGの一時ファイルを読み、PNGのままなら再デコードせず、imageとJSON metadata textをこの順で生成する。RegionとScreenshotもこの関数を共有する。`backend/lightcraft_mcp.py::call_tool_result` はtoolの包絡、`isError` とcontent配列を扱う。Wholeは24 MiB、Region renderは13 MiB、他のRPCは原則1 MiBのline上限。 `lightcraft_runtime.py` の子プロセスのreader limitは24 MiB。 `lightcraft_raw.py` のPNG上限は17 MiB、metadataはUTF-8で16 KiB。

**推奨MCP契約。** headlessの通常 `render_preview` PNGに限り、成功contentを順に① `type:image`・`mimeType:image/png`、② `type:text`・既存JSON、③ `type:text`・厳密な `genzoroom-waveform-v1:` 接頭辞に続く標準Base64とする。Base64は65,536 ASCII文字、末尾paddingなし。特殊Wholeは①②のみ。応答エラー、Region、他toolは既存と同じ。 `ui.render` の内部応答が `Value` なので、集計結果を既存 `base64_encode` で一度符号化し内部キーで渡し、`render_photo` はキーを取り出して一般metadataから除去した上で、`image_result` 成功時だけ末尾へ追加する。この接続なら共有 `image_result`、Backend trait、Remoteのprotocolを変更する必要がない。PNG封筒最大時のBase64は23,767,724 bytes。metadata自身16,384 bytesとWFMの65,536 bytesを加えた段階で、24 MiBまで1,316,180 bytesあり、さらに接頭辞、JSON包絡・metadata二重エスケープの余裕がある。実binaryの最大付近の出力をA3で検証する。

**Backend接続。** PNG・metadata・Scopeの検証は `lightcraft_raw.py::_validate_png`。通常は3要素、特殊は2要素を期待し、metadataは第2要素、WFMは第3要素のtype／接頭辞／文字長／厳格Base64／復号後固定長を検査する。メタデータのstrict keys、photo id、Before fingerprint、quality、frame geometry、PNG検査は維持する。Scopeは通常だけ `PreviewScopeData(histogram: bytes, waveform: bytes)` として `PreviewFrame`（85行付近）に保持する。Native既存Histogramは数値・サイズを基本検証し、通常で4,100 bytesへpackする。WFMのセル合計、Histogramとの対応、現像画素と集計の再比較はBackendで行わない。失敗は既存 `lightcraft_invalid_preview`。現行ログの世代・サイズ・時間は活用できる。追加する場合もScopeサイズや失敗段階までとし、生データの記録は不要。

| 現行呼び出し／検証境界 | P2の追随 |
|---|---|
| `_image` の既定の `_validate_png` と `_render_loop` 内の明示validation job（3118、3261行付近） | Whole用の期待Scope有無をticketから渡す。 `_raw_preview` はtool responseを渡すだけで済む。Curve／Mixer／Point Colorは同じ `request_preview` → worker → `PreviewFrame` を使用する。 |
| `_validate_crop_png` と `_validate_simple_crop_png`（656、679行付近） | 現行はmetadataを抜き差ししてWhole validatorに委譲する。特殊フラグを明示し、metadata位置の共有、正規化済みmetadataとPNGの検証を保つ。詳細Crop分岐とv0.20のsimple Crop分岐を個別に確認する。 |
| `test_lightcraft_raw.py`、`test_raw_adaptive_preview.py`、`test_raw_before.py`、`test_point_color_range_api.py` | 直接検証／monkeypatch箇所と共通image fixtureを追随する。 `geometry_regression_probe.py` と `region_c3_baseline.py` も内部validator利用者で、旧4要素unpackが残っている。触れる際に現行の戻り値へ揃える。 |
| `_validate_png_body` とRegionの検証 | PNG本体のsignature、CRC、終端、寸法、Pillow decodeを共有。Regionのmetadata／MIME／独自エラーと上限は維持し、Scopeを参照させない。 |

Base64デコードで49,152 bytesを一度確保し、通常フレームに4,100 bytesと対で持つ。既存のvalidation workerとticketの生存期間に従い、採用・discard・generation変更・closeを越えて別所有のキャッシュを持たない。縮小サムネイル、診断がPNGを取り出す箇所は `PreviewFrame.data` を引き続き使える。

**artifact。** `render_preview` の `_meta["genzoroom.waveformContract"] = 1` とschema説明、manifest／receiptの `waveformContract: 1` を推奨する。`histogramContract: 1` はNative既存metadataの識別に残す。 `native/lightcraft/build.py` のmanifest・`probe_whole_frame`・`probe_whole_bytes`・receipt生成・再照合を追随し、スキーマだけでなく実binaryのcontent要素数（通常3／特殊2）、固定長、既存PNGとRegionを確認する。 `backend/lightcraft_artifact.py` のmanifest・receiptの完全照合、`lightcraft_raw.py` のRAW入場判定を追随する。既存 `sync_identity.py` はversion／commitだけを出力するため、再生成しても今回はFrontend identityに差分が出ない。新旧の対応はartifactの整合で判断し、画像ごとの追加handshakeは不要。各Native工程は固定HEADとの差分を正式full-index/LF patchに再生成し、manifestのtargets・集計行数・SHA-256を更新する。実EXE SHA-256／receipt発行はA3のprobe成功後とする。

### 13.5 Windows Whole HTTP契約

**確認済みの事実。** `backend/windows_raw_api.py::_preview_response`（1285行付近）は通常の `_preview` とCurve／Mixer／Point Colorの画像応答を共通化し、所有、revision、kind、特殊表示echoを確認している。 `frontend/src/rawApi.ts::rawPreview`（791行付近）はこれらの応答のMIME・identity・geometry・PNGを検証し、`readBounded` を使用する。Regionには別入口と別MIME検証がある。

**推奨HTTP契約。** HTTP 200のWhole専用MIMEを `application/vnd.genzoroom.raw-preview-v1` とし、`X-Raw-Png-Bytes` に正の10進整数でPNG領域の長さ `n` を送る。通常と特殊でMIMEを揃え、Scopeの有無は要求と検証済みのmode／overlay echoで決める。応答形式のversionを既存geometry契約番号と共用しない。現在のidentity／revision／sequence／serial／geometry／kind、`Cache-Control: no-store`、204とエラー応答を維持する。

| 領域 | 位置・サイズと形式 |
|---|---|
| PNG | `[0,n)`。PNGのバイト列をそのまま格納。 `n <= 17 MiB`。 |
| Histogram | 通常のみ `[n,n+4100)`。R/G/B/Luma各256 binsとsamplesの順、little-endian u32。 |
| WFM | 通常のみ `[n+4100,n+53252)`。R/G/B 3面、128×64、little-endian u16。 |

通常body上限は17,879,044 bytes、特殊上限は17,825,792 bytes。 `maxImageBytes` の17 MiBはPNGの上限として維持する。Backendは通常で既存 `_ImageResponse` に3領域を一回結合して渡し、特殊は元のPNG bytesを渡す。最大でPNGと同程度の一時コピーが増えるが、`_hold_image_response` によるclose／lease／送信timeoutの既存境界をそのまま使える。計測で応答生成やピークメモリに問題が出た場合は、同じleaseを持つ分割送信を検討する。新しいstreaming実装は初期工程に含めない。

Frontendはステータス・MIME・identityに続いてPNG長と期待される総長を検証し、その期待長を `readBounded` の上限にする。完了時は長さの完全一致、PNG sliceの既存signatureチェックと、応答寸法の既存上限・geometry照合を行い、PNG範囲だけから `image/png` のBlobを生成する。 `DataView` を使ってlittle-endianで読み、Scopeの小さい独立バッファ／型付き配列として保持する。Scopeが元のHTTPバッファ全体を参照し続ける形は避ける。 `Content-Length` の有無に依存せず検証できる。旧 `X-Raw-Histogram-Format`／`X-Raw-Histogram`、Base64処理、テストfixtureは撤去する。PNG末尾への独自chunk追加、P3用の予約領域、旧HTTP形式対応は不要。P3で必要になれば新たなbody versionを定義する。

| HTTP／診断の利用箇所 | 追随範囲 |
|---|---|
| `rawApi.ts::rawPreview` と利用者 | `useRawDocument.ts`、`rawRecipeSave.ts` の各操作、`rawRegionDelivery.ts` のWhole取得は共通parser経由。 `rawApi.test.ts`、`rawGeometryApi.test.ts`、`test_windows_raw_api.py`、各操作APIのfixtureを追随する。 |
| `backend/raw_diagnostics.py`、`raw_preview_sequence.py`、`frontend/src/rawDiagnostics.ts`、`rawViewerBenchmark.ts` | 独立した開発用endpointとPNG／JSON契約。 `raw_preview_sequence.py` は通常WholeのNative・検証時間を取り込むが、HTTPへは `frame.data` を送る。既存 `payloadBytes` はそのendpointのPNG量として維持。編集用 `rawApi.ts` の `preview.received` をPNG量とHTTP総量の計測に活用する。 |
| `native/lightcraft/raw_preview_smoke.py`、`frontend/scripts/benchmark-*.mjs`、Release Smoke | Native Smokeはadapter／Frontendテストと開発診断を利用する。調査したスクリプトに編集用Whole body／旧Histogramヘッダーを直接読む箇所は見つからなかった。Regionの `rawRegion`、専用PNG／plan JSON、JPEG処理は既存契約。 |

### 13.6 Frontendの同期とUI

**現行ソースと推奨する引き継ぎ。** `RawFrame`、`useRawDocument.ts` のRawState・Before・Curve baseline、`rawRegionOverlay.ts` の `RawWholeSurface` に同じ小さな `RawPreviewScopes`（既存 `Histogram` とWFM）を渡す。RAWで使われる `scopeHistogram` を対の `scopeData` に置き換える。データの所有は採用済みのRawState／Whole Surface、更新条件は既存generation、documentToken、revision、sequence、geometry、URL所有とdecode後の確認に従う。表示項目の選択はこの採用に関与しない。

| 表示経路 | 採用・保持条件 |
|---|---|
| 通常After Draft／Full | `useRawDocument.ts::renderPreview`（443行付近）で画像採用と同時に対を渡す。画質とrevisionの既存判定を維持する。 |
| Before／After、Backslash | `ImageViewer.tsx` の `showBeforeAdjustments` を `AnshitsuPage.tsx` が受ける。Beforeは一致するready frameの対、未着時はScopeを空にするというP1の挙動を維持する。解除後はAfterへ戻す。 |
| Curve／Targeted Curve Draft | 既存の `curvePreview` で対を採用。cancel／終了の `settleCurvePresentation` ではbaselineの画像に同伴する対を復元する。baselineが存在する場合、欠損した対を現在の別画像から補わない。 |
| Mixer／Point Color Draft | `mixerPreview` と `pointColorPreview` のgesture／sequence確認の後で対を採用。範囲表示付きのPoint Colorは直前の通常の対を保持する。採用前後のguardと予約済みPreviewとの競合対策を再利用する。 |
| Region用Whole Surface | `rawRegionOverlay.ts` のWhole candidate採用（202行付近）で対を渡し、`AnshitsuPage.tsx` はViewerと同じ `selectRawRegionDisplay` のWholeを優先する。Regionタイル単体にはScopeを持たせない。 |
| Crop、シャープネス可視化、Point Color範囲表示 | 既存の同一画像・同一側の直前の通常データを対ごと保持する。通常表示の復元では採用済みの通常Surfaceまたは復元フレームの対へ戻す。特殊表示が最初なら空を表示する。既存のBefore／After・Crop・Regionの選択経路を使う。 |
| 写真切替、遅着 | 現行のasset guard、operation／generationの採用、abort、decode後の再確認とURL釈放に従う。旧データを別写真へ復元しない。 |

**UI案。** `AnshitsuPage.tsx` の既存Scope選択 `select` を使用し、WindowsのLightCraft編集でHistogram／Waveform／RGB Paradeを提供する。JPEG経路は `ImageViewer` の既存計算と `AssetHistograms`／`HistogramGraph` を維持し、Docker版ではHistogramを提示する。Scopeの高さと保存は `ScopeResizeHandle.tsx`／`scopeSizing.ts` の既存処理を使う。選択はRecipe／Historyに入れない。Histogram操作のRGB／Y Only／Normal／Expandedとテンキーの割当は `ScopePanel.tsx`・`editShortcuts.ts` を引き継ぐ。切替時にHistogramの操作値を失わないよう既存の状態所有者を維持する。追加ショートカットを採用する場合は、仕様確定後に中央registryと `formatShortcut` へ揃える。

### 13.7 描画候補と性能測定

**描画候補。** WFMはR/G/Bを1区画で重畳。ParadeはR/G/Bを同じ幅の3区画へ左から並べ、各区画が写真全幅に対応する。両方とも横軸は左端から右端、縦軸は下の黒0%から上の白100%。0／25／50／75／100%にグリッドと目盛り、Paradeはチャンネル名を表示する。画像行は `63 - level`。この割合は表示符号値で、HDR／シーン線形光／波形標準の基準値を校正するものではない。

ChromaForgeではplaneごとに列総数 `T[c]` と非空列の平均 `M` を求め、補正密度を `d=count*M/T[c]` とする。空列は0。正の補正密度を昇順に並べ、`round(0.98*(N-1))` の値をpeakに使い、空集合または1未満は1。Linearは `clamp(d/peak,0,1)`、Logarithmicは `clamp(log1p(d)/log1p(peak),0,1)`。 `log1p` の比は上流の常用対数の比と同じ。候補の強調は正のセルに `min(1,0.05+0.85*s^0.8)` を適用し、空セルは0とする。上流TRACEの係数はR `(1,.24,.24)`、G `(.26,1,.30)`、B `(.30,.40,1)`。色は密度を掛けたRGBの成分ごとの飽和加算を候補にする。planeごとの正規化はWFMとParadeで共通にできるが、各色の強さを絶対サンプル数として横比較する用途には向かない。HistogramのNormal／Expandedはbinの表示上限を切り替える別操作で、WFMの縦軸やLinear／Logarithmicには適用しない。根拠は [HistogramScaleとrobust_peak](https://github.com/emmertex/chromaforge/blob/fd826150273fd0147389038fe69433e03a1e6978/crates/raster/src/histogram.rs#L174) と [TRACE・glow・waveform_image](https://github.com/emmertex/chromaforge/blob/fd826150273fd0147389038fe69433e03a1e6978/crates/ui-egui/src/panels/histogram.rs#L258)。

**Canvas 2Dの推奨。** 128×64の密度画像を小Canvasに作り、表示側をCSSサイズとDPRに合わせた上で `drawImage` の線形補間で拡縮する。eguiの「透明alpha 0に加算色を入れる」表現をそのままCanvasに渡すと色が消えるので、空セルは黒として密度画像を不透明で作るか、有効なalphaの加算合成を使う。初期案は不透明な暗いプロット背景と明示的な色加算で、グリッド・目盛り・ラベルを別に重ねる。幅、高さ、DPRが変わった場合の再描画は画像の再取得や集計を必要としない。数式、軸方向、色の重なり、空データ、狭幅／リサイズをfocused testで扱う。具体的な操作は§13.9で確定する。

**測定計画。** P1基準とP2候補で同じRAW／設定／サイズ／品質を使い、CPUと実DX12を分ける。GPU fallbackは別記する。複数回のwarmupを除いて中央値・p95を比較し、cold開始は別に記録する。代表サイズと上限2048、低／高entropy、操作中の連続Draftと確定Full、必要に応じてBeforeと特殊表示を含める。以下は手順であり、性能値は未測定。

| 測定対象 | 取得方法 |
|---|---|
| WFM単体、Draft／Fullの追加時間 | A1の再現可能なRGBA fixtureをreleaseで繰り返す。Dでは同じ計測点を現像後RGBA8への集計の前後に限定して、Draft／Fullそれぞれで記録する。 |
| Nativeの符号化・転送 | 集計とは別にWFMのpack／Base64およびMCPのJSON書き出し計時をfocused probeで取る。親側で送信からline受信／JSON decodeまでを比較し、Native側の計時との差を転送・親処理込みの観測として扱う。 `PreviewFrame.metrics.nativeMs` にはNative renderを含むので、WFM単体の時間には使わない。 |
| Backend検証・HTTP生成 | 既存 `validationMs` と、必要時に `_preview_response` の結合前後の一時計装を使用。PNG／Scope／HTTP総サイズと最大応答時のメモリを記録する。 |
| Frontend受信・デコード・描画 | `rawApi.ts` の受信debug計時に、必要な区間だけpayload分割／Scope decodeを足す。既存bitmap decode／採用の計時と、Canvasの密度画像生成・描画を別に測る。 |
| Preview全体・常時計算 | 開発用RAW Preview Diagnostics／Viewer BenchmarkでNative／validation／Whole・Regionのベースラインを取り、通常編集の受信・adoption時刻でHTTP＋描画を含む差を比較する。Histogramを選んだままの連続編集でも追加負荷を測る。切替だけではリクエストが出ないことを確認する。 |

現像・通信・操作待ちに対するp95とDraft採用頻度を見て、CPU常時計算を採用するか、具体的なボトルネックだけを改善するかを判断する。既存診断に足りない区間はprobeや一時的な計装で測り、恒久的な計測機能はこの設計の前提にしない。計測はサイズと時刻などのメタデータに限定する。

### 13.8 ライセンスと工程

**ソース確認。** 固定ChromaForgeの [LICENSE](https://github.com/emmertex/chromaforge/blob/fd826150273fd0147389038fe69433e03a1e6978/LICENSE) はMIT本文とLightCraft contributors、PhotoCraft contributors、project contributorsの著作権表示を収録する。[NOTICE](https://github.com/emmertex/chromaforge/blob/fd826150273fd0147389038fe69433e03a1e6978/NOTICE) はMITまたはGPL-3.0-or-laterの選択を説明し、別条件の対象を記載している。今回候補にした `crates/raster/src/histogram.rs::bump_wave` と `crates/ui-egui/src/panels/histogram.rs::waveform_image`、`waveform_tracks`、`TRACE`、`glow`、Rasterの `HistogramScale::height`、`robust_peak` に固有の別条件は見つからなかった。

**採用時の扱い。** 実装では固定commit、元ファイル・関数、実際に持ち込んだ断片を記録し、直接移植または翻案する場合はMITを選択する。既存表示を保持し、関係するNOTICEの由来とMIT全文を追跡可能なファイルに収める。Native側は該当ソースとmanaged patch、Frontend側は翻案したソースを参照させる。Windowsは `desktop/packaging/collect_distribution_materials.py` のinventoryと `licenses/third-party` を利用し、現状のPython/npm/Cargo自動収集では拾われない手動由来コードの行とライセンスを配布物に追加する。対応ソースZIPにも含まれることを確認する。Frontendの翻案がDocker向けbundleに入る場合は同じ本文をDocker配布物にも収録する。Native EXEは現行Windows installerに同梱されず、managed EXEを別途配布する場合は該当表示をその配布にも添付する。実装を取り込む工程で表示を揃え、Fで記録を確定する。

次表は後続のレビュー境界。各実装行は記載の変更とfocused checkをひとつのCommit／Pushにまとめ、差分レビュー完了後に次行へ進む。NativeのA1〜A3は各行で正式patch／manifest整合と既存identity生成結果を照合。A2でNative応答が先に変わり、B1では旧HTTP利用側がまだ残り、B2ではFrontendが旧応答を期待する。これらの境界では一時的な通常RAW Previewの動作不能を許容する。ステージ間の製品動作維持だけを目的とするshimは追加しない。

| 工程・前提 | 目的・変更候補 | 禁止範囲・許容する中間状態 | focused testとCommit／Push完了条件 |
|---|---|---|---|
| **P2-A1**／P2-0 | Nativeの純粋CPU集計と固定長pack。 `crates/mcp/src/waveform.rs` 候補、`lib.rs`、単体テスト、管理情報。 | render／wire／Backend／Frontendの接続はA2以降。現行応答で動作。 | 左右とRGB、極値、幅1／128未満、縦横極端、格子上限、飽和、LE packing。固定upstreamからpatch適用・focused unit成功でA1の境界。 |
| **P2-A2**／A1 | Headless WholeのPNG前集計とMCP content。 `headless.rs`、`tools.rs`、`tests.rs` と管理情報。 | Pipeline／GPU／Region／GUI controlは維持。旧adapterは通常の第三contentを拒否し得る。 | 合成通常Before／AfterとDraft／Full、特殊3種、Region・render_photo・JPEGへの波及がないこと。contentの位置と長さをNativeテストで確定してA2の境界。 |
| **P2-A3**／A2 | schema marker・artifact gateと実Native。 `tools.rs`、`manifest.json`、`build.py`、`lightcraft_artifact.py` と関連fixture。必要に応じRAW入場のmarker判定。 | PreviewデコードはB1。旧EXEを既定に戻す互換経路を設けない。 | clean固定sourceへのpatch、locked build、実EXEのschema、通常／特殊／Region、最大付近のline、SHA-256／receipt、receipt不一致拒否。検証済みEXE／receiptはGit外でA3の境界。 |
| **P2-B1**／A3 | MCP復号、ticket基準の期待判定、`PreviewFrame` の対、Crop／probe利用者。 `lightcraft_raw.py`、必要最小限の `lightcraft_mcp.py`／`lightcraft_runtime.py`、関連fixture。 | PNG本体・Region・永続化を維持。旧HTTPが読む形との一時不一致を許容。 | `test_lightcraft_raw.py`、`test_lightcraft_mcp.py`、`test_raw_adaptive_preview.py`、`test_raw_before.py` の対象caseとCrop／overlay・Region境界。余分・欠落・誤種別・不正Base64・固定長、特殊省略と所有状態を確認してB1の境界。 |
| **P2-B2**／B1 | Windows Whole HTTPの固定領域契約と旧ヘッダー撤去。 `windows_raw_api.py`、共通API fixtures。 | Region、独立診断、JPEG、Recipe／Historyを維持。旧Frontendで通常編集Previewが失敗し得る。 | `test_windows_raw_api.py` とCurve／Mixer／Point Color関連caseで通常／特殊、長さ／内容、204／lease／既存echoを確認してB2の境界。 |
| **P2-C1**／B2 | `rawApi.ts` の受信・境界・PNG Blob・raw Scope対。 `rawApi.test.ts`、`rawGeometryApi.test.ts`、HTTP fixture。 | 表示同期はC2。C1中は画像が復旧してもHistogramが従来の参照箇所に表示されない状態を許容。 | MIME、PNGサイズ、過短／過長／誤境界、LE、特殊、204、Region parserをfocused検証。旧ヘッダーのパーサなしでC1の境界。 |
| **P2-C2**／C1 | `useRawDocument.ts`、`rawRegionOverlay.ts`、`AnshitsuPage.tsx` の対の採用と保持。 | 描画・新UIはC3～C4。P1 Histogram表示を新契約で復旧させる。 | `AnshitsuRawPreview.test.tsx`、Region overlay/delivery、既存gesture fixtureで通常／Before／Backslash／Curve／Mixer／Point Color／Crop／シャープネス／遅着／切替を確認してC2の境界。 |
| **P2-C3**／C2・描画仕様 | `WaveformGraph.tsx` 候補と必要最小限の密度描画ロジック、scope用スタイル。 | Paradeと選択UIはC4。C3時点は描画部品だけでもよい。 | 空、向き、密度正規化、飽和加算、DPR／リサイズをfocused検証。Histogramの挙動を維持してC3の境界。 |
| **P2-C4**／C3・UI仕様 | 同じ描画をParadeに対応、`ScopePanel.tsx`／`AnshitsuPage.tsx` のselect、必要な翻訳・スタイル。 | Histogram固有操作、高さ、JPEG／Dockerを維持。未承認の新規キー・保存機能は追加しない。 | `ScopePanel.test.tsx`、Scope高さ、Parade順、切替時にfetchなし、RAW/JPEGの選択肢。型チェック・製品buildと合わせてC4の境界。 |
| **P2-D**／C4 | Windows実機表示・§13.7の測定。既存診断とfocused probe。 | アイデア先行の最適化や本番デプロイは対象外。Desktop／ブラウザ手動確認は利用者。 | 実RAW／非RAW、CPU／利用可能なDX12、特殊復元、Region／Backslash／操作中の体感、Docker JPEGの対象回帰を記録。結果文書を更新する場合のみDとしてCommit／Push。 |
| **P2-E**／D | 対象差分、failure境界、残リスクを完了監査し必要なFindingを修正。 | 全体監査や全suiteへの自動拡大は行わない。 | Findingごとに関連回帰、必要な型・build・diff check。修正単位でCommit／Pushしレビュー。Findingがなければ監査記録へ進む。 |
| **P2-F**／E | 本記録へ実装・性能・実機確認結果を追記。必要な `docs/architecture.md`、更新ガイド、配布attributionを追随。 | READMEは完成確認後のユーザー影響に応じて日英同時。リリース指示なしにCHANGELOG確定はしない。 | 文書、リンク、契約・配布物と実装の一致、diff checkでFのCommit／Push。 |

### 13.9 仕様確定事項と未確認事項

**P2-0時点の未確定項目（履歴）。** Waveform／Paradeの初期scale等はP2-0時点では未確定だった。P2-C3／C4で確定した実装・操作仕様は§14.3を参照する。VectorscopeはP2の対象外で、P3未実装である。

**P2-0時点での未確認事項（履歴）。** 当時の調査では実装後のNative schema/content、実機表示、artifact、最終ライセンス範囲等は未確認だった。完了時点の確認範囲と未実施項目は§14に記録する。性能ベンチマークは実施していない。

## 14. P2実装完了・完了監査記録（2026-11-29）

本節はP2-F時点の現行仕様を記録し、P0調査およびP2-0設計候補を置き換える。LightCraftはv0.20.0、固定upstreamは`192ff72923c39e6623f2c7ff67ab3a119deb8071`。ChromaForge checkout／commit `fd826150273fd0147389038fe69433e03a1e6978`は参照用であり、GenzoRoom managed patchの生成元ではない。

### 14.1 Native集計とMCP契約

NativeはWhole Previewで既に生成された表示用RGBA8を一度走査し、通常WholeのPNG書込み前にRGBと整数Lumaを集計する。別の現像、画像コピー、再デコード、追加の画像走査はない。総サンプル数上限は1,000,000。`nx=min(width,1024)`、`ny=min(height,max(floor(1,000,000/nx),1))`とし、1024の固定上限は横軸だけに適用する。縦軸は残りのサンプル予算で決まり、1×2048では縦2048点をsampleする。各軸のサンプル位置は中央寄せの整数式`floor((2*i+1)*dimension/(2*sampleCount))`。128列以上では`floor(sampleX*128/nx)`へ加算し、128列未満では採取列を最近傍対応で128出力列へ展開する。

出力はR、G、B、Yの4 plane、各128列×64階調、u16飽和加算。RGB階調は`value >> 2`。Yは`(54R + 183G + 19B) >> 8`で整数化し、その後`>> 2`で64段にする。配列順はplane、左から右の列、黒から白の階調。Little-endian固定長は65,536 bytes。alphaは集計重みに使わない。

集計とWaveform MCP転送は通常のheadless PNG `render_preview`だけ。通常WholeはPNG image、metadata JSON、第三text content `genzoroom-waveform-v2:` + 標準Base64の3 content。Base64は87,384文字。特殊Whole（Crop／Sharpen／Point Color範囲表示）は2 contentで、Native metadataには既存Histogramが含まれるがWaveform第三contentはない。BackendはHistogram metadata検証を保ち、binary packとWaveform復号を省略して、HTTPにはPNGだけを返す。Frontendは同じ文書の既存Scopeを保持する。Region、JPEG形式、公開`render_photo`、Screenshot、Remote GUI経路へWaveform処理を広げない。公開`render_photo`とheadless `render_preview`の内部指定はRust引数で分離され、内部キーは公開metadataに残らない。

managed patchは`native/lightcraft/patches/0001-v0.20.0-whole-frame.patch`。19対象ファイル、追加1,663行・削除45行、SHA-256 `2f7e4521af527e2e0132470116a9bb23aadb81a63d1f6f4f3a7a7d715f262150`。manifestは固定upstream、targets、行数、digest、`histogramContract: 1`、`waveformContract: 2`と一致する。正式EXE SHA-256は`71d25c63546c5d89e2f6efab33431abf6bdceea0a6f31434f98d63345d6608eb`でreceiptと一致。固定upstreamへの適用、build、receipt／schema markerと通常／特殊応答のartifact検証に成功した。

### 14.2 Backend／HTTP転送

Backendは通常Wholeのmetadata・Histogram・Waveformを検証する。HistogramのRGB/Y各256 binとsamplesはlittle-endian u32、4,100 bytes。WFM Base64は接頭辞、文字長、厳格なBase64、復号後固定長を検証する。特殊Wholeではmetadata検証を維持しつつ、Scopeの集約packとWaveformを省略する。Regionは独立した契約で、Waveformを生成・転送しない。

Windows Whole Preview MIMEは`application/vnd.genzoroom.raw-preview-v2`。通常bodyはPNGに4,100-byte Histogramと65,536-byte Waveformを順に続け、Scope binary合計は69,636 bytes。特殊WholeはPNGのみ。PNG長headerと総body長を境界として検証する。Regionは専用経路／MIMEを維持する。JPEG編集は既存JPEG Histogram経路を使い、Waveformを含まない。

### 14.3 Frontend採用・描画

Frontendは一つの採用済みPreviewに画像とHistogram／Waveformを結び付け、既存のasset、workspace、handle、generation、documentToken、revision、sequence等の所有権判定に従う。Before ScopeはViewerと同じBefore画像公開条件を満たすready frameからのみ選び、未取得・loading・失敗・失効時にAfterへfallbackしない。Backslashも同じ表示側を選ぶ。RegionではViewerと同じ`selectRawRegionDisplay`による側・geometryのWhole Surfaceを使い、選択WholeにScopeがなければ空表示とする。Region tileはScopeを所有しない。

通常Previewでは採用frameのScopeを使う。Crop、Sharpen Preview、Point Color範囲表示では同じ写真・同じAfter側の最後に採用された通常ScopeをRawStateとWhole Surfaceへ一緒に保持する。Curve／Targeted Curve、Mixer、Point Colorの操作Previewは表示中画像と対応するScopeを採用する。操作baselineは対応画像とScopeを保存し、Cancelはbaseline Scopeを直接復元し、空baselineは空にする。特殊表示の再開時はbaselineではなく最新の通常Scopeを使う。写真・workspace等の所有権を越えたScope再利用は行わない。

Scopeモード切替は追加Preview通信を発生させない。WaveformはRGB重畳またはY Only、RGB ParadeはR/G/Bの3区画。RGB／Y Only状態は共有し、Waveform／ParadeのNormal／×5 MAG状態も共有する。Histogram Expandedは独立する。密度表示は列サンプル数補正、98 percentile、glow補正を行い、128×64密度画像をCanvasに線形補間で表示する。plotは完全黒背景、波形画像だけ`lighter`加算合成。MAG切替は密度画像を再利用し、表示座標だけを更新する。Histogramは黒plot背景と固定ピクセルの軸ラベル余白を持つ。JPEGは既存Frontend Histogram計算経路を維持し、LightCraftのRAW／Native-accepted non-RAW Scope転送から分離する。

Windows DesktopでユーザーがRGB Waveform、Y Only、Normal、×5 MAG、RGB Paradeを確認し、最終表示を受け入れた。Docker実機確認は未実施。Export／Immich登録は本P2 Scope作業の実動作確認項目ではなく、ここで成功を主張しない。

### 14.4 P2完了監査 Finding F1〜F5

完了監査は累積差分の静的コード監査を主体とし、既存工程のテスト／artifact結果を利用、必要最小限のfocused testとartifact確認を補足した。性能ベンチマークは実施していない。

| Finding | 原因・修正・結果 |
|---|---|
| F1 | 正式EXE／receiptがresolverの自動検出候補外にあり、以前の候補artifactが選ばれた。F5成果物を既存の最高優先候補`.tmp/lightcraft-0.20.0-p3/target-p1a-histogram/release/`へ対で配置し、ハッシュ・receipt・manifest・契約1/2・artifact gateを照合。resolver製品コード変更・Commitなし。古いEXEは削除せず低優先側に保持。明示指定された旧`GENZOROOM_LIGHTCRAFT_EXE`がDesktopでNative利用不可を引き起こし、環境変数解除後にユーザーが正常動作を確認した。 |
| F2 | Sharpen設定ACK待ちに既存Preview要求が早期returnし、特殊Previewへscopeが渡らなかった。採用時に同一文書の現行After Scopeを既存状態からidentity確認して保持。設定revisionだけでは同一文書Scopeを失効させず、別asset／workspace／handle／generation／documentTokenは除外。新状態管理は追加せず、不要な`retainedScopeData`リレーを撤去。回帰test、focused tests、TypeScript、diff check成功。Commit `020ae6e9d33bb3f94720b1437a19e7801385492b`。 |
| F3 | MAGを密度生成effectへ結び付けていたため、切替ごとに画像生成とobserver/listener再登録が起きた。密度生成と表示描画を分離し、同じdata／実効channel／modeでは画像を再利用。MAGは表示座標のみ更新し、observer/listenerの不要な再登録なし。入力・有効channel・mode変更時に更新し、空データとunmount cleanupも検証。focused tests、TypeScript、diff check成功。Commit `b41f15cbc2937a6b1d005edad7a7d14bc8acff4a`。 |
| F4 | 特殊Wholeでも不要なHistogram bin集約と4,100-byte packを行っていた。metadata／bin／samples検証は維持し、`include_scope=True`のときだけ集約・pack。通常Scope内容、特殊WholeのScopeなし、不正metadata拒否をfocused testで確認。Python構文／diff check成功。Commit `f62d14df3e7a7446812ed95b669f92c7306dcc10`。 |
| F5 | MCP組立でWaveform Base64を`to_string()`複製後にJSON keyをremoveしていた。先に所有JSON値をremoveし、その値からcontentを作り、余分なBase64中間文字列を排除。content順序・接頭辞・内容・エラー時の契約を維持。formal patch適用、Native focused tests、build、artifact／schema／応答検証成功。Commit `787931284588ce01aa1ac5497d6500b35f6db629`。 |

F2〜F5の各Commitは個別にレビューPASS済み。F1はローカル配置のみ。P2の完了はP3 Vectorscope実装を意味しない。

### 14.5 ChromaForge参照と由来

参照用のChromaForge固定commitは`fd826150273fd0147389038fe69433e03a1e6978`。そのRaster集計形式・sampling、密度正規化、98 percentile、色の加算表示等を調査資料として参照した。実装記録では、今回のGenzoRoom Native集計／Frontend描画コードは独立実装であり、ChromaForgeのコードを直接移植または翻案した箇所はない。ChromaForgeはMITまたはGPL-3.0-or-laterを掲げ、固定commitのLICENSE／NOTICEを§4にリンクしているが、取り込んだChromaForge由来コードがないため、本変更にChromaForgeコードの著作権表示を追加する必要はない。これは今回の実装記録上のコード由来の整理であり、法律意見ではない。ChromaForge checkoutはpatch生成元ではなく、managed patchはLightCraft固定upstreamから生成する。

### 14.6 P2追加工程：ポイントカーブ背景Histogram（2026-11-30）

実装Commitは`a600fbd574ba0af21c98eb2a262ff84d1c8207d6`。Windows Desktopのポイントカーブplotに、現像後の採用済みHistogramを半透明の面として表示する。RGB（master）選択時はY、R／G／B選択時は対応planeを使い、既存256 binsの最大値を高さの基準として正規化する。plot背景はユーザー指定の`#000000`。描画順は背景、Histogram、グリッド、既存カーブ表示で、Histogramはpointer eventを受け取らない。対象binが未取得、256 binsでない、または全て0の場合はHistogram pathを描かない。

データは新規取得せず、既存Scope選択結果を`AnshitsuPage.rawScopeData.histogram`から`RawAdjustmentControls.curveHistogram`、`RawPointCurveControls.histogram`へ渡す。Before／AfterおよびRegionのWhole SurfaceはScopePanelと同じ既存選択結果を使う。採用Draft／Full PreviewのScope更新で表示も更新され、カーブチャンネル切替では対応binへ切り替わる。`RawPointCurveControls`はHistogram objectまたは選択チャンネルが変化したときにSVG area pathを再生成する。ScopePanelの表示種類・RGB選択・Y Only・Normal／Expanded・MAGには依存しない。Histogram専用state／cache、通信、追加Preview、再現像、画像再解析、再集計は導入せず、Recipe／Historyおよび既存カーブ操作契約も変更していない。

変更はFrontendの`AnshitsuPage.tsx`、`RawAdjustmentControls.tsx`、`RawPointCurveControls.tsx`、関連test、`style.css`に限定される。Native、Backend、managed patch、manifest、MCP／HTTP契約に変更はない。Docker版にはポイントカーブ機能がないため本機能は対象外であり、既存Docker JPEG経路を変更していない。P3 Vectorscopeとは別工程である。

実装工程では`RawPointCurveControls` focused tests 24件、TypeScript、Frontend production build、`git diff --check`が成功した。buildにはchunk sizeおよび依存パッケージの`use client`に関する警告があった。GitHub差分レビューはPASSで修正要求Findingなし。ユーザーはWindows Desktop実機表示を確認し、採用を承認した。差分レビューで既存Scope選択経路の再利用を確認したが、写真切替やBefore／After等をそれぞれ新規統合testで実証したとは扱わない。

## 15. P3 Vectorscope実装完了・監査（2026-11-30）

P3-0〜P3-7を完了。NativeはWhole Previewの表示用RGBA8からBT.709 Cb/Crを0.625で正規化し、Waveformと同じ最大100万サンプル走査で257×257 u32密度を集計する。契約はVectorscope 1。通常Whole MCPは第4 content、Backend HTTPは`application/vnd.genzoroom.raw-preview-v3`で、PNG | Histogram（4,100 bytes）| Waveform（65,536 bytes）| Vectorscope（264,196 bytes）を転送する。Scopeは`RawPreviewScopes`に一体保持し、既存Before／After、Draft／Full、Region Whole Surface、Cancel baseline、特殊Whole保持、写真／workspace失効の採用経路を利用する。JPEGはHistogramのみ。

Windows DesktopのLightCraft Scope選択はHistogram、Waveform、RGB Parade、Vectorscope。JPEGはHistogramのみ。VectorscopeはCanvas2Dのグリーン単色・非ゼロP98 log密度、25／50／75／100%円、中心軸、75%六色ターゲット、123°スキントーンガイドを表示し、Normal／×5 MAG、resizeとDPR再描画に対応する。MAG状態はWaveform／Paradeから独立し、追加通信、専用Preview ownership、Recipe／History保存はない。既存のBefore／After、Draft／Full、Region Whole Surface、interaction Cancel baseline、特殊Whole時の同一文書Scope保持、写真／workspace切替時の失効、旧世代応答の拒否を含む採用経路を使う。詳細座標、MCP・HTTP固定長、artifact契約と由来は[確定計画書](VECTORSCOPE_INTEGRATION_PLAN.md)を参照する。

正式managed patchは20 targets、+1904／−45行、SHA-256 `bf4f348a545c83d46e3c80daa747aa8b0212479df558490441a3256946d36b4a`。固定upstreamは`192ff72923c39e6623f2c7ff67ab3a119deb8071`。manifest／receiptのvectorscopeContract 1と配置EXE SHA-256はP3-2記録値に一致。責務索引と上流置換条件は[UPDATE_GUIDE](UPDATE_GUIDE.md)を正本とする。

工程別テスト結果、Commit、P3-6監査、Finding F1／F2修正は[完了記録](../../development-notes.ja.md)に記録する。ユーザーは通常／×5表示、WB調整時の実用性、現行発光・補間・ガイドを実機受入済み。物理カラーチャート、独立した実機DPR変更、性能ベンチマークは未実施。P3-6の初回Low Finding 2件はテストだけで解消し、最終レビューはPASS、未解消Findingなし。

## 16. Scope操作経路の統合完了（2026-11-30）

P3-7時点で未実装だったNative表示メニューとScope直接選択を、実装Commit [`b7fdd56`](https://github.com/Ikuo-310/genzoroom/commit/b7fdd56c51070171a1a05925950bb30747a4e9b7)で追加した。P3の集計、転送契約、描画、Scope lifecycle記録は変更していない。

Windows Desktopの表示メニューに`スコープ`／`Scope`サブメニューを設け、Histogram、Waveform、RGB Parade、Vectorscope、RGB／Y Only、選択Scopeに応じた拡大操作をScopeパネルと同じ順序で並べる。ショートカットは共通registryから表示する。NumPad 4／5／6／7はWaveform／RGB Parade／Vectorscope／Histogramを選択し、既存NumPad 0〜3／DecimalはRGB／Y Only／拡大操作を行う。通常数字列には割り当てない。

操作状態はScope選択を`AnshitsuPage`、RGB／Y Only／倍率を`ScopePanel`が所有する。Native menuはFrontend snapshotに基づく表示投影であり、Native clickは現在の暗室ownerへdispatchする。限定IPCでcheck、有効状態、動的倍率名を同期する。Windows Native CheckMenuItemがクリック時にcheckを自動反転するため、Frontend snapshot表示へ復元してからイベントを配送する。Native acceleratorは使わず、キーボード入力はFrontendが所有する。Scope切替は追加Preview要求を行わない。

HistogramとWaveformではRGB／Y Onlyを操作でき、Y Only中はRGB操作を無効とする。NumPad 1〜3はY Onlyを解除せず、NumPad 0またはパネル／メニューから解除する。以前のRGB選択は保持する。Histogram Expanded、Waveform／RGB Parade MAG、Vectorscope MAGは独立した3系統で、Scope切替後も各状態を保持する。Vectorscope倍率は縦軸だけの拡大を意味しない。

Windows DesktopのLightCraft経路ではRAWおよびNativeが受け付ける非RAW画像が全Scopeを利用できる。従来JPEG現像経路はHistogramのみで、利用できないNumPad 4〜6を処理・消費しない。ファイル形式だけからScope対応を決めず、現行development engine判定を使う。暗室外ではNative Scopeメニューを無効化する。既存JPEG fallbackとLightCraft復帰時の選択保持は変更していない。

Focused testsはFrontend 105件、Tauri 7件成功。TypeScript、Frontend production build、Tauri compileも成功した。ユーザーはWindows DesktopでNative Scopeメニュー、NumPadによるScope切替、Y Only中のRGB無効化、割当済みScopeキーとNumLock OFF時のslider共存、LightCraft経由JPEGの全Scope利用を実機受入した。従来JPEG現像経路の実機確認は行っていない。

GitHub差分レビューの初回判定は条件付きPASS。F1はY Only中のRGBキーを無効にする仕様への変更についてユーザーが現行方式を採用したためクローズ。F2はNumLock OFF時のslider干渉可能性で、割当済みScopeキーの干渉は実機で確認されず、NumPad 8のみsliderに作用した。NumPad 8は未割当で今回の対象外のため追加修正不要としてクローズした。すべての入力条件における競合を自動検証済みとは扱わない。最終判定PASS、未解消Finding 0件。

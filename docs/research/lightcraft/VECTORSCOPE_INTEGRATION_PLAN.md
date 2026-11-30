# P3-0 Vectorscope統合の事前調査と実装計画

**P3-0調査・P3-0A仕様確定時点の計画記録。P3-7完了時点ではP3-0〜P3-7を完了し、具体的実装仕様は後続節の完了記録を正本とする。**

2026-11-30。Windows Desktop版GenzoRoomのP3-0調査記録とP3-0Aで確定した仕様をまとめた計画文書。第2・3・8節は固定ソースから確認した事実、第4〜7節と第9節はGenzoRoomへの適用候補および当時の確定仕様を記録する。初期調査、比較候補、未実装工程の記載は当時の記録である。描画パラメータは実機受入で採用済みであり追加調整は不要と判断した。

## 1. 調査対象と参照commit

| 対象 | 調査基準と確認方法 |
| --- | --- |
| GenzoRoom | 開始時のローカル `main`、`99b5d99b22486f99af312cf2581ea766f0c93d74`。追跡済み・未追跡の変更なし。P2の現行契約は [Scope統合 §14](SCOPE_INTEGRATION.md#14-p2実装完了完了監査記録2026-11-29) と現行コードで照合した。 |
| LightCraft upstream | [v0.20.0 固定commit](https://github.com/storytold/lightcraft/tree/192ff72923c39e6623f2c7ff67ab3a119deb8071) のローカルGit object。管理patch適用前の `crates/mcp/src` に `waveform.rs` は存在しない。 |
| LightCraft managed | 既存のF5検証用checkoutを読み取り。HEADは固定upstreamと一致し、全差分は改行をそろえた `git diff --binary --full-index` で現行patchと一致。逆適用の `--check` も成功。[manifest](../../../native/lightcraft/manifest.json) のpatch SHA-256 `2f7e4521af527e2e0132470116a9bb23aadb81a63d1f6f4f3a7a7d715f262150` は実ファイルと一致した。 |
| ChromaForge | P2と同じ [固定commit](https://github.com/emmertex/chromaforge/tree/fd826150273fd0147389038fe69433e03a1e6978)。既存checkoutは見つからず、固定commitの公開ソースを読み取り、対象の実装・テスト・ライセンスを確認した。追加commitの参照は不要だった。 |

参照したプロジェクト文書は [AGENTS.md](../../../AGENTS.md)、[Scope統合 §14](SCOPE_INTEGRATION.md#14-p2実装完了完了監査記録2026-11-29)、[LightCraft更新ガイド](UPDATE_GUIDE.md)、[統合契約](LIGHTCRAFT_INTEGRATION_CONTRACT.md)、[architecture.md](../../architecture.md)。Scope文書のP0・P2-0とarchitectureの旧MIME／ヘッダ案は履歴として扱う。以下のローカル行番号は調査基準時点のもの。Native側の行番号は、upstreamと明記した箇所を除きmanaged patch適用後のソースを指す。

## 2. ChromaForgeのVectorscope実装仕様

### 2.1 色空間・座標変換

**ソース確認。** SDRの入力は表示エンコード済みsRGB RGBA8。CPUはRGB 3成分を取り出して `scope_uv`／`scope_cell` の係数で色差に変換する。各成分を0〜255とした式は次のとおり。

```text
cb = -169R - 331G + 500B
cr =  500R - 419G -  81B
u = clamp(cb / 140000, -1, 1)
v = clamp(cr / 140000, -1, 1)
step(t) = truncTowardZero((t + (t >= 0 ? 2187 : -2187)) / 4375)
bx = clamp(32 + step(cb), 0, 64)
by = clamp(32 - step(cr), 0, 64)
```

横は右が +Cb、縦は上が +Cr。配列は上から下への行優先なので `by` は -Cr 側へ増える。原点はRGBが等しい全画素に共通し、中央セル `(32,32)`。色差の公称座標は各軸 `[-1,1]`、8-bit RGBの軸ごとの極値は約±0.911。係数の比較上はBT.601系の整数近似で、`140000` は独自の画面スケール。SDR入力は全0〜255を使用し、16〜235や16〜240への変換はない。飽和RGBの連続座標は単位円内に収まり、集計時は最近傍整数化と格子端のclampを行う。BT.709系の係数は別用途のLumaに現れる。HDR入力では `of_hdr_image` が線形float RGBをsRGB8へエンコードしてこの格子に入れ、`of_bins` は手元にあるHDR量子化済みRGB binを代用する。SDRの色差処理を再利用する点は共通だが、後者のbin値は表示RGBの実サンプルとは由来が異なる。 [Rasterの座標変換・集計](https://github.com/emmertex/chromaforge/blob/fd826150273fd0147389038fe69433e03a1e6978/crates/raster/src/histogram.rs#L351)

### 2.2 サンプリング・格子・保持データ

**ソース確認。** `Histogram::of_srgb8_covered` は `step=max(1,ceil(sqrt(W*H/1,000,000)))` の等間隔2D格子を左上から走査する。訪問数は `ceil(W/step)*ceil(H/step)`。端数や細長い画像があるため、約1 MPは目安であり厳密な上限ではない。寸法が一致するcoverage maskで未被覆画素を外せる。alphaは読まない。HDRの2経路は1次元で `max(1,floor(N/1,000,000))` 間隔を使い、こちらも厳密な1 MP制限ではない。SDRの同一ループでHistogram、Chroma、Waveform、Vectorscopeを集計する。Vectorscopeは65×65の行優先 `Vec<u32>`、4,225セル、16,900 bytes。CPUの `bump_scope` は飽和加算。色や輝度の和は保持しない。worker向け `to_words` は5×256 bin、totalおよびHDRの2 words、Vectorscopeの順で、Waveformがあるときはさらにu16を2個ずつu32に詰める。Vectorscopeまで22,032 bytes、Waveformを含めると87,568 bytes。 [SDR走査](https://github.com/emmertex/chromaforge/blob/fd826150273fd0147389038fe69433e03a1e6978/crates/raster/src/histogram.rs#L616)・[worker形式](https://github.com/emmertex/chromaforge/blob/fd826150273fd0147389038fe69433e03a1e6978/crates/raster/src/histogram.rs#L540)

**ソース確認。** GPUの `histogram_on_gpu`／`hist_k` は同じ2D strideと任意coverageを使い、packed RGBA8からRGBを読んで各Scopeを一度に集計する。Vectorscopeは `atomicAdd` で明示飽和なし。u16へ飽和変換するのは読み戻し時のWaveform。GPU領域は1,281 wordsの後ろにVectorscopeを置き、4面のWaveformもu32のまま保持するので全体153,096 bytes。CPUのworker形式とGPU内部形式のオフセットは異なる。 [GPU集計・読み戻し](https://github.com/emmertex/chromaforge/blob/fd826150273fd0147389038fe69433e03a1e6978/crates/gpu/src/render.rs#L1204)・[hist_k](https://github.com/emmertex/chromaforge/blob/fd826150273fd0147389038fe69433e03a1e6978/crates/gpu/src/wgsl/hist.wgsl#L21)

### 2.3 密度表示・描画とガイド

**ソース確認。** `paint_vectorscope` は非ゼロbinの98 percentile（昇順の `round(0.98*(N-1))`、下限1）を基準にする。Linearは `count/peak`、Logarithmicは `log10(1+count)/log10(1+peak)` を0〜1へclamp。正の強度 `d` に `min(1,0.05+0.85*d^0.8)` の発光カーブをかける。色は `scope_rgb` が座標を `Cb=u*140000/255000`、`Cr=v*140000/255000` に戻し、固定 `Y'=0.65` とBT.601系逆変換 `R'=Y'+1.402Cr`、`G'=Y'-0.344136Cb-0.714136Cr`、`B'=Y'+1.772Cb` で作る。各成分をclampし8-bit化した色を白45%で薄めて加算描画するので、元のRGB平均を保持する必要がない。配列から `(u,v)=((bx-32)/32,(32-by)/32)` を戻す。半径二乗が1.02を超えるセルを描かず、残りを半辺 `max(radius/32,0.85)*0.62` の四角形メッシュで重ねる。VectorscopeではWaveformのような線形テクスチャ補間や別のぼかしパスを使わない。単色切替は見当たらず、Linear／Logarithmicは密度切替。 [強度式](https://github.com/emmertex/chromaforge/blob/fd826150273fd0147389038fe69433e03a1e6978/crates/raster/src/histogram.rs#L209)・[描画](https://github.com/emmertex/chromaforge/blob/fd826150273fd0147389038fe69433e03a1e6978/crates/ui-egui/src/panels/histogram.rs#L470)・[発光カーブ](https://github.com/emmertex/chromaforge/blob/fd826150273fd0147389038fe69433e03a1e6978/crates/ui-egui/src/panels/histogram.rs#L255)

**ソース確認。** `scope_disc` は矩形中央に半径 `max(1,min(W,H)/2-3)` の円を置き、短辺に合わせる。EditパネルのVectorscope plot高は240論理px。暗い円地に中心十字、半径25／50／75%の円、外周100%円、10°ごとの目盛（30°ごとに長い）を描く。スキントーンは +Cb 起点で反時計回り123°の固定半直線。赤と黄の間に置き、画素や色票から角度を求める処理はない。ターゲットは `R/Mg/B/Cy/G/Yl` の純色を `scope_uv` に入れて座標を0.75倍し、密度と同じ `scope_pos` で角括弧を描く。ラベルは半径36以上で表示。独立した100%ターゲット、75/100切替、幾何MAGは見当たらない。リサイズでは円・軸・密度・ターゲットが同じ半径に追随する。外周100%は正規化半径の目盛であり、純色の100%位置は色ごとに内側にある。 [グリッドとターゲット](https://github.com/emmertex/chromaforge/blob/fd826150273fd0147389038fe69433e03a1e6978/crates/ui-egui/src/panels/histogram.rs#L442)・[パネル寸法と表示メニュー](https://github.com/emmertex/chromaforge/blob/fd826150273fd0147389038fe69433e03a1e6978/crates/ui-egui/src/panels/edit.rs#L1494)

**ソース確認。** `panel_render_histogram` は通常、既存のプレビューHistogram（場合によりthumb）を使う。データがない場合などに長辺512の専用パネルレンダーを要求する。Waveformの有無による再要求条件はWaveform／Parade向け。HDR drag用の追加レンダーと保持もChromaForge固有。Rasterテストは無彩色中心、補色・RGB方向、逆変換、coverage、packを確認し、eguiテストは円・6ターゲット・クラウド描画とモード／スケール設定を確認する。 [パネルデータ取得](https://github.com/emmertex/chromaforge/blob/fd826150273fd0147389038fe69433e03a1e6978/crates/ui-egui/src/panels/edit.rs#L1096)・[Rasterテスト](https://github.com/emmertex/chromaforge/blob/fd826150273fd0147389038fe69433e03a1e6978/crates/raster/src/histogram.rs#L844)・[egui描画テスト](https://github.com/emmertex/chromaforge/blob/fd826150273fd0147389038fe69433e03a1e6978/crates/ui-egui/src/tests_histogram_modes.rs#L142)

**適用候補。** 軸の向き、奇数格子、密度のみから擬似色が得られる点、非ゼロbinのpercentile、ガイドと密度の共通座標を参考にする。専用パネルレンダー、HDR集計、独自coverage、GPU集計、worker互換形式、キャッシュとegui描画基盤はP3の設計範囲外とする。

## 3. 現行LightCraft／GenzoRoomで再利用できる処理

**ソース確認。** upstreamの `tools.rs::render_photo`（542行）は `headless.rs::Headless::call` の `ui.render`（142行付近）を経由し、`image_result`（487行）が応答を作る。upstreamの `lib.rs`（35行）のテスト登録と `tests.rs::render_and_screenshot_pngs_go_through_a_private_folder`（576行）は既存の一時ファイル経路の根拠となる。managed patchの `tools.rs::call_tool`（867–875、966行）では通常のheadless PNG `render_preview` にだけ `render_photo` の内部フラグを立てる。 `headless.rs::Headless::call`（378–445行）は `Session::render_job` → `RenderJob::run` でDraft／Fullの `Rendered` を取得。 `rendered.image` の `&Rgba8` から `waveform::Waveform::from_rgba8` が集計し、その同じ画像を `write_image` でPNGにする。 `lib.rs`（25行）でWaveform moduleを登録し、`tools.rs::render_photo`（623–675行）が内部フィールドを外して第3 contentに出す。通常PNGの `image_result`（568行以降）は一時PNGを読み、再デコードせずに返す。テストは `tests.rs`（943–1038行）の通常／旧公開render比較、Before／After・Draft／Full、応答PNG由来のWaveformとの照合と `waveform.rs`（80行以降）の単体テストが根拠。 [固定upstreamのMCPソース](https://github.com/storytold/lightcraft/tree/192ff72923c39e6623f2c7ff67ab3a119deb8071/crates/mcp/src)・[managed patch](../../../native/lightcraft/patches/0001-v0.20.0-whole-frame.patch)

**ソース確認。** `engine/src/media/session.rs::Session::render_job` と `media/render.rs::RenderJob` が使う通常Previewの `pipeline/src/lib.rs::RenderRequest::fit`（205行付近）は `OutputSpace::Srgb`、`OutputDepth::U8`、display profile指定なし。 `pipeline/src/finish.rs`（626–640行）と `gpu/src/wgsl/finish.wgsl`（737行付近）には表示向けsRGBエンコードがある。集計が受け取るのはこの表示用8-bit RGBで、線形センサー値や出力用HDR floatではない。色差はレンダーが確定したバイトから取り、独自のガンマ変換やプロファイル処理を加えない。これはソース上の出力境界の確認で、CPU／GPU間のピクセル等価性は調査していない。

**ソース確認。** `waveform.rs::from_rgba8`（22–61行）は空画像を除外し、`nx=min(W,1024)`、`ny=min(H,max(floor(1,000,000/nx),1))`。各軸で `floor((2i+1)*size/(2*count))` の中心サンプルを取り、合計は最大100万。R/G/B/Yの4面、各128列×64階調のu16飽和カウント。画素値は `>>2`、Yは `(54R+183G+19B)>>8` を用いる。狭い画像で列を128へ展開するのは走査後のWaveform専用処理。alphaを参照せず、表示画像内の黒い境界は集計される。

| 経路 | 現在の判定とP3の接続候補 |
| --- | --- |
| 通常Whole Draft／Full、Before／After | headless PNG、特殊表示なし。Waveformと同じ条件・PNG化前の `&img` に追加する。Curve／Mixer／Point Colorの通常操作Draftも既存呼び出しで対象になる。 |
| Crop編集／Sharpen一時可視化／Point Color範囲表示 | `headless.rs:407–411` の既存除外を共用。Histogram metadataがあるNativeの2-content応答と、Scope binaryなしのHTTPを維持する。 |
| Region | `render_region_preview` → `ui.region` は別分岐（`tools.rs:762`、`headless.rs:450`付近）。タイルを集計しない。 |
| Native JPEG、公開 `render_photo`、Screenshot、Remote GUI、Export | JPEGとRemote GUIはheadless PNG条件の外。公開 `render_photo` は内部フラグがfalse。Screenshotは別の呼び出しから `image_result` を使い、Exportは `app.export`。汎用 `image_result` やレンダー共通処理へ集計を入れないことで波及を避けられる。 |

## 4. Native集計方式の比較と確定仕様

### 4.1 色差と格子

**確定仕様。** LightCraft生成済みの表示用sRGB RGBA8をFull Rangeの `R',G',B'` として、BT.709係数で色差軸へ投影する。sRGB画素をRec.709へ変換する工程は加えない。+Cbを右、+Crを上、無彩色を中央に置き、正規化係数は0.625とする。BT.601系、Limited Range、線形RGB、知覚色空間は採用しない。 [BT.709-6 §3](https://www.itu.int/dms_pubrec/itu-r/rec/bt/R-REC-BT.709-6-201506-I%21%21PDF-E.pdf)

```text
Y' = 0.2126 R' + 0.7152 G' + 0.0722 B'
Cb = (B' - Y') / 1.8556
Cr = (R' - Y') / 1.5748
(u,v) = (Cb,Cr) / 0.625
bx = clamp(mid + round(mid*u), 0, N-1)
by = clamp(mid - round(mid*v), 0, N-1)
```

色差式は確定した。係数0.625で正規化した座標を257×257格子へ最近傍で量子化し、座標を格子範囲に収める。 `mid=(N-1)/2=128`。丸め規則と8-bit境界値はNative単体fixtureで固定する。sRGB RGB立方体は円形plot内に収まり、格子外周は表示基準として扱う。

| 格子／密度候補 | 比較 |
| --- | --- |
| 65×65 u32 | 16,900 bytes。中央1セルを厳密に取れる。小型表示には軽量。中心周辺の色差やMAG時にセルが目立ちやすい。 |
| 128×128 u16／u32 | 32,768／65,536 bytes。偶数なので原点がセル境界になる。u16は密度上限が不足する。 |
| 129×129 u32 | 66,564 bytes。奇数格子で中央原点を取れ、解像度は128に近い。 |
| 256×256 u16／u32 | 131,072／262,144 bytes。高倍率時にセル分離しやすいが、偶数格子で原点がセル境界となり、u16は密度上限が不足する。 |
| 257×257 u32 | **確定仕様。** 264,196 bytes。奇数格子で中央セルを持ち、×5 MAG時の表示解像度を考慮して採用。 |

**確定仕様。** 既存Waveformと同一の画素サンプリングループにVectorscope bin加算を追加する。Waveformのサンプリング規則、最大1,000,000サンプル、既存の集計結果、狭幅画像の列展開を維持する。Vectorscopeは257×257、行優先、左上起点、u32 little-endianの密度だけを保持する。alphaと画素色の追加集計は行わない。1セルに最大1,000,000サンプルが集まってもu32内に収まる。

### 4.2 画像走査とメモリ

| 選択肢 | 実装境界と比較 |
| --- | --- |
| 同一ループで集計 | **採用。** `waveform.rs` の座標生成・`image.get` と同じサンプルから密度を加算する。既存のRGBY加算順と狭幅の列展開は維持する。 |
| 既存走査はそのまま、Vectorscopeを別関数 | 同じ `&img` を借りるため画像コピーはないが、各Previewで最大100万の画素参照がもう一巡する。採用しない。 |

元画像の追加レンダー、再デコード、画像全体のコピー、Scope専用通信は追加しない。既存Waveformの結果を維持し、回帰テストでRGBY全セルを照合する。集計配列とLE packは各264,196 bytes。CPU／GPUの現像内部、StageCache、元画像管理には介入しない。性能上の問題がないことを実測済みとは扱わず、通常実機確認で操作追従性を判断する。専用性能ベンチマークは実施しない。

## 5. Native／Backend転送契約の変更候補とデータ量

### 5.1 応答と検証

**現行ソース。** 通常WholeのNative MCP contentは順にPNG image、Histogramを含むJSON metadata text、`genzoroom-waveform-v2:` に続く標準Base64 text。HistogramはBackendでRGB/Y各256 bin＋samplesのu32 LE 4,100 bytesになる。Waveformはu16 LE 65,536 bytes（87,384 Base64文字）。HTTPの現行MIMEは `application/vnd.genzoroom.raw-preview-v2`、通常bodyは `PNG | Histogram | Waveform`、固定末尾69,636 bytes。特殊Wholeは同じMIMEでPNGのみ。Regionは別ルートの `image/png` と専用契約を使う。 [Native patch](../../../native/lightcraft/patches/0001-v0.20.0-whole-frame.patch#L1636)・[Backend検証](../../../backend/lightcraft_raw.py#L581)・[HTTP応答](../../../backend/windows_raw_api.py#L1285)

**確定仕様。** `vectorscopeContract: 1` と `render_preview._meta["genzoroom.vectorscopeContract"]=1` を追加する。第4 MCP contentは `{"type":"text","text":"genzoroom-vectorscope-v1:<Base64>"}`。密度は257×257 u32、row-major、左上起点、little-endian。通常Wholeは4 content。Backendは既存の画像・identity・metadata・Histogram・Waveform検証に加え、Vectorscopeの位置、型、prefix、長さ、厳格Base64復号と固定byte数を検証する。264,196 bytesのBase64は352,264文字で、末尾に `==` の2文字paddingを持つ。特殊Wholeは既存2 content、Vectorscopeなし。旧契約fallbackは設けない。

**確定仕様。** HTTP MIMEは `application/vnd.genzoroom.raw-preview-v3`。 `X-Raw-Png-Bytes=n` を維持し、通常bodyは `PNG | Histogram | Waveform | Vectorscope`。Vectorscope位置は `[n+69636,n+333832)`。通常末尾の全Scopeは333,832 bytes、最大bodyは17,825,792 + 333,832 = **18,159,624 bytes**。特殊Wholeは同じMIMEでPNGのみ。MCP側は既存Whole 24 MiB制限を維持する。

### 5.2 容量比較

`V=N²×セルbytes`、Base64文字数は `4×ceil(V/3)`。V=264,196 bytesは352,264文字でpadding `==`。PNG上限17 MiB（17,825,792 bytes）のBase64は23,767,724文字。Waveformは87,384文字、Vectorscopeは352,264文字。合計Base64本文は**24,207,372 bytes**相当。24 MiB（25,165,824 bytes）までの残りは**958,452 bytes**で、接頭辞、JSON包絡、metadata、MCP framing等に使う。包絡込みでの境界確認前の見積もりであり、build probeで余裕を検証する。

| 候補 | V binary bytes | 追加Base64文字 | HTTP Scope bytes | 最大HTTP body bytes | 最大MCP本文計 bytes | 24 MiBまでの余裕 bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 65×65 u32 | 16,900 | 22,536 | 86,536 | 17,912,328 | 23,877,644 | 1,288,180 |
| 128×128 u16 | 32,768 | 43,692 | 102,404 | 17,928,196 | 23,898,800 | 1,267,024 |
| 128×128 u32 | 65,536 | 87,384 | 135,172 | 17,960,964 | 23,942,492 | 1,223,332 |
| 129×129 u32 | 66,564 | 88,752 | 136,200 | 17,961,992 | 23,943,860 | 1,221,964 |
| 256×256 u16 | 131,072 | 174,764 | 200,708 | 18,026,500 | 24,029,872 | 1,135,952 |
| 256×256 u32 | 262,144 | 349,528 | 331,780 | 18,157,572 | 24,204,636 | 961,188 |
| 257×257 u32 **採用** | **264,196** | **352,264（`==`）** | **333,832** | **18,159,624** | **24,207,372** | **958,452** |
| 256×256 u32 count＋RGB各u32 sum | 1,048,576 | 1,398,104 | 1,118,212 | 18,944,004 | 25,253,212 | -87,388 |

**比較結果。** 最大MCP本文のBase64部分は24,207,372 bytes。現行24 MiBまで958,452 bytesが残るため、接頭辞・JSON包絡・metadata等を含めても収容可能と見込むが、実際のbuild probeで全行長とstdout上限を確認する。HTTP最大bodyは18,159,624 bytes。現行PNG上限17 MiBを維持し、HTTP body上限とContent-Length検証だけ固定末尾を加味する。MCP Whole 24 MiB／Region 13 MiB／その他1 MiBとruntime reader上限24 MiBは据え置く。metadata 16 KiB、JSON escape、probe応答／stdout上限への影響は後続artifact probeで確認する。 [MCP境界](../../../backend/lightcraft_mcp.py#L72)・[PNGとmetadata上限](../../../backend/lightcraft_raw.py#L31)・[Frontend上限](../../../frontend/src/rawApi.ts#L914)

### 5.3 Artifact契約の依存関係

| 対象 | 実装時に更新・照合する境界 |
| --- | --- |
| Managed patch／manifest | 同じv0.20.0固定commitを基準に `headless.rs`、`tools.rs`、`lib.rs`、集計module（走査共用なら `waveform.rs`）、Nativeテストをpatchへ反映。manifestに契約番号を加え、targets、行数、SHA-256を新差分と一致させる。 |
| Native schema marker | `tools.rs`（74–75行付近）のheadless `render_preview` 用 `_meta` に追加。通常や特殊を選ぶ公開引数は流用する。 |
| Build probe／receipt | `build.py` のmanifest検証、`probe_whole_frame`、現行 `validate_waveform_response` の応答形状、`probe_whole_bytes`、`receipt` と `--binary` の照合を追随させる。固定commitとpatch digestを検査し、実EXEのschema、通常／特殊の応答種別、サンプルbinaryの形状・長さ、読み取りboundを検証後に、契約番号とEXE SHA-256をreceiptへ記録する。 |
| Backend artifact gate | `lightcraft_artifact.py::managed_manifest`（9行）、`verified_artifact`（92行）のreceipt期待値・返却tuple、`lightcraft_raw.py`（880行付近）のRAW admissionを更新する。旧receipt、誤SHA、誤契約を受理しない。 |

根拠は [build.py](../../../native/lightcraft/build.py#L155)、[artifact gate](../../../backend/lightcraft_artifact.py#L92) と [更新手順・責任索引](UPDATE_GUIDE.md#現行更新手順)。今回の調査はソースとpatchの照合まで。P3のpatch生成、実行ファイルのbuild、配置、動作確認は後続工程に属する。

## 6. Frontend統合・描画方式の候補

### 6.1 Scopeの一体採用

**現行ソース。** `rawApi.ts::rawPreview` はMIME、identity、寸法、品質、モード、特殊表示のechoを確認し、PNG長、Content-Length、総長を厳格に扱う。PNG部分からBlobを作り、通常時のScopeは `RawPreviewScopes` 1個としてフレームと共に返す。 `useRawDocument.ts` と `AnshitsuPage.tsx` は同じ `scopeData` を単位とし、チャンネル別に採用を進める仕組みはない。 [rawApi.ts](../../../frontend/src/rawApi.ts#L797)・[useRawDocument.ts](../../../frontend/src/useRawDocument.ts#L471)・[AnshitsuPage.tsx](../../../frontend/src/AnshitsuPage.tsx#L196)

| 現行の境界 | Vectorscopeを同じオブジェクトに入れたときの適用候補 |
| --- | --- |
| 通常Whole、Draft／Full | 応答の画像とScopeを同じ採用で置き換える。既存のasset／workspace／handle／generation／documentToken／revision／sequence等の条件を使う。 |
| Before／After | `useRawDocument.ts:1942` のready・一致条件を使う。Before未取得、失敗、失効時は空。Backslashの切替も既存経路でAfterのScopeへ戻る。 |
| Region | `AnshitsuPage.tsx:196–201` がViewerと共有する `selectRawRegionDisplay` から該当側のWhole Surfaceを選ぶ。タイルはScopeを持たず、選ばれたWholeが空なら空表示。 |
| 操作中Draft | Curve、Point Color、Mixerの採用済み画像と一緒に受ける（`useRawDocument.ts:773–859`）。Point Colorの範囲可視化では同じ文書の通常Scopeを保持する。 |
| Cancel | baselineに保存済みのScopeを画像と一緒に直接復元（同:105–113、416、2089–2114付近）。空baselineは空。特殊表示を再開するときは同一文書の最新通常Scopeを使う。 |
| Crop／Sharpen／Point Color範囲 | Native v3特殊は `null`。採用時に同一文書／After側を確認した既存の通常Scopeを保持（同:143、471–502、818–831）。 |
| 写真・workspace切替 | 既存のidentityと失効処理による。旧応答が到着しても採用条件を越えず、別文書のScopeを引き継がない。 |

**確定仕様。** `RawPreviewScopes` に必須の `vectorscope: Uint32Array` を加える。 `rawApi.ts:914–948` のMIMEと総長検証をv3へ更新し、非整列offsetからlittle-endian値を読む。画像、Histogram、Waveform、Vectorscopeを同一Preview結果として採用し、既存のBefore／After、Region Whole Surface、interaction Draft、cancel baseline、特殊Whole Scope保持、workspace／写真失効を再利用する。専用通信、独立状態・cache、画像再分析は追加しない。ポイントカーブ背景Histogramは既存経路を保つ。

### 6.2 Canvas2D描画

**現行ソース。** `WaveformGraph.tsx`（17–93、94–216行）は密度生成、表示座標更新、`ResizeObserver`／DPRに応じた描画を分け、MAGで密度画像を再利用する。128×64画像を線形補間し、黒plotに対して波形を `lighter` 合成する。Waveformの列サンプル数補正は横座標が画像列に対応するための処理。 `HistogramGraph.tsx`（10–48行）は表示上限・RGB/Yの独自の処理を持つ。 `style.css:327–355,784–787` と `ScopeResizeHandle.tsx` が可変Scope領域、compactレイアウトを支える。 [WaveformGraph.tsx](../../../frontend/src/WaveformGraph.tsx#L94)・[HistogramGraph.tsx](../../../frontend/src/HistogramGraph.tsx#L10)・[style.css](../../../frontend/src/style.css#L327)

**確定仕様。** 専用 `VectorscopeGraph` とCanvas2Dを追加し、密度画像生成をscope data更新時に分離する。黒背景、正方形plot、奇数格子の中央pixel mapping、線形補間を初期実装とする。ResizeObserver／DPRの既存手法を使う。MAG／resizeは密度再集計、再通信、密度画像再生成をせず、既存データと密度画像を使って表示座標・clipを更新する。大規模な共通描画基盤やGPU rendererは導入しない。

## 7. UI・操作仕様

**現行ソース。** スコープ種別は `AnshitsuPage.tsx:161` のページ状態で、WindowsのLightCraft対象にWaveform／Paradeを表示する。 `ScopePanel.tsx:19–83` のRGB／Y Only、Histogram Expanded、Waveform／Parade ×5 MAGはコンポーネント状態。保存済みなのは `scopeSizing.ts` による既存高さ設定。表示やショートカットのラベルは `frontend/src/locales/ja.json`／`en.json` と `useShortcutDisplay` → `shortcutDisplay.ts::formatShortcut` を使う。 `editShortcuts.ts:64–68` のRGB／Y Only／scaleはScopePanelで解釈する。 [ScopePanel.tsx](../../../frontend/src/ScopePanel.tsx#L19)・[ショートカット定義](../../../frontend/src/editShortcuts.ts#L64)・[表示整形](../../../frontend/src/shortcutDisplay.ts#L19)・[高さ設定](../../../frontend/src/scopeSizing.ts#L9)

**映像用機器・ソフトの参照。** 75%／100%のカラー・バーに合わせたターゲット／ゲイン、中心十字、狙う色相のガイドは既存の映像スコープに見られる。ターゲットの許容箱は機器仕様に定義されることがあり、写真Scopeの目印とは役割が異なる。スキントーン表示は赤と黄の間の色相の目安。機器・製品の操作例として参照する。GenzoRoomではBT.709色差係数と固定123°、75%ターゲットを採用する。 [Tektronixの75%／100%設定](https://www.tek.com/tw/support/faqs/why-are-my-color-bars-not-hitting-vectorscope-targets)・[ターゲット寸法](https://www.tek.com/en/support/faqs/how-are-the-dimensions-of-the-vectorscope-targets-defined)・[Final Cut Proのガイド](https://support.apple.com/en-qa/guide/final-cut-pro/ver761c9f95/mac)

**確定仕様。** ScopeドロップダウンにVectorscopeを追加する。plotは黒背景の正方形で、円形グリッドのアスペクト比を保つ。グリーン単色の密度、25／50／75／100%同心円、中心軸、75%のR／G／B／C／M／Yターゲット、スキントーン線を描く。ガイドとターゲットはグレー。密度・円・軸・線・ターゲットは加算合成で重ね、文字ラベルは通常合成する。背景は加算しない。ターゲットは密度と同じBT.709色差式を使い、測定器の許容誤差判定機能は持たない。

| ターゲット | 100% (u, v) | 75% (u, v) |
| --- | --- | --- |
| R | (-0.1833, 0.8000) | (-0.1375, 0.6000) |
| G | (-0.6167, -0.7266) | (-0.4625, -0.5450) |
| B | (0.8000, -0.0734) | (0.6000, -0.0550) |
| C | (0.1833, -0.8000) | (0.1375, -0.6000) |
| M | (0.6167, 0.7266) | (0.4625, 0.5450) |
| Y | (-0.8000, 0.0734) | (-0.6000, 0.0550) |

**確定仕様。** スキントーン線はBT.709系色差座標の原点から、+Cb軸を0°とした反時計回り123°の半直線とする。Normal／×5 MAGで方向を維持する。この角度は表示上のガイドでありBT.709規格が規定する値ではない。

**確定仕様。** Normal／×5 MAGは原点を中心とする5倍相似変換。密度とデータ座標を持つガイド・ターゲットを同じ倍率で変換し、視野外をclipする。外周はビューポート枠として維持し、中心軸とスキントーン線の方向を保つ。

**確定仕様。** 描画はCanvas2Dを使用し、密度画像生成と表示座標変更を分ける。密度は非ゼロbinの98 percentileを基準にLog正規化し、非ゼロbinに最低発光強度を与え、空binを透明にする。補間は線形を初期候補とし、発光強度と見え方は実機確認後に調整可能。Linear／Log切替、擬似色、白／緑切替、100%カラーターゲット、75／100切替、I/Qライン、スキントーン表示切替や角度調整は加えない。

VectorscopeのMAG状態はWaveform／RGB Paradeから独立する。既存NumPad Decimalのscale切替を共有する。RGB個別表示／Y Only操作を隠し、Vectorscope選択中はNumPad 1／2／3／0を処理・消費しない。shortcutBindingsと既存match/display helperを使い、新規キーは追加しない。表示設定は既存Scopeと同じ保持方針で管理し、Recipe／Historyには保存しない。Docker JPEG版は対象外。

## 8. ライセンスとコード由来

| 対象 | 固定ソースで確認した内容 |
| --- | --- |
| ChromaForge | `fd826150273fd0147389038fe69433e03a1e6978` のプロジェクトはMIT OR GPL-3.0-or-later。MIT本文にLightCraft contributors、PhotoCraft contributors、project contributorsの著作権表示。NOTICEには別条件の第三者素材・モジュールが列挙される。今回確認したRasterの色差・密度関数、eguiのVectorscope描画、GPU集計の該当箇所に別条件の表示は見つからなかった。 [LICENSE](https://github.com/emmertex/chromaforge/blob/fd826150273fd0147389038fe69433e03a1e6978/LICENSE)・[NOTICE](https://github.com/emmertex/chromaforge/blob/fd826150273fd0147389038fe69433e03a1e6978/NOTICE) |
| LightCraft | `192ff72923c39e6623f2c7ff67ab3a119deb8071` のworkspaceとNOTICEでMIT OR Apache-2.0。 `LICENSE-MIT` と `LICENSE-APACHE` の本文をローカルGit objectで確認。 [Cargo.toml](https://github.com/storytold/lightcraft/blob/192ff72923c39e6623f2c7ff67ab3a119deb8071/Cargo.toml)・[NOTICE](https://github.com/storytold/lightcraft/blob/192ff72923c39e6623f2c7ff67ab3a119deb8071/NOTICE) |
| GenzoRoom | `99b5d99b22486f99af312cf2581ea766f0c93d74` のルートLICENSEはGNU AGPL v3。 [LICENSE](../../../LICENSE) |

**コード由来の方針。** 軸、奇数格子、密度正規化を設計資料として使い、確定した色差式をNativeへ独立実装する。FrontendもCanvas2Dで実装する。ChromaForgeコードの直接移植は予定しない。仮に後続で `crates/raster/src/histogram.rs::scope_cell/scope_rgb` や `crates/ui-egui/src/panels/histogram.rs::paint_vectorscope` のコードを翻案する場合は、該当箇所の由来とファイル固有条件を再確認し、対象がMIT選択の範囲であることを確認する。固定commit、元ファイル・関数、改変箇所を記録し、該当する著作権表示とMIT許諾本文をソースおよび配布物に保持する。参照用ChromaForgeをmanaged patchの生成元にする必要はない。本調査・確定計画にコード移植は含まれない。

## 9. 実装工程と完了条件

工程ごとに実差分のGitHubレビューを行い、承認後に次工程へ進む。中間工程ではNative／Backend／Frontendの契約が一時的に一致しない状態を許容し、そのための互換層は設けない。

| 工程と目的 | 変更対象・依存 | Focused testと完了条件 |
| --- | --- | --- |
| P3-0 | 事前調査。完了。 | 調査とChromaForge／LightCraft／GenzoRoomのソース確認、計画草案を保存。 |
| P3-0A | 仕様確定と計画書更新。今回。 | 確定仕様、転送容量、依存工程を本書へ反映し、差分確認後にcommit／push。 |
| P3-1 | Native集計・MCP接続。 | P3-0A仕様を前提。集計moduleとheadless routing、4 content、schema markerを実装。fixtureは無彩色・ターゲット色・補色・量子化端、alpha無視、細長い画像、1,000,000密度、LE順・paddingを確認。Waveform全値を旧結果と照合。特殊Wholeと対象外経路にVectorscopeが出ないことを確認。レビュー承認とNative focused test完了で次へ。 |
| P3-2 | Managed patch・artifact契約・正式EXE。 | P3-1に依存。patch、manifest、build probe、receipt、SHA-256、schemaと契約確認を更新し、UPDATE_GUIDEの責務索引を追随。固定upstreamで適用確認、Native focused test、EXE buildとbinary probeを実施。通常／特殊応答のshape・上限・receiptが整合し、レビュー承認後に完了。 |
| P3-3 | Backend転送・artifact gate。 | P3-2契約に依存。MCP validation、receipt gate、HTTP v3連結と上限を更新。欠落・余剰・順序・prefix・Base64・特殊Whole・長さ境界・artifact拒否のfocused testsを通し、レビュー承認で完了。 |
| P3-4 | Frontend受信・Scope一体採用。 | P3-3 HTTP契約に依存。`rawApi.ts`で密度をdecodeし既存scope objectへ追加。Preview採用経路を更新。非整列offset・body長、Draft／Full、Before／After、Region Whole Surface、interaction／cancel、特殊Scope保持と失効をfocused testで確認し、レビュー承認で完了。 |
| P3-5 | Vectorscope描画・UI・操作。 | P3-4に依存。Canvas2D、ガイド・ターゲット・密度描画、MAG、Scope selector、独立scale状態とNumPad guard、日英labelを追加。色票位置、縦横比・DPR・clip、MAG／resizeで再集計・再通信・密度画像再生成なし、既存Scope操作への回帰をfocused testで確認し、型check/buildとレビュー承認で完了。 |
| P3-6 | 実機確認・完了監査・Finding修正。 | P3-5に依存。ユーザーがWindows Desktopで実写真・色票、応答性、通常／特殊経路を確認。監査Findingを修正し、変更箇所と依存境界を再テスト。実機受入とレビュー承認で完了。 |
| P3-7 | 文書追随。 | P3-6に依存。計画書の確定結果を反映し、UPDATE_GUIDEの責務別索引、architecture、Scope統合記録など必要な実装文書を更新。文書差分確認とレビュー承認で完了。 |

Python側のfocused testはリポジトリ指定のWindows Python 3.14仮想環境とBackend作業ディレクトリを使う。広い回帰が見つかった場合にだけ検証範囲を広げる。性能ベンチマーク、CPU／DX12比較、P1／P2全面再監査、Docker JPEGへの実装は工程に含めない。

## 10. 実機確認後に調整する描画項目

| 判断事項 | 第一候補と決定の観点 |
| --- | --- |
| 発光強度 | 最低発光強度と98 percentileからの明るさが実写真で見やすいか確認する。 |
| 線形補間 | 257×257密度をNormal／×5表示したとき、粒状感と色差境界が見やすいか確認する。 |
| ガイドの太さ・コントラスト | グレー加算合成の線、75%ターゲットと密度重畳が黒背景で読めるか確認する。 |
| 小さいplotとclip | Scope領域の最小寸法・DPRで文字、円、ターゲット、×5表示の視認性を確認する。 |

P3-0で確認したのは固定ソース・既存テストの内容、現行patchとの照合、転送容量の計算まで。候補の実MCP行、画面の密度・ターゲットの見え方、実Windows Desktop上の操作は後続工程で検証する。

## 11. P3実装完了記録（2026-11-30）

P3-0事前調査、P3-0A仕様確定、P3-1 Native集計／MCP、P3-2正式patch／artifact、P3-3 Backend転送、P3-4 Frontend受信・一体採用、P3-5 Canvas描画／UI／操作、P3-6実機受入・完了監査、P3-7文書追随を完了した。各工程Commit、focused test件数、artifact値、監査Findingと修正Commitは[`development-notes.ja.md`](../../development-notes.ja.md)に記録する。

### 11.1 採用した最終契約

Nativeは表示用sRGB RGBA8からBT.709係数でY′・Cb・Crを求め、0.625正規化後に257×257格子へ加算する。u32、行優先Little-endian、原点(128,128)、+Cb右・+Cr上。Alphaは無視する。色差をroundしてから原点を加減し、Rustの半整数roundはゼロから遠ざける。Waveformと同じサンプル走査を用い、最大100万サンプル。狭幅Waveform列展開でVectorscope密度を重複加算しない。

通常Whole MCPはPNG image、Histogram metadata、Waveform text、Vectorscope textの順。契約番号はmanifest／receipt `vectorscopeContract: 1`、schema marker `genzoroom.vectorscopeContract: 1`、prefix `genzoroom-vectorscope-v1:`。Vectorscopeは264,196 bytes、352,264 Base64文字、末尾`==`。内部`_genzoroom_vectorscope`は公開metadataに残さない。特殊Wholeは既存2 contentでScope payloadなし。

HTTP通常Wholeは`application/vnd.genzoroom.raw-preview-v3`、`X-Raw-Png-Bytes`でPNG境界を示す。bodyはPNG | Histogram 4,100 bytes | Waveform 65,536 bytes | Vectorscope 264,196 bytes。固定Scope末尾333,832 bytes、PNG最大17,825,792 bytes、通常body最大18,159,624 bytes。MCP Whole／Region／その他上限は24／13／1 MiB、metadata 16 KiB、probe stdout 26 MiB。最大合成JSON-RPC行は24,231,999 bytesで上限内。

### 11.2 接続・表示

BackendはVectorscopeのcontent順・型・prefix・文字数・padding／未使用bits・固定復号長を検証し、再集計やu32配列への展開をせずHTTPへ連結する。Frontend `rawApi.ts`は非整列offsetからLE u32を読み、必須`RawPreviewScopes`内の独立66,049要素`Uint32Array`として返す。画像と3種Scopeは既存のBefore／After、Draft／Full、Region Whole Surface、interaction Cancel baseline、特殊Whole Scope保持、写真／workspace失効を一体採用する。専用通信・Preview ownership・永続cacheは増やしていない。

`VectorscopeGraph.tsx`は非ゼロP98、Log正規化、glow `min(1,0.05+0.85*d^0.8)`、グリーン単色、空bin透明。257格子のセル中心をplot座標に合わせる。Canvasは黒背景、円形plot、25／50／75／100%リング、軸、BT.709式による75%六色ターゲット、表示用123°スキントーン線、`lighter`合成、通常合成ラベル、線形補間、円形clip、Normal／×5 MAG、ResizeObserver／DPRを実装。密度画像はVectorscope data更新時に再生成し、MAG・resize・DPRでは再利用する。

Scope selectorはLightCraft時にHistogram／Waveform／RGB Parade／Vectorscope。JPEGはHistogramのみ。日英表示名はVectorscope。MAGはWaveform／Paradeから独立し、既存NumPad Decimalを使う。Vectorscope選択中のNumPad 1／2／3／0は処理・消費しない。Scope設定はRecipe／Historyに保存しない。

### 11.3 Artifact・受入・監査

manifestがartifact identity／digest／契約番号の正本。正式patchは`native/lightcraft/patches/0001-v0.20.0-whole-frame.patch`、固定upstreamは`192ff72923c39e6623f2c7ff67ab3a119deb8071`、20 targets、47 hunks、+1904／−45行、SHA-256 `bf4f348a545c83d46e3c80daa747aa8b0212479df558490441a3256946d36b4a`。開発配置EXE SHA-256 `50374d6a4f84b94c113de5912d35877dac8bd5501423a923f23f31a8471096b3`、receiptはHistogram 1／Waveform 2／Vectorscope 1。

ユーザー実機確認では既存Scope、Vectorscope通常／×5表示、関連操作、WB調整時の実用性を受入済み。発光強度、線形補間、ガイドは採用され、追加調整不要。物理カラーチャートによるターゲット位置、独立した実機DPR変更、性能ベンチマークは未確認。自動テストによる色票bin・描画座標・DPR再描画検証とは区別する。

初回P3-6監査はLow Finding F1（採用密度からCanvas描画までのassertion不足）・F2（MAG時の中心・clip・外周・ターゲット座標assertion不足）で条件付きPASS。テスト2ファイルのみを修正し、Commit `5ac24e2035a6db5039f835ebaf5aef31bb87b94d`でレビューPASS、未解消Findingなし。実装コードは変更していない。P3-4／P3-5の試験・build結果はそれぞれの完了時記録であり、P3-6で再実行していない。ChromaForgeは設計参照のみで、直接移植・翻案、新規依存追加なし。

初期調査・比較候補・各工程の時点依存の未実装記述は当時の履歴であり、本節の完了仕様を現行値として扱う。

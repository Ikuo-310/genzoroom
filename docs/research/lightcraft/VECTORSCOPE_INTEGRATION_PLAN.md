# P3-0 Vectorscope統合の事前調査と実装計画

2026-11-30。Windows Desktop版GenzoRoomのP3-0調査段階の計画文書。具体的な実装仕様は未確定。仕様決定後に本書を更新し、P3の実装計画と各工程の判断根拠にする。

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

## 4. Native集計方式の比較と推奨候補

### 4.1 色差と格子

**推奨候補。** 表示sRGB8を0〜1のFull Rangeの `R',G',B'` として、BT.709係数の色差軸に投影する。sRGBとBT.709の原色・白色点の整合、今後ガイドも同じ式で置けること、+Cb右／+Cr上というビデオ機器で見慣れた方位が理由。表示sRGBの伝達特性を維持するので、BT.709映像信号そのものの測定値とは区別する。BT.601系も同じパイプラインで成立し、ChromaForgeやSD系の見え方に合わせる場合の比較候補。線形RGB／知覚色空間では別の指標になり、VE用途の最初の候補としては優先度が低い。Limited Rangeは放送信号の符号化で、8-bitのYを16〜235、色差を128中心で16〜240に置く。Full Range sRGB画素にそのコード値処理を加える必要はなく、一様な色差の倍率は画面スケールで表現できる。 [BT.709-6 §3](https://www.itu.int/dms_pubrec/itu-r/rec/bt/R-REC-BT.709-6-201506-I%21%21PDF-E.pdf)・[BT.601-7 §2.5](https://www.itu.int/dms_pubrec/itu-r/rec/bt/r-rec-bt.601-7-201103-i%21%21pdf-e.pdf)

```text
Y' = 0.2126 R' + 0.7152 G' + 0.0722 B'
Cb = (B' - Y') / 1.8556
Cr = (R' - Y') / 1.5748
(u,v) = (Cb,Cr) / 0.625
bx = clamp(mid + round(mid*u), 0, N-1)
by = clamp(mid - round(mid*v), 0, N-1)
```

`0.625` は円内にRGB立方体の全頂点を収める表示上の候補値。最遠はG/Mで半径約0.953、半径1はグリッド基準。奇数格子では `mid=(N-1)/2`。最近傍の丸め規則を固定し、固定小数点演算で実装する場合も無彩色・補色対称と中心を維持する。8-bit入力の量子化や整数化の境界は小さな合成fixtureで固定できる。

| 格子／密度候補 | 比較 |
| --- | --- |
| 65×65 u32 | 16,900 bytes。中央1セルを厳密に取れる。小型表示には軽量。中心周辺の色差やMAG時にセルが目立ちやすい。 |
| 128×128 u16／u32 | 32,768／65,536 bytes。偶数なので原点をセル境界とするか、片方の中央セルを選び非対称を許容するか決める必要がある。 |
| 129×129 u32 | **第一候補。** 66,564 bytes。128に近い解像度で原点を中央1セルに置ける。色差・ガイド間のずれと描画負担のバランスを取りやすい。 |
| 256×256 u16／u32 | 131,072／262,144 bytes。高倍率のセル分離に有利だが、集計配列、密度画像、転送量が増える。偶数原点の扱いも必要。 |

**推奨候補。** 1画素を1セルへ加える行優先u32密度を採用候補とする。100万画素すべてが同じ無彩色binに入るため、u16飽和は通常の実画像でも強度分布を変え得る。u32なら上限内で飽和しない。 `saturating_add` は値を破壊しない実装候補だが、追加の飽和・圧縮契約は不要。Waveformと同じ整数サンプリング・alpha方針を使う。単色は密度のみ、擬似色も色差座標から逆変換したパレットで足りる。セルの実際の平均色を求めるときだけ追加情報が必要で、u32 count＋RGB各u32 sumの素直な例は1セル16 bytes。色差と平均Y'を使う方式は保持成分を減らせるが、実画素のRGB平均との違いと量子化を別に規定する必要がある。

### 4.2 画像走査とメモリ

| 選択肢 | 実装境界と比較 |
| --- | --- |
| 同一ループで集計 | **第一候補。** `waveform.rs` の座標生成・`image.get` を一か所で使い、Vectorscopeのbin加算を1回追加。既存のRGBY加算順と狭幅の列展開を維持する。 `waveform.rs` のループの入口と `headless.rs` の呼び出し、Vectorscopeの集計／packが主な変更。Waveform単独テスト用の既存入口は薄く再利用できる。 |
| 既存走査はそのまま、Vectorscopeを別関数 | 同じ `&img` を借りるため画像コピーはなく、Waveform側は座標規則を共有する程度で済む。各Previewで最大100万の画素参照がもう一巡する。既存ループの保全をレビューで優先する場合の候補。 |

設計上、どちらでも元画像の追加レンダー、再デコード、フルサイズコピーは不要。同一ループ案でもWaveform binaryは旧処理と同じ値を維持できると推定する。後続で狭幅、縦長、サンプル上限、RGBY全セルのバイト一致を検証する。129×129 u32の場合、集計値66,564 bytes、固定LE packを別バッファにする場合はさらに66,564 bytes、Base64本文88,752 bytes。Waveformの集計値とpackは各65,536 bytes。画像寸法で拡大する新規バッファは発生しない。固定配列を同時に保持する際は大きな値のスタックコピーを避け、packの生存期間をエンコードに限定する。CPU／GPUの現像内部、StageCache、元画像管理は既存経路に委ねる。

## 5. Native／Backend転送契約の変更候補とデータ量

### 5.1 応答と検証

**現行ソース。** 通常WholeのNative MCP contentは順にPNG image、Histogramを含むJSON metadata text、`genzoroom-waveform-v2:` に続く標準Base64 text。HistogramはBackendでRGB/Y各256 bin＋samplesのu32 LE 4,100 bytesになる。Waveformはu16 LE 65,536 bytes（87,384 Base64文字）。HTTPの現行MIMEは `application/vnd.genzoroom.raw-preview-v2`、通常bodyは `PNG | Histogram | Waveform`、固定末尾69,636 bytes。特殊Wholeは同じMIMEでPNGのみ。Regionは別ルートの `image/png` と専用契約を使う。 [Native patch](../../../native/lightcraft/patches/0001-v0.20.0-whole-frame.patch#L1636)・[Backend検証](../../../backend/lightcraft_raw.py#L581)・[HTTP応答](../../../backend/windows_raw_api.py#L1285)

**推奨候補。** 独立した `vectorscopeContract: 1`、`render_preview._meta["genzoroom.vectorscopeContract"]=1` と第4 MCP content `{"type":"text","text":"genzoroom-vectorscope-v1:<Base64>"}`。格子の寸法・座標・LE型・順序はこの版で固定し、行優先かつ左上が最初とする。Histogram 1とWaveform 2の各payloadは既存形式を使う。通常Wholeは4 content必須。Backendの `_validate_png` で従来の画像・identity・metadata・Histogram・Waveform検証に加え、Vectorscopeの位置、type、接頭辞、固定文字長、ASCII標準Base64のpaddingと未使用bits、厳格復号と固定バイト長を確認する。129×129 u32は3で割り切れるのでpaddingなし。破損や欠落は既存のPreview失敗経路を使用する。特殊Wholeは従来の2 contentを要求し、追加contentが来れば拒否する。Regionは既存経路を通り、旧版fallbackは設けない。

**推奨候補。** Windows WholeのMIMEを `application/vnd.genzoroom.raw-preview-v3` とし、通常bodyを `PNG | Histogram | Waveform | Vectorscope` にする。 `X-Raw-Png-Bytes=n` を境界とし、Vectorscopeは `[n+69636,n+69636+V)`。通常総長は `n+69636+V`、特殊はv3の同一MIMEで総長 `n`。既存モードの要求／応答照合で特殊を判定する。Nativeは既存Waveformと同様に内部フィールドを取り出してからcontentへ移し、JSON metadataへのBase64混入や別の文字列クローンを避ける。Backendは `PreviewScopeData` へ復号結果を保持し、HTTPは既存 `_ImageResponse` と `_hold_image_response` のlease／timeoutを使って `bytes.join` 一回で組み立てる。PNG相当の結合コピーはここで生じるため、追加の中間結合・Base64化を避ける。特殊WholeはPNG bytesをそのまま送る。

### 5.2 容量比較

`V=N²×セルbytes`、追加Base64本文は `4×ceil(V/3)`。PNG上限17 MiB（17,825,792 bytes）のBase64本文は23,767,724文字。現行Waveformと合わせたMCPのBase64本文だけで23,855,108文字。表の「MCP本文計」はPNG最大時の全Base64本文の合算で、接頭辞・metadata・JSON包絡と改行を除く。「余裕」は24 MiB（25,165,824 bytes）との差。HTTPではBase64を展開したbinaryのまま送る。波形等を含む現行HTTP上限は17,895,428 bytes、特殊Wholeは17,825,792 bytes。

| 候補 | V binary bytes | 追加Base64文字 | HTTP Scope bytes | 最大HTTP body bytes | 最大MCP本文計 bytes | 24 MiBまでの余裕 bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 65×65 u32 | 16,900 | 22,536 | 86,536 | 17,912,328 | 23,877,644 | 1,288,180 |
| 128×128 u16 | 32,768 | 43,692 | 102,404 | 17,928,196 | 23,898,800 | 1,267,024 |
| 128×128 u32 | 65,536 | 87,384 | 135,172 | 17,960,964 | 23,942,492 | 1,223,332 |
| 129×129 u32 | 66,564 | 88,752 | 136,200 | 17,961,992 | 23,943,860 | 1,221,964 |
| 256×256 u16 | 131,072 | 174,764 | 200,708 | 18,026,500 | 24,029,872 | 1,135,952 |
| 256×256 u32 | 262,144 | 349,528 | 331,780 | 18,157,572 | 24,204,636 | 961,188 |
| 256×256 u32 count＋RGB各u32 sum | 1,048,576 | 1,398,104 | 1,118,212 | 18,944,004 | 25,253,212 | -87,388 |

**比較結果。** 密度のみの候補は、現行の16 KiB metadata上限、JSON文字列のescape、接頭辞と既存の小さい包絡分を含めても24 MiBに収まる見積もり。129×129 u32のScope末尾は136,200 bytes、PNG込みの最大展開済みbinaryは17,961,992 bytes。実MCP行は表の値に包絡等が加わるので、実装後の上限fixtureで確認する。256×256のRGB sum例は本文だけで24 MiBを超える。単色・擬似色で同じ密度形式を使えばこの追加コストを避けられる。 `lightcraft_mcp.py`（8–11、72–129、203行）と `lightcraft_runtime.py`（377行）のWhole 24 MiB／Region 13 MiB／その他1 MiBの行上限および子プロセスreader上限、BackendとFrontendのPNG 17 MiBを維持する案とする。HTTPの `Content-Length` と `readBounded` の上限は新しい固定尾長で算出し、PNG自体の上限とは独立にする。ネイティブprobeの個別行上限と、複数応答を集めるprobeのstdout上限・fixtureサイズは変更時に確認する。 [MCP境界](../../../backend/lightcraft_mcp.py#L72)・[PNGとmetadata上限](../../../backend/lightcraft_raw.py#L31)・[Frontend上限](../../../frontend/src/rawApi.ts#L914)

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

**推奨候補。** `RawPreviewScopes` に必須の `vectorscope: Uint32Array` を加える。 `rawApi.ts:914–948` の固定長・MIMEを更新し、既存 `ArrayBuffer` の末尾だけを `DataView.getUint32(..., true)` で読む。可変PNG長により開始位置は4-byte alignmentを保証できないため、直接のu32 viewではなく固定長配列へ読み出す。PNG Blobには既存の `subarray` を使い、Scopeは大きい受信bufferを保持しない。 `useRawDocument.ts` の共有型とfixtureを追随させ、既存の採用や同期制御を流用する。 `AnshitsuPage.tsx:1139–1154` でモード選択とpropを増やす。ポイントカーブ背景は従来どおり同じ `rawScopeData.histogram` を読む。新たな同期状態、Scope専用fetch、画像再分析は不要と見込む。

### 6.2 Canvas2D描画

**現行ソース。** `WaveformGraph.tsx`（17–93、94–216行）は密度生成、表示座標更新、`ResizeObserver`／DPRに応じた描画を分け、MAGで密度画像を再利用する。128×64画像を線形補間し、黒plotに対して波形を `lighter` 合成する。Waveformの列サンプル数補正は横座標が画像列に対応するための処理。 `HistogramGraph.tsx`（10–48行）は表示上限・RGB/Yの独自の処理を持つ。 `style.css:327–355,784–787` と `ScopeResizeHandle.tsx` が可変Scope領域、compactレイアウトを支える。 [WaveformGraph.tsx](../../../frontend/src/WaveformGraph.tsx#L94)・[HistogramGraph.tsx](../../../frontend/src/HistogramGraph.tsx#L10)・[style.css](../../../frontend/src/style.css#L327)

**推奨候補。** 専用 `VectorscopeGraph` を小さく追加する。入力更新時だけ非ゼロbinの98 percentileを求め、初期候補は対数正規化と控えめな最低強度、空binは透明。色差格子なので列補正は不要。固定単色または同じbinから引いた色パレットをImageDataにし、小さなCanvasを表示Canvasに描く。ResizeObserver／DPRとソース画像・表示変換を分ける既存パターンを使う。黒背景に中央の正方形plotを最短辺で確保し、円を歪ませず描画する。奇数格子でbinの中心間を正規化したため、画像矩形の半セル分を調整して `(mid,mid)` の画素中心と描画原点を合わせる。Normal／MAG・リサイズはガイド、クリップ、表示座標だけを更新し、受信データを使い回す。補間は線形を第一候補とし、MAGでbinの見え方はユーザー実機で確認する。既存CanvasやSVGコンポーネントの全面的な共通化やGPU描画基盤は初期実装に含めない。

## 7. UI・操作仕様の候補

**現行ソース。** スコープ種別は `AnshitsuPage.tsx:161` のページ状態で、WindowsのLightCraft対象にWaveform／Paradeを表示する。 `ScopePanel.tsx:19–83` のRGB／Y Only、Histogram Expanded、Waveform／Parade ×5 MAGはコンポーネント状態。保存済みなのは `scopeSizing.ts` による既存高さ設定。表示やショートカットのラベルは `frontend/src/locales/ja.json`／`en.json` と `useShortcutDisplay` → `shortcutDisplay.ts::formatShortcut` を使う。 `editShortcuts.ts:64–68` のRGB／Y Only／scaleはScopePanelで解釈する。 [ScopePanel.tsx](../../../frontend/src/ScopePanel.tsx#L19)・[ショートカット定義](../../../frontend/src/editShortcuts.ts#L64)・[表示整形](../../../frontend/src/shortcutDisplay.ts#L19)・[高さ設定](../../../frontend/src/scopeSizing.ts#L9)

**映像用機器・ソフトの参照。** 75%／100%のカラー・バーに合わせたターゲット／ゲイン、中心十字、狙う色相のガイドは既存の映像スコープに見られる。ターゲットの許容箱は機器仕様に定義されることがあり、写真Scopeの目印とは役割が異なる。スキントーン表示は赤と黄の間の色相の目安。機器・製品の操作例として参照し、ChromaForgeの固定123°と75%ターゲット、GenzoRoomで検討する色差係数・倍率を区別する。 [Tektronixの75%／100%設定](https://www.tek.com/tw/support/faqs/why-are-my-color-bars-not-hitting-vectorscope-targets)・[ターゲット寸法](https://www.tek.com/en/support/faqs/how-are-the-dimensions-of-the-vectorscope-targets-defined)・[Final Cut Proのガイド](https://support.apple.com/en-qa/guide/final-cut-pro/ver761c9f95/mac)

**推奨候補。** DesktopのScopeドロップダウンに「ベクトルスコープ／Vectorscope」を追加し、黒背景、円形グリッド、中心十字、6色のラベル付きターゲット、単色密度を基本にする。ガイドは密度と同じ投影式を使う。下表は§4.1の候補式による座標で、75%はFull Rangeの純色を0.75倍したときの色差座標。グリッドの半径75%とは別。100%ターゲットを同時に描くと小さいplotでは混雑するため、75%単独または75/100選択を比較する。箱を置く場合は位置の目印としてサイズを規定する。

| ターゲット | 100% (u, v) | 75% (u, v) |
| --- | --- | --- |
| R | (-0.1833, 0.8000) | (-0.1375, 0.6000) |
| G | (-0.6167, -0.7266) | (-0.4625, -0.5450) |
| B | (0.8000, -0.0734) | (0.6000, -0.0550) |
| C | (0.1833, -0.8000) | (0.1375, -0.6000) |
| M | (0.6167, 0.7266) | (0.4625, 0.5450) |
| Y | (-0.8000, 0.0734) | (-0.6000, 0.0550) |

**適用候補。** スキントーン線は赤〜黄間の半直線。始点は原点。123°を見た目の初期候補とする案と、合意した表示sRGBの参照色 `RGBref` を同じ式で変換し `atan2(v,u)` で決める案を比較する。異なる係数間で固定角が同じ色相を表す保証はないため、採用時に根拠と向きを記録する。色相の刻みと補助同心円は、表示面積と視認性に応じて決める。

**適用候補。** Normal／MAGを設ける場合はVectorscope専用状態で、例えば×2と既存Waveformに馴染む×5を比較する。拡大は中心に対する相似変換。密度とデータ座標を持つターゲット・補助目盛を同じ倍率で変換し、視野外はクリップする。パネル外周はビューポート枠、中心軸とスキントーン線は向きを保ち、見える範囲で描く。固定外周へターゲットを置き直すと、分布と基準の対応が変わる。彩度の低い領域の観察で6ターゲットが枠外になることは、倍率と表示ルールの判断材料。

**適用候補。** Vectorscopeでは既存RGB成分ボタンとY Onlyを出さず、そのモードで該当キーを捕捉しない。擬似色／単色を設ける場合は独自ラベルで切り替える。mode・MAG・ガイドは初期は既存ページ／コンポーネント内で保持し、跨セッション保存は必要性を確認する。Recipe／Historyには入れない。初期候補は新規キーなし。既存 `scopeScale` をVectorscope MAGにも使う場合は明示的に分岐し、登録済みNumpadキー、共通の表示整形、IME／repeat／編集対象／ダイアログ等のguardを利用する。新規割当が必要なら共有registryとショートカット一覧で衝突を確認する。DockerのJPEG編集には選択肢を追加しない。

## 8. ライセンスとコード由来

| 対象 | 固定ソースで確認した内容 |
| --- | --- |
| ChromaForge | `fd826150273fd0147389038fe69433e03a1e6978` のプロジェクトはMIT OR GPL-3.0-or-later。MIT本文にLightCraft contributors、PhotoCraft contributors、project contributorsの著作権表示。NOTICEには別条件の第三者素材・モジュールが列挙される。今回確認したRasterの色差・密度関数、eguiのVectorscope描画、GPU集計の該当箇所に別条件の表示は見つからなかった。 [LICENSE](https://github.com/emmertex/chromaforge/blob/fd826150273fd0147389038fe69433e03a1e6978/LICENSE)・[NOTICE](https://github.com/emmertex/chromaforge/blob/fd826150273fd0147389038fe69433e03a1e6978/NOTICE) |
| LightCraft | `192ff72923c39e6623f2c7ff67ab3a119deb8071` のworkspaceとNOTICEでMIT OR Apache-2.0。 `LICENSE-MIT` と `LICENSE-APACHE` の本文をローカルGit objectで確認。 [Cargo.toml](https://github.com/storytold/lightcraft/blob/192ff72923c39e6623f2c7ff67ab3a119deb8071/Cargo.toml)・[NOTICE](https://github.com/storytold/lightcraft/blob/192ff72923c39e6623f2c7ff67ab3a119deb8071/NOTICE) |
| GenzoRoom | `99b5d99b22486f99af312cf2581ea766f0c93d74` のルートLICENSEはGNU AGPL v3。 [LICENSE](../../../LICENSE) |

**推奨候補。** 軸、奇数格子、密度正規化と座標由来のパレットを設計資料として使い、Nativeには選定した色差式を既存Waveformのサンプル規則で実装する。FrontendにはCanvas2Dで独立実装する。現時点で直接移植を必要とする箇所は特定されなかった。仮に後続で `crates/raster/src/histogram.rs::scope_cell/scope_rgb` や `crates/ui-egui/src/panels/histogram.rs::paint_vectorscope` のコードを翻案する場合は、該当箇所の由来とファイル固有条件を再確認し、対象がMIT選択の範囲であることを確認する。固定commit、元ファイル・関数、改変箇所を記録し、該当する著作権表示とMIT許諾本文をソースおよび配布物に保持する。参照用ChromaForgeをmanaged patchの生成元にする必要はない。本調査にコード移植は含まれない。

## 9. 暫定実装工程と完了条件

仕様判断後の案。工程はNative artifactとアプリ統合という検証境界で分ける。完成版は対応するNative／Backend／Frontendをそろえて受け入れる。

| 工程と目的 | 変更対象・依存 | Focused testと完了条件 |
| --- | --- | --- |
| 1. Native契約と実artifactを作る | §10の色差・原点・格子仕様決定後。MCP headless特例、Vectorscope集計と既存Waveform、content・schema・patch、manifest、build probe、receipt。対象patchの責任索引を追随させる。 | 無彩色、純色・補色、量子化端、alpha、細長い画像、100万サンプル集中、LE順と固定長。旧Waveform binaryの回帰比較。通常Before／After・Draft／Fullで画像と追加contentを照合し、Crop／Sharpen／Point Color範囲／Region／Native JPEG／公開render／Screenshotへの不混入を既存テスト・必要な回帰テストで確認。実EXEでschema・応答種別・上限probe・SHA-256 receiptがそろえば完了。 |
| 2. Windows転送・採用・表示を接続する | 工程1の応答形式に依存。Backendのartifact gate、MCP検証とHTTP v3、`rawApi.ts`、ScopePanel、`AnshitsuPage.tsx`、専用Canvas、CSSと日英locale。既存同期経路を使う。 | Backendは `test_lightcraft_raw.py`、`test_windows_raw_api.py`、`test_lightcraft_artifact.py` 等で欠落・過剰・順序・Base64・特殊・長さ境界とartifact拒否。Frontendは `rawApi.test.ts` の非整列offsetと総長、`useRawDocument.test.tsx` と `AnshitsuPage.test.tsx` の採用・Before／After・Region・操作Cancel・失効、ScopePanelと描画の回帰。色票のbin／ターゲット一致、DPRと縦横比、MAG／Resizeで密度の再生成なし、モード変更の通信なし、JPEGの選択肢を確認する。関連テスト、型チェック、ビルド、diff確認を通し、管理artifactと通常／特殊が接続できれば完了。 |
| 3. ユーザー実機確認と完了監査 | 工程2の統合版を使用。ユーザーがWindows Desktopで実施。必要に応じFindingを修正し、契約、architectureとScope完了記録を追随させる。 | 既知の色票と実写真で軸、75/100ガイド、スキントーン、単色／追加表示色、MAG、縦横リサイズを確認。通常Draft／Full、Before／After・Region、Crop等で画像の選択にScopeが追随することを確認。最初の監査では差分・契約・失敗境界・テスト範囲を点検し、修正箇所と依存境界を再テスト。重大なFindingが解消し、ユーザー受入・文書・実行結果がそろえば完了。 |

Python側のfocused testはリポジトリ指定のWindows Python 3.14仮想環境とBackend作業ディレクトリを使う。広い回帰が見つかった場合にだけ検証範囲を広げる。性能ベンチマーク、CPU／DX12比較、P1／P2全面再監査、Docker JPEGへの実装は工程に含めない。

## 10. 未確定仕様とユーザー判断

| 判断事項 | 第一候補と決定の観点 |
| --- | --- |
| 色差式と表示スケール | Full Range sRGB8＋BT.709係数、+Cb右／+Cr上、0.625で正規化。特定の映像機器の見え方に寄せる必要があればBT.601系との座標差を確認する。 |
| 格子と精度 | 129×129 u32。省容量の65×65、拡大優先の256×256と比較し、通常サイズとMAGで必要な見え方を決める。 |
| ターゲットと円目盛 | 75%の6点を初期候補。100%を選択可能にするか、両方表示するか、箱と目盛の細かさを決める。 |
| スキントーン | 表示有無、初期表示、固定角か参照色投影かを決める。ガイドは診断の目印として扱う。 |
| 表示色と密度 | 単色から開始する案。単色の色、擬似色切替の要否、Linear／Logarithmicの初期値や切替の要否を決める。実RGB平均を求める場合は転送形式も再検討する。 |
| MAGと操作 | NormalのみかMAGを設けるか、倍率とクリップ、グリッド挙動、ページ内／セッション跨ぎの設定保持、既存scaleキーの流用または追加キーの要否。 |

P3-0で確認したのは固定ソース・既存テストの内容、現行patchとの照合、転送容量の計算まで。候補の実MCP行、画面の密度・ターゲットの見え方、実Windows Desktop上の操作は後続工程で検証する。

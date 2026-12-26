# LightCraft v0.24.0 移植・接続検証記録

## 基準と判定範囲

GenzoRoom `5d76051d5c3521da3bb1f92916c51b3cbc56fecd` の [事前調査](LIGHTCRAFT_V024_INTEGRATION_RESEARCH.md) を基に、Windows の Headless CLI だけを更新した。手順と責務別索引は [更新ガイド](UPDATE_GUIDE.md)、公開境界は [統合契約](LIGHTCRAFT_INTEGRATION_CONTRACT.md) を参照。

| 項目 | 固定値 |
|---|---|
| 旧 upstream | v0.20.0 `192ff72923c39e6623f2c7ff67ab3a119deb8071` |
| 旧 patch | 20 ファイル・47 hunk。[旧 manifest](../../../native/lightcraft/versions/0.20.0.json) と旧 patch は履歴として保持 |
| 新 upstream | v0.24.0 `3fce8cc399e982319f362c7d819221fd1b379562` |
| [正式 manifest](../../../native/lightcraft/manifest.json) | [単一 patch](../../../native/lightcraft/patches/0001-v0.24.0-whole-frame.patch)、21 ファイル・54 hunk、+1922 / −35 |
| patch SHA-256 | `d2c98129d27b55074e14df52e1a64858f4d9197ea830c1618fdca15a8b5f2b7f` |

調査用の clean な detached checkout を再利用した。Git 管理ディレクトリと common dir が自身の配下にあり、単独 worktree で alternates と core.worktree 指定がないことを確認し、`.tmp/lightcraft-0.24.0` に改名した。出力先は専用の `target-genzoroom`。既存の v0.20.0 checkout・出力先・receipt は残した。固定 commit から別 index を作り、`git apply --cached --check` と適用後の full-index binary diff のバイト一致を検査した。実 checkout は `build.py --source` で照合する。

## 移植時の判断

- **描画と幾何**　`pipeline::render_impl` の通常・deep、GPU の通常・banded・deep で実際の plan の Frame を渡す。quick、サムネイル、画面直送、slide、UI fixture と新規対象の `pipeline/src/curve_input.rs` の代替・中間結果には実描画 Frame を捏造しない。Headless Whole は `Session::render_job` を使用し、thumb bucket と view cache は指定しない。Region のレンズ情報は Box 化に合わせて `as_deref()` で借用する。descriptor 2 は維持し、workspace の sha2 0.11 では digest を各 byte 2 桁の小文字 hex にする。Waveform 回帰 fixture も同じ表記に合わせ、期待値は維持した。
- **WB**　旧 patch の pick は Thumb を向き補正して 5×5 平均を求めていた。旧資料の `Frame::wb_source_point` は現行経路にない。Frontend が向き補正済み原本の正規化座標へ変換する。新しい `develop.wbCandidate` は read 指定で active ID と座標を検査し、pick は `wb_source_now(id, false)` で as-shot の学習を避け、上流の既定サイズと `sample_point_with` を使用する。Auto は Thumb から、いずれも上流のネガ変換と WB 推定を使用する。候補値そのものの旧版一致は要求しない。適用と History は従来の確定操作に限定する。
- **Resident**　退役時は新版の `Session::apply_catalog` 経由で `apply_through(op, Catalog::apply, true, None)` に接続する。永続 library、選択中、Interaction 中の退役は拒否し、release と退役の区別、import の確定 ID と部分失敗を維持する。
- **MCP**　`tools::check_args` の schema 表に Headless 限定 helper も含める。WB と Region の契約番号は既存 adapter が要求する integer enum の 1 を維持する。上流の文字列 enum 検査ではこの 2 項目だけ厳密に別検査する。汎用 AI クライアント向けの文字列 enum 限定には対応しない。Sharpen の数値入力は JSON-RPC `-32602`、未知モード・null・排他違反は tool の `isError` を検査する。Region probe は manifest から期待 version を受け取る。
- **転送**　通常 Whole の 4 content、特殊 Whole の 2 content、Region の独立した応答を維持した。Histogram 1、Waveform 2、Vectorscope 1 の表示同期・バイナリ形式を変更しない。Crop のテストは両方の scope binary を除いた応答と個別混入時の拒否を検査する。History のテストは PNG と同じ応答の scope を含め既存の transport assertion で照合する。純正集計への移行、Preview 最適化、StageCache 独自制御は含めない。
- **保存と配布**　Backend は manifest、Frontend は `sync_identity.py` の生成値を使う。異なる engine tuple の同一原本 Recipe は従来の recovery pending 経路で保全し、旧 History の自動変換は追加しない。DB、Immich 原本の扱い、Docker の契約に変更はない。

## 実行結果

### Native と接続

- `build.py --source .tmp/lightcraft-0.24.0 --build` で release・locked の MCP テスト 22 件が成功した。Whole、Before/After、Draft/Full、Waveform 8 件、Vectorscope 9 件、Crop、Region、WB を含む。別に Headless Resident、引数検査、schema、Point Color、画像応答等の MCP テスト 19 件が成功した。Engine の WB 候補 read-only と範囲外拒否の単体テストも 1 件成功した。初回の lock 差分、レンズ参照型と sha2 のコンパイルエラーは修正してから再実行した。
- CLI は `cargo build --release --locked --no-default-features -p lightcraft-cli` に専用 target を指定。ビルド後の source-state は `patched`。生成先は `.tmp/lightcraft-0.24.0/target-genzoroom/release/`。次のハッシュはこの Windows ビルドの実測値であり、別ビルドの固定期待値には使わない。

| ファイル | SHA-256 |
|---|---|
| `lightcraft-cli.exe` | `9142c91f1ac9c876a777ff170cf45b692890a42464a3f3088732500f9a3778aa` |
| `lightcraft-cli.genzoroom.json` | `6264c479227c8773d20aad3a973003757285f9c66a7599417e3d3d2d2d5b2b78` |

- 実 EXE への `build.py --binary` が成功した。Whole、Crop、Region、WB、Before/After、品質、Point Color、Sharpen、Resident、3 スコープの schema・応答、receipt を照合した。初回ビルド中の Sharpen DX12 は adapter 不在で SKIP。再検査では off と Radeon RX 580 Series の DX12 が成功し、後者で lastFallback は null。全経路の GPU 使用を保証するものではない。
- 2048×2048 合成入力の CPU probe で PNG 12,589,329 bytes、metadata 5,161 bytes、Waveform 65,536 bytes、Vectorscope 264,196 bytes、MCP 行 17,236,028 bytes、stdout 17,237,712 bytes。24 MiB／26 MiB 上限内。速度比較は行っていない。
- Windows 開発 resolver は環境変数の上書きなしで当該 EXE を選択し、`verified_artifact` が version・commit・patch・契約番号・EXE SHA を受け入れた。EXE と隣接 receipt はローカル生成物として扱う。

### GenzoRoom

- 実接続の初回は 12 成功・11 失敗。新版 `mcp::tools::image_result` が第2 content と同じ metadata を `structuredContent` にも入れるため、旧画像検証で拒否された。Backend の `LightCraftMCP.call_tool_result` で画像の重複 metadata を照合し、一致した重複分だけを取り除く。Region plan の structured 応答は保持する。Whole・Crop・Region render の実 probe にも一致検査を追加した。
- 修正後、`test_raw_geometry.py` の実機能テスト、`test_lightcraft_v020_{geometry,thumbnail}_live.py`（ファイル名は導入時の版）、`test_raw_{reset,edit_settings_paste}_live.py` の計 23 件が成功し、skip はなかった。合成画像による曲線・Mixer・Point Color・WB・Geometry・Region・Before/After・品質の検証と、JPEG・Pixel DNG・Pentax DNG を使った保存・再読込、サムネイル、Export、設定貼付等を含む。さらにリセット後の露出変更を Undo／Redo して開き直す検査を追加し、3 素材で再実行して成功した。
- Python 3.14 の関連テストは初回 1,576 成功・7 失敗・1 skip。Crop と History の旧 fixture を修正した。並行ビルド中の `raw_inspection_busy` 3 件と Region timeout 1 件は個別再実行で成功した。SQLite テストは専用一時パスで成功した。初回失敗を含む再確認 152 件が成功し、skip した実 EXE 依存の Geometry は上記 23 件に含めて実行した。adapter 変更後は MCP・RAW・Region・Geometry・patch・probe の 420 件が成功した。再実行の件数には重複がある。
- Frontend の関連 17 ファイルは初回 840 成功・3 timeout。該当 3 件を 30 秒設定で再実行して成功した。対象外 160 件は名前フィルターによる除外。TypeScript と Vite production build は成功し、chunk サイズと React Router の directive に警告が出た。

## 保留事項

Cargo から未使用の egui patch と craft-fonts 未埋め込みの警告が出た。日本語等の画像内文字描画は未検証。Windows Desktop／ブラウザの目視・操作、NAS、配布 Docker smoke は実施していない。独立レビューとユーザー実機確認で、ズームとパン、Crop・WB の位置、比較切替、特殊表示解除後のスコープ同期、保存後の再表示を確認する。旧環境の削除候補調査と承認はその後に行う。

# GenzoRoom / LightCraft 恒久統合契約

この文書は今後のLightCraft更新に共通する責務と接続の原則を定める。現行動作は[architecture](../../architecture.md)と[v0.24.0移植記録](LIGHTCRAFT_V024_PORT_RESULT.md)および[Vectorscope統合完了記録](SCOPE_INTEGRATION.md#15-p3-vectorscope実装完了監査2026-11-30)、v0.20.0の移植手順と履歴は[移植計画](LIGHTCRAFT_V020_UPGRADE_PLAN.md)を参照する。現行Native scope契約はHistogram 1／Waveform 2／Vectorscope 1。通常Wholeは4 content、Vectorscopeは第4 textの`genzoroom-vectorscope-v1:`に続く352,264文字で、復号後264,196 bytes。特殊Wholeは既存2 contentでscope binaryを転送しない。内部metadata fieldは公開応答前に取り除く。artifact gateはmanifest／receiptの契約・patch identity・実EXE SHAを照合し、build.pyがschema markerと実応答をprobeする。Backend admissionに独立schema marker検査は設けず、Preview応答時にcontent形状、固定長、paddingとBase64を検証する。旧契約fallbackはない。

v0.24.0 の画像応答では、Whole（Crop・一時表示を含む）と Region render の第2 content の JSON metadata が `structuredContent` にも入る。`LightCraftMCP.call_tool_result` は重複分がある場合に内容を照合し、不一致をエラーにする。一致する重複分を除いて既存の画像検証に渡す。Region plan と通常コマンドの structured 応答はそのまま保持する。`build.py` は通常 Whole・Crop・Region render の実応答で両者の一致を検査する。

## 責務境界

GenzoRoomは「何を現像するか」を要求し、LightCraftは「どう現像するか」を判断する。Immichは写真原本を管理する。

| GenzoRoom | LightCraft |
|---|---|
| Immich接続・STACK管理 | RAW／JPEG等のデコード |
| 編集UI・操作イベント・現像パラメーター送信 | パラメーターの解釈・画像処理 |
| Preview要求・表示・更新、要求世代・revision・stale応答管理 | Whole／Region／Before／Draft等の画像生成 |
| Crop枠・スポイト位置等のUI座標管理 | Crop／Straighten／WBの計算 |
| Recipe／History／DB、Undo／Redo等の操作管理 | GPU／CPU選択とfallback、StageCache・メモリ管理 |
| Export Queue、生成ファイルの寿命管理・Immich登録 | 現像画像の生成・エンコード・Export |

GenzoRoomは通信・session・操作エラーを扱い、原本の意図しない変更・削除を防ぐ。LightCraftの現像アルゴリズムや設定解釈を複製しない。

通常のNative SessionではGPU backend環境変数を指定せず、固定upstreamのプラットフォーム既定へ委譲する。診断でCPU実行など特定条件が必要なSessionに限り明示する。

## 接続API

アプリケーション機能に必要な入力・出力に限定する。対象には編集settings、描画対象・品質・領域、生成画像、UI座標に必要なGeometry、操作結果・エラー、Export成果物を含む。要求と結果の対応および必要な座標系を明確にし、基本的な型・範囲・サイズ、通信と操作の成功、永続データの整合性を確認する。未知のNative設定は保存・復元を妨げない範囲で保持する。

次はGenzoRoomの公開接続契約に含めない。

- StageCache ON／OFF、内部キャッシュ容量・保持量・budget、admission制御
- GPU execution詳細、CPU fallbackの内部理由
- 内部Render Plan全体、エンジン内部buffer・allocation情報

現行の動的表示契約（Region PlanとRender、Whole BeforeとRegion比較の区別、操作別Draft／Full）は[architectureの現行Preview契約](../../architecture.md#current-lightcraft-v0240-managed-preview-connection)を参照する。旧工程の性能測定値・StageCache制御・Whole Beforeの同一Geometry条件は当時の履歴であり、現行の接続要件ではない。

診断専用の内部情報をPreview成功判定の必須条件にしない。LightCraft標準APIで実現できる機能には独自APIを追加せず、標準APIが不足する場合のみ必要な情報・操作を公開する最小限のNative patchを追加する。

## Native patchと成果物の管理

1. 正式tagと固定upstream commitを記録し、標準APIとの差分から各patchの必要性を判断する。エンジン内部の変更を不要に複製・改変しない。
2. patchごとに目的、変更箇所、公開API、必要な理由、変更ファイル数と追加・削除行数を記録し、更新ごとの肥大化を追跡する。
3. cleanな固定upstreamに全patchを再現可能に適用し、部分適用・重複適用を失敗として扱う。現行の `native/lightcraft/build.py` とmanifestによるcommit・patch digest・targetsの検証を維持する。
4. Native build成果物の実binary、manifest、receipt、patch、固定commitの整合を確認する。versionだけでなく実binaryのschema・応答種別とSHA-256 receiptを検証する。
5. 次回更新では旧patchを機械的に全面移植せず、上流標準APIと必要なアプリケーション機能を再評価する。上流標準で実現可能になった独自APIのpatchは削除候補とし、同等機能の確認後に廃止する。

現行mainではmanifestがv0.24.0の固定upstream commit、正式managed patchのtargets／digest／行数、開発用出力先、Native契約番号の唯一の管理値正本である。現在のpatch責務別索引、実装詳細へのリンク、clean checkoutからのbuild・receipt・resolver確認手順は[更新ガイド](UPDATE_GUIDE.md)を参照する。v0.18.1の`0002`／`0003`やfeature branchのP1 manifestは当時の履歴であり、現行patch構成として扱わない。

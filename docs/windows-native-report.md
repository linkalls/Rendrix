# Rendrix v0.2 work — Windows native completion report

2026-10-16。Windows上でCPUと物理GPUの双方によるMP4生成、GPU初期化失敗時のCPUフォールバックを確認した。GitHub Actions、push、PR作成、公開、リリース配布は行っていない。

## 1. 検出した環境

Windows 11 Home 10.0.26300、Ryzen 7 8840HS（8コア/16スレッド）、使用可能RAM約15.3 GiB。GPUの実際の報告名は AMD Radeon TM Graphics、IntegratedGpu、vendor 0x1002 / device 0x1900。Windowsドライバー32.0.31041.1004、Vulkan側26.8.1 (LLPC)。Rust 1.92.0 MSVC、Bun 1.4.2、FFmpeg/ffprobe N-118281-gb76053d8bf-20250111。

## 2. バックエンドとエンコーダー

| モード | 実機結果 |
| --- | --- |
| CPU | GPU機能なしの独立ビルド、およびGPU機能付きバイナリの明示CPU選択で成功 |
| Compute | DX12 / Vulkanで実描画・読み戻し・MP4生成成功 |
| Hybrid | DX12 / Vulkanで実描画・読み戻し・MP4生成成功 |
| Auto | 実GPU選択成功。adapter/device/renderer初期化失敗を注入するとCPUへ移行 |

libx264とh264_amfの実エンコードが成功。h264_nvenc/h264_qsvは一覧には存在するが、この実機の短いエンコード試験では失敗。明示指定の失敗はエラーにし、encoder autoは利用可能なものを順に試す。描画モードとエンコーダーは別設定。

## 3. 主な変更ファイル

- `crates/rendrix-engine/src/gpu.rs`: Windows DX12優先、アダプター診断、物理GPU判定、再利用するオフスクリーン/読み戻しバッファ、単一完了待ち、マッピングエラーとタイムアウト、デバイス喪失通知。
- `crates/rendrix-engine/src/main.rs`: doctor、FFmpeg/ffprobeの実行パス指定、実エンコードによるエンコーダー確認、子プロセスの確実な回収、フォント登録。
- `crates/rendrix-engine/src/lib.rs`: ネイティブフォントのエクスポート単位の登録と共有、Grid/Flexbox画素検証、日本語字形/フォールバック検証、GPUの行パディングとフレーム順序テスト。
- `packages/rendrix/src/render.ts` / `cli.ts`: `.exe`解決、file URL入力、Unicodeパス、明示的な環境変数継承、EOFによる清掃、encoder/font/doctorオプション、RustプロセスのCPU時間・ピークRSS。
- `packages/rendrix/src/index.tsx`: AbsoluteFill、Sequence、複数キーフレーム補間、Easing、spring。既存のフレームAPIを維持。
- `tests/`、`scripts/validate.ps1`、`scripts/cpu-isolation.ps1`: Windowsローカル検証、失敗注入、上書き/既存ファイル保護、例外時の清掃。
- `examples/japanese.tsx`、`crates/rendrix-engine/examples/font-coverage.rs` / `compare.rs`: 日本語の実描画、文字カバレッジ、画像比較。
- `benchmarks/`: ネイティブ/Remotionの解像度別測定、分離したエンコード測定、全フレーム/PTS比較、結果集計。
- `README.md`、`docs/validation.md`、`docs/benchmarks.md`、設計記録、実測JSON、プレビューを更新。Cargo.lockは既存skrifaのdev用直接参照のみ追加。Bunの型検査もBunで実行。

## 4. テスト結果

Rust fmt/check/clippy（全ターゲット、警告禁止）/testをCPUとGPU構成で通過。通常Rustテスト5件、実GPUの行パディング/順序試験、日本語字形試験を実行。ハードウェアとローカルフォントが必要な試験は通常実行時にignoredで区別する。

BunのGPUホスト統合スイートは15件成功、0件失敗。最後のAPI境界値修正後にも型検査とAPI/motionの6件を再実行して成功。ログは `artifacts/local-validation.log`。

初期化失敗12通り、描画開始後の失敗、Unicode/空白入りの入力・出力・フォント、既存MP4の上書きと保護、FFmpeg欠落、React例外、フレーム不足/順序違反を検証。GPU付きバイナリのCPU実行では、起動時から存在するシステムDXGI DLLと、実際のGPU初期化を区別して検査した。

CPU/GPUの画像差は定義した許容値内。最適化前後のCompute/Hybridそれぞれ150フレームすべてで、デコード画素とPTSが一致。日本語は字形カバレッジだけでなく、欠落字形IDがないことと実際の画像も確認した。詳細は [validation](validation.md)。

## 5. ベンチマーク

5秒の同一Introコンポジション、各条件1ウォームアップ＋3計測。中央値、秒。

| 条件 | CPU | Compute Vulkan | Hybrid Vulkan | Auto Vulkan | Remotion |
| --- | ---: | ---: | ---: | ---: | ---: |
| 720p30 | 1.238 | 1.823 | 1.756 | 1.789 | 14.935 |
| 1080p30 | 1.863 | 2.518 | 2.384 | 2.397 | 16.726 |
| 1080p60 | 3.290 | 4.353 | 4.045 | 4.223 | 31.451 |
| 4K30 | 6.732 | 7.442 | 7.131 | 6.630 | 44.415 |

この小さなシーンでは明示GPUモードがCPUより遅い。DX12 Computeは起動時初期化が特に重く、Vulkanの方がこのドライバーでは速かった。単一待機の変更は描画＋転送の計測区間を短縮したが、Hybridの全体時間は改善していない。全体の一般的な高速化倍率は主張しない。

ネイティブ64本とRemotion16本を検証。JS、レイアウト、CPU描画/コマンド生成、GPU完了待ちを含む読み戻し、エンコード送信/ドレイン、全体時間、出力FPS、RustプロセスCPU時間とRSSを保存。GPU利用率/VRAMと独立したGPUタイムスタンプは未測定。Remotionとの計測境界、FFmpegビルド/スレッド設定の違いも [benchmarks](benchmarks.md) と [生データ](windows-benchmark-results.json) に記載。Linuxの3.60倍とは別の測定。

## 6. 動画の出力先

- `artifacts/windows-cpu.mp4` / `windows-gpu.mp4` / `windows-hybrid.mp4` / `windows-auto.mp4`: 最初のWindows実動作確認。
- `artifacts/windows-cpu-amf.mp4`: CPU描画＋AMD AMF。
- `artifacts/windows-benchmark/`: Vulkanの全解像度、全モード、ウォームアップと3計測。
- `artifacts/final-dx12-gpu.mp4` / `final-dx12-hybrid.mp4`: 最終ビルドとベースラインの全フレーム一致確認。
- `artifacts/japanese-cpu.mp4` / `japanese-gpu.mp4` / `japanese-hybrid.mp4`: 修正後の日本語動画。
- `artifacts/remotion-matrix/`、`artifacts/encoding/`: ブラウザー比較と分離したエンコード測定。

すべてローカル生成の実MP4。成功した出力はffprobeでフレーム数・寸法・FPS・長さを確認している。

## 7. 未実装・未検証

CSS `@font-face`による今回のTTC読み込みは既知の制約。検証済みの経路は `fonts` export / `--font` と実フォントファミリー名の指定。任意のUnicodeや自動言語フォールバック全般は保証しない。

実デバイス喪失後のCPU再実行、ゼロコピーエンコード、保持DOM/画像IDキャッシュ、他社GPU/Metal、広範なCSS互換性、音声/動画入力、Remotion完全互換は未実装または未検証。実GPUハング/TDRは誘発していない。DX12 Computeのdebug/releaseでの局所的な画素差も継続調査対象。

## 8. 次の改善候補とGit状態

DX12初期化の内訳と利用可能なパイプラインキャッシュを先に評価する。次にレイアウト内訳、画像デコードとID再利用、フレーム/エンコードのオーバーラップ、視覚比較コーパスの拡充を測定する。保持DOMや独自Reconcilerへの全面移行はまだ行っていない。

作業ブランチは `codex/windows-native-validation`。開始時の `main` / `b941b0d` はクリーンで、未コミット変更の破棄は行っていない。成果はローカルコミットに保存し、リモートや可視性は変更していない。既存の `.github/workflows` は変更せず、GitHub Actionsを使用していない。

# 開発メモ — Piano Studio

作品としての説明（概要・見どころ・技術解説）は [../README.md](../README.md) にあります。
ここは起動とソース構成です。

## 起動方法

1. リポジトリ直下の `index.html` をブラウザ（Chrome / Edge 推奨）で開く
2. 何かキーを押す or 鍵盤をクリックすると音声が有効になります

> ブラウザの仕様で「最初のユーザー操作」まで音は鳴りません（自動再生防止のため）。

ローカルサーバーで開きたい場合（任意）:

```bash
# リポジトリ直下で
python -m http.server 8000
# → http://localhost:8000 を開く
```

## ファイル構成

| ファイル | 役割 |
|----------|------|
| `index.html` | 画面のマークアップ（これを開くだけで起動） |
| `src/styles.css` | スタイル（ライト / ダーク両対応。配色はセマンティックトークン経由） |
| `src/main.js` | 全体の組み立て（鍵盤入力・左の列のタブ・パネル開閉） |
| `src/icons.js` | UIアイコン（線画SVG。絵文字は使わない） |
| `src/selectmenu.js` | セレクトを開いたときの一覧（ネイティブの `<select>` は残し、一覧だけ差し替える） |
| `src/music.js` | 音名・コード理論・コード判定・コード進行データ |
| `src/roll.js` | ピアノロール（絶対時刻）と記譜のあいだの変換。和音のまとめ・声部の振り分け・休符埋め |
| `src/piano.js` | 鍵盤の描画・キーマッピング・楽器（音色）と発音（Tone.js）。サンプル音源は GM サウンドフォント（FluidR3_GM / CC-BY 3.0）を選んだ音色だけ読む |
| `src/modes.js` | 「いま鳴っている和音」の表示と、音楽Tipsのスライド進行 |
| `src/visuals.js` | 五線譜（VexFlow）・リズムグリッドなどの描画 |
| `src/curriculum.js` | 音楽Tipsの実データ（全52パート） |
| `src/compose.js` | AI生成のUI・伴奏アレンジ・再生 |
| `src/neural.js` | 自作のニューラルネット推論エンジン（Transformer/LSTM、生成時バイアス） |
| `src/model.js` | 学習済みの重み（`tools/` で学習して生成） |
| `src/editor.js` | 楽譜エディタ本体（パート・音符編集・localStorage保存） |
| `src/playback.js` | 曲データの再生（楽譜ハイライト・鍵盤ヒント・メトロノーム・再生カーソル） |
| `src/rolledit.js` | ピアノロールの編集画面（置く・動かす・伸ばす・消す） |
| `src/arrange.js` | 全パートを俯瞰する画面（小節のかたまりを選んで写す） |
| `tools/` | AI作曲モデルのデータ前処理・学習スクリプト（Python / PyTorch） |
| `docs/` | 見た目の規定（design.md）・カリキュラム正本・データパイプライン・作品紹介資料。過去の記録は archive/ |

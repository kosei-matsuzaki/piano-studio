<!-- claude-keeper:generated -->
# CLAUDE.md — Piano Studio

## 何をするものか

楽器を持たない人が、PC キーボードで弾いて楽譜をつくり、AI に作曲まで任せられる
ブラウザの音楽制作ソフト。フレームワークを使わず、`index.html` を開くだけで動く。
何ができるものかは [README.md](README.md)。

## 動かす

```bash
# 起動。ビルドは無い
start index.html                    # またはブラウザで直接開く
python -m http.server 8000          # file:// で困るときだけ → http://localhost:8000

# 機械の検査はこれだけ。テストもリンタも無い
node --check src/editor.js
```

`node --check` は構文しか見ない。画面に関わる差分は、実際に開いて音を鳴らすまで
確かめる。ブラウザの仕様で、最初のユーザー操作まで音は鳴らない。

## どこに何があるか

| 場所 | 中身 |
|---|---|
| `index.html` | 画面のマークアップと `<script>` の読み込み順 |
| `src/` | アプリ本体 17 枚。詳しい対応表は [docs/development.md](docs/development.md) |
| `tools/` | AI 作曲モデルの前処理・学習（Python / PyTorch）。[tools/README.md](tools/README.md) |
| `docs/` | 開発者向け文書。索引は [docs/README.md](docs/README.md) |

層と依存の向きは `.claude/policy.yml` の `code.layers`。
`base`(icons, music, roll) → `ui`(selectmenu) / `engine`(piano, neural) / `render`(visuals) /
`data`(curriculum) → `features`(modes, compose, editor, playback, seekbar, rolledit, arrange) → `entry`(main) の順で、
下位から上位は参照しない。

## 決まりごと

- **`src/curriculum.js` を直したら `docs/curriculum.md` も直す。** 正本は docs 側。
  片方だけ直すと本文と出典がずれ、どちらが正か分からなくなる。手順は
  [docs/curriculum-authoring.md](docs/curriculum-authoring.md)
- **`index.html` の `<script>` の順番を変えない。** ES モジュールを使っていないので、
  読み込み順が依存関係そのもの。入れ替えると undefined で静かに壊れる
- **`README.md` の `portfolio:begin` 〜 `portfolio:end` の内側を編集しない。**
  `portfolio-site` から生成されるので、次の生成で消える。直すなら生成元を直す
- **見た目の値はベタ書きしない。** 色・字の大きさ・余白・角丸・動きの時間は
  [docs/design.md](docs/design.md) の規定から引く（絵文字を使わない理由もそこ）
- **`tools/data/` をコミットしない。** 研究用途で配布されたデータセットなので再配布できない

## 触らないもの

- `src/model.js` — `tools/` の学習で生成した重み（12MB）。手で編集しない
- `tools/data/` — 公開データセットの置き場。gitignore 済み
- `README.md` のマーカー内側、`docs/portfolio/` — どちらも `portfolio-site` の生成物
- `docs/archive/` — 記録。いまの仕様として読まない

## 体制

`.claude/agents/` に 6 役。会話の経緯を渡さずに投げる（skill `flat-view`）。

| 役 | いつ呼ぶか |
|---|---|
| `docs-auditor` | docs を直したあと・実装を変えたあと。docs と実装の食い違いを見る |
| `duplication-auditor` | docs を切り出したあと。文書どうしの写しと言い換えを見る |
| `code-steward` | 実装が一区切りついたとき。伸びた・散った・溜まったものを見る |
| `critic` | 機能を足す前。要るか・順番は合っているかを疑う |
| `user-voice` | 画面や入口を変えたとき。楽器を触ったことがない人として見る |
| `reviewer` | コミット前。差分を通しで読む |

コマンドは `.claude/commands/` に 7 本
（`/standup` `/critique` `/ship` `/docs` `/code` `/design` `/routine`）。
上限や層の定義は `.claude/policy.yml`。
<!-- /claude-keeper:generated -->

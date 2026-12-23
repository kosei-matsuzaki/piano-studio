// visuals.js — 楽譜（五線譜）の描画。VexFlow を使用して正しい記譜で表示する。
// 鍵盤の図は画面下部のピアノを使うため、ここでは楽譜のみを扱う。

const SOLFEGE = { C: "ド", D: "レ", E: "ミ", F: "ファ", G: "ソ", A: "ラ", B: "シ" };

// "C4","F#4","Bb3" -> { key:"c#/4", letter:"C", acc:"#"|"b"|null }
function parseNote(name) {
  const m = String(name).match(/^([A-G])(##|bb|#|b|)(-?\d+)$/);
  if (!m) return { key: "c/4", letter: "C", acc: null };
  const acc = m[2] || null;
  return { key: m[1].toLowerCase() + (acc || "") + "/" + m[3], letter: m[1], acc };
}

function accMark(acc) { return acc === "#" ? "♯" : acc === "b" ? "♭" : ""; }

// 全音階インデックス（音高の上下を測る用）。C4=28, E4=30, F5=38。
const LETTER_NUM = { C: 0, D: 1, E: 2, F: 3, G: 4, A: 5, B: 6 };
function diOf(name) {
  const m = String(name).match(/^([A-G])(?:##|bb|#|b|)(-?\d+)$/);
  return m ? parseInt(m[2], 10) * 7 + LETTER_NUM[m[1]] : 30;
}

// 拍数（1拍＝4分音符）→ VexFlow の音価。近い値に丸め、付点も返す。
//   4=全, 3=付点2分, 2=2分, 1.5=付点4分, 1=4分, 0.75=付点8分, 0.5=8分, 0.375=付点16分, 0.25=16分, 0.125=32分
const DUR_TABLE = [
  [4, "w", 0], [3, "h", 1], [2, "h", 0], [1.5, "q", 1],
  [1, "q", 0], [0.75, "8", 1], [0.5, "8", 0], [0.375, "16", 1], [0.25, "16", 0], [0.125, "32", 0],
];
function beatsToDur(beats) {
  const b = beats == null ? 4 : beats;
  let best = DUR_TABLE[0];
  for (const row of DUR_TABLE) if (Math.abs(row[0] - b) < Math.abs(best[0] - b)) best = row;
  return { duration: best[1], dots: best[2] };
}

// 譜面で正確に表せる音価（32分=1スロット単位）。全, 付点2分, 2分, 付点4分, 4分, 付点8分, 8分, 付点16分, 16分, 32分。
// 16 分までしか持たないと、32 分音符が 16 分に丸められて倍の長さで書かれ、小節の帳尻合わせで後ろの音が削られる
const SLOT_BEATS = 1 / 8;
const REP_SLOTS = [32, 24, 16, 12, 8, 6, 4, 3, 2, 1];
// スロット数 n を、表せる音価の並びに貪欲分解（例: 10→[8,2], 26→[24,2]）。
function decomposeSlots(n) {
  const out = [];
  let r = Math.max(1, Math.round(n));
  while (r > 0) { let took = 1; for (const s of REP_SLOTS) if (s <= r) { took = s; break; } out.push(took); r -= took; }
  return out;
}

// 休符の割り方。拍の途中（pos はスロット位置）から始まる休符は、まず次の拍の頭まで
// 32 分・16 分・8 分で埋め、拍の頭からは長い順に詰める。長い順だけで割ると、32 分ずれた位置に
// 付点 2 分休符が来て、どこが拍の頭か読めない。拍（4 分）は 8 スロット
function restPieces(pos, n) {
  const out = [];
  let at = pos, r = Math.max(1, Math.round(n));
  while (r > 0 && at % 8) {
    const s = [4, 2, 1].find((v) => v <= r && at % v === 0) || 1;
    out.push(s); at += s; r -= s;
  }
  return r > 0 ? out.concat(decomposeSlots(r)) : out;
}
// 1小節分のエントリを、表せる音価の並びに整える（合計が barBeats ぶんのスロットになるよう末尾で調整）。
// 返り値: [{ base:元エントリ, beats, tieStart, tieEnd }]（tie=同じ音符の分割を後でつなぐ）。
function tileMeasure(measure, barBeats) {
  // 連符の音符は「書かれる音価」がそのまま表せる値なので、スロットの格子への分解も
  // 小節合計の帳尻合わせもしない（分解すると連符のまとまりが壊れる）。
  const items = measure.map((e) => ({
    e,
    tup: !!e.tup,
    slots: Math.max(1, Math.round((e.beats == null ? 4 : e.beats) / SLOT_BEATS)),
  }));
  if (barBeats) {                                            // 小節拍数が決まっているときだけ合計を合わせる
    // 連符ぶんは「鳴る長さ」で数える（書かれる音価の合計は小節より長くなるため）
    const soundingSlots = (it) => it.tup ? (it.e.beats * it.e.tup.den / it.e.tup.num) / SLOT_BEATS : it.slots;
    const total = Math.round(barBeats / SLOT_BEATS);
    let d = total - items.reduce((sum, it) => sum + soundingSlots(it), 0);
    d = Math.round(d);
    for (let i = items.length - 1; i >= 0 && d !== 0; i--) { // 差分を末尾から吸収（1未満にはしない）
      if (items[i].tup) continue;                            // 連符の音価はいじらない
      const adj = d < 0 ? Math.max(d, -(items[i].slots - 1)) : d;
      items[i].slots += adj; d -= adj;
    }
  }
  const out = [];
  let pos = 0;                                               // 小節の頭からのスロット位置（休符を拍の頭にそろえる）
  items.forEach(({ e, slots, tup }) => {
    if (tup) {
      out.push({ base: e, beats: e.beats, tieStart: false, tieEnd: false });
      pos += (e.beats * e.tup.den / e.tup.num) / SLOT_BEATS;   // 丸めずに足す（1 つずつ丸めると 3 連符の並びでずれが溜まる）
      return;
    }
    const pieces = e.rest ? restPieces(Math.round(pos), slots) : decomposeSlots(slots);
    pieces.forEach((ps, idx) => out.push({ base: e, beats: ps * SLOT_BEATS, tieStart: idx > 0, tieEnd: idx < pieces.length - 1 }));
    pos += slots;
  });
  return out;
}

// 楽譜の1エントリを {names:[音名...], beats, rest, label} に正規化する。
//   "C4"                          … 単音（全音符）
//   ["C4","E4","G4"]              … 和音（縦に積む）
//   {name:"C4", beats:1, label}   … 単音＋音価（拍）＋ラベル
//   {chord:["C4","E4","G4"], beats, label} … 和音＋ラベル
//   {chord:{root:"C",type:"maj",oct:4}, label} … コードを正しい綴りで和音化
//   {rest:true, beats:1}          … 休符
// 演奏表現の記譜（任意）: dyn="p/mp/mf/f"（強弱記号）, mark="rit."等（発想標語）, slurNext=次の音へスラー
function normalizeEntry(e) {
  if (typeof e === "string") return { names: [e], beats: 4 };
  if (Array.isArray(e)) return { names: e, beats: 4 };
  const beats = e.beats == null ? 4 : e.beats;
  const expr = { dyn: e.dyn, mark: e.mark, slurNext: e.slurNext, userTie: e.userTie, artic: e.artic, tup: e.tup };
  if (e.rest) return { names: [], rest: true, beats, label: e.label, ...expr };
  if (e.chord) {
    if (Array.isArray(e.chord)) return { names: e.chord, label: e.label, beats, ...expr };
    return { names: spellChord(e.chord.root, e.chord.type, e.chord.oct), label: e.label, beats, ...expr };
  }
  return { names: [e.name], label: e.label, beats, ...expr };
}

const SVG_NS = "http://www.w3.org/2000/svg";
function mkSvg(tag, attrs) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const k in attrs) el.setAttribute(k, attrs[k]);
  return el;
}

// 音部記号ごとの五線の上線/下線（全音階インデックス di）。段の高さと符尾の向きの基準になる。
const CLEF_LINES = {
  treble: { topDi: 38, botDi: 30, pivot: 34 },   // F5 / E4（中央線 B4）
  alto:   { topDi: 32, botDi: 24, pivot: 28 },   // G4 / F3（中央線 C4）
  tenor:  { topDi: 30, botDi: 22, pivot: 26 },   // E4 / D3（中央線 A3）
  bass:   { topDi: 26, botDi: 18, pivot: 22 },   // A3 / G2（中央線 D3）
};

// 調号のシャープ/フラット数（横幅の見積り用）
const KEYSIG_COUNT = { C: 0, G: 1, D: 2, A: 3, E: 4, B: 5, "F#": 6, "C#": 7, F: 1, Bb: 2, Eb: 3, Ab: 4, Db: 5, Gb: 6, Cb: 7 };

// オクターブ記号（8va / 8vb）。加線が 3 本以上になる音が続くところを 1 オクターブずらして書き、括弧で括る。
// 五線から飛び出した音は読みにくく、段の高さも曲でいちばん高い音に引っ張られる。
// ト音記号は上（高い音）、ヘ音記号は下（低い音）だけを見る。
// edge はそこまで出たら括る音、keep は括りに入れてよい音（五線の外側だけ。ずらしても五線の中に収まり、
// 括弧が高い〔低い〕ところだけに掛かる）
const OTTAVA = {
  treble: { dir: 1, text: "8va", edge: 44, keep: 38 },    // E6 以上で括る。上線の F5 以上なら括りに入れる
  bass:   { dir: -1, text: "8vb", edge: 12, keep: 18 },   // A1 以下で括る。下線の G2 以下なら括りに入れる
};

// 1 段ぶんのエントリに括りを付け、括った音を書く高さへずらす（鳴る高さは元のまま）。
// 括りの外の音が来たら閉じる。休符は括りの途中なら入れ、端では外す。括りを 1 つでも作ったら true
function ottavaRuns(entries, clef) {
  const o = OTTAVA[clef];
  if (!o) return false;
  let run = [], far = false, id = 0;
  const close = () => {
    while (run.length && run[run.length - 1].rest) run.pop();
    if (far && run.length) {
      id++;
      run.forEach((e) => {
        e.ott = { id, text: o.text, dir: o.dir };
        if (!e.rest) e.names = e.names.map((n) => String(n).replace(/(-?\d+)$/, (m) => String(parseInt(m, 10) - o.dir)));
      });
    }
    run = []; far = false;
  };
  entries.forEach((e) => {
    if (e.rest) { if (run.length) run.push(e); return; }
    const dis = e.names.map(diOf), hi = Math.max(...dis), lo = Math.min(...dis);
    if (o.dir > 0 ? lo < o.keep : hi > o.keep) { close(); return; }
    run.push(e);
    if (o.dir > 0 ? hi >= o.edge : lo <= o.edge) far = true;
  });
  close();
  return id > 0;
}

// 1 段ぶんの音符（BarNote を含む）から、同じ括りが続くところを拾って 8va / 8vb を描く。
// 字は括りの頭に置き、破線を最後の音符の右端まで引いて鉤で閉じる。返り値は描いた縦の範囲。
// cap は上の括弧をそれより上に置く線（テンポ表記やコード名の行と重ねない）
function drawOttava(svg, tickables, stave, cap) {
  const runs = [];
  tickables.forEach((t) => {
    if (!t._ott) return;                                   // 小節線（BarNote）は括りを切らない
    const last = runs[runs.length - 1];
    if (last && last.o.id === t._ott.id) last.notes.push(t);
    else runs.push({ o: t._ott, notes: [t] });
  });
  const ext = { top: Infinity, bot: -Infinity };
  runs.forEach(({ o, notes }) => {
    const boxes = notes.map((n) => n.getBoundingBox && n.getBoundingBox()).filter(Boolean);
    const y = o.dir > 0
      ? Math.min(cap, stave.getYForLine(0) - 14, ...boxes.map((b) => b.getY() - 8))
      : Math.max(stave.getYForLine(4) + 24, ...boxes.map((b) => b.getY() + b.getH() + 16));
    const last = notes[notes.length - 1];
    const x1 = notes[0].getAbsoluteX() - 4;
    const x2 = (last.getNoteHeadEndX ? last.getNoteHeadEndX() : last.getAbsoluteX() + 12) + 4;
    const t = mkSvg("text", { x: x1, y, class: "staff-ottava" });
    t.textContent = o.text;
    svg.appendChild(t);
    const lx = x1 + 24;                                    // 字の後ろから破線
    if (x2 > lx + 6) svg.appendChild(mkSvg("path", { d: `M${lx} ${y - 4} H${x2} v${o.dir > 0 ? 6 : -6}`, class: "staff-ottava-line" }));
    ext.top = Math.min(ext.top, y - 12);
    ext.bot = Math.max(ext.bot, y + 4);
  });
  return ext;
}

// 1エントリ（音符/和音/休符）を VexFlow の StaveNote に変換。clef は "treble"|"bass"。
function makeStaveNote(e, opts, VF, clef) {
  clef = clef || "treble";
  const { duration, dots } = beatsToDur(e.beats);
  // 付点は duration 文字列に含めないと tick（内部の長さ）に反映されず、
  // 上下段の小節線がずれる。Dot.buildAndAttach は見た目の点の描画のみ。
  const durStr = duration + "d".repeat(dots);
  // アーティキュレーション（スタッカート・アクセント・テヌート・マルカート・フェルマータ）。
  // 記号は音符の外側（符頭と反対側）に付ける。VexFlow の位置指定は 3=上, 4=下。
  const addArtic = (sn) => {
    if (!e.artic || !VF.Articulation) return sn;
    try {
      const up = sn.getStemDirection ? sn.getStemDirection() === 1 : true;
      sn.addModifier(new VF.Articulation(e.artic).setPosition(up ? 3 : 4), 0);
    } catch (err) { /* 未対応の記号は無視して描画を続ける */ }
    return sn;
  };
  if (e.rest) {
    const sn = new VF.StaveNote({ keys: [clef === "bass" ? "d/3" : "b/4"], duration: durStr + "r", clef });
    if (dots) VF.Dot.buildAndAttach([sn], { all: true });
    return addArtic(sn);
  }
  const parsed = e.names.map(parseNote);
  const sn = new VF.StaveNote({ keys: parsed.map((p) => p.key), duration: durStr, clef });
  // 符尾の向き：中央線より上の音は下向き、下の音は上向き。中央線は音部記号ごとに違う。
  const pivot = (CLEF_LINES[clef] || CLEF_LINES.treble).pivot;
  const dis = e.names.map(diOf);
  const hi = Math.max(...dis), lo = Math.min(...dis);
  sn.setStemDirection((hi - pivot) >= (pivot - lo) ? -1 : 1);
  // 調号がある場合は applyAccidentals に任せる（調号内の音に♯♭を重複表示しない）
  if (!opts.keySig) parsed.forEach((p, idx) => { if (p.acc) sn.addModifier(new VF.Accidental(p.acc), idx); });
  if (dots) VF.Dot.buildAndAttach([sn], { all: true });
  return addArtic(sn);
}

// エントリ列を小節（barBeats 拍ごと）に分割。barBeats 未指定なら全体で1小節。
// 小節境界をまたぐ音符・休符は、境界でピースに分割する（例: 4拍めに置いた2分音符は
// 「今の小節の残り1拍」＋「次の小節の1拍」へ）。分割の2つ目以降のピースには _tieFromPrev を付け、
// buildMeasure でタイ（音符）としてつなぐ。ラベル・強弱・スラーは先頭ピースだけが持つ。
// こうしないと後段 tileMeasure があふれ分を切り詰めてしまい、音価が短く化けて（タイにならない）。
function splitMeasures(entries, barBeats) {
  if (!barBeats) return [entries.slice()];
  const EPS = 1e-6;
  const measures = []; let cur = []; let acc = 0;
  entries.forEach((e) => {
    // 連符は分割できない（3連の途中で小節線は引けない）。入り切らなければ丸ごと次の小節へ。
    if (e.tup) {
      const sounding = e.beats * e.tup.den / e.tup.num;
      if (acc + sounding > barBeats + EPS && cur.length) { measures.push(cur); cur = []; acc = 0; }
      cur.push(e);
      acc += sounding;
      if (acc >= barBeats - EPS) { measures.push(cur); cur = []; acc = 0; }
      return;
    }
    let remain = e.beats == null ? 4 : e.beats;
    let first = true;
    while (remain > EPS) {
      const take = Math.min(barBeats - acc, remain);       // この小節に入るぶん
      const piece = { ...e, beats: take };
      if (!first) {                                         // 2つ目以降＝前のピースから続く
        piece._tieFromPrev = true;
        delete piece.label; delete piece.dyn; delete piece.mark; delete piece.slurNext; delete piece.artic;
      }
      cur.push(piece);
      acc += take; remain -= take; first = false;
      if (acc >= barBeats - EPS) { measures.push(cur); cur = []; acc = 0; }
    }
  });
  if (cur.length) measures.push(cur);
  return measures;
}

// 五線譜を描画。noteSpecs の各要素は normalizeEntry が受け付ける形（単音/和音/休符）。
// opts: {
//   solfege:bool, brackets:[{from,to,text}],   … brackets は単段のときのみ
//   keySig:"G"|"Bb"…  … 調号（フラット/シャープ）を先頭に表示。臨時記号は自動最適化。
//   timeSig:"4/4"      … 拍子記号を先頭に表示。
//   barBeats:4         … この拍数ごとに小節線を引く。
//   measuresPerRow:n   … 段（システム）あたりの小節数の上限。
//   ottava:bool        … 加線 3 本以上の音が続くところを 8va / 8vb で書く（楽譜エディタ。Tips は書いたとおりの高さ）。
//   marks:false        … 音符のハイライト枠を作らない（楽譜エディタ。見るだけの楽譜で、再生位置はカーソルの縦線が言う）。
//   fitWidth:px        … 描画に使える幅（scale を掛ける前のユーザー座標）。密な小節で
//                        縮小してつぶれないよう、この幅に収まる小節数まで自動で段を分ける。
//   ※ SVG の表示寸法は CSS（.staff-host svg { max-width:100%; height:auto }）が
//     コンテナ幅に合わせるので、ここで width/height を掛けても見た目の大きさは変わらない。
//     「小さく刷る」＝ fitWidth を広く見積もって 1 段に多くの小節を詰めること。
//   mid:[…]            … 指定すると2段目（ト音記号）に伴奏の和音を描く。
//   bass:[…]           … 指定すると最下段（ヘ音記号）に伴奏を描き、大譜表にする。
//                        各要素は normalizeEntry 互換で、小節ごとに barBeats 拍ぶん。
//                        mid と bass の両方を渡すと3段譜（メロディ＋伴奏の大譜表）になる。
// 8分・16分など旗のある音符は小節内で自動的に連桁（ビーム）でつながる。
// }
// 返り値 host には以下が付く（再生追従用）:
//   host._marks        : 上段エントリごとのハイライト枠（休符は null）
//   host._midMarks     : 2段目（伴奏の和音）エントリごとのハイライト枠（休符は null）
//   host._bassMarks    : 下段（伴奏）エントリごとのハイライト枠（休符は null）
//   host._measureRow   : 小節index → 段index
//   host._measureMark  : 小節index → その小節の先頭音符の枠要素（スクロール位置合わせ用）
//   host._rowCount     : 段数
//   host.setPlayCursor(mi, frac) : 小節 mi 内の進捗 frac(0..1) の位置に再生カーソル（縦線）を表示。
//                                  音符の実座標にそって区分線形補間するので詰まった小節でも自然に動く。
// 音部記号が五線からはみ出す量（px）。viewBox をこのぶん広げないと記号が切れる。
const CLEF_ABOVE = 16;
const CLEF_BELOW = 22;

function renderStaff(noteSpecs, opts) {
  opts = opts || {};
  const host = document.createElement("div");
  host.className = "staff-host";
  host._marks = [];
  host._midMarks = [];
  host._bassMarks = [];
  host._measureRow = [];
  host._measureMark = [];
  host._rowAnchor = [];
  host._rowCount = 1;
  host._measureX = [];         // 小節index → { x1, x2, anchors:[{t,x}] }（カーソル位置の補間用）
  host._rowY = [];             // 段index → { top, bot }（カーソルの縦の範囲）
  host._staveBoxes = [];       // { part, row, top, bot, topDi, clef } … 各段の縦位置（パート名の札・ドロップ判定用）
  host._cursor = null;
  host.setPlayCursor = (mi, frac) => {
    const c = host._cursor;
    if (!c) return;
    const mx = mi != null && mi >= 0 ? host._measureX[mi] : null;
    const ry = mx ? host._rowY[host._measureRow[mi]] : null;
    if (!mx || !ry) { c.style.opacity = 0; return; }
    const f = Math.max(0, Math.min(1, frac || 0));
    let x = mx.x1 + (mx.x2 - mx.x1) * f;                    // 音符が無い小節は線形
    const pts = mx.anchors;
    for (let i = 0; i + 1 < pts.length; i++) {
      if (f >= pts[i].t && f <= pts[i + 1].t) {
        const d = pts[i + 1].t - pts[i].t;
        x = pts[i].x + (d > 0 ? (f - pts[i].t) / d : 0) * (pts[i + 1].x - pts[i].x);
        break;
      }
    }
    c.setAttribute("x1", x); c.setAttribute("x2", x);
    c.setAttribute("y1", ry.top - 8); c.setAttribute("y2", ry.bot + 8);
    c.style.opacity = 1;
  };
  const VF = window.Vex && Vex.Flow;
  if (!VF) { host.textContent = "(楽譜ライブラリを読み込み中…)"; return host; }

  const entries = noteSpecs.map(normalizeEntry);
  entries.forEach((e, i) => { e._gi = i; });
  const topOtt = !!opts.ottava && ottavaRuns(entries, opts.clef || "treble");   // 音域を見積もる前に書く高さへ
  host._marks = new Array(entries.length).fill(null);

  const hasBrackets = !!(opts.brackets && opts.brackets.length);
  // コード名は伴奏（和音・ルート）の段だけに付くことも多いので、下段のラベルも見て判定する。
  const anyLabel = (arr) => Array.isArray(arr) && arr.some((e) => e && e.label !== undefined);
  const hasLabels = !!opts.solfege || entries.some((e) => e.label !== undefined) || anyLabel(opts.mid) || anyLabel(opts.bass);

  // 2段目以降。opts.lower = [{notes, clef}] で好きな数の段を積める
  //（旧 opts.mid / opts.bass も受け付ける）。
  // topDi/botDi はその音部記号の五線 上線/下線の全音階インデックス。
  //   ト音記号: 上線 F5=38 / 下線 E4=30、ヘ音記号: 上線 A3=26 / 下線 G2=18
  //   アルト記号: 上線 G4=32 / 下線 F3=24、テノール記号: 上線 E4=30 / 下線 D3=22
  const lowerDefs = [];
  if (Array.isArray(opts.lower)) {
    // voiceOf 付きは「その段に相乗りする 2 本目の声部」。段は増やさず、符幹を下向きにする。
    opts.lower.forEach((l) => {
      if (l && l.notes && l.notes.length) lowerDefs.push({ notes: l.notes, clef: l.clef || "treble", voiceOf: l.voiceOf });
    });
  } else {
    if (opts.mid && opts.mid.length) lowerDefs.push({ notes: opts.mid, clef: "treble" });
    if (opts.bass && opts.bass.length) lowerDefs.push({ notes: opts.bass, clef: "bass" });
  }
  host._lowerMarks = [];
  const lowers = lowerDefs.map((d, li) => {
    const cd = CLEF_LINES[d.clef] || CLEF_LINES.treble;
    const es = d.notes.map(normalizeEntry);
    es.forEach((e, i) => { e._gi = i; });
    const ott = !!opts.ottava && ottavaRuns(es, d.clef) && OTTAVA[d.clef].dir;   // 1 = 8va を持つ、-1 = 8vb を持つ
    const marks = new Array(es.length).fill(null);
    host._lowerMarks[li] = marks;
    const dis = es.flatMap((e) => e.names.map(diOf));
    const hi = Math.max(cd.topDi, ...dis), lo = Math.min(cd.botDi, ...dis);
    return {
      notes: es,
      def: { clef: d.clef, topDi: cd.topDi, botDi: cd.botDi, marksArr: marks, voiceOf: d.voiceOf },
      measures: splitMeasures(es, opts.barBeats),
      abovePx: Math.ceil((hi - cd.topDi) / 2) * 10 + (ott > 0 ? 16 : 0),   // 上線より上へはみ出すぶん（8va の字も）
      belowPx: (cd.botDi - lo) * 5 + (ott < 0 ? 20 : 0),                   // 下線より下へはみ出すぶん（8vb の字も）
      belowExtent: Math.max(1, Math.ceil((cd.botDi - lo) / 2)) + (ott < 0 ? 2 : 0),
    };
  });
  // 相乗りの声部を持つ段は、その声部の音域ぶんも五線の上下に空けておく
  lowers.forEach((L, li) => {
    const shared = lowers.filter((o) => o.def.voiceOf === li + 1);
    if (!shared.length) return;
    const cd = CLEF_LINES[L.def.clef] || CLEF_LINES.treble;
    const dis = shared.flatMap((o) => o.notes.flatMap((e) => e.names.map(diOf)));
    const hi = Math.max(cd.topDi, ...dis), lo = Math.min(cd.botDi, ...dis);
    L.abovePx = Math.max(L.abovePx, Math.ceil((hi - cd.topDi) / 2) * 10);
    L.belowPx = Math.max(L.belowPx, (cd.botDi - lo) * 5);
    L.belowExtent = Math.max(L.belowExtent, Math.ceil((cd.botDi - lo) / 2));
  });
  const hasBass = lowers.some((L) => L.def.voiceOf == null);   // 2段以上か（相乗りの声部は段に数えない）
  // 旧名の別名（既存コードとの互換）。上段=_marks、2段目以降=_lowerMarks[i]。
  host._midMarks = host._lowerMarks[0] || [];
  host._bassMarks = host._lowerMarks[1] || [];
  // パート番号 → その段の枠。0=上段、1以降=lower の順（エディタはこれで段を引く）。
  host._partMarks = [host._marks, ...host._lowerMarks];

  // 音域から、五線の上下にはみ出す量を求めて余白・高さを決める（見切れ防止）
  // di = 全音階インデックス。F5(上線)=38、E4(下線)=30。1行=di 2つ分。
  const topClef = opts.clef || "treble";
  const topCd = CLEF_LINES[topClef] || CLEF_LINES.treble;
  // 相乗りの声部（voiceOf）は同じ五線に重なるので、音域も乗る段のものとして数える。
  const sharedDi = (owner) => lowers
    .filter((L) => L.def.voiceOf === owner)
    .flatMap((L) => L.notes.flatMap((e) => e.names.map(diOf)));
  const allDi = entries.flatMap((e) => e.names.map(diOf)).concat(sharedDi(0));
  const diMax = Math.max(topCd.topDi, ...allDi);
  const diMin = Math.min(topCd.botDi, ...allDi);
  const aboveExtent = Math.ceil((diMax - topCd.topDi) / 2);      // 上線より上の行数
  const topDown = topOtt && OTTAVA[topClef] && OTTAVA[topClef].dir < 0;   // 上段が 8vb を持つなら、字のぶん下を空ける
  const belowExtent = Math.max(1, Math.ceil((topCd.botDi - diMin) / 2)) + (topDown ? 2 : 0); // 下線より下の行数
  const belowPx = Math.max(0, topCd.botDi - diMin) * 5 + (topDown ? 20 : 0);  // 最低音が下線より下にはみ出すpx
  // 大譜表のときはコード名ラベルを上段の上に離して出すため、上余白を広げる。
  const aboveLn = Math.max(hasBrackets ? 3 : 2, aboveExtent + 2) + (hasBass && hasLabels ? 4 : 0);

  // 小節に分割
  const measures = splitMeasures(entries, opts.barBeats);
  const sigStart = 40 + (opts.keySig ? 10 + (KEYSIG_COUNT[opts.keySig] || 0) * 9 : 0);
  const timeW = opts.timeSig ? 26 : 0;

  // 小節ごとに必要な幅を、その小節自身の音符数（上段・下段の多い方）で見積もる。
  // 密な小節ほど広く要る。全体の最大でそろえると疎な小節が間延びするため個別に。
  const measW = measures.map((m, i) => {
    const n = Math.max(m.length, 1, ...lowers.map((L) => (L.measures[i] || []).length));
    return Math.max(96, 22 + n * 44);
  });

  // 段（システム）への割り付け：fitWidth があれば「その幅に収まるだけ」貪欲に詰める。
  // これで疎な所は多く、密な所は少なく自動配分され、縮小によるつぶれを防ぐ。
  const capPerRow = opts.measuresPerRow ? Math.max(1, opts.measuresPerRow) : Infinity;
  const rowsIdx = [];                                   // 各段の小節indexの配列
  if (opts.fitWidth) {
    const budget = Math.max(120, opts.fitWidth - sigStart - timeW - 16);
    let cur = [], curW = 0;
    for (let i = 0; i < measures.length; i++) {
      if (cur.length && (curW + measW[i] > budget || cur.length >= capPerRow)) { rowsIdx.push(cur); cur = []; curW = 0; }
      cur.push(i); curW += measW[i];
    }
    if (cur.length) rowsIdx.push(cur);
  } else {
    const mpr = capPerRow === Infinity ? measures.length : capPerRow;
    for (let i = 0; i < measures.length; i += mpr) rowsIdx.push(measures.map((_, k) => k).slice(i, i + mpr));
  }
  const rows = rowsIdx.map((idxs) => idxs.map((i) => measures[i]));
  const multi = rows.length > 1;
  host._rowCount = rows.length;
  rowsIdx.forEach((idxs, ri) => idxs.forEach((mi) => { host._measureRow[mi] = ri; }));

  // 横幅：全段を同じ幅にそろえて左右をそろえる（実際の楽譜と同様に各段を justify）。
  // fitWidth があればそれに合わせ、無ければ最も内容の多い段に合わせる。
  const rowNatW = rowsIdx.map((idxs, ri) =>
    sigStart + (ri === 0 ? timeW : 0) + idxs.reduce((s, i) => s + measW[i], 0) + 16);
  const naturalMax = Math.max(0, ...rowNatW);
  const width = opts.fitWidth ? Math.max(opts.fitWidth, naturalMax) : naturalMax;

  // 縦：1段の高さ。多段はラベル無しで詰める。大譜表のときは下段のぶんを加える。
  const labelSpace = (hasLabels && !hasBass) ? 42 : 0;
  const braceGap = 34;                                        // 段の下線 と 次の段の上線 の間隔
  const lowerBlock = lowers.reduce((s, L) => s + braceGap + L.abovePx + 40 + L.belowPx, 0);
  const rowSpan = aboveLn * 10 + 40 + belowPx + lowerBlock + labelSpace + (multi ? 16 : 8);
  const topPad = 8, botPad = 6;
  const height = rows.length * rowSpan + topPad + botPad + 8;

  try {
    const renderer = new VF.Renderer(host, VF.Renderer.Backends.SVG);
    renderer.resize(width, height);
    const ctx = renderer.getContext();
    const svg = host.querySelector("svg");

    const centerX = (sn) => {
      const a = typeof sn.getNoteHeadBeginX === "function" ? sn.getNoteHeadBeginX() : sn.getAbsoluteX();
      const b = typeof sn.getNoteHeadEndX === "function" ? sn.getNoteHeadEndX() : a + 11;
      return (a + b) / 2;
    };

    let contentTop = Infinity, contentBot = -Infinity, firstTopLineY = 0;
    const allStaveNotes = [];      // {sn, e}
    let measIndex = 0;

    rows.forEach((row, ri) => {
      const staveY = topPad + ri * rowSpan;
      // 段の幅：内容が全幅の7割以上あれば全幅に伸ばして右端をそろえる（通常の段組み）。
      // 内容の少ない段（あぶれた1小節や最終段など）は自然な幅のままにして、
      // 数個の音符が横幅いっぱいに間延びするのを防ぐ。
      const rowW = rowNatW[ri] >= width * 0.7 ? width : rowNatW[ri];
      const stave = new VF.Stave(0, staveY, rowW - 2, { space_above_staff_ln: aboveLn, space_below_staff_ln: hasBass ? 1 : belowExtent + 1 });
      stave.addClef(topClef);
      if (opts.keySig) stave.addKeySignature(opts.keySig);
      if (opts.timeSig && ri === 0) stave.addTimeSignature(opts.timeSig);   // 拍子は先頭段のみ
      // テンポ表記（♩ = N）も先頭段だけ。楽譜の慣習どおり左上に置く。
      if (opts.tempo && ri === 0 && stave.setTempo) {
        try { stave.setTempo({ duration: "q", dots: 0, bpm: opts.tempo }, -12); } catch (err) {}
      }
      stave.setContext(ctx);

      // 伴奏の段。直前の段の下線から、はみ出しぶん＋braceGap 空けて順に積む。
      let prevStave = stave, prevBelow = belowPx;
      const staveAt = (i) => (i === 0 ? stave : lowers[i - 1].stave);
      lowers.forEach((L) => {
        // 相乗りの声部は段を持たない。上の声部と同じ五線に重ねる。
        if (L.def.voiceOf != null) { L.stave = staveAt(L.def.voiceOf); return; }
        const topY = prevStave.getYForLine(4) + prevBelow + braceGap + L.abovePx;
        const st = new VF.Stave(0, topY, rowW - 2, { space_above_staff_ln: 1, space_below_staff_ln: L.belowExtent + 1 });
        st.addClef(L.def.clef);
        if (opts.keySig) st.addKeySignature(opts.keySig);
        if (opts.timeSig && ri === 0) st.addTimeSignature(opts.timeSig);
        st.setContext(ctx);
        L.stave = st;
        prevStave = st; prevBelow = L.belowPx;
      });
      const ownStaves = lowers.filter((L) => L.def.voiceOf == null);
      const rowStaves = [stave, ...ownStaves.map((L) => L.stave)];
      // パート×システムごとの縦位置を記録する。エディタはこれを使って各段の左に
      // パート名の札を重ね、また「音価パレットからのドロップ位置 → 段と音高」を逆算する。
      rowStaves.forEach((st, pi) => {
        const cd = CLEF_LINES[pi === 0 ? topClef : ownStaves[pi - 1].def.clef] || CLEF_LINES.treble;
        host._staveBoxes.push({
          part: pi, row: ri,
          top: st.getYForLine(0), bot: st.getYForLine(4),
          topDi: cd.topDi,                                 // 上線の全音階インデックス（y→音高の逆算に使う）
          clef: pi === 0 ? topClef : ownStaves[pi - 1].def.clef,
        });
      });
      const lastStave = rowStaves[rowStaves.length - 1];
      if (hasBass) {
        // 各段の音符開始位置を揃える（ト音記号とヘ音記号で幅が違うため）。
        // これで同じ拍の音符・小節線が全段でぴったり縦にそろう。
        const nsx = Math.max(...rowStaves.map((s) => s.getNoteStartX()));
        rowStaves.forEach((s) => { if (typeof s.setNoteStartX === "function") s.setNoteStartX(nsx); });
      }

      // 段内の音符＋連桁グループ。小節境界に BarNote を入れて小節を区切る。
      // 各小節は tileMeasure で「正確に表せる音価」に整えるので、上段・下段の
      // レンダー tick が必ず barBeats に一致し、音符・小節線が両段で揃う。
      const tickables = [];
      const rowNotes = [];         // {sn, e, measure} … 元エントリ先頭ピースのみ（ハイライト用）
      const beamGroups = [];       // 連桁対象（小節ごとの StaveNote 配列）
      const barNotes = [];         // 内部小節線の BarNote（連結線の位置決めに使う）
      const ties = [];             // [firstSN, lastSN] … 分割音符をつなぐタイ
      const tuplets = [];          // 連符の括り（VF.Tuplet）。段ごとに集めて最後に描く。
      // tieState.prev … 直前に描いた「タイ元」になりうる音符（小節をまたいで持ち越す）。
      // 段（システム）をまたぐタイは描けないので、段ごとに新しい state を作って持ち越さない。
      const buildMeasure = (measure, clef, tickList, rowList, groupList, tieList, top, tieState, tupList) => {
        const grp = [];
        let pos = 0;                                       // 小節内の拍位置（連桁のグループ分け用）
        let tupRun = null;                                 // 連符のまとまり（同じ gid が続く間）
        const flushTup = () => {
          // 連符は「num 個を den 個ぶんの時間に詰める」括り。数がそろって初めて括弧を描く。
          if (tupRun && tupRun.notes.length >= 2 && VF.Tuplet) {
            try {
              tupList.push(new VF.Tuplet(tupRun.notes, {
                num_notes: tupRun.tup.num,
                notes_occupied: tupRun.tup.den,
                bracketed: true,
              }));
            } catch (err) { /* 端数などで括れない場合は括弧なしで描く */ }
          }
          tupRun = null;
        };
        tileMeasure(measure, opts.barBeats).forEach((p) => {
          const pe = { names: p.base.names, rest: p.base.rest, beats: p.beats, artic: p.base.artic };
          const sn = makeStaveNote(pe, opts, VF, clef);
          if (p.base.ott) sn._ott = p.base.ott;           // オクターブ記号の括り（段ごとに drawOttava が描く）
          tickList.push(sn);
          grp.push({ sn, beats: p.beats, rest: !!p.base.rest, pos });
          pos += p.beats;
          // 「分割の後ろ側ピース」か: 音符内の分割(tileMeasure=tieStart) か 小節をまたぐ分割(_tieFromPrev)。
          // これらは元の1音符の続きなので、ハイライト枠・選択・再生の対象にしない（先頭ピースだけ登録）。
          const isSplitCont = p.tieStart || !!p.base._tieFromPrev;
          // 手動タイ(userTie): 別々の音符どうしを1つの持続音としてつなぐ。こちらは前の音符へタイ曲線を
          // 引くだけで、この音符自体は独立した音符（枠・選択・再生の対象）として残す＝先頭ピースで判定。
          const userTie = !p.tieStart && !!p.base.userTie;
          const isHead = !isSplitCont;                     // マーク・選択・再生の対象か
          if (isHead && rowList) rowList.push({ sn, e: p.base, measure: measIndex });  // measure は下で上書き
          if (isHead && top) allStaveNotes.push({ sn, e: p.base });
          if ((isSplitCont || userTie) && tieState.prev && !p.base.rest) {
            // 手動タイは和音の一部だけを結ぶことがあるので、符頭の位置を渡す。
            // 分割の続き（同じ音符を割ったもの）は符頭がそのままなので、指定しない＝全部を結ぶ。
            tieList.push([tieState.prev, sn, userTie && p.base.userTie.first ? p.base.userTie : null]);
          }
          tieState.prev = p.base.rest ? null : sn;         // 休符をまたぐタイはしない
          // 連符のまとまりを集める（同じ gid が続く間を1つの括りにする）
          const tup = p.base.tup;
          if (tup) {
            if (!tupRun || tupRun.gid !== tup.gid) { flushTup(); tupRun = { gid: tup.gid, tup, notes: [] }; }
            tupRun.notes.push(sn);
          } else flushTup();
        });
        flushTup();
        groupList.push(grp);
        return grp;
      };
      // 相乗りの声部があるかどうかで符幹の向きを固定する（向きが声部の目印になる）
      const sharesTop = lowers.some((L) => L.def.voiceOf === 0);
      const setStems = (grp, dir) => grp.forEach((g) => {
        if (!g.rest && g.sn.setStemDirection) { try { g.sn.setStemDirection(dir); } catch (e) {} }
      });
      const trebleTie = { prev: null };                    // 段の先頭でリセット（段またぎのタイはしない）
      row.forEach((measure, mi) => {
        if (mi > 0) { const bn = new VF.BarNote(); tickables.push(bn); barNotes.push(bn); }
        const before = rowNotes.length;
        const grp = buildMeasure(measure, topClef, tickables, rowNotes, beamGroups, ties, true, trebleTie, tuplets);
        if (sharesTop) setStems(grp, 1);
        for (let k = before; k < rowNotes.length; k++) rowNotes[k].measure = measIndex + mi;
      });

      // 伴奏の各段の音符＋連桁グループ。上段と同じ位置に BarNote を入れて揃える。
      lowers.forEach((L, li) => {
        L.tickables = []; L.rowNotes = []; L.beamGroups = []; L.ties = []; L.tuplets = [];
        const lTie = { prev: null };
        row.forEach((measure, mi) => {
          if (mi > 0) L.tickables.push(new VF.BarNote());
          const g = buildMeasure(L.measures[measIndex + mi] || [], L.def.clef, L.tickables, L.rowNotes, L.beamGroups, L.ties, false, lTie, L.tuplets);
          if (L.def.voiceOf != null) setStems(g, -1);
          else if (lowers.some((o) => o.def.voiceOf === li + 1)) setStems(g, 1);
        });
      });

      const rowBeats = row.reduce((s, m) => s + m.reduce((t, e) => t + (e.beats == null ? 4 : e.beats), 0), 0);
      const nb = Math.max(1, Math.round(rowBeats));
      const voice = new VF.Voice({ num_beats: nb, beat_value: 4 }).setMode(VF.Voice.Mode.SOFT);
      voice.addTickables(tickables);
      voice.setStave(stave);                              // ← 各声部に譜表を割当てて上下段を揃える
      if (opts.keySig) VF.Accidental.applyAccidentals([voice], opts.keySig);
      lowers.forEach((L) => {
        L.voice = new VF.Voice({ num_beats: nb, beat_value: 4 }).setMode(VF.Voice.Mode.SOFT);
        L.voice.addTickables(L.tickables);
        L.voice.setStave(L.stave);
        if (opts.keySig) VF.Accidental.applyAccidentals([L.voice], opts.keySig);
      });
      // 音符開始位置は全段のうち最も広い段（音部記号の幅差を吸収）に合わせる。
      const startX = Math.max(...rowStaves.map((s) => s.getNoteStartX()));
      const allVoices = [voice, ...lowers.map((L) => L.voice)];
      const fmt = new VF.Formatter();
      allVoices.forEach((v) => fmt.joinVoices([v]));
      fmt.format(allVoices, Math.max(60, rowW - startX - 14));

      // 連桁：小節内の拍位置を自前で数え、同じ半小節（2拍）窓の中で連続する
      // 旗つき音符（8分・付点8分・16分）をつなぐ。休符・4分以上の音符・窓境界で切る。
      // VexFlow の generateBeams は境界を「先頭からの累積」で判定するため、
      // シンコペーションがあると境界がずれて旗が残ることがあり、使わない。
      const beams = [];
      const addBeams = (groups) => groups.forEach((grp) => {
        let run = [], runWin = -1;
        const flush = () => { if (run.length >= 2) beams.push(new VF.Beam(run, true)); run = []; };
        grp.forEach(({ sn, beats, rest, pos }) => {
          if (rest || beats >= 1) { flush(); return; }
          const win = Math.floor(pos / 2 + 1e-6);
          if (run.length && win !== runWin) flush();
          run.push(sn); runWin = win;
        });
        flush();
      });
      addBeams(beamGroups);                          // 上段
      lowers.forEach((L) => addBeams(L.beamGroups)); // 伴奏の各段も連桁

      // 最終段の右端は終止線（細＋太）。大譜表は連結記号側で両段を貫く終止線にする。
      const lastRow = ri === rows.length - 1;
      if (lastRow && !hasBass && VF.Barline && VF.Barline.type) stave.setEndBarType(VF.Barline.type.END);

      // 描画：五線 → 連結記号 → 声部 → 連桁
      stave.draw();
      if (hasBass) {
        ownStaves.forEach((L) => L.stave.draw());
        const rightType = lastRow && VF.StaveConnector.type.BOLD_DOUBLE_RIGHT != null
          ? VF.StaveConnector.type.BOLD_DOUBLE_RIGHT : VF.StaveConnector.type.SINGLE_RIGHT;
        // 段の左端の括り。1段=1楽器なので、複数段はブラケット（角括弧）で括る＝スコアの慣習。
        // 波括弧（ブレース）は「1つの楽器を2段で書く」ときの記号なので、
        // 別々の楽器を並べたスコアには使わない。opts.brace を渡したときだけ波括弧にする。
        const groupType = opts.brace && VF.StaveConnector.type.BRACE != null
          ? VF.StaveConnector.type.BRACE
          : (VF.StaveConnector.type.BRACKET != null ? VF.StaveConnector.type.BRACKET : VF.StaveConnector.type.SINGLE_LEFT);
        new VF.StaveConnector(stave, lastStave).setType(groupType).setContext(ctx).draw();
        new VF.StaveConnector(stave, lastStave).setType(VF.StaveConnector.type.SINGLE_LEFT).setContext(ctx).draw();
        new VF.StaveConnector(stave, lastStave).setType(rightType).setContext(ctx).draw();
      }
      voice.draw(ctx, stave);
      lowers.forEach((L) => L.voice.draw(ctx, L.stave));
      beams.forEach((bm) => bm.setContext(ctx).draw());
      // 連符の括弧と数字（3 / 5 / 6 / 7）。連桁の後に描く（括弧が旗の外側に来るように）。
      const drawTuplet = (t) => { try { t.setContext(ctx).draw(); } catch (e) {} };
      tuplets.forEach(drawTuplet);
      lowers.forEach((L) => (L.tuplets || []).forEach(drawTuplet));
      // タイ（分割した音符をつなぐ）
      const drawTie = (a, b, idx) => {
        try {
          const o = { first_note: a, last_note: b };
          if (idx) { o.first_indices = idx.first; o.last_indices = idx.last; }
          new VF.StaveTie(o).setContext(ctx).draw();
        } catch (e) {}
      };
      ties.forEach(([a, b, idx]) => drawTie(a, b, idx));
      lowers.forEach((L) => L.ties.forEach(([a, b, idx]) => drawTie(a, b, idx)));

      // 大譜表：BarNote が描く各段の小節線の隙間（段と段の間）を縦線でつなぎ、
      // 一本の貫通した小節線に見せる。位置は BarNote に合わせるので音符とも揃う。
      if (hasBass && svg) {
        barNotes.forEach((bn) => {
          const x = bn.getAbsoluteX();
          for (let k = 0; k + 1 < rowStaves.length; k++) {
            const y1 = rowStaves[k].getYForLine(4);        // 上の段の下線
            const y2 = rowStaves[k + 1].getYForLine(0);    // 下の段の上線
            svg.appendChild(mkSvg("line", { x1: x, y1, x2: x, y2, class: "staff-barline" }));
          }
        });
      }

      const topLineY = stave.getYForLine(0);
      const botLineY = stave.getYForLine(4);
      if (ri === 0) firstTopLineY = topLineY;
      const yOf = (di) => botLineY - (di - 30) * 5;
      host._rowY[ri] = { top: topLineY, bot: lastStave.getYForLine(4) };

      // 小節番号（各段の頭。1小節目は省略＝一般的な楽譜の慣習）
      if (svg && multi && ri > 0) {
        const t = mkSvg("text", { x: 3, y: topLineY - 6, class: "staff-measure-num" });
        t.textContent = String(measIndex + 1);
        svg.appendChild(t);
        contentTop = Math.min(contentTop, topLineY - 18);
      }

      // 再生カーソル用の小節座標。x の区切りは
      // 音符開始位置 → 内部小節線(BarNote) → 譜表右端。
      if (svg) {
        const xBounds = [startX, ...barNotes.map((bn) => bn.getAbsoluteX()), stave.getX() + stave.getWidth() - 3];
        row.forEach((measure, k) => {
          const x1 = xBounds[k], x2 = xBounds[k + 1];
          if (!(x2 > x1)) return;
          // カーソル補間アンカー：小節内の各音符（休符含む）の拍位置と中心x
          const grp = beamGroups[k] || [];
          const total = grp.length ? grp[grp.length - 1].pos + grp[grp.length - 1].beats : 0;
          const anchors = total > 0
            ? grp.map(({ sn, pos }) => ({ t: pos / total, x: centerX(sn) })) : [];
          anchors.push({ t: 1, x: x2 - 2 });
          host._measureX[measIndex + k] = { x1, x2, anchors };
        });
      }

      // 段の上端に不可視アンカー（スクロール位置合わせ用。音高に依存しない基準）
      if (svg) {
        const anchor = mkSvg("rect", { x: 0, y: staveY, width: 1, height: 1, fill: "none", stroke: "none" });
        svg.appendChild(anchor);
        host._rowAnchor[ri] = anchor;
      }

      // この段の描画範囲を集計。
      // 音部記号は五線からはみ出して描かれる（ト音記号は上に約1.5間・下に約2間）。
      // 線の位置だけで測ると、音符が五線に収まっている譜（単音・休符だけの譜）で
      // viewBox が記号を切り落とす。
      contentTop = Math.min(contentTop, topLineY - CLEF_ABOVE);
      contentBot = Math.max(contentBot, botLineY + CLEF_BELOW);
      rowNotes.forEach(({ sn }) => {
        const bb = sn.getBoundingBox && sn.getBoundingBox();
        if (bb) { contentTop = Math.min(contentTop, bb.getY()); contentBot = Math.max(contentBot, bb.getY() + bb.getH()); }
      });
      lowers.forEach((L) => {
        contentBot = Math.max(contentBot, L.stave.getYForLine(4) + L.belowPx + 6);
        L.rowNotes.forEach(({ sn }) => {
          const bb = sn.getBoundingBox && sn.getBoundingBox();
          if (bb) contentBot = Math.max(contentBot, bb.getY() + bb.getH());
        });
      });

      // コード名ラベルを置くY。大譜表では上段（メロディ）の五線の上に、五線と音符から
      // 十分離して出す（リードシート風。和音の段に付けたコード名もここへ集める）。
      let topContentY = topLineY;
      if (hasBass) rowNotes.forEach(({ sn }) => {
        const bb = sn.getBoundingBox && sn.getBoundingBox();
        if (bb) topContentY = Math.min(topContentY, bb.getY());
      });
      const chordLabelY = Math.min(topLineY - 24, topContentY - 14);   // 五線から≥24px、音符からも離す

      // オクターブ記号。段ごとに、ずらした音符が続くまとまりへ括弧を掛ける（段をまたぐ括弧は描けない）。
      // 上段の括弧は、テンポ表記（先頭段）とコード名の行より上へ逃がす
      if (svg) {
        const cap = Math.min(ri === 0 && opts.tempo ? topLineY - 30 : Infinity, hasBass && hasLabels ? chordLabelY - 16 : Infinity);
        [[tickables, stave, cap], ...lowers.map((L) => [L.tickables, L.stave, Infinity])].forEach(([ts, st, c]) => {
          const ext = drawOttava(svg, ts, st, c);
          contentTop = Math.min(contentTop, ext.top);
          contentBot = Math.max(contentBot, ext.bot);
        });
      }

      // ラベル（単音のドレミ or コード名）。
      if (svg && hasLabels) {
        if (hasBass) {
          // 大譜表: すべてのコード名を上段の上の1行にまとめる。同じ拍位置(x)は1つに（上段優先）。
          const seen = new Set();
          const put = (sn, text) => {
            if (!text) return;
            const x = Math.round(centerX(sn));
            if (seen.has(x)) return;
            seen.add(x);
            const t = mkSvg("text", { x: centerX(sn), y: chordLabelY, class: "staff-label" });
            t.textContent = text;
            svg.appendChild(t);
          };
          rowNotes.forEach(({ sn, e }) => { if (e.label) put(sn, e.label); });                       // メロディ段
          lowers.forEach((L) => L.rowNotes.forEach(({ sn, e }) => { if (e.label) put(sn, e.label); })); // 和音・ルート段
          contentTop = Math.min(contentTop, chordLabelY - 12);
        } else {
          // 単段: 従来どおり音符の下（学習のソルフェージュ／単段のコード名）。
          const labelY = botLineY + belowPx + 22;
          rowNotes.forEach(({ sn, e }) => {
            let lbl = e.label;
            const isSolfege = lbl === undefined && opts.solfege && !e.rest && e.names.length === 1;
            if (isSolfege) { const p = parseNote(e.names[0]); lbl = SOLFEGE[p.letter] + accMark(p.acc); }
            if (lbl) {
              const t = mkSvg("text", { x: centerX(sn), y: labelY, class: "staff-label" + (isSolfege ? " solfege" : "") });
              t.textContent = lbl;
              svg.appendChild(t);
            }
          });
          contentBot = Math.max(contentBot, labelY + 6);
        }
      }

      // 演奏表現の記譜: 強弱記号(dyn: p/mp/mf/f)・発想標語(mark: rit.等)・スラー(slurNext)
      if (svg) {
        // 強弱は大譜表なら上段と次の段の間、単段なら五線（とラベル）の下
        const dynY = hasBass ? (stave.getYForLine(4) + belowPx + braceGap - 8)
                             : (botLineY + belowPx + (hasLabels ? 40 : 18));
        const markY = (hasBass && hasLabels) ? (chordLabelY - 16) : (topLineY - 12);
        rowNotes.forEach(({ sn, e }, ni) => {
          if (e.dyn) {
            const t = mkSvg("text", { x: centerX(sn) - 10, y: dynY, class: "staff-dyn" });
            t.textContent = e.dyn;
            svg.appendChild(t);
            contentBot = Math.max(contentBot, dynY + 6);
          }
          if (e.mark) {
            const t = mkSvg("text", { x: centerX(sn) - 4, y: markY, class: "staff-expr" });
            t.textContent = e.mark;
            svg.appendChild(t);
            contentTop = Math.min(contentTop, markY - 12);
          }
          // スラー: レガートの連続区間(3音以上)を1本の弧で描く。
          // ペアごとに弧を描くと譜面が弧だらけになるため、run 先頭でのみまとめて描画。
          const prevSlur = ni > 0 && rowNotes[ni - 1].e.slurNext;
          if (e.slurNext && !prevSlur && !e.rest) {
            let j = ni;
            while (rowNotes[j + 1] && rowNotes[j].e.slurNext && !rowNotes[j + 1].e.rest) j++;
            if (j - ni + 1 >= 3) {                       // 3音以上つながる場合だけスラーに
              const first = rowNotes[ni], last = rowNotes[j];
              const x1 = centerX(first.sn) + 6, x2 = centerX(last.sn) - 2;
              if (x2 > x1 + 12) {
                let yTop = Infinity;
                for (let k = ni; k <= j; k++)
                  if (rowNotes[k].e.names.length) yTop = Math.min(yTop, yOf(Math.max(...rowNotes[k].e.names.map(diOf))));
                const y1 = yTop - 10;
                const yc = y1 - 8 - Math.min(8, (x2 - x1) * 0.03);
                svg.appendChild(mkSvg("path", { d: `M ${x1} ${y1} Q ${(x1 + x2) / 2} ${yc} ${x2} ${y1}`, class: "staff-slur" }));
              }
            }
          }
        });
        // 松葉（クレシェンド < ・デクレシェンド > ）。opts.hairpins = [{fromGi, toGi, type}]。
        // この段に含まれる範囲だけを描く（段をまたぐ場合は自然に分割される）。
        (opts.hairpins || []).forEach((hp) => {
          const inRow = rowNotes.filter(({ e }) => e._gi >= hp.fromGi && e._gi <= hp.toGi);
          if (inRow.length < 2) return;
          const x1 = centerX(inRow[0].sn), x2 = centerX(inRow[inRow.length - 1].sn) - 8;
          if (x2 - x1 < 24) return;
          const y = dynY - 5, h = 4.5;
          const d = hp.type === "cresc"
            ? `M ${x2} ${y - h} L ${x1} ${y} L ${x2} ${y + h}`
            : `M ${x1} ${y - h} L ${x2} ${y} L ${x1} ${y + h}`;
          svg.appendChild(mkSvg("path", { d, class: "staff-hairpin" }));
          contentBot = Math.max(contentBot, y + h + 4);
        });
      }

      // ハイライト枠。休符にも枠を付ける（再生位置の表示用。AI 生成と音楽Tips が使う）。
      // 小節先頭の枠は _measureMark に控える。楽譜エディタは marks:false で作らない
      if (svg && opts.marks !== false) {
        rowNotes.forEach(({ sn, e, measure }) => {
          let rect;
          if (e.rest || !e.names.length) {
            rect = mkSvg("rect", { x: centerX(sn) - 9, y: yOf(36), width: 18, height: 20, rx: 6, class: "staff-note-hl rest" });
          } else {
            const dis = e.names.map(diOf);
            const yTop = yOf(Math.max(...dis)) - 8;
            const yBot = yOf(Math.min(...dis)) + 8;
            rect = mkSvg("rect", { x: centerX(sn) - 11, y: yTop, width: 22, height: Math.max(14, yBot - yTop), rx: 6, class: "staff-note-hl" });
          }
          svg.appendChild(rect);
          host._marks[e._gi] = rect;
          if (!host._measureMark[measure]) host._measureMark[measure] = rect;
        });
      }

      // 伴奏の各段のハイライト枠。その段の下線（ト音記号=di30 / ヘ音記号=di18）を基準に配置。
      // 休符も対象。
      if (svg && opts.marks !== false) lowers.forEach((L) => {
        const botY = L.stave.getYForLine(4);
        const yOfL = (di) => botY - (di - L.def.botDi) * 5;
        L.rowNotes.forEach(({ sn, e }) => {
          let rect;
          if (e.rest || !e.names.length) {
            rect = mkSvg("rect", { x: centerX(sn) - 9, y: yOfL(L.def.botDi + 6), width: 18, height: 20, rx: 6, class: "staff-note-hl rest" });
          } else {
            const dis = e.names.map(diOf);
            const yTop = yOfL(Math.max(...dis)) - 8;
            const yBot = yOfL(Math.min(...dis)) + 8;
            rect = mkSvg("rect", { x: centerX(sn) - 11, y: yTop, width: 22, height: Math.max(14, yBot - yTop), rx: 6, class: "staff-note-hl" });
          }
          svg.appendChild(rect);
          L.def.marksArr[e._gi] = rect;
        });
      });

      measIndex += row.length;
    });

    // 再生カーソル（縦線）。host.setPlayCursor(mi, frac) で移動・表示する。
    if (svg) {
      const cur = mkSvg("line", { x1: -10, y1: 0, x2: -10, y2: 0, class: "staff-cursor" });
      cur.style.opacity = 0;
      svg.appendChild(cur);
      host._cursor = cur;
    }

    // 音程ブラケット（単段のときのみ。五線の上）
    if (svg && hasBrackets && !multi) {
      const y = firstTopLineY - 16;
      contentTop = Math.min(contentTop, y - 18);
      opts.brackets.forEach((b) => {
        const x1 = centerX(allStaveNotes[b.from].sn);
        const x2 = centerX(allStaveNotes[b.to].sn);
        svg.appendChild(mkSvg("path", { d: `M ${x1} ${y + 7} L ${x1} ${y} L ${x2} ${y} L ${x2} ${y + 7}`, class: "staff-bracket-line" }));
        const t = mkSvg("text", { x: (x1 + x2) / 2, y: y - 5, class: "staff-bracket-text" });
        t.textContent = b.text;
        svg.appendChild(t);
      });
    }

    // viewBox を内容の上下端に合わせ、上下の見切れを防ぐ。単段(単一五線)のみ少し拡大。
    // 連結記号（ブレース）は譜表の左外（x が負）に描かれるので、大譜表では左にも余白を取る。
    if (svg && isFinite(contentTop)) {
      const S = (multi || hasBass) ? 1.0 : 1.22;
      const vbX = hasBass ? -18 : 0;
      const vbY = contentTop - topPad;
      const vbW = width - vbX;
      const vbH = (contentBot + botPad) - vbY;
      svg.setAttribute("viewBox", `${vbX} ${vbY} ${vbW} ${vbH}`);
      svg.setAttribute("width", Math.round(vbW * S));
      svg.setAttribute("height", Math.round(vbH * S));
    }
  } catch (e) {
    host.textContent = "♪ " + entries.map((e) => (e.rest ? "𝄽" : e.names.join(""))).join("  ");
  }

  return host;
}

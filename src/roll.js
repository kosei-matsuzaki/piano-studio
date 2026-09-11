// roll.js — ピアノロール（絶対時刻）と楽譜（記譜）のあいだの変換。
//
// 正本はロール側。1 音 1 件で、重なりは自由:
//   rollNote = { midi, at, dur, vel?, dyn?, artic?, label?, tup?, slurNext?, mark? }
//   at/dur は拍（4分音符 = 1）。dyn/artic/label/tup は記譜のための添え物で、
//   ロールでは音に貼り付けて運ぶ（捨てると既存の楽譜からその情報が消えるため）。
//
// ---- ブロック ----
// パートは音を平らに持たない。**ブロック**（DAW のクリップ）を並べて持ち、
// 音はブロックの中の相対位置で入る:
//   part  = { id, name, inst, clef, mute, solo, blocks:[block...] }
//   block = { id, at, len, roll:[rollNote...] }   at/len は拍。小節の境界に吸い付く
//   ブロックの中の rollNote.at は **ブロックの頭からの拍**（曲の頭からではない）
//
// 相対で持つ理由は、ブロックを動かす・写すのが位置の書き換えだけで済むから。
// 絶対で持つと、動かすたびに中の音を全部書き換えることになり、
// 「同じ 4 小節を 3 か所に置く」ような使い方で必ずずれる。
//
// 再生も楽譜も「曲の頭からの音の列」が要るので、そこは blockNotes で平らにして渡す。

// ブロック 1 つぶんの音を、曲の頭からの位置に直す
function blockNotes(b) {
  return ((b && b.roll) || []).map((n) => ({ ...n, at: rollRound(n.at + (b.at || 0)) }));
}
// パートの音を全部、曲の頭からの位置で。時間順に並べて返す
function partNotes(part) {
  const out = [];
  ((part && part.blocks) || []).forEach((b) => out.push(...blockNotes(b)));
  return out.sort((a, b) => a.at - b.at || a.midi - b.midi);
}
// ブロックの終わり（曲の頭からの拍）
function blockEnd(b) { return (b.at || 0) + (b.len || 0); }

// このファイルはもう 1 つ、拍とロールに属する事実を持つ:
//   拍子（ED_TIME_SIGS / edBarBeats）・曲の終端（rollEnd / songEnd）・
//   音の色の規則（rollPaintNote / rollRange）。
// 音の色だけは DOM に書き込む（要素へ --h と --t を置く）が、これは
// ロール画面と全体画面が「同じ 1 つの規則」で描くために、両方の下位へ置く必要があるため。
// 実際の色は CSS が持つ（src/styles.css の --part-*）。ここは規則だけ。
//
// 楽譜はここから毎回組み立てる（見るだけ）。組み立て先は既存の記譜の形:
//   note = { midis:[...], beats } / { rest:true, beats }
// 小節をまたぐ割り付けとタイは描画側（visuals.js の splitMeasures / tileMeasure）が持つので、
// ここでは「同時に鳴る音を和音にまとめ、隙間を休符で埋め、声部に振り分ける」までを受け持つ。

// ---- 拍子 ----
// beats = 1小節の拍数（4分音符換算）、unit = 拍の単位（楽譜の下の数字）。
// 6/8・9/8・12/8 は8分音符が拍の単位なので、4分音符換算では 3・4.5・6 拍になる。
// ここに置くのは、拍とロールが同じ 1 つの事実だから。editor.js に置くと、
// ロール・全体・再生の 3 つが「1 つの純関数のために features 層の一番大きいファイル」を
// 見ることになり、index.html の読み込み順（＝依存の向き）とも逆流する。
const ED_TIME_SIGS = {
  "4/4": { beats: 4, unit: 4, label: "4/4（四拍子）" },
  "3/4": { beats: 3, unit: 4, label: "3/4（三拍子・ワルツ）" },
  "2/4": { beats: 2, unit: 4, label: "2/4（二拍子・マーチ）" },
  "2/2": { beats: 4, unit: 2, label: "2/2（アラブレーヴェ）" },
  "5/4": { beats: 5, unit: 4, label: "5/4（五拍子）" },
  "6/8": { beats: 3, unit: 8, label: "6/8（八分の六）" },
  "7/8": { beats: 3.5, unit: 8, label: "7/8（八分の七）" },
  "9/8": { beats: 4.5, unit: 8, label: "9/8（八分の九）" },
  "12/8": { beats: 6, unit: 8, label: "12/8（八分の十二・シャッフル）" },
};

// 曲の1小節あたりの拍数（4分音符換算）。拍子が未設定の古いデータは 4/4 として扱う。
function edBarBeats(song) {
  const ts = ED_TIME_SIGS[(song && song.timeSig) || "4/4"] || ED_TIME_SIGS["4/4"];
  return ts.beats;
}

// ---- 曲はどこで終わるか ----
// 「最後の音が鳴り終わる拍」は 1 つの事実。以前は同じ reduce が 6 箇所に散っていて、
// 片方だけ直すと小節数と再生の終端がずれた。
function rollEnd(roll) {
  return (roll || []).reduce((m, n) => Math.max(m, n.at + n.dur), 0);
}
// 曲の終わり。ブロックの箱の終わりで測る（中が空でも、置いた長さは曲の長さ）
function songEnd(song) {
  return ((song && song.parts) || []).reduce((m, p) =>
    ((p && p.blocks) || []).reduce((x, b) => Math.max(x, blockEnd(b)), m), 0);
}

// ---- 強さ ----
// 楽譜の強弱記号（pp〜ff）と、音そのものが持つ vel（0〜1）を、鳴らすときの強さにする。
// 記号は「そこから先ずっと」効くので、走らせながら持ち回る必要がある（rollVelocity）。
// vel が入っていればそれが勝つ。記号は書かれた強さ、vel は弾かれた強さで、後者のほうが具体的。
const ROLL_DYN = { pp: 0.32, p: 0.45, mp: 0.58, mf: 0.7, f: 0.85, ff: 1.0 };
const ROLL_DYN_DEFAULT = 0.7;                 // 何も書かれていなければ mf

// パートの音量（0〜1）。書いていなければ 1。全体の操作盤のつまみが書き、再生が強さに掛ける
function partVol(p) {
  const v = p && p.vol != null ? Number(p.vol) : 1;
  return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 1;
}

// アーティキュレーションのうち、強さに効くものだけ。長さへの影響は別（下の rollGate）
const ROLL_ARTIC_VEL = { accent: 1.18, marcato: 1.28, tenuto: 1.0, staccato: 1.0, fermata: 1.0 };
// 音を実際に鳴らす長さの割合。スタッカートは短く切る
const ROLL_ARTIC_GATE = { staccato: 0.5, tenuto: 1.0, accent: 0.93, marcato: 0.9, fermata: 1.0 };

function rollVelocity(n, carriedDyn) {
  const base = n && n.vel != null ? n.vel : (ROLL_DYN[carriedDyn] || ROLL_DYN_DEFAULT);
  const k = (n && ROLL_ARTIC_VEL[n.artic]) || 1;
  return Math.max(0.05, Math.min(1, base * k));
}
function rollGate(n) {
  return (n && ROLL_ARTIC_GATE[n.artic]) || 0.93;
}

// ---- 音の色 ----
// 色相＝パート（追加した順に 6 色を巡回）、明度＝そのパートの中での音高。
// 実際の色は CSS が持つ（--part-h-1..6 / --part-s / --part-l-lo / --part-l-hi）。
// ここが渡すのは「どのパートか」と「そのパートの中でどのくらい高いか（0〜1）」だけなので、
// テーマを替えれば明度の向きごと CSS 側で入れ替わる。
// 音高そのものを色相にしない: 1 画面に 2〜3 オクターブしか入らず、画面内でほぼ一色になる。
const ROLL_PART_HUES = 6;
function rollPaintNote(el, partIndex, midi, lo, hi) {
  const span = Math.max(1, hi - lo);
  const t = Math.max(0, Math.min(1, (midi - lo) / span));
  el.style.setProperty("--h", "var(--part-h-" + (partIndex % ROLL_PART_HUES + 1) + ")");
  el.style.setProperty("--t", String(Math.round(t * 100) / 100));
}

// そのパートの音域。音が 1 つだけ・同じ高さだけのときも幅を作る（明度が振り切れないように）
function rollRange(roll) {
  const ns = roll || [];
  if (!ns.length) return { lo: 60, hi: 72 };
  let lo = Infinity, hi = -Infinity;
  ns.forEach((n) => { lo = Math.min(lo, n.midi); hi = Math.max(hi, n.midi); });
  if (hi - lo < 12) { const mid = (lo + hi) / 2; lo = mid - 6; hi = mid + 6; }
  return { lo, hi };
}

// 拍位置の丸め。浮動小数の誤差で「同じ拍」が別物になるのを防ぐ。
const ROLL_EPS = 1e-6;
function rollRound(x) { return Math.round(x * 1000) / 1000; }

// 記譜の添え物（強弱・アーティキュレーション・和音名・連符）を音へ写す
const ROLL_EXTRAS = ["dyn", "artic", "label", "tup", "slurNext", "mark", "vel"];
function rollExtras(n) {
  const out = {};
  ROLL_EXTRAS.forEach((k) => { if (n[k] != null) out[k] = n[k]; });
  return out;
}

// タイをたどって、ロールの 1 本にまとめる。notes は記譜の形の配列。
function rollFromNotesTied(notes, tieMidis) {
  const raw = [];
  let at = 0;
  (notes || []).forEach((n, i) => {
    const beats = n.beats || 0;
    const extra = rollExtras(n);
    (n.midis || []).forEach((m) => raw.push({ midi: m, at: rollRound(at), dur: beats, i, ...extra }));
    at += beats;
  });
  const carried = (i, m) => i > 0 && (tieMidis(notes, i - 1) || []).includes(m);
  const out = [];
  raw.forEach((e) => {
    if (carried(e.i, e.midi)) {
      // 直前から延びている音は、前の 1 本に足す
      const prev = out.filter((o) => o.midi === e.midi).pop();
      if (prev) { prev.dur = rollRound(prev.dur + e.dur); return; }
    }
    const { midi, at: eat, dur, i, ...extra } = e;
    out.push({ midi, at: eat, dur, ...extra });
  });
  return out;
}

// 同じ拍で始まる音をまとめ、長さごとに小さな束に割る。
// 束が 2 つ以上できる拍は「和音の中で長さが違う」＝声部を分けて書くところ。
function rollOnsets(roll) {
  const byAt = new Map();
  (roll || []).forEach((n) => {
    const k = rollRound(n.at);
    if (!byAt.has(k)) byAt.set(k, []);
    byAt.get(k).push(n);
  });
  return [...byAt.keys()].sort((a, b) => a - b).map((at) => {
    const byDur = new Map();
    byAt.get(at).forEach((n) => {
      const d = rollRound(n.dur);
      if (!byDur.has(d)) byDur.set(d, []);
      byDur.get(d).push(n);
    });
    // 長い束を先に（保持している声部を上にしたい）
    const groups = [...byDur.keys()].sort((a, b) => b - a).map((dur) => {
      const ns = byDur.get(dur).slice().sort((a, b) => a.midi - b.midi);
      // 添え物は束の中で最初に見つかったものを使う（記譜では和音に 1 つ付く）
      const extra = {};
      ROLL_EXTRAS.forEach((k) => { const hit = ns.find((n) => n[k] != null); if (hit) extra[k] = hit[k]; });
      return { dur, midis: ns.map((n) => n.midi), ...extra };
    });
    return { at, groups };
  });
}

// 束を声部へ振り分ける。空いている声部に入れ、両方ふさがっていれば下の声部へ重ねる。
// 声部は 2 本まで（記譜の慣習。3 本以上は読めなくなるので、そこは諦めて下へ寄せる）。
function rollAssign(onsets) {
  const voices = [[], []];
  const until = [0, 0];                       // 各声部が埋まっている拍位置
  onsets.forEach(({ at, groups }) => {
    groups.forEach((g, gi) => {
      // 1 つ目の束は空いている声部へ。2 つ目以降は必ずもう一方へ回す。
      let v = gi === 0 ? (until[0] <= at + ROLL_EPS ? 0 : 1) : (until[0] <= at + ROLL_EPS ? 1 : 0);
      if (until[v] > at + ROLL_EPS) v = v === 0 ? 1 : 0;
      voices[v].push({ at, ...g });
      until[v] = rollRound(at + g.dur);
    });
  });
  return voices;
}

// 声部 1 本ぶんの束の列 → 記譜の形（隙間は休符で埋める）。
// 束が前の束に食い込むときは、前を切り詰める（記譜では重ねられないため）。
function rollVoiceToNotes(items, totalBeats) {
  const out = [];
  let at = 0;
  items.forEach((it) => {
    if (it.at > at + ROLL_EPS) { out.push({ rest: true, beats: rollRound(it.at - at) }); at = it.at; }
    else if (it.at < at - ROLL_EPS) return;                 // 前の束と重なる（切り詰め済み）
    const next = rollRound(it.at + it.dur);
    const note = { midis: it.midis.slice(), beats: it.dur };
    ROLL_EXTRAS.forEach((k) => { if (it[k] != null) note[k] = it[k]; });
    out.push(note);
    at = next;
  });
  if (totalBeats > at + ROLL_EPS) out.push({ rest: true, beats: rollRound(totalBeats - at) });
  return out;
}

// ロール → 楽譜の形。返り値は { notes, notes2 }（notes2 は 2 声部が要るときだけ）。
function rollToNotes(roll, opts) {
  // 量子化はしない。DTM 側で置くときにかけるもので、ここでかけると
  // 連符（1/3 拍など）が格子に吸われて壊れる。
  const o = opts || {};
  const q = roll || [];
  const end = rollEnd(q);
  const total = o.totalBeats != null ? o.totalBeats : rollRound(end);
  const voices = rollAssign(rollOnsets(q));
  const notes = rollVoiceToNotes(voices[0], total);
  if (!voices[1].length) return { notes };
  return { notes, notes2: rollVoiceToNotes(voices[1], total) };
}

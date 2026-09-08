// roll.js — ピアノロール（絶対時刻）と楽譜（記譜）のあいだの変換。
//
// 正本はロール側。1 音 1 件で、重なりは自由:
//   rollNote = { midi, at, dur, vel?, dyn?, artic?, label?, tup?, slurNext?, mark? }
//   at/dur は拍（4分音符 = 1）。dyn/artic/label/tup は記譜のための添え物で、
//   ロールでは音に貼り付けて運ぶ（捨てると既存の楽譜からその情報が消えるため）。
//
// このファイルはもう 1 つ、拍とロールに属する事実を持つ:
//   拍子（ED_TIME_SIGS / edBarBeats）と、曲の終端（rollEnd / songEnd）。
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
function songEnd(song) {
  return ((song && song.parts) || []).reduce((m, p) => Math.max(m, rollEnd(p.roll)), 0);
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

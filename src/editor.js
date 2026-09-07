// editor.js — 楽譜エディタ。AI作曲で生成した曲のインポート・音符の自由な追加/編集・
// localStorage への保存を行う。保存した楽譜は「自由演奏」の参考楽譜からも参照できる。

// =================================================================
// 楽譜ライブラリ（localStorage。エディタ・AI生成で共用）
//
// 曲データ:
//   { id, title, tonicPc, mode, timeSig, bpm, parts:[part...], updatedAt }
//   part = { id, name, inst, clef, roll:[rollNote...] }
//   rollNote = { midi, at, dur, vel?, dyn?, artic?, label?, tup? }  … src/roll.js
//
// 正本はロール（絶対時刻）。楽譜は rollToNotes で毎回組み立てる見る専用の表示で、
// 声部の割り振りもタイも、そこで決まる（保存はしない）。
//   note = { midis:[MIDI...], beats, label?, tieNext?, dyn?, artic?, tup? }
//          または { rest:true, beats }
//
// パートは「楽器1つぶんの譜表」で、好きな数だけ足せる（上から順に段になる）。
// 以前は treble/chord/bass の3段固定で、役割も音部記号も動かせなかった。
// 旧データは edSanitizeSong が移行する（メロディ→1パート、和音＋ルート→1パートに統合）。
// =================================================================

// 和音を弾き終えるときの「指を離す」猶予(ms)。これより短い間隔で次々に離鍵されたら
// 「和音から外す操作」ではなく「弾き終わり」とみなす（鍵盤は同時には離せないため）。
const ED_LIFT_MS = 140;
// 各段の左に置くパート名の札の幅(px)。楽譜(host)の左パディングで場所を空ける。
const ED_PART_GUTTER = 92;
const ED_MAX_PARTS = 8;                      // 段が増えすぎると1画面に収まらないので上限を置く
const ED_CLEFS = { treble: "ト音記号", alto: "アルト記号", tenor: "テノール記号", bass: "ヘ音記号" };

let _edPartSeq = 0;
function edNewPart(inst, name) {
  const key = INSTRUMENTS[inst] ? inst : "piano";
  return {
    id: "pt" + Date.now().toString(36) + (_edPartSeq++).toString(36),
    name: name || instLabel(key),
    inst: key,
    clef: instClef(key),
    roll: [],
  };
}

// 2つの音符列を拍位置でつき合わせ、1つの譜表にまとめる。
// 旧データの「和音の段」と「ルートの段」を1パートに統合するために使う
// （同じ拍で鳴っていた音は1つの和音になる）。
function edMergeNoteArrays(a, b) {
  const events = new Map();                  // 拍位置 → その位置で鳴り始める音
  const collect = (arr) => {
    let at = 0;
    (arr || []).forEach((n) => {
      if (!edIsRest(n)) {
        const key = Math.round(at * 1000) / 1000;
        const e = events.get(key) || { at: key, midis: new Set(), beats: n.beats, label: n.label };
        n.midis.forEach((m) => e.midis.add(m));
        e.beats = Math.max(e.beats, n.beats);
        if (!e.label && n.label) e.label = n.label;
        events.set(key, e);
      }
      at += n.beats;
    });
  };
  collect(a); collect(b);
  const keys = [...events.keys()].sort((x, y) => x - y);
  const out = [];
  let cur = 0;
  keys.forEach((k, i) => {
    if (k > cur + 0.001) out.push({ rest: true, beats: k - cur });   // 空きは休符で埋める
    const e = events.get(k);
    // 次の音が始まるまでを長さにする（重なっていた音を1つの譜表に並べ直すため）
    const next = i + 1 < keys.length ? keys[i + 1] : k + e.beats;
    const dur = Math.max(0.125, Math.min(e.beats, next - k));
    const note = { midis: [...e.midis].sort((x, y) => x - y), beats: dur };
    if (e.label) note.label = e.label;
    out.push(note);
    cur = k + dur;
  });
  return out;
}
const ScoreLibrary = {
  KEY: "pianoScores.v1",
  _read() { try { return JSON.parse(localStorage.getItem(this.KEY) || "[]"); } catch (e) { return []; } },
  _write(list) { try { localStorage.setItem(this.KEY, JSON.stringify(list)); } catch (e) {} },
  list() { return this._read().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)); },
  get(id) { return this._read().find((s) => s.id === id) || null; },
  save(song) {
    const list = this._read();
    if (!song.id) song.id = "s" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    song.updatedAt = Date.now();
    const i = list.findIndex((s) => s.id === song.id);
    if (i >= 0) list[i] = song; else list.push(song);
    this._write(list);
    return song;
  },
  remove(id) { this._write(this._read().filter((s) => s.id !== id)); },
};

// ---- エクスポート / インポート（楽譜ライブラリの JSON 入出力）----
// ブラウザだけで完結：Blob を作ってダウンロード、file input で読み込む。
function edDownloadJSON(obj, filename) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// 全音階インデックス(di) → MIDI。di は白鍵の通し番号で、visuals.js の diOf と同じ数え方
// （di = (オクターブ+1)*7 + 音名の位置）。楽譜上の縦位置から音高を求めるのに使う。
const ED_DI_PC = [0, 2, 4, 5, 7, 9, 11];         // C D E F G A B
function edDiToMidi(di) {
  const oct = Math.floor(di / 7);
  const step = ((di % 7) + 7) % 7;
  return 12 * (oct + 1) + ED_DI_PC[step];
}

// 拍子。beats = 1小節の拍数（4分音符換算）、unit = 拍の単位（楽譜の下の数字）。
// 6/8・9/8・12/8 は8分音符が拍の単位なので、4分音符換算では 3・4.5・6 拍になる。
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
// select を .selv の枠に入れる。矢印はこの枠が描き、selectmenu.js はこれを目印に一覧を出す。
function selSlot(sel) {
  const slot = document.createElement("span");
  slot.className = "selv";
  slot.appendChild(sel);
  return slot;
}

// 連符。num 個の音符を den 個ぶんの時間に詰める（3連符 = 3個を2個ぶんの長さで）。
// 音符の beats には「実際に鳴る長さ」を入れ、楽譜には「書かれる音価」で描く。
//   例: 8分3連 → 書かれる音価は8分(0.5拍)、鳴る長さは 0.5 × 2/3 = 1/3 拍。3個で1拍。
// この換算は edTupSounding / edWrittenBeats が受け持つ。
const ED_TUPLETS = [
  { num: 3, den: 2, label: "3連符" },
  { num: 5, den: 4, label: "5連符" },
  { num: 6, den: 4, label: "6連符" },
  { num: 7, den: 4, label: "7連符" },
];
// 書かれる音価 → 実際に鳴る長さ
function edTupSounding(writtenBeats, tup) {
  return tup ? writtenBeats * tup.den / tup.num : writtenBeats;
}
// 実際に鳴る長さ → 書かれる音価（描画で使う）
function edWrittenBeats(n) {
  return n && n.tup ? n.beats * n.tup.num / n.tup.den : (n ? n.beats : 0);
}

// 強弱記号と、音符に付けるアーティキュレーション（VexFlow の記号コード）。
const ED_DYNAMICS = ["pp", "p", "mp", "mf", "f", "ff"];
const ED_ARTICS = {
  staccato: { code: "a.", label: "スタッカート", mark: "・" },
  accent:   { code: "a>", label: "アクセント",   mark: ">" },
  tenuto:   { code: "a-", label: "テヌート",     mark: "–" },
  marcato:  { code: "a^", label: "マルカート",   mark: "^" },
  fermata:  { code: "a@a", label: "フェルマータ", mark: "𝄐" },
};

// 読み込んだ曲データを検証・整形して安全な曲オブジェクトにする（不正値は既定へ丸める）。
// id/updatedAt は付けない（保存時に新規採番）。壊れた音符は loadSong 側で休符に正規化される。
function edSanitizeSong(raw) {
  if (!raw || typeof raw !== "object") return null;
  const num = (v, d, lo, hi) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return d;
    return lo != null ? Math.max(lo, Math.min(hi, n)) : n;
  };
  const note = (n) => {
    if (!n || typeof n !== "object") return null;
    const beats = num(n.beats, 1, 0.0625, 64);
    if (n.rest) return { rest: true, beats };
    const midis = Array.isArray(n.midis)
      ? n.midis.filter((m) => Number.isFinite(m)).map((m) => Math.max(0, Math.min(127, Math.round(m))))
      : [];
    const out = { midis, beats };
    if (typeof n.label === "string") out.label = n.label.slice(0, 24);
    // タイ（次の音符へ延ばす音）。配列は音ごと、true は古い「全部」の書き方
    if (Array.isArray(n.tieNext)) {
      const t = n.tieNext.filter((m) => midis.includes(m));
      if (t.length) out.tieNext = t;
    } else if (n.tieNext) out.tieNext = true;
    // 表情記号。以前はここで捨てていたため、AI生成した曲を保存すると強弱・スラーが消えていた。
    if (ED_DYNAMICS.includes(n.dyn)) out.dyn = n.dyn;
    if (ED_ARTICS[n.artic]) out.artic = n.artic;
    if (n.slurNext) out.slurNext = true;
    if (typeof n.mark === "string") out.mark = n.mark.slice(0, 16);
    // 連符（3連符など）。num 個を den 個ぶんの時間に詰める。gid は同じ連符のまとまり。
    if (n.tup && ED_TUPLETS.some((t) => t.num === n.tup.num)) {
      out.tup = { num: Math.round(n.tup.num), den: Math.round(n.tup.den) || 2, gid: String(n.tup.gid || "").slice(0, 24) };
    }
    return out;
  };
  const track = (a) => (Array.isArray(a) ? a.map(note).filter(Boolean) : []);

  // ロールの 1 音。
  const rollNote = (n) => {
    if (!n || typeof n !== "object") return null;
    const midi = Math.round(num(n.midi, -1, 0, 127));
    if (!Number.isFinite(midi) || n.midi == null) return null;
    const out = { midi, at: num(n.at, 0, 0, 100000), dur: num(n.dur, 1, 0.0625, 64) };
    if (Number.isFinite(n.vel)) out.vel = num(n.vel, 0.8, 0, 1);
    if (ED_DYNAMICS.includes(n.dyn)) out.dyn = n.dyn;
    if (ED_ARTICS[n.artic]) out.artic = n.artic;
    if (typeof n.label === "string") out.label = n.label.slice(0, 24);
    if (n.slurNext) out.slurNext = true;
    if (typeof n.mark === "string") out.mark = n.mark.slice(0, 16);
    if (n.tup && ED_TUPLETS.some((t) => t.num === n.tup.num)) {
      out.tup = { num: Math.round(n.tup.num), den: Math.round(n.tup.den) || 2, gid: String(n.tup.gid || "").slice(0, 24) };
    }
    return out;
  };
  const byTime = (a, b) => a.at - b.at || a.midi - b.midi;
  // ロールがあればそれを、無ければ記譜の形（notes / notes2）から移す。
  // タイは長さに畳まれ、声部は 1 本の列に混ざる（どちらも楽譜側で組み直される）。
  const rollOf = (p) => {
    if (Array.isArray(p.roll)) return p.roll.map(rollNote).filter(Boolean).sort(byTime);
    const v0 = rollFromNotesTied(track(p.notes), edTiedMidis);
    const v1 = rollFromNotesTied(track(p.notes2), edTiedMidis);
    return v0.concat(v1).map(rollNote).filter(Boolean).sort(byTime);
  };

  // パート。新形式（parts）があればそれを、無ければ旧形式（treble/chord/bass）から移行する。
  let parts = [];
  if (Array.isArray(raw.parts) && raw.parts.length) {
    parts = raw.parts.slice(0, ED_MAX_PARTS).map((p) => {
      if (!p || typeof p !== "object") return null;
      const inst = INSTRUMENTS[p.inst] ? p.inst : "piano";
      return {
        id: typeof p.id === "string" && p.id ? p.id.slice(0, 32) : edNewPart(inst).id,
        name: (typeof p.name === "string" && p.name.trim()) ? p.name.trim().slice(0, 24) : instLabel(inst),
        inst,
        clef: ED_CLEFS[p.clef] ? p.clef : instClef(inst),
        roll: rollOf(p),
      };
    }).filter(Boolean);
  } else if (raw.treble || raw.chord || raw.bass) {
    // 旧形式からの移行。和音の段とルートの段は1つのパートにまとめる（役割固定をやめたため）。
    const mel = track(raw.treble);
    const accomp = edMergeNoteArrays(track(raw.chord), track(raw.bass));
    const toRoll = (arr) => rollFromNotesTied(arr, edTiedMidis).map(rollNote).filter(Boolean).sort(byTime);
    if (mel.length) parts.push({ ...edNewPart("piano", "メロディ"), clef: "treble", roll: toRoll(mel) });
    if (accomp.length) parts.push({ ...edNewPart("piano", "伴奏"), clef: "bass", roll: toRoll(accomp) });
  }
  if (!parts.length) return null;                    // 中身が全く無いものは無効

  return {
    title: (typeof raw.title === "string" && raw.title.trim()) ? raw.title.trim().slice(0, 80) : "無題の楽譜",
    tonicPc: ((Math.round(num(raw.tonicPc, 0)) % 12) + 12) % 12,
    mode: raw.mode === "minor" ? "minor" : "major",              // 長調 / 短調
    timeSig: ED_TIME_SIGS[raw.timeSig] ? raw.timeSig : "4/4",    // 拍子
    bpm: Math.round(num(raw.bpm, 110, 30, 300)),
    parts,
  };
}

// 「実質休符」の判定。非休符なのに midis が空/欠落した音符は壊れているので休符とみなす。
// これを描画・再生・選択のすべてで使い、場所ごとに（ファントム音／無音／休符と）バラバラに
// 化けないよう一貫させる。過去データやリグレッションで空 midis が紛れても安全側に倒す。
function edIsRest(n) { return !n || n.rest || !n.midis || !n.midis.length; }

// note[i] を次の音符へタイでつなげられるか（同じ高さの音符が直後にある）。
// タイは音符ぜんぶではなく音ごとに持つ。和音の内声だけを延ばす書き方（C-E-G → C-E-A で
// C と E だけ残す）が普通に出てくるため。tieNext は延ばす音の一覧で、
// true は「全部」＝音ごとに持つ前のデータ。
function edTieMidis(n) {
  if (!n || !n.tieNext) return [];
  const midis = n.midis || [];
  return n.tieNext === true ? midis.slice() : n.tieNext.filter((m) => midis.includes(m));
}

// i 番目から次へ張れる音（次の音符にも同じ高さがあるもの）。
function edTiable(arr, i) {
  const n = arr[i], m = arr[i + 1];
  if (!n || !m || edIsRest(n) || edIsRest(m)) return [];
  return (n.midis || []).filter((x) => (m.midis || []).includes(x));
}

// 実際につながっている音（張ってあり、かつ次にもある）。
function edTiedMidis(arr, i) {
  const tiable = edTiable(arr, i);
  return edTieMidis(arr[i]).filter((m) => tiable.includes(m));
}

function edCanTie(arr, i) { return edTiable(arr, i).length > 0; }

// 曲の1小節あたりの拍数（4分音符換算）。拍子が未設定の古いデータは 4/4 として扱う。
function edBarBeats(song) {
  const ts = ED_TIME_SIGS[(song && song.timeSig) || "4/4"] || ED_TIME_SIGS["4/4"];
  return ts.beats;
}

// 曲の調号名。短調は VexFlow の "Am" 形式（平行長調と同じ調号になる）で渡す。
function edKeySig(song) {
  const pc = (song && song.tonicPc) || 0;
  if (song && song.mode === "minor") {
    // 短調の主音 → 平行長調の主音は短3度上。調号自体は平行長調と同じ。
    return MINOR_KEY[pc] || MAJOR_KEY[pc];
  }
  return MAJOR_KEY[pc];
}

// 曲データ → renderStaff 用スペック（パートの数だけ段を作る）。
// 各段を同じ拍数になるよう休符でパディングし、段をまたぐ小節割りがずれないようにする。
// パディングの休符は小節境界をまたがないよう「まず小節の残り→あとは1小節ずつ」で足す。
function songToStaffSpecs(song) {
  const tonic = song.tonicPc || 0;
  const barBeats = edBarBeats(song);
  const spell = (m) => spellInKey(m, tonic);
  const toSpec = (n) => {
    // 連符の音符は「書かれる音価」で描く（鳴る長さは beats、書かれる音価はその num/den 倍）
    const written = edWrittenBeats(n);
    if (edIsRest(n)) {
      const spec = { rest: true, beats: written };            // 壊れた音符も休符として一貫描画
      if (n.tup) spec.tup = n.tup;
      return spec;
    }
    const sorted = n.midis.slice().sort((a, b) => a - b);
    const spec = sorted.length > 1
      ? { chord: sorted.map(spell), beats: written }
      : { name: spell(sorted[0]), beats: written };
    if (n.label) spec.label = n.label;
    // 表情記号（強弱・アーティキュレーション・スラー・発想標語）をそのまま描画側へ渡す
    if (n.dyn) spec.dyn = n.dyn;
    if (n.artic && ED_ARTICS[n.artic]) spec.artic = ED_ARTICS[n.artic].code;
    if (n.slurNext) spec.slurNext = true;
    if (n.mark) spec.mark = n.mark;
    if (n.tup) spec.tup = n.tup;                              // 連符の括り（描画側でまとめる）
    return spec;
  };
  const parts = song.parts || [];
  // ロールが正本。楽譜はここで組み立てる（声部の割り振りとタイは rollToNotes が決める）。
  const sum = (arr) => (arr || []).reduce((s, n) => s + (n.beats || 0), 0);
  const rollEnd = (r) => (r || []).reduce((m, n) => Math.max(m, n.at + n.dur), 0);
  const lens = parts.map((p) => rollEnd(p.roll));
  const total = Math.max(barBeats, Math.ceil(Math.max(0, ...lens) / barBeats) * barBeats);
  const derived = parts.map((p) => rollToNotes(p.roll || [], { totalBeats: total }));
  const pad = (arr, cur) => {
    const out = arr.map(toSpec);
    // 手動タイ: note[i] から次へ延ばす音があれば、note[i+1] のスペックに
    // 「前からタイでつなぐ」印(userTie)を付ける。和音の一部だけを結ぶので、
    // 符頭の位置（音を低い順に並べたときの番号）を前後ぶん渡す。
    for (let i = 0; i + 1 < arr.length; i++) {
      const tied = edTiedMidis(arr, i);
      if (!tied.length) continue;
      const asc = (n) => n.midis.slice().sort((x, y) => x - y);
      const a = asc(arr[i]), b = asc(arr[i + 1]);
      out[i + 1].userTie = { first: tied.map((m) => a.indexOf(m)), last: tied.map((m) => b.indexOf(m)) };
    }
    let r = total - cur;
    const head = (barBeats - (cur % barBeats)) % barBeats;   // まず今の小節の残りを埋める
    if (r > 0 && head > 0) { const d = Math.min(head, r); out.push({ rest: true, beats: d }); r -= d; }
    while (r > 0.001) { const d = Math.min(barBeats, r); out.push({ rest: true, beats: d }); r -= d; }
    return out;
  };
  // 段のスペック。2 声部のパートは 2 本作り、2 本目に voiceOf（乗る段の番号）を付ける。
  const staves = [];
  const voiceIndex = [];                 // パート → [上声部の段番号, 下声部の段番号]
  parts.forEach((p, i) => {
    const own = staves.length;
    const d = derived[i];
    staves.push({ notes: pad(d.notes, sum(d.notes)), clef: p.clef || "treble", name: p.name });
    voiceIndex[i] = [own];
    if (d.notes2 && d.notes2.length) {
      voiceIndex[i][1] = staves.length;
      staves.push({ notes: pad(d.notes2, sum(d.notes2)), clef: p.clef || "treble", name: p.name, voiceOf: own });
    }
  });
  return { staves, totalBeats: total, voiceIndex };
}

// 曲データをパートの数だけの段で描画して host を返す。
// host._partMarks[i] のインデックスは、そのパートの音符インデックスと一致する
// （末尾パディングの休符ぶんだけ marks が長い）。
function renderSongStaff(song, fitWidth) {
  const specs = songToStaffSpecs(song);
  const bb = edBarBeats(song);
  const staves = specs.staves.length ? specs.staves : [{ notes: [{ rest: true, beats: bb }], clef: "treble" }];
  // パート名の札のぶんだけ描画幅を減らす（札は host の左パディングに入る）
  const w = Math.max(240, (fitWidth || 600) - ED_PART_GUTTER);
  const host = renderStaff(staves[0].notes, {
    keySig: edKeySig(song),
    timeSig: song.timeSig || "4/4",
    tempo: song.bpm || 110,               // ♩ = N を楽譜の先頭に出す
    barBeats: bb,
    measuresPerRow: bb <= 3 ? 5 : 4,      // 拍数の少ない拍子は1段に多く入れる
    fitWidth: w,
    clef: staves[0].clef,
    staveNames: staves.map((s) => s.name),
    lower: staves.slice(1),               // 2段目以降（{notes, clef, voiceOf}）
  });
  host._voiceIndex = specs.voiceIndex;    // パート×声部 → 段番号（trackMarks が引く）
  return host;
}

// パート番号 → その段のハイライト枠の配列（renderStaff が host に付ける）
function trackMarks(host, part, voice) {
  if (!host || !host._partMarks) return null;
  const vi = host._voiceIndex && host._voiceIndex[part];
  const at = vi ? vi[voice || 0] : part;
  return at == null ? null : (host._partMarks[at] || null);
}

// =================================================================
// 楽譜エディタモード
// =================================================================
// 音価パレット（拍数と表示名）
const ED_DURS = [
  [4, "全"], [3, "付点2分"], [2, "2分"], [1.5, "付点4分"],
  [1, "4分"], [0.75, "付点8分"], [0.5, "8分"], [0.25, "16分"],
];
// 音符の長さの表示名。連符は「書かれる音価＋連符名」で出す
// （鳴る長さのままだと「0.4拍」のような読めない数字になる）。
function edNoteDurLabel(n) {
  if (!n) return "—";
  const base = edDurName(edWrittenBeats(n));
  if (!n.tup) return base;
  const t = ED_TUPLETS.find((x) => x.num === n.tup.num);
  return `${base}・${t ? t.label : n.tup.num + "連符"}`;
}
function edDurName(beats) {
  const hit = ED_DURS.find(([b]) => Math.abs(b - beats) < 0.001);
  return hit ? hit[1] : `${beats}拍`;
}

// 音価ボタンのアイコン（音符の形）を SVG で描く。
// 音符記号（𝅗𝅥 等）はフォント側に無いことが多く豆腐になるため、図形として自前で描く。
// 拍数 → { open:符頭が白ヌキか, stem:符尾, flags:旗の数, dot:付点 }
const ED_DUR_SHAPES = {
  4:    { open: true,  stem: false, flags: 0, dot: false },
  3:    { open: true,  stem: true,  flags: 0, dot: true },
  2:    { open: true,  stem: true,  flags: 0, dot: false },
  1.5:  { open: false, stem: true,  flags: 0, dot: true },
  1:    { open: false, stem: true,  flags: 0, dot: false },
  0.75: { open: false, stem: true,  flags: 1, dot: true },
  0.5:  { open: false, stem: true,  flags: 1, dot: false },
  0.25: { open: false, stem: true,  flags: 2, dot: false },
};
function edDurIcon(beats) {
  const s = ED_DUR_SHAPES[beats];
  if (!s) return String(beats);
  const HX = 6.4, HY = 17.5;                       // 符頭の中心
  const parts = [];
  if (s.stem) parts.push(`<rect x="10.1" y="3" width="1.4" height="15" rx="0.5"/>`);
  for (let i = 0; i < s.flags; i++) {              // 旗は符尾の先から下へ。2本目は少し下にずらす
    const y = 3.4 + i * 4.2;
    parts.push(`<path d="M11.3 ${y} q4.6 2.4 3.6 6.6 q-0.6-3.4-3.6-4.6z"/>`);
  }
  parts.push(s.open
    ? `<ellipse cx="${HX}" cy="${HY}" rx="4.5" ry="3.1" fill="none" stroke="currentColor" stroke-width="1.5" transform="rotate(-22 ${HX} ${HY})"/>`
    : `<ellipse cx="${HX}" cy="${HY}" rx="4.5" ry="3.1" transform="rotate(-22 ${HX} ${HY})"/>`);
  if (s.dot) parts.push(`<circle cx="14.2" cy="${HY}" r="1.2"/>`);
  return `<svg class="ed-dur-icon" viewBox="0 0 18 22" width="18" height="22" aria-hidden="true"
    fill="currentColor">${parts.join("")}</svg>`;
}

// 休符マーク（4分休符のかたち）を SVG で描く。休符記号もフォント依存で豆腐になるため自前描画。
// 上のジグザグ（右下→左下→右下）＋下端のフックで4分休符に見せる。
// 休符のアイコン。音価ごとに形が違う（全休符＝線から下がる四角、2分＝線に乗る四角、
// 4分＝ジグザグ、8分以降＝斜めの棒に旗の数だけ玉）。付点は右に点を添える。
function edRestIcon(beats) {
  const b = beats == null ? 1 : beats;
  const sh = ED_DUR_SHAPES[b];
  const dotted = !!(sh && sh.dot);
  const base = dotted ? (b * 2) / 3 : b;             // 付点を外した基準の音価
  const dot = dotted ? '<circle cx="15.2" cy="11" r="1.15" fill="currentColor"/>' : "";
  let body;
  if (base >= 4) body = '<rect x="3.5" y="8" width="9.5" height="4.4" fill="currentColor"/><path d="M2.5 8h11.5" stroke="currentColor" stroke-width="1"/>';
  else if (base >= 2) body = '<rect x="3.5" y="8.4" width="9.5" height="4.4" fill="currentColor"/><path d="M2.5 12.8h11.5" stroke="currentColor" stroke-width="1"/>';
  else if (base >= 1) body = '<path d="M6 3.5 L10.6 8 L7.2 10.6 L10.8 14.2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"/>' +
    '<path d="M10.8 14.2 q-4.2 -1.1 -2.9 2.7 q2.2 -2.7 3.7 0.6 l-0.8 0.8 q-1.6 -2.4 -3.4 -1 z" fill="currentColor"/>';
  else {
    // 8分・16分：斜めの棒に、旗の数だけ玉を付ける
    const flags = base >= 0.5 ? 1 : 2;
    let f = '<path d="M11.4 5.4 L6.4 17.6" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>';
    for (let i = 0; i < flags; i++) {
      const cy = 6.6 + i * 4.6;
      f += `<circle cx="7.9" cy="${cy}" r="1.7" fill="currentColor"/>` +
           `<path d="M7.9 ${cy} q2.6 -1.4 3.2 -1.2" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>`;
    }
    body = f;
  }
  return `<svg class="ed-dur-icon" viewBox="0 0 18 22" width="18" height="22" aria-hidden="true">${body}${dot}</svg>`;
}

// コードパレットの種類一覧。用途ごとのグループに分けて表示する。
// music.js に型を足したのにここへ書き忘れて選べない、という取りこぼしが起きないよう、
// どのグループにも入らなかった型は末尾の「その他」へ自動で回す（下の edChordTypeGroups）。
const ED_CHORD_GROUPS = [
  ["三和音", ["maj", "min", "dim", "aug", "sus4", "sus2", "five", "majb5"]],
  ["四和音", ["maj7", "min7", "dom7", "m7b5", "dim7", "mM7", "six", "m6", "dom7sus4", "dimM7"]],
  ["付加音", ["add9", "madd9", "add11", "madd11", "sixnine", "m6nine", "m7add11"]],
  ["テンション", ["dom9", "maj9", "min9", "mM9", "dom11", "min11", "dom13", "maj13", "min13", "dom9sus4", "dom13sus4"]],
  ["オルタード", ["dom7b9", "dom7s9", "dom7s11", "dom7b13", "dom7alt", "dom7b5", "dom7s5", "dom9b5", "dom9s5", "min9b5"]],
  ["リディアン系", ["maj7s11", "maj9s11", "maj7b5", "maj7s5", "maj9s5"]],
  ["ヴォイシング", ["quartal"]],
];
// グループ定義を CHORD_TYPES と突き合わせ、未分類の型を「その他」にまとめて返す。
function edChordTypeGroups() {
  const seen = new Set();
  const groups = ED_CHORD_GROUPS.map(([name, keys]) => {
    const ks = keys.filter((k) => CHORD_TYPES[k] && !seen.has(k));
    ks.forEach((k) => seen.add(k));
    return [name, ks];
  }).filter(([, ks]) => ks.length);
  const rest = Object.keys(CHORD_TYPES).filter((k) => !seen.has(k));
  if (rest.length) groups.push(["その他", rest]);
  return groups;
}
// 平らな一覧（互換用。転回形の選択肢などが参照する）
const ED_CHORD_TYPES = edChordTypeGroups().flatMap(([, ks]) => ks);

class EditorMode {
  constructor(piano) {
    this.piano = piano;
    this.song = null;
    // カーソルは「キャレット」1つだけ。caret = i は『i 番目の手前に入れる』を意味し、
    // 0〜配列長 の範囲を取る（テキスト編集のキャレットと同じ考え方）。
    // 編集対象の音符はキャレットの左＝ caret-1 ＝「いま入れた音符」。
    // これで「選択」と「入力位置」という2つのカーソルが1つに統合され、
    // 「どこに入るのか分からない」「先頭に入れられない」が同時に解消する。
    this.curBeats = 1;           // 入力する音価（拍）。選択で勝手に書き換えない「ペン」の設定。
    this.curTup = null;          // 入力中の連符（null=連符にしない）。{num, den}
    // 鍵盤で弾いた音を楽譜に入れるか。オフなら音が鳴るだけ＝試し弾き。
    // 「入れずに音だけ確かめたい」場面が多いので、モードではなく1つのトグルで切り替える。
    this.kbdInput = true;
    this._live = null;           // 押鍵中に作っている音符 { mode:"insert"|"edit", track, idx }
    // パレットで光るのは「次に置くもの」1 つだけ。長さ(curBeats)と、音符か休符か(curRest)で決まる
    this.curRest = false;
    this.track = 0;              // 入力先パートの番号
    this.voice = 0;              // 入力先の声部（0=上・符幹上向き / 1=下・符幹下向き）
    this.playCtl = null;
    this.active = false;
    this.host = null;
    this.undoStack = [];         // 編集前スナップショットの履歴（Ctrl+Z）
    this.redoStack = [];

    this.songListEl = document.getElementById("ed-song-list");
    this.restoreEl = document.getElementById("ed-restore");
    this.restoreLabel = document.getElementById("ed-restore-label");
    this.lastDeleted = null;     // 直近に削除した曲（「元に戻す」用）
    this.titleInput = document.getElementById("ed-title");
    this.keySel = document.getElementById("ed-key");
    this.bpmLabel = document.getElementById("ed-bpm-label");
    this.modeSel = document.getElementById("ed-mode");       // 長調 / 短調
    this.timeSigSel = document.getElementById("ed-timesig");  // 拍子
    this.staffEl = document.getElementById("ed-staff");
    this.rollEl = document.getElementById("ed-roll");
    // ロール表示ではパート札（楽譜の中）に手が届かないので、入力先はここから選ぶ
    this.partSel = document.getElementById("ed-part-sel");
    if (this.partSel) this.partSel.addEventListener("change", () => this.setTrack(parseInt(this.partSel.value, 10) || 0));
    this.view = "roll";                  // 編集はロール、楽譜は見るだけ
    this.statusEl = document.getElementById("ed-status");

    // キー（調号）の選択肢。長調/短調は別セレクトなので、ここは主音だけ。
    this.refreshKeyOptions();
    // 拍子の選択肢
    Object.entries(ED_TIME_SIGS).forEach(([k, v]) => {
      const o = document.createElement("option");
      o.value = k; o.textContent = v.label;
      this.timeSigSel.appendChild(o);
    });
    // 音価パレット
    const dursEl = document.getElementById("ed-durs");
    this.durBtns = ED_DURS.map(([beats, label], i) => {
      const b = document.createElement("button");
      b.className = "bbtn ed-dur-btn" + (beats === this.curBeats ? " active" : "");
      b.dataset.beats = beats;
      b.innerHTML = edDurIcon(beats);
      // 並び順＝数字キーの番号。ショートカットを見つけられるように title に出す。
      b.title = `音価: ${label}音符（${beats}拍） — ${i + 1} キー`;
      b.addEventListener("click", () => { this.curRest = false; this.setDur(beats); });
      dursEl.appendChild(b);
      return b;
    });
    // 音価パレットは楽譜へドラッグして置ける（ボタンで「置く」より、
    // どこへ何を置くかが一度の操作で決まるので分かりやすい）。

    // 休符も音価ごとに用意して、同じようにドラッグで置けるようにする。
    // 「今の音価の休符」1つだけだと、音価を切り替えてから置く二度手間になる。
    const restsEl = document.getElementById("ed-rests");
    this.restBtns = [];
    if (restsEl) ED_DURS.forEach(([beats, label]) => {
      const b = document.createElement("button");
      b.className = "bbtn ed-rest-btn";
      b.dataset.beats = beats;
      b.dataset.rest = "1";
      b.innerHTML = edRestIcon(beats);
      b.title = `休符: ${label}休符（${beats}拍） — 楽譜へドラッグ、またはクリックで入力位置へ（X キーでも置けます）`;
      // 休符はその音価で「置く」操作。ペンは合わせるが、直前の音符の長さは変えない。
      b.addEventListener("click", () => { this.curRest = true; this.setDur(beats, false); this.addRest(); });
      restsEl.appendChild(b);
      this.restBtns.push(b);
    });

    const partAdd = document.getElementById("ed-part-add");
    if (partAdd) partAdd.addEventListener("click", () => this.addPart());

    // 楽譜に入力するか / 試し弾きか
    this.kbdInputBtn = document.getElementById("kbd-input");
    if (this.kbdInputBtn) {
      try { this.kbdInput = localStorage.getItem("piano-kbd-input") !== "0"; } catch (e) {}
      this.kbdInputBtn.addEventListener("click", () => this.setKbdInput(!this.kbdInput));
      this.applyKbdInput();
    }

    // 連符（3・5・6・7）。選ぶと、以降に入れる音符がその連符になる。
    const tupEl = document.getElementById("ed-tuplet");
    if (tupEl) {
      this.tupBtns = [];
      const mk = (label, tup, title) => {
        const b = document.createElement("button");
        b.className = "bbtn";
        b.textContent = label;
        b.title = title;
        b.dataset.tup = tup ? String(tup.num) : "";
        b.addEventListener("click", () => this.setTuplet(tup));
        tupEl.appendChild(b);
        this.tupBtns.push(b);
      };
      mk("なし", null, "連符にしない");
      ED_TUPLETS.forEach((t) => mk(String(t.num), t, `${t.label}（${t.num}個を${t.den}個ぶんの長さに詰める）`));
    }

    // コードパレット（ルート/種類選択・ダイアトニック・進行）
    this.chordOct = 4;
    this.setupChordPalette();

    // 曲の管理（一覧はクリックで開く。削除は各行のゴミ箱アイコン → deleteSong(id)）
    document.getElementById("ed-new").addEventListener("click", () => this.newSong());
    document.getElementById("ed-restore-btn").addEventListener("click", () => this.restoreDeleted());

    // エクスポート（各曲の行の下向き矢印アイコン）／ インポート
    const importBtn = document.getElementById("ed-import");
    this.importFileEl = document.getElementById("ed-import-file");
    if (importBtn && this.importFileEl) {
      importBtn.addEventListener("click", () => this.importFileEl.click());
      this.importFileEl.addEventListener("change", () => {
        const f = this.importFileEl.files && this.importFileEl.files[0];
        if (f) this.importFromFile(f);
        this.importFileEl.value = "";     // 同じファイルを再選択できるようにリセット
      });
    }
    this.titleInput.addEventListener("input", () => {
      if (!this.song) return;
      this.song.title = this.titleInput.value.trim() || "無題の楽譜";
      this.save();
      const t = this.songListEl.querySelector(`.ed-song-item[data-id="${this.song.id}"] .ed-song-title`);
      if (t) t.textContent = this.song.title;
    });
    this.keySel.addEventListener("change", () => {
      if (!this.song) return;
      this.pushUndo();
      this.song.tonicPc = parseInt(this.keySel.value, 10) || 0;
      if (this.chordRootSel) this.chordRootSel.value = String(this.song.tonicPc);
      this.save(); this.render();
    });
    // 長調 / 短調。調号（＝主音の綴り）とダイアトニックコードの並びが変わる。
    this.modeSel.addEventListener("change", () => {
      if (!this.song) return;
      this.pushUndo();
      this.song.mode = this.modeSel.value === "minor" ? "minor" : "major";
      this.refreshKeyOptions();
      this.save(); this.render();
    });
    // 拍子。小節線の位置が変わるので描き直す。
    this.timeSigSel.addEventListener("change", () => {
      if (!this.song) return;
      this.pushUndo();
      this.song.timeSig = ED_TIME_SIGS[this.timeSigSel.value] ? this.timeSigSel.value : "4/4";
      this.save(); this.render();
    });
    // テンポはステッパー（±5）。スライダーだと目的の値に合わせにくく、数値も読み取りにくい。
    const stepBpm = (d) => {
      if (!this.song) return;
      this.song.bpm = Math.max(30, Math.min(300, (this.song.bpm || 110) + d));
      this.bpmLabel.textContent = String(this.song.bpm);
      this.save();
      if (window.appSyncMetroBpm) window.appSyncMetroBpm();
    };
    const bd = document.getElementById("ed-bpm-down");
    const bu = document.getElementById("ed-bpm-up");
    if (bd) bd.addEventListener("click", () => stepBpm(-5));
    if (bu) bu.addEventListener("click", () => stepBpm(5));

    // 編集ボタン
    this.undoBtn = document.getElementById("ed-undo");
    this.redoBtn = document.getElementById("ed-redo");
    this.undoBtn.addEventListener("click", () => this.undo());
    this.redoBtn.addEventListener("click", () => this.redo());

    // 再生
    document.getElementById("ed-play").addEventListener("click", () => this.play());
    document.getElementById("ed-stop").addEventListener("click", () => this.stopPlay());

    // 表示の切り替え。編集はロール側だけで、楽譜は組み上がりを見るためのもの。
    [["ed-view-roll", "roll"], ["ed-view-score", "score"]].forEach(([id, v]) => {
      const b = document.getElementById(id);
      if (b) b.addEventListener("click", () => this.setView(v));
    });
    // キーボードショートカット（エディタ表示中のみ）
    window.addEventListener("keydown", (e) => this.onKeydown(e));
    document.addEventListener("click", () => this.closePartPop());
  }

  // ウィンドウ幅の変化に合わせて段組みを引き直す（main.js から呼ばれる）
  onResize() {
    if (this.song) this.render();
  }

  // ---- 曲の管理 ----
  // ロール側を直接いじったときは、記譜のつなぎを捨てて書き戻しを止める
  save() { if (this.song) ScoreLibrary.save(this.song); }

  // ---- アンドゥ/リドゥ ----
  // 編集操作の直前に snapshot を積む。タイトル・テンポの変更は対象外
  // （restore 時に現在の値を引き継ぎ、音符編集の取り消しで巻き戻らないようにする）。
  snapshot() {
    return { song: JSON.parse(JSON.stringify(this.song)), track: this.track, at: this.roll ? this.roll.at : 0 };
  }

  pushUndo() {
    if (!this.song) return;
    this.undoStack.push(this.snapshot());
    if (this.undoStack.length > 100) this.undoStack.shift();
    this.redoStack.length = 0;
    this.updateUndoBtns();
  }

  restore(snap) {
    snap.song.title = this.song.title;
    snap.song.bpm = this.song.bpm;
    this.song = snap.song;
    // 戻す前の記譜のキャッシュを捨てる。残したまま save すると、それをロールへ
    // 書き戻してしまい、undo が打ち消される。ロールの選択も別物になるので外す。
    if (this.roll) { this.roll.sel = new Set(); this.roll.setAt(snap.at || 0); }
    if (snap.track) this.track = snap.track;
    this.save();
    this.keySel.value = String(this.song.tonicPc || 0);
    this.render();
    this.updateUndoBtns();
  }

  undo() {
    if (!this.undoStack.length || !this.song) return;
    this.redoStack.push(this.snapshot());
    this.restore(this.undoStack.pop());
  }

  redo() {
    if (!this.redoStack.length || !this.song) return;
    this.undoStack.push(this.snapshot());
    this.restore(this.redoStack.pop());
  }

  updateUndoBtns() {
    if (this.undoBtn) this.undoBtn.disabled = !this.undoStack.length;
    if (this.redoBtn) this.redoBtn.disabled = !this.redoStack.length;
  }

  // 選択中・編集した音を耳で確認できるよう短く試聴する
  // 試聴は「そのパートの楽器」で鳴らす（見た目と音が一致する）。
  audition(n, partIdx) {
    if (edIsRest(n) || !this.piano.ready) return;
    const pt = this.song && this.song.parts[partIdx == null ? this.track : partIdx];
    this.piano.playTonesOn((pt && pt.inst) || "piano", n.midis.map(midiToName), 0.35, 0.85);
  }

  // 楽譜ライブラリの一覧（左レール）を描き直す。開いている曲をハイライト。
  refreshSongList() {
    if (!this.songListEl) return;
    this.songListEl.innerHTML = "";
    const list = ScoreLibrary.list();
    if (!list.length) {
      const p = document.createElement("p");
      p.className = "ed-empty";
      p.textContent = "楽譜がまだありません。「＋ 新規」から作成できます。";
      this.songListEl.appendChild(p);
      return;
    }
    const sum = (arr) => (arr || []).reduce((x, n) => x + (n.beats || 0), 0);
    list.forEach((s) => {
      const item = document.createElement("div");
      item.className = "ed-song-item" + (this.song && s.id === this.song.id ? " active" : "");
      item.dataset.id = s.id;
      const main = document.createElement("div");
      main.className = "ed-song-main";
      const t = document.createElement("span");
      t.className = "ed-song-title";
      t.textContent = s.title || "無題の楽譜";
      const end = (pt) => (pt.roll || []).reduce((m, n) => Math.max(m, n.at + n.dur), 0);
      const bars = Math.max(1, Math.ceil(Math.max(0, ...(s.parts || []).map(end)) / edBarBeats(s)));
      const d = new Date(s.updatedAt || Date.now());
      const m = document.createElement("span");
      m.className = "ed-song-meta";
      m.textContent = `${bars}小節 ・ ${d.getMonth() + 1}/${d.getDate()} 更新`;
      main.appendChild(t); main.appendChild(m);
      const exp = document.createElement("button");
      exp.className = "ed-song-export";
      exp.title = "この楽譜をJSONで書き出し";
      exp.innerHTML = ICONS.svg("download", 14);
      exp.addEventListener("click", (e) => { e.stopPropagation(); this.exportSong(s.id); });
      const del = document.createElement("button");
      del.className = "ed-song-del";
      del.title = "この楽譜を削除";
      del.innerHTML = ICONS.svg("trash", 14);
      del.addEventListener("click", (e) => { e.stopPropagation(); this.deleteSong(s.id); });
      item.appendChild(main); item.appendChild(exp); item.appendChild(del);
      const open = () => { if (!this.song || this.song.id !== s.id) this.loadSong(s.id); };
      item.addEventListener("click", open);
      // Tabフォーカス→Enterでも開ける（フォーカス中はホバーレールが開いたままになる）
      item.tabIndex = 0;
      item.setAttribute("role", "button");
      item.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); open(); } });
      this.songListEl.appendChild(item);
    });
  }

  // 空のまま放置された「無題の楽譜」を自動で片付ける（一覧の散らかり防止）。
  // 削除したら true。
  cleanupIfEmpty(song) {
    if (!song) return false;
    const untitled = !song.title || song.title === "無題の楽譜";
    if (!untitled || (song.parts || []).some((pt) => pt.roll && pt.roll.length)) return false;
    ScoreLibrary.remove(song.id);
    return true;
  }

  loadSong(id) {
    this.stopPlay();
    const s = ScoreLibrary.get(id);
    if (!s) return;
    if (this.song && this.song.id !== s.id) this.cleanupIfEmpty(this.song);
    // 読み込みは必ず edSanitizeSong を通す。旧形式（treble/chord/bass）のパート化も、
    // 記譜の形（notes / notes2）からロールへの移行も、壊れた音符の正規化もそこが持つ。
    // 移行した形はそのまま保存し直す（次からは移行が走らない）。
    const clean = edSanitizeSong(s);
    const migrated = !clean || !Array.isArray(s.parts) || s.parts.some((pt) => pt && !Array.isArray(pt.roll));
    if (clean) { clean.id = s.id; clean.updatedAt = s.updatedAt; }
    const song = clean || { ...s, parts: [edNewPart("piano", "パート 1")] };
    delete song.treble; delete song.chord; delete song.bass;
    if (migrated) ScoreLibrary.save(song);
    this.song = song;
    this.track = 0;
    this.voice = 0;
    this.undoStack = []; this.redoStack = [];
    this.updateUndoBtns();
    this.titleInput.value = s.title || "";
    // 拍子・長短は後から足した項目なので、古いデータには無い。既定へ寄せてから反映する。
    s.mode = s.mode === "minor" ? "minor" : "major";
    s.timeSig = ED_TIME_SIGS[s.timeSig] ? s.timeSig : "4/4";
    this.modeSel.value = s.mode;
    this.timeSigSel.value = s.timeSig;
    this.refreshKeyOptions();
    this.keySel.value = String(s.tonicPc || 0);
    if (this.chordRootSel) this.chordRootSel.value = String(s.tonicPc || 0);   // コード欄の既定ルート＝主音
    const bpm = s.bpm || 110;
    this.bpmLabel.textContent = String(bpm);
    this.refreshSongList();
    this.setStaffScroll(0);   // 別の曲を開いたときは先頭から表示（編集時は render が位置を保つ）
    this.render();
  }

  newSong() {
    const song = ScoreLibrary.save({
      title: "無題の楽譜", tonicPc: this.piano.tonic || 0, mode: "major", timeSig: "4/4",
      bpm: 110,
      // 既定は「メロディ用のピアノ」1つ。伴奏が要ればパートを足す。
      parts: [{ ...edNewPart("piano", "メロディ"), clef: "treble" }],
    });
    this.loadSong(song.id);
  }

  // ---- エクスポート / インポート ----
  // 1曲を JSON ファイルに書き出す（共有・バックアップ・別ブラウザへの移行用）。
  // ライブラリと同じ形式（songs 配列）で1曲だけ入れるので、そのまま読み込みで取り込める。
  exportSong(id) {
    const song = ScoreLibrary.get(id);
    if (!song) return;
    const title = song.title || "無題の楽譜";
    const safe = title.replace(/[\\/:*?"<>|]+/g, "_").trim().slice(0, 60) || "楽譜";
    edDownloadJSON(
      { app: "PianoStudio", type: "scores", version: 1, exportedAt: new Date().toISOString(), songs: [song] },
      `${safe}.json`
    );
    this.flashStatus(`「${title}」を書き出しました`);
  }

  // JSONファイルを読み込んでライブラリに追加する。
  // 受け付ける形式: { songs:[...] } / 曲の配列 / 単一の曲オブジェクト。
  // 既存を壊さない安全側：常に新規IDで追加。内容が完全一致する曲は重複追加しない（再取り込み対策）。
  importFromFile(file) {
    const reader = new FileReader();
    reader.onload = () => {
      let parsed;
      try { parsed = JSON.parse(reader.result); }
      catch (e) { alert("読み込めませんでした：JSONとして解釈できないファイルです。"); return; }
      let raw = [];
      if (Array.isArray(parsed)) raw = parsed;
      else if (parsed && Array.isArray(parsed.songs)) raw = parsed.songs;
      else if (parsed && typeof parsed === "object") raw = [parsed];   // 単一曲
      const key = (s) => JSON.stringify([s.title, s.tonicPc, s.bpm, s.treble, s.chord, s.bass]);
      const seen = new Set(ScoreLibrary.list().map((s) => key(edSanitizeSong(s) || s)));
      let added = 0, last = null, skipped = 0;
      raw.forEach((r) => {
        const song = edSanitizeSong(r);
        if (!song) { skipped++; return; }
        const k = key(song);
        if (seen.has(k)) { skipped++; return; }      // 内容が同じ曲は重複追加しない
        seen.add(k);
        last = ScoreLibrary.save({ ...song });        // 新規IDで追加
        added++;
      });
      if (!added) {
        this.refreshSongList();
        alert(skipped ? "追加された楽譜はありません（同じ内容の曲は取り込み済みです）。" : "楽譜が見つかりませんでした。ファイル形式を確認してください。");
        return;
      }
      this.refreshSongList();
      if (last) this.loadSong(last.id);              // 取り込んだ曲を開く
      this.flashStatus(`${added}曲を読み込みました${skipped ? `（${skipped}曲はスキップ）` : ""}`);
    };
    reader.onerror = () => alert("ファイルの読み込みに失敗しました。");
    reader.readAsText(file);
  }

  // ステータス行に一時的なメッセージを出す（数秒後、通常表示へ戻す）。
  flashStatus(msg) {
    if (!this.statusEl) return;
    this.statusEl.textContent = msg;
    clearTimeout(this._flashT);
    this._flashT = setTimeout(() => this.updateStatus(), 4000);
  }

  deleteSong(id) {
    const s = ScoreLibrary.get(id);
    if (!s) return;
    if (!confirm(`「${s.title || "無題の楽譜"}」を削除しますか？`)) return;
    ScoreLibrary.remove(s.id);
    this.showRestore(s);
    if (this.song && this.song.id === s.id) {
      this.song = null;
      const first = ScoreLibrary.list()[0];
      if (first) this.loadSong(first.id); else this.newSong();
    } else {
      this.refreshSongList();
    }
  }

  // 削除直後の復元バー。しばらくすると自動で消える。
  showRestore(song) {
    this.lastDeleted = song;
    if (!this.restoreEl) return;
    this.restoreLabel.textContent = `「${song.title || "無題の楽譜"}」を削除しました`;
    this.restoreEl.hidden = false;
    clearTimeout(this._restoreT);
    this._restoreT = setTimeout(() => { this.restoreEl.hidden = true; this.lastDeleted = null; }, 15000);
  }

  restoreDeleted() {
    if (!this.lastDeleted) return;
    const s = ScoreLibrary.save(this.lastDeleted);
    this.lastDeleted = null;
    clearTimeout(this._restoreT);
    if (this.restoreEl) this.restoreEl.hidden = true;
    this.loadSong(s.id);
  }

  // ロールを見ていて、操作できる状態か
  onRoll() { return this.view === "roll" && !!this.roll; }

  // 編集はロール、楽譜は組み上がりを見るだけ。切り替えても持っているデータは 1 つ。
  setView(v) {
    this.view = v === "score" ? "score" : "roll";
    const roll = this.view === "roll";
    if (this.rollEl) this.rollEl.hidden = !roll;
    if (this.staffEl) this.staffEl.hidden = roll;
    const btn = (id, on) => {
      const b = document.getElementById(id);
      if (b) { b.classList.toggle("active", on); b.setAttribute("aria-pressed", on ? "true" : "false"); }
    };
    btn("ed-view-roll", roll);
    btn("ed-view-score", !roll);
    this.render();
  }

  // ---- 描画 ----
  render() {
    this.stopPlay();
    // 音符を1つ足すたびに楽譜を作り直すが、スクロール位置は保つ（作り直しで先頭へ戻ると
    // 「上からスクロールし直す」ちらつきになるため）。作り直し前の位置を控えて即座に復元する。
    const prevScroll = this.staffEl.scrollTop;
    this.staffEl.innerHTML = "";
    this.host = null;
    this.refreshChordRootMarks();   // ダイアトニックチップを現在のキーに追従
    if (!this.song) { this.renderRoll(); this.updateStatus(); return; }
    const host = renderSongStaff(this.song, this.staffEl.clientWidth || 700);
    host.classList.add("editable");
    this.host = host;
    this.staffEl.appendChild(host);
    this.setStaffScroll(prevScroll);   // 直前のスクロール位置を復元（アニメーションなし）
    this.renderRoll();
    this.renderPartTags();
    this.refreshPartSel();
    this.updateStatus();
  }

  // 入力先パートの選択肢を、いまの曲に合わせて作り直す。
  refreshPartSel() {
    if (!this.partSel || !this.song) return;
    const parts = this.song.parts || [];
    this.partSel.innerHTML = "";
    parts.forEach((pt, i) => {
      const o = document.createElement("option");
      o.value = i; o.textContent = pt.name || ("パート " + (i + 1));
      this.partSel.appendChild(o);
    });
    this.partSel.value = String(Math.min(this.track, parts.length - 1));
  }

  // ロールを描き直す（表示していないときは触らない）。
  renderRoll() {
    if (!this.rollEl || this.view !== "roll") return;
    if (!this.roll) this.roll = new RollEditor(this.rollEl, this);
    const left = this.rollEl.scrollLeft, top = this.rollEl.scrollTop;
    this.roll.render();
    // 初回はロールが自分で真ん中へ寄せる。そこへ元の位置（0）を戻すと打ち消してしまう。
    if (!this.roll.first) { this.rollEl.scrollLeft = left; this.rollEl.scrollTop = top; }
  }

  // #ed-staff のスクロール位置を「アニメーションなし」で設定する。
  // CSS の scroll-behavior に関係なく即座に動かし、編集中のちらつき（滑らか復元）を防ぐ。
  setStaffScroll(top) {
    const prev = this.staffEl.style.scrollBehavior;
    this.staffEl.style.scrollBehavior = "auto";
    this.staffEl.scrollTop = top;
    this.staffEl.style.scrollBehavior = prev;
  }

  // 選択中の音符が #ed-staff のスクロール範囲外にあれば見える位置まで送る（アニメーションなし）
  // 一文の羅列をやめ、ラベル付きの要素に分ける（小節数・入力先・音価・入力位置）。
  updateStatus() {
    if (!this.statusEl) return;
    if (!this.song) { this.statusEl.innerHTML = ""; return; }
    const bb = edBarBeats(this.song);
    const end = (pt) => (pt.roll || []).reduce((m, n) => Math.max(m, n.at + n.dur), 0);
    const bars = Math.max(1, Math.ceil(Math.max(0, ...(this.song.parts || []).map(end)) / bb));
    const beat = this.roll ? this.roll.at : 0;
    const pos = `${Math.floor(beat / bb) + 1}小節 ${(beat % bb) + 1}拍目`;
    const cell = (label, value, mod) =>
      `<span class="ed-stat${mod ? " " + mod : ""}"><span class="ed-stat-k">${label}</span>` +
      `<span class="ed-stat-v">${value}</span></span>`;
    this.statusEl.innerHTML =
      cell("長さ", `${bars} 小節`) +
      cell("入力先", this.partName(this.track)) +
      cell("音価", edDurName(this.curBeats) + (this.curTup ? `・${this.curTup.num}連符` : "")) +
      cell("入力位置", pos, "ed-stat-caret");
  }

  // キーの選択肢を長調/短調に合わせて作り直す（主音の綴りが変わる: A♭ / G♯ など）。
  // 長調・短調の語は隣の modeSel が持つ。同じ箱に並ぶので、ここで繰り返すと「C 長調 長調」になる。
  refreshKeyOptions() {
    const minor = this.song ? this.song.mode === "minor" : (this.modeSel && this.modeSel.value === "minor");
    const cur = this.keySel.value;
    this.keySel.innerHTML = "";
    for (let pc = 0; pc < 12; pc++) {
      const o = document.createElement("option");
      o.value = pc;
      o.textContent = minor ? String(MINOR_KEY[pc]).replace(/m$/, "") : MAJOR_KEY[pc];
      this.keySel.appendChild(o);
    }
    this.keySel.value = cur || String((this.song && this.song.tonicPc) || 0);
  }

  // 選択中の音符にアーティキュレーション（スタッカート等）を付け外しする。
  // 選択中の音符に強弱記号を付け外しする（その音符から先の強さの指示）。
  // 和音の構成音を「そのコードとしての正しい綴り」にする。
  // コードが判定できたときは spellChord の度数ベースの綴り（Bdim7 → B D F A♭）を使い、
  // 判定できない音はキー基準の綴りにフォールバックする。
  spellTones(midis, parts, tonic) {
    let byPc = null;
    if (parts) {
      const rootName = this.pcNameInKey(parts.rootPc, tonic);
      byPc = new Map();
      spellChord(rootName, parts.typeKey, 4).forEach((nm) => {
        const m = nm.match(/^([A-G](?:##|bb|#|b)?)(-?\d+)$/);
        if (!m) return;
        const pc = ((LETTER_PC[m[1][0]] + (m[1].match(/#/g) || []).length - (m[1].match(/b/g) || []).length) % 12 + 12) % 12;
        if (!byPc.has(pc)) byPc.set(pc, m[1]);
      });
    }
    return midis.map((m) => {
      const nm = byPc && byPc.get(pitchClass(m));
      return nm ? nm + (Math.floor(m / 12) - 1) : spellInKey(m, tonic);
    });
  }

  // 選択中の音符・和音を「主役」として大きく見せる（自由演奏の推定コード表示と同じ考え方）。
  // ---- 編集操作 ----
  // 段を切り替える。キャレットはその段の末尾へ（＝続きから書ける）。
  setTrack(track, voice) {
    if (!this.song || !this.song.parts[track]) return;
    const v = voice == null ? this.voice || 0 : voice;
    if (this.track !== track || (this.voice || 0) !== v) {
      this.track = track;
      this.voice = v;                       // 声部が変わればキャレットも別の列になる
    }
    this.syncKeyboardInstrument();
  }

  // 下の鍵盤を「いま選んでいるパートの楽器」に合わせる。
  // 弾いた音がそのままそのパートに入るので、音も一致していないと分かりにくい。
  syncKeyboardInstrument() {
    const pt = this.curPart();
    if (!pt || !this.active) return;
    if (this.piano.instrument === pt.inst) return;
    this.piano.setInstrument(pt.inst);
  }

  // ---- トラック（段）の拍位置ヘルパ ----
  // パート番号 → 音符列 / 名前
  // 音符の配列。声部を省くと「いま編集している声部」。
  // 既存の編集処理はすべてこの 1 本の配列を相手にしているので、ここだけで声部が切り替わる。
  partName(i) { const pt = this.song && this.song.parts[i]; return (pt && pt.name) || "—"; }
  curPart() { return (this.song && this.song.parts[this.track]) || null; }

  // ---- パート（楽器ごとの段）の管理 ----
  // パートを1つ足す。楽器は「まだ使っていないもの」を優先して選ぶ
  // （同じ楽器を2つ足すのも普通なので、埋まっていたらピアノに戻す）。
  addPart() {
    if (!this.song) return;
    if (this.song.parts.length >= ED_MAX_PARTS) return;
    const used = new Set(this.song.parts.map((p) => p.inst));
    const inst = PART_INSTRUMENTS.find((k) => !used.has(k)) || "piano";
    this.pushUndo();
    const part = edNewPart(inst);
    // 同じ名前が並ぶと選びにくいので連番を添える
    const same = this.song.parts.filter((p) => p.name.startsWith(part.name)).length;
    if (same) part.name = `${part.name} ${same + 1}`;
    this.song.parts.push(part);
    this.track = this.song.parts.length - 1;
    this.save(); this.render();
  }

  removePart(i) {
    if (!this.song || this.song.parts.length <= 1) return;   // 最低1パートは残す
    this.pushUndo();
    this.song.parts.splice(i, 1);
    if (this.track >= this.song.parts.length) this.track = this.song.parts.length - 1;
    this.save(); this.render();
  }

  // パートの属性（名前・楽器・音部記号）を変える。楽器を変えたら音部記号も既定へ合わせる。
  setPartProp(i, key, value) {
    const pt = this.song && this.song.parts[i];
    if (!pt) return;
    this.pushUndo();
    if (key === "inst" && INSTRUMENTS[value]) {
      pt.inst = value;
      pt.clef = instClef(value);                       // 楽器を変えたら音部記号も自然な既定に
      if (!pt._renamed) pt.name = instLabel(value);    // 名前を手で変えていなければ楽器名に追従
      if (i === this.track) this.syncKeyboardInstrument();   // 選択中パートなら鍵盤の音も変える
    } else if (key === "clef" && ED_CLEFS[value]) {
      pt.clef = value;
    } else if (key === "name") {
      pt.name = String(value).slice(0, 24) || instLabel(pt.inst);
      pt._renamed = true;
    }
    this.save(); this.render();
  }

  // パートを1つ上/下へ動かす（段の並び順＝譜表の上下）
  movePart(i, d) {
    if (!this.song) return;
    const j = i + d;
    const parts = this.song.parts;
    if (j < 0 || j >= parts.length) return;
    this.pushUndo();
    [parts[i], parts[j]] = [parts[j], parts[i]];
    if (this.track === i) this.track = j; else if (this.track === j) this.track = i;
    this.save(); this.render();
  }

  // 各段の左に「どの楽器の段か」の札を重ねる。
  // 楽器や音部記号のセレクトは常設しない（普段は触らないので）。札をクリックすると
  // 入力先がその段に変わり、もう一度クリック（または⋯）で設定のポップオーバーが開く。
  // ---- SVG のユーザー座標 ⇄ 画面座標 ----
  // 楽譜の SVG は viewBox を持ち、コンテナ幅に合わせて拡大縮小・平行移動される。
  // _staveBoxes の値はユーザー座標なので、そのまま px として使うと下の段ほど大きくずれる。
  // 変換は getScreenCTM に任せる（viewBox・preserveAspectRatio の効果まで含まれる）。
  _svgCtm() {
    const host = this.host;
    const svg = host && host.querySelector("svg");
    if (!svg || !svg.getScreenCTM) return null;
    const m = svg.getScreenCTM();
    if (!m) return null;
    return { svg, m, hostTop: host.getBoundingClientRect().top };
  }

  // ユーザー座標 y → host 内の CSS ピクセル
  svgYToHost(y) {
    const c = this._svgCtm();
    if (!c) return y;
    const pt = c.svg.createSVGPoint();
    pt.x = 0; pt.y = y;
    return pt.matrixTransform(c.m).y - c.hostTop;
  }

  // ユーザー座標での長さ → CSS ピクセルでの長さ（縦の倍率だけ掛ける）
  svgLenToHost(h) {
    const c = this._svgCtm();
    return c ? h * c.m.d : h;
  }

  // 画面座標 (clientY) → SVG のユーザー座標 y
  clientYToSvg(clientY) {
    const c = this._svgCtm();
    if (!c) return clientY;
    const pt = c.svg.createSVGPoint();
    pt.x = 0; pt.y = clientY;
    return pt.matrixTransform(c.m.inverse()).y;
  }

  // 各段の左に「どの楽器の段か」の札を出す。
  //
  // 札は楽譜(host)の中に入れて、譜面と同じ座標系に置く。以前は楽譜の外側に浮かせて
  // スクロール量を手で足していたため、スクロールすると札だけツールバーの上まで
  // はみ出していた。中に入れれば譜面と一緒にスクロールするので、ずれようがない。
  // 場所は host の左パディング（ED_PART_GUTTER）で確保する＝譜面には重ならない。
  renderPartTags() {
    this.closePartPop();
    const host = this.host;
    const parts = (this.song && this.song.parts) || [];
    if (!host || !host._staveBoxes || !parts.length) return;
    host.style.position = "relative";
    host.querySelectorAll(".ed-part-tag").forEach((e) => e.remove());
    host._staveBoxes.forEach((bx) => {
      const pt = parts[bx.part];
      if (!pt) return;
      const tag = document.createElement("button");
      tag.type = "button";
      tag.className = "ed-part-tag" + (bx.part === this.track ? " active" : "");
      tag.dataset.part = String(bx.part);
      // 2段目以降のシステムでは略称にする（楽譜の慣習。横幅も食わない）
      const abbr = pt.name.length > 4 ? pt.name.slice(0, 3) + "…" : pt.name;
      tag.innerHTML = `<span class="ed-part-tag-name">${bx.row === 0 ? pt.name : abbr}</span>` +
        (bx.row === 0 ? `<span class="ed-part-tag-inst">${instLabel(pt.inst)}</span>` : "");
      tag.title = `${pt.name}（${instLabel(pt.inst)}・${ED_CLEFS[pt.clef]}）
クリックで入力先に／もう一度クリックで設定`;
      tag.style.top = this.svgYToHost(bx.top) + "px";
      tag.style.height = Math.max(20, this.svgLenToHost(bx.bot - bx.top)) + "px";
      tag.addEventListener("click", (e) => {
        e.stopPropagation();
        if (this.track !== bx.part) { this.closePartPop(); this.setTrack(bx.part); return; }
        if (this._partPopFor === bx.part) this.closePartPop();
        else this.openPartPop(bx.part, tag);
      });
      host.appendChild(tag);
    });
  }

  closePartPop() {
    if (this._partPop) { this._partPop.remove(); this._partPop = null; }
    this._partPopFor = null;
  }

  // パートの設定（名前・楽器・音部記号・並べ替え・削除）。常設せず、札から開く。
  openPartPop(i, anchor) {
    this.closePartPop();
    const pt = this.song && this.song.parts[i];
    if (!pt) return;
    const pop = document.createElement("div");
    pop.className = "ed-part-pop";
    pop.addEventListener("click", (e) => e.stopPropagation());

    // 名前はテキスト欄、楽器と音部記号はセレクト。セレクトは札を箱の中へ入れる（.selbox）ので、
    // 上に札を積む .ed-part-pop-row とは組み立てが違う。
    const row = (label, el) => {
      const isSel = el.tagName === "SELECT";
      const r = document.createElement("label");
      r.className = isSel ? "selbox sm" : "ed-part-pop-row";
      const t = document.createElement("span");
      if (isSel) t.className = "selcap";
      t.textContent = label;
      r.appendChild(t);
      r.appendChild(isSel ? selSlot(el) : el);
      pop.appendChild(r);
      return el;
    };
    const name = document.createElement("input");
    name.type = "text"; name.value = pt.name; name.maxLength = 24;
    name.addEventListener("change", () => this.setPartProp(i, "name", name.value));
    row("名前", name);

    const inst = document.createElement("select");
    PART_INSTRUMENTS.forEach((k) => {
      const o = document.createElement("option");
      o.value = k; o.textContent = instLabel(k);
      inst.appendChild(o);
    });
    inst.value = pt.inst;
    inst.addEventListener("change", () => this.setPartProp(i, "inst", inst.value));
    row("楽器", inst);

    const clef = document.createElement("select");
    Object.entries(ED_CLEFS).forEach(([k, label]) => {
      const o = document.createElement("option");
      o.value = k; o.textContent = label;
      clef.appendChild(o);
    });
    clef.value = pt.clef;
    clef.addEventListener("change", () => this.setPartProp(i, "clef", clef.value));
    row("音部記号", clef);


    const tools = document.createElement("div");
    tools.className = "ed-part-pop-tools";
    const mk = (label, title, fn, disabled) => {
      const b = document.createElement("button");
      b.className = "seg-btn"; b.innerHTML = label; b.title = title; b.disabled = !!disabled;
      b.addEventListener("click", fn);
      tools.appendChild(b);
    };
    const n = this.song.parts.length;
    mk("↑", "1つ上の段へ", () => this.movePart(i, -1), i === 0);
    mk("↓", "1つ下の段へ", () => this.movePart(i, 1), i === n - 1);
    mk(ICONS.svg("trash", 13) + "削除", "このパートを削除", () => this.removePart(i), n <= 1);
    pop.appendChild(tools);

    this.host.appendChild(pop);
    pop.style.top = (parseFloat(anchor.style.top) || 0) + "px";
    // 楽譜の下端からはみ出す場合は上へ寄せる
    const hostH = this.host.scrollHeight || this.host.clientHeight;
    if (pop.offsetTop + pop.offsetHeight > hostH) pop.style.top = Math.max(0, hostH - pop.offsetHeight) + "px";
    this._partPop = pop;
    this._partPopFor = i;
    setTimeout(() => name.focus(), 0);
  }

  // 音価を1段ずつ動かす（ED_DURS の並び順。d>0 で短く、d<0 で長く）。
  stepDur(d) {
    const i = ED_DURS.findIndex(([b]) => Math.abs(b - this.curBeats) < 0.001);
    const at = i < 0 ? 4 : i;
    const next = ED_DURS[Math.max(0, Math.min(ED_DURS.length - 1, at + d))];
    if (next) this.setDur(next[0]);
  }

  // ---- 音価パレットからのドラッグで楽譜に置く ----
  // ボタンで「置く」より、どの段のどの高さに何を置くかが一度の操作で決まる。
  // 楽譜側のドロップ受け口を張る（render のたびに host が作り直されるので毎回張る）。
  // 画面座標 → 「どの段の・何番目の手前に・どの高さで」置くか。
  // 入力する連符を切り替える（null で解除）
  setTuplet(tup) {
    this.curTup = tup ? { num: tup.num, den: tup.den } : null;
    this.render();
  }

  // 曲全体の長さ（最も長い段の拍数）

  // arr の idx 番目の音符が始まる拍位置
  // ルート段（ヘ音記号）に置くための音高。A1〜G#3 のベース音域へオクターブを落とす。
  bassRegister(midi) {
    let m = midi;
    while (m >= 57) m -= 12;
    while (m < 33) m += 12;
    return m;
  }

  // 選択中の音符をコードとして解釈する材料をそろえる。
  // 和音は1つの音符の中で完結するようになった（以前は和音の段とルートの段に分かれていて、
  // 音符のコード名ラベルを付け直す。
  // 音価（ペン）を設定。選択中の音符があればその音符にも適用する。
  // 「選ぶ→ペンが変わる」という逆方向の暗黙変更は select() から外してあるので、
  // ここでの適用はユーザーが今まさにクリックした結果として予測できる。
  // applyToSel=false のときはペンの設定だけを変える（選択中の音符には触らない）。
  // 休符パレットのように「その音価で新しく置く」操作から呼ぶときに使う。
  setDur(beats) {
    this.curBeats = beats;      // これから置く音の長さ。既にある音はロールで伸ばす
    this.render();
  }

  // キャレットの位置に音符を挿入し、キャレットをその直後へ送る。
  // caret=0 なら先頭に入る＝「先頭に挿入できない」制約が無い。
  // 音を置くのはロール。記譜の「何番目」ではなく拍位置で決まる。
  insertAtCaret(note) {
    if (this.roll) {
      this.curRest = !!note.rest;
      if (note.rest) this.roll.setAt(this.roll.at + (note.beats || this.curBeats));
      else this.roll.insert(note.midis || [], note.beats, note.label ? { label: note.label } : null);
      return this.roll.at;
    }
    return this.insertAtCaretLegacy(note);
  }

  // 選んでいる音価の音符を、直前の音（無ければキーの主音）の高さでキャレット位置に置く。
  // 鍵盤を使わずマウスだけでも音符を置けるようにするための入口。
  addNote() {
    if (!this.song) return;
    // 直前に置いた音（無ければキーの主音）と同じ高さで置く
    const arr = (this.curPart() || {}).roll || [];
    const prev = arr.filter((n) => n.at < (this.roll ? this.roll.at : 0)).sort((a, b) => a.at - b.at).pop();
    const midis = prev ? [prev.midi] : [60 + (this.song.tonicPc || 0)];
    this.insertAtCaret({ midis, beats: this.curBeats });
    this.audition({ midis });
  }

  addRest() {
    if (!this.song) return;
    this.pushUndo();
    this.insertAtCaret({ rest: true, beats: this.curBeats });
  }

  // ---- コードパレット ----
  // ルート/種類/オクターブ・ダイアトニック・進行の各コントロールを初期化する。
  setupChordPalette() {
    // コード入力のタブ（ダイアトニック／コード指定／進行）。一度に1つのパネルだけ見せる。

    this.chordRootSel = document.getElementById("ed-chord-root");
    this.chordTypeSel = document.getElementById("ed-chord-type");
    this.chordOctSel = document.getElementById("ed-chord-oct");
    this.chordInvSel = document.getElementById("ed-chord-inv");
    this.chordBassSel = document.getElementById("ed-chord-bass");
    this.chordAddBtn = document.getElementById("ed-chord-add");
    this.progSel = document.getElementById("ed-prog");
    this.progAddBtn = document.getElementById("ed-prog-add");
    if (!this.chordRootSel) return;

    for (let pc = 0; pc < 12; pc++) {
      const o = document.createElement("option");
      o.value = pc; o.textContent = NOTE_NAMES[pc];
      o.dataset.name = NOTE_NAMES[pc];
      this.chordRootSel.appendChild(o);
    }
    // ベース音（分数コード。「—」でルート）
    const bassNone = document.createElement("option");
    bassNone.value = ""; bassNone.textContent = "分数なし";
    this.chordBassSel.appendChild(bassNone);
    for (let pc = 0; pc < 12; pc++) {
      const o = document.createElement("option");
      o.value = pc; o.textContent = "/ " + NOTE_NAMES[pc];
      this.chordBassSel.appendChild(o);
    }
    // 種類はグループ分けして出す（数が増えたので平らな一覧では探せない）
    edChordTypeGroups().forEach(([name, keys]) => {
      const g = document.createElement("optgroup");
      g.label = name;
      keys.forEach((k) => {
        const t = CHORD_TYPES[k];
        const o = document.createElement("option");
        o.value = k;
        o.textContent = t.symbol ? `${t.label}（${t.symbol}）` : t.label;
        g.appendChild(o);
      });
      this.chordTypeSel.appendChild(g);
    });
    [2, 3, 4, 5].forEach((oc) => {
      const o = document.createElement("option");
      o.value = oc; o.textContent = oc === 4 ? "4（標準）" : String(oc);
      this.chordOctSel.appendChild(o);
    });
    this.chordOctSel.value = "4";
    // 進行はカテゴリ（基本 / J-POP / ジャズ / ブルース / マイナー / モーダル / クラシック）で
    // グループ分けする。数が増えたので、平らな一覧では目的の進行を見つけられないため。
    PROGRESSION_CATS.forEach((cat) => {
      const entries = Object.entries(PROGRESSIONS).filter(([, p]) => p.cat === cat);
      if (!entries.length) return;
      const g = document.createElement("optgroup");
      g.label = cat;
      entries.forEach(([k, p]) => {
        const o = document.createElement("option");
        o.value = k; o.textContent = progLabel(p); o.title = p.desc || "";
        o.dataset.name = p.name || p.roman;
        o.dataset.deg = p.name ? p.roman : "";
        g.appendChild(o);
      });
      this.progSel.appendChild(g);
    });

    this.chordOctSel.addEventListener("change", () => {
      this.chordOct = parseInt(this.chordOctSel.value, 10) || 4;
      this.refreshChordRootMarks();
    });
    // 転回形の選択肢は構成音数（トライアド=3, 7th=4, 9th=5）とコード名で変わるので都度組み直す
    this.chordTypeSel.addEventListener("change", () => this.refreshChordInvOptions());
    this.chordRootSel.addEventListener("change", () => this.refreshChordInvOptions());
    this.refreshChordInvOptions();
    this.chordAddBtn.addEventListener("click", () => this.addBuiltChord());
    this.progAddBtn.addEventListener("click", () => this.insertProgression(this.progSel.value));

  }

  // ルート/タイプと転回番号から、オンコード表記のコード名を作る（第1転回形の C なら "C/E"）。
  invChordName(chord, inv) {
    const tonic = this.song ? (this.song.tonicPc || 0) : 0;
    const name = makeChordName(this.pcNameInKey(chord.rootPc, tonic), chord.typeKey);
    const bassPc = chordBassPc(chord.rootPc, chord.typeKey, inv);
    return bassPc === chord.rootPc ? name : name + "/" + this.pcNameInKey(bassPc, tonic);
  }

  // 転回形セレクトを count 個の選択肢で組み直す（選択中の値は範囲内に丸めて保つ）。
  // chord={rootPc,typeKey} を渡すと「第1転回形（C/E）」のように結果のコード名も見せる。
  fillInvOptions(sel, count, chord) {
    const cur = parseInt(sel.value, 10) || 0;
    sel.innerHTML = "";
    for (let i = 0; i < count; i++) {
      const o = document.createElement("option");
      o.value = i;
      o.textContent = inversionName(i) + (chord ? `（${this.invChordName(chord, i)}）` : "");
      sel.appendChild(o);
    }
    sel.value = String(Math.max(0, Math.min(cur, count - 1)));
  }

  refreshChordInvOptions() {
    const typeKey = this.chordTypeSel.value || "maj";
    const t = CHORD_TYPES[typeKey] || CHORD_TYPES.maj;
    this.fillInvOptions(this.chordInvSel, t.intervals.length,
      { rootPc: parseInt(this.chordRootSel.value, 10) || 0, typeKey });
  }


  // 現在のキー・オクターブでの度数コード（0=I 〜 6=vii）を組み立てる。
  //   ext … 積み方 "triad"|"seventh"|"ninth"、alt … 5度の変化 "none"|"b5"|"s5"
  //   inv … 転回番号（構成音数を超えたぶんは丸められる）
  // 返り値: { roman, typeKey, rootMidi, rootName, midis, bassMidi, label }
  //   midis=転回後の和音（ルートを含む完全な形）、bassMidi=最低音をベース音域に落とした音
  //   label=転回形はオンコード表記（第1転回形の C なら "C/E"）
  diatonicChord(deg, ext, alt, inv) {
    const tonic = this.song ? (this.song.tonicPc || 0) : 0;
    const rootPc = (tonic + MAJOR_SCALE[deg]) % 12;
    const baseType = (DIATONIC_EXT[ext] || DIATONIC_TRIAD)[deg];
    const typeKey = alterChordType(baseType, alt);
    const rootMidi = 12 * (this.chordOct + 1) + rootPc;
    const rootName = spellInKey(rootMidi, tonic).replace(/-?\d+$/, "");   // 調に合う綴り
    // ローマ数字の後ろは「変化前の積み方」から決める（9th モードでも iii・vii は7th なので "7"）。
    // 変化が効いた度数だけ、後ろに ♭5 / ♯5 を添える。
    const suffix = baseType === "m7b5" ? "ø7" : /9$/.test(baseType) ? "9" : /7$/.test(baseType) ? "7" : "";
    let roman = suffix ? ROMAN[deg].replace("°", "") + suffix : ROMAN[deg];
    if (typeKey !== baseType) roman += CHORD_ALT_MARK[alt];
    const midis = chordVoicing(rootMidi, typeKey, inv);
    const bassPc = pitchClass(midis[0]);
    let label = makeChordName(rootName, typeKey);
    if (bassPc !== rootPc) {                     // 転回形＝オンコード
      label += "/" + this.pcNameInKey(bassPc, tonic);
      roman += "/" + this.pcNameInKey(bassPc, tonic);
    }
    return { roman, typeKey, rootMidi, rootName, midis, bassMidi: this.bassRegister(midis[0]), label };
  }

  // ルートのセレクトに、このキーでの度数（I・ii…）を書き添える。
  // チップを 7 個並べる代わりに、どの音がキーに合うかをセレクトの中で示す
  // ＝「キーのコード」と「ほかのコード」を 1 つの操作にまとめるための仕掛け。
  refreshChordRootMarks() {
    const disabled = !this.song;
    if (this.chordRootSel && this.song) {
      const mark = {};
      for (let deg = 0; deg < 7; deg++) {
        const c = this.diatonicChord(deg, "triad", "none", 0);
        mark[pitchClass(c.rootMidi)] = c.roman;
      }
      [...this.chordRootSel.options].forEach((o) => {
        const pc = parseInt(o.value, 10);
        o.textContent = NOTE_NAMES[pc] + (mark[pc] ? "  ・" + mark[pc] : "");
        o.dataset.deg = mark[pc] || "";
      });
    }
    if (this.chordAddBtn) this.chordAddBtn.disabled = disabled;
    if (this.progAddBtn) this.progAddBtn.disabled = disabled;
  }

  // 選択位置の直後にコードを1つ挿入して選択・試聴する。
  // メロディ段は和音1つとしてそのまま、伴奏段は和音（2段目）とルート（3段目）に分けて置く。
  insertChordNote(midis, label, bassMidi) {
    if (!this.song) return;
    this.pushUndo();
    // 和音は1つの音符に全部入れる（以前は「和音の段」と「ルートの段」に分けて
    // 2段へ書いていたが、パート制になって役割固定をやめたので分ける理由が無い）。
    // bassMidi が指定されていれば、それを最低音として和音の下に足す＝分数コード／転回形。
    const all = bassMidi == null ? midis : [...midis, bassMidi];
    const sorted = [...new Set(all)].sort((a, b) => a - b);
    this.insertAtCaret({ midis: sorted, beats: this.curBeats, label });
    this.audition({ midis: sorted });
  }

  // 「コード」欄で選んだルート/種類/オクターブ/転回（＋分数ベース）のコードを挿入する。
  addBuiltChord() {
    if (!this.song) return;
    const tonic = this.song.tonicPc || 0;
    const rootPc = parseInt(this.chordRootSel.value, 10) || 0;
    const typeKey = this.chordTypeSel.value || "maj";
    const inv = parseInt(this.chordInvSel.value, 10) || 0;
    const rootMidi = 12 * (this.chordOct + 1) + rootPc;
    const rootName = spellInKey(rootMidi, tonic).replace(/-?\d+$/, "");
    const midis = chordVoicing(rootMidi, typeKey, inv);
    const plain = makeChordName(rootName, typeKey);
    const named = (pc) => pc === rootPc ? plain : plain + "/" + this.pcNameInKey(pc, tonic);
    const bv = this.chordBassSel ? this.chordBassSel.value : "";
    // ベースは和音とは別の音符として置く。分数指定があればそれを、無ければ転回形の最低音を使う。
    const bassPc = bv === "" ? pitchClass(midis[0]) : parseInt(bv, 10);
    this.insertChordNote(midis, named(bassPc), this.bassRegister(12 * (this.chordOct + 1) + bassPc));
  }

  // ---- コード名の推定・スラッシュ（分数コード）----
  // ピッチクラスを現在のキーに合わせて綴る（例: F調の A#→Bb）。
  pcNameInKey(pc, tonic) {
    return spellInKey(60 + (((pc % 12) + 12) % 12), tonic).replace(/-?\d+$/, "");
  }

  // コード名ラベルに書かれているルートのピッチクラス（読めなければ null）。
  // 対称形コード（7♭5・aug など）で、いま付いている名前の解釈を保つための手がかりに使う。
  labelRootPc(label) {
    const m = String(label || "").match(/^([A-G])([#b♯♭]?)/);
    if (!m) return null;
    let name = m[1] + m[2].replace("♯", "#").replace("♭", "b");
    if (FLAT_TO_SHARP[name]) name = FLAT_TO_SHARP[name];
    const pc = NOTE_NAMES.indexOf(name);
    return pc < 0 ? null : pc;
  }

  // 和音(MIDI配列)からコード名を推定する。該当なしは null。
  // 転回形＝オンコードとして扱い、最低音がルートでなければ「C/E」のように分数表記にする。
  // preferRootPc … 複数の読みがあるとき優先するルート（labelRootPc で今の名前から渡す）。
  chordNameFor(midis, tonic, preferRootPc) {
    const sorted = [...new Set(midis)].sort((a, b) => a - b);
    if (sorted.length < 2) return null;      // 2音（パワーコード）も名前が付く
    const bassPc = pitchClass(sorted[0]);
    const slash = (rootPc, typeKey) => {
      const name = makeChordName(this.pcNameInKey(rootPc, tonic), typeKey);
      return bassPc === rootPc ? name : name + "/" + this.pcNameInKey(bassPc, tonic);
    };
    const full = detectChordParts(sorted, preferRootPc);
    if (full) return slash(full.rootPc, full.typeKey);
    // 最低音がコード構成音でないとき（C/D 等）は、それを除いた上の和音で判定する
    const up = detectChordParts(sorted.filter((m) => pitchClass(m) !== bassPc), preferRootPc);
    if (up) return slash(up.rootPc, up.typeKey);
    return null;
  }

  // コード進行をまとめて挿入する。
  // 進行データは「主音からの半音数＋和音の質＋長さ」を持つので、ダイアトニックの外にある
  // 借用和音・セカンダリードミナント・裏コードもそのまま置ける（度数インデックスでは書けなかった）。
  // 転回は付けず基本形で並べる（進行は和音の動きを聴かせるものなので、全部同じ転回だと不自然）。
  insertProgression(progKey) {
    if (!this.song) return;
    const prog = PROGRESSIONS[progKey];
    if (!prog) return;
    const tonic = this.song.tonicPc || 0;
    const keyName = (typeof MAJOR_KEY !== "undefined" && MAJOR_KEY[tonic]) || NOTE_NAMES[tonic];
    const built = buildProgression(keyName, progKey);
    if (!built.length) return;
    this.pushUndo();
    const oct = this.chordOct || 4;
    const chords = built.map((c) => {
      const rootMidi = 12 * (oct + 1) + c.rootPc;
      return { midis: chordVoicing(rootMidi, c.typeKey, 0), label: c.chordName, beats: c.beats, rootPc: c.rootPc };
    });
    // いま選んでいるパートのロールへ、進行データの指定した長さで順に置く
    chords.forEach((c) => this.roll.insert(c.midis, c.beats, { label: c.label }));
    this.audition({ midis: chords[0].midis });
  }

  // 選択和音の転回形を変える。基本形のルートを求めてから組み直すので、
  // 転回を変えても和音の位置（オクターブ）は動かない。
  // 選択和音から1音を外す（単音になるときは不可＝削除ボタンで音符ごと消す）。
  // 同値が重複していても1個だけ外す（filter だと両方消えて空＝休符化してしまうため）。
  // 選択和音に1音足す（Shift＋鍵盤のマウス版）。
  // キャレットの左を消す（Backspace＝直前の入力を取り消す感覚）。編集バーの削除もこれ。

  // キャレットの右を消す（Delete）。キャレットは動かない。

  // idx の音符を消す。
  // キャレットを音符の「間」で1つ動かす（0 = 先頭の手前 〜 len = 末尾の後ろ）。
  // 位置を動かしたら編集モードは抜ける（次の入力は挿入に戻る）。
  // キャレットを行頭 / 行末へ
  onKeydown(e) {
    if (!this.active) return;
    const tag = (document.activeElement && document.activeElement.tagName || "").toLowerCase();
    if (["input", "select", "textarea"].includes(tag)) return;
    // セレクトの一覧は自前の div なので tag では弾けない。開いている間は譲る。
    if (typeof SelectMenu !== "undefined" && SelectMenu.isOpen()) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && (e.key === "z" || e.key === "Z")) { e.preventDefault(); e.shiftKey ? this.redo() : this.undo(); }
    else if (mod && (e.key === "y" || e.key === "Y")) { e.preventDefault(); this.redo(); }
    // コピー・切り取り・貼り付け・全選択は、いま見ている側で効かせる
    else if (mod && (e.key === "c" || e.key === "C") && this.onRoll()) { e.preventDefault(); this.roll.copySel(false); }
    else if (mod && (e.key === "x" || e.key === "X") && this.onRoll()) { e.preventDefault(); this.roll.copySel(true); }
    else if (mod && (e.key === "v" || e.key === "V") && this.onRoll()) { e.preventDefault(); this.roll.paste(); }
    else if (mod && (e.key === "a" || e.key === "A") && this.onRoll()) { e.preventDefault(); this.roll.selectAll(); }
    // ロールを見ている間、←→ と Home/End は入力位置を動かす。
    // 残り（Enter ↑↓ X C）は楽譜側の編集操作なので通さない。
    else if (this.onRoll() && e.key === "ArrowLeft") { e.preventDefault(); this.roll.moveAt(-1); }
    else if (this.onRoll() && e.key === "ArrowRight") { e.preventDefault(); this.roll.moveAt(1); }
    else if (this.onRoll() && e.key === "Home") { e.preventDefault(); this.roll.setAt(0); }
    else if (this.onRoll() && e.key === "End") { e.preventDefault(); this.roll.setAt(this.roll.beats()); }
    else if (this.onRoll() && ["Enter", "ArrowUp", "ArrowDown", "x", "X", "c", "C"].includes(e.key)) { return; }
    else if (e.key === "ArrowLeft") { e.preventDefault(); this.move(-1); }
    else if (e.key === "ArrowRight") { e.preventDefault(); this.move(1); }
    else if (e.key === "Home") { e.preventDefault(); this.moveEnd(false); }
    else if (e.key === "End") { e.preventDefault(); this.moveEnd(true); }
    // ↑↓ = 選択音符を半音（Shift でオクターブ）移調。未選択時は preventDefault せず、
    // main.js 側のオクターブ変更に委ねる。
    // Enter = キャレットの左の音符を編集する（もう一度で挿入モードに戻る）
    // Backspace = キャレットの左を消す / Delete = 右を消す（テキスト編集と同じ）
    else if (e.key === "Backspace" || e.key === "Delete") {
      e.preventDefault();
      if (this.onRoll()) this.roll.removeSel();
    }
    // 1〜8 = 音価を選ぶ（ペン）、R = 休符を置く、T = 音符⇄休符の切り替え
    else if (/^[1-8]$/.test(e.key)) { e.preventDefault(); this.setDur(ED_DURS[parseInt(e.key, 10) - 1][0]); }
    // , / . = 音価を1段長く / 短く。音価パレットは左ほど長い並びなので、
    // 「左のキーで左へ（長く）、右のキーで右へ（短く）」と位置で覚えられるようにする。
    else if (e.key === ",") { e.preventDefault(); this.stepDur(-1); }
    else if (e.key === ".") { e.preventDefault(); this.stepDur(1); }
    // X = 休符を置く / C = 音符⇄休符の切り替え。
    // 以前は R・T だったが、どちらも鍵盤のPCキー（黒鍵の段）と重なっていて、
    // 押しても音が鳴らなかった。鍵盤に使っていない Z 段へ移した。
    else if (e.key === "x" || e.key === "X") { e.preventDefault(); this.addRest(); }
    // Tab = 入力先の段を送る（メロディ → 和音 → ルート）
    else if (e.key === "Tab") {
      e.preventDefault();
      const n = (this.song && this.song.parts.length) || 1;
      this.setTrack((this.track + (e.shiftKey ? n - 1 : 1)) % n);
    }
    // Space = 再生/停止（ボタンにフォーカスがあるときはボタンのクリックを優先）
    else if (e.key === " " && tag !== "button") { e.preventDefault(); this.playCtl ? this.stopPlay() : this.play(); }
    // Esc = 再生停止 → キャレットを先頭へ
    else if (e.key === "Escape") {
      e.preventDefault();
      if (this.playCtl) this.stopPlay();
      else this.moveEnd(false);
    }
  }

  // ---- 鍵盤からの音符入力 ----
  // 入力には2つの状態がある。どちらでも「押している鍵盤の集合＝その音符の構成音」で、
  // 離すまでは同じ音符を作り続ける（足せば和音になり、一部を離せばその音が抜ける）。
  //
  //   挿入モード（既定）… キャレット位置に新しい音符を作る。離すと確定して次へ進む。
  //   編集モード        … 選択中の音符そのものを弾き直す（後ろに増えない）。
  //                       音符をクリック、または Enter で入る。Esc で戻る。
  //
  // 押した瞬間だけを見て積み増していた頃は「200ms 以内の同時押しだけ和音」という
  // 見えない時間の窓があり、離しても音が抜けなかった。今は常に「今押している音」に一致する。
  // 鍵盤で書く。置き先はロールで、押している間の増減と和音の離し方はロール側が持つ。
  update(notes) {
    // 再生中は入力しない（弾いても曲を壊さない）。試し弾きのときも入れない。
    // どちらの場合も音は piano 側で鳴っていて、鍵盤の上にも和音が出る。
    if (!this.roll) return;
    if (!this.song || this.playCtl || !this.kbdInput) { this.roll.live([]); return; }
    this.roll.live([...new Set(notes)].sort((a, b) => a - b));
  }

  // 楽譜に入力するか（オフ＝試し弾き）。
  setKbdInput(on) {
    this.kbdInput = !!on;
    this._live = null;                       // 途中まで作りかけの音符は切り離す
    try { localStorage.setItem("piano-kbd-input", this.kbdInput ? "1" : "0"); } catch (e) {}
    this.applyKbdInput();
  }
  applyKbdInput() {
    const b = this.kbdInputBtn;
    if (!b) return;
    b.classList.toggle("on", this.kbdInput);
    b.setAttribute("aria-pressed", this.kbdInput ? "true" : "false");
    const t = b.querySelector(".kbd-input-txt");
    if (t) t.textContent = this.kbdInput ? "楽譜に入力" : "試し弾き";
    document.body.classList.toggle("kbd-audition", !this.kbdInput);
  }

  // 編集モードの出入り。編集モードでは鍵盤が「選択中の音符の弾き直し」になる。
  // ---- 再生 ----
  async play() {
    if (!this.song) return;
    await this.piano.ensureAudio();
    // 使う楽器の音源を先に用意する（サンプル音源は読み込みが終わるまで鳴らせないため）
    if (this.piano.prepareVoices) await this.piano.prepareVoices(this.song.parts.map((pt) => pt.inst));
    this.stopPlay();
    const bpm = (this.song && this.song.bpm) || 110;
    // 音符を選んでいれば、その拍位置から再生（任意の場所から再生）。未選択なら先頭から。
    const startBeat = this.roll ? this.roll.at : 0;   // 入力位置から鳴らす
    this.playCtl = playSong(this.piano, this.song, this.host, {
      bpm,
      startBeat,
      scrollEl: this.staffEl,
      onEnd: () => { this.playCtl = null; if (this.roll) this.roll.setPlayhead(null); },
      onBeat: (b) => { if (this.roll) this.roll.setPlayhead(b); },
    });
  }

  stopPlay() {
    if (this.playCtl) { this.playCtl.stop(); this.playCtl = null; }
  }

  enter() {
    this.active = true;
    if (!this.song) {
      const first = ScoreLibrary.list()[0];
      if (first) this.loadSong(first.id); else this.newSong();
    } else {
      this.refreshSongList();
      this.render();
    }
    this.syncKeyboardInstrument();
  }

  // ドロワー（AI生成 / Tips）を開いている間だけ呼ばれる。楽譜はその裏にそのまま残っているので、
  // 「編集をやめた」扱いにはしない。空の無題楽譜の片付けは、別の曲を開くとき（loadSong）と
  // ページを閉じるときに行う。ここで消すと、ドロワーを開いただけで曲が作り直されてしまう。
  leave() {
    this.active = false;
    this.stopPlay();
    this.piano.setHints([]);
  }
}

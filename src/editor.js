// editor.js — 楽譜エディタの本体。曲の出し入れ（localStorage・AI作曲からの取り込み）と、
// ロール / 全体 / 楽譜の 3 画面の切り替えを持つ。音を置く操作そのものは rolledit.js と
// arrange.js が受け持ち、ここはその 2 つに song と undo/save/render を貸す側。

// =================================================================
// 楽譜ライブラリ（localStorage。エディタ・AI生成で共用）
//
// 曲データ:
//   { id, title, tonicPc, mode, timeSig, bpm, loop:{from,to}|null, parts:[part...], updatedAt }
//   part  = { id, name, inst, clef, mute, solo, vol, blocks:[block...] }
//   block = { id, at, len, roll:[rollNote...] }   … src/roll.js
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
    // 足したてのパートは空。ブロックは全体画面でなぞって作る
    blocks: [],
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


// 拍子（ED_TIME_SIGS）と 1 小節の拍数（edBarBeats）は src/roll.js。拍とロールは同じ事実。
// セレクトの組み立て（selSlot / selBox）は src/selectmenu.js。.selbox の形はあちらの持ち物。

// 連符。num 個の音符を den 個ぶんの時間に詰める（3連符 = 3個を2個ぶんの長さで）。
// 音符の beats には「実際に鳴る長さ」を入れ、楽譜には「書かれる音価」で描く。
//   例: 8分3連 → 書かれる音価は8分(0.5拍)、鳴る長さは 0.5 × 2/3 = 1/3 拍。3個で1拍。
// 記譜へ組み上げるときの換算は edWrittenBeats が受け持つ。
const ED_TUPLETS = [
  { num: 3, den: 2, label: "3連符" },
  { num: 5, den: 4, label: "5連符" },
  { num: 6, den: 4, label: "6連符" },
  { num: 7, den: 4, label: "7連符" },
];
// 書かれる音価 → 実際に鳴る長さ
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
// ループ区間。壊れた値・裏返った値は捨てる（無効な区間で再生が止まらなくなるのを防ぐ）
function edLoopOf(v) {
  if (!v || typeof v !== "object") return null;
  const from = Number(v.from), to = Number(v.to);
  if (!Number.isFinite(from) || !Number.isFinite(to)) return null;
  const a = Math.max(0, Math.min(from, to)), b = Math.max(from, to);
  return b - a < 0.25 ? null : { from: a, to: b };
}

// 使い捨ての id。パートにもブロックにも要る
function edNewId() { return Math.random().toString(36).slice(2, 10); }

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
  // ブロックへの移行。平らな roll しか無い古いデータは、
  // **パートごとに 1 つの大きなブロック**にする（曲の頭から末尾まで）。
  // 細かく割らないのは、勝手に切ると「ここで切れているのはなぜか」が説明できないから。
  // 切りたいところは、あとから手で切れる。
  const blocksOf = (p, barBeats) => {
    if (Array.isArray(p.blocks)) {
      return p.blocks.map((b) => {
        if (!b || typeof b !== "object") return null;
        const roll = rollOf(b);
        const at = Math.max(0, num(b.at, 0));
        const len = Math.max(barBeats, num(b.len, barBeats));
        return { id: typeof b.id === "string" && b.id ? b.id.slice(0, 32) : edNewId(), at, len, roll };
      }).filter(Boolean).sort((a, b) => a.at - b.at);
    }
    const roll = rollOf(p);
    if (!roll.length) return [];
    const end = rollEnd(roll);
    const len = Math.max(barBeats, Math.ceil(end / barBeats) * barBeats);
    return [{ id: edNewId(), at: 0, len, roll }];
  };
  const rollOf = (p) => {
    if (Array.isArray(p.roll)) return p.roll.map(rollNote).filter(Boolean).sort(byTime);
    const v0 = rollFromNotesTied(track(p.notes), edTiedMidis);
    const v1 = rollFromNotesTied(track(p.notes2), edTiedMidis);
    return v0.concat(v1).map(rollNote).filter(Boolean).sort(byTime);
  };

  // パート。新形式（parts）があればそれを、無ければ旧形式（treble/chord/bass）から移行する。
  const barBeats = edBarBeats({ timeSig: ED_TIME_SIGS[raw.timeSig] ? raw.timeSig : "4/4" });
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
        // 鳴らすかどうか。曲に属する状態なので保存する（次に開いても同じ聞こえ方になる）
        mute: !!p.mute,
        solo: !!p.solo,
        vol: partVol(p),
        blocks: blocksOf(p, barBeats),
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
    // 繰り返す区間（拍）。選択とは別に持つ ＝ なぞって選び直してもループは動かない
    loop: edLoopOf(raw.loop),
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
  const flat = parts.map(partNotes);
  const lens = flat.map(rollEnd);
  const total = Math.max(barBeats, Math.ceil(Math.max(0, ...lens) / barBeats) * barBeats);
  const derived = flat.map((r) => rollToNotes(r, { totalBeats: total }));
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
// 楽譜を 1 段にどれだけ詰めるか。**楽譜は編集しない画面**なので、音符を掴む的の
// 大きさが要らない。詰めるほど 1 音は小さくなるが、曲の形が一度に見える。
//
// SVG はコンテナ幅いっぱいに引き伸ばされる（.staff-host svg の max-width/height）ので、
// 「小さく刷る」という指定は存在しない。割り付けの予算 fitWidth を実寸より広く
// 見積もることが、そのまま「小さく刷る」になる。
// 1.28 は「4/4 で 1 段 8 小節」あたり。これ以上詰めると 16 分音符の旗と符尾が潰れる。
const ED_SCORE_DENSITY = 1.28;

function renderSongStaff(song, fitWidth) {
  const specs = songToStaffSpecs(song);
  const bb = edBarBeats(song);
  const staves = specs.staves.length ? specs.staves : [{ notes: [{ rest: true, beats: bb }], clef: "treble" }];
  // パート名の札のぶんだけ描画幅を減らす（札は host の左パディングに入る）。
  const w = Math.max(240, ((fitWidth || 600) - ED_PART_GUTTER) * ED_SCORE_DENSITY);
  const host = renderStaff(staves[0].notes, {
    keySig: edKeySig(song),
    timeSig: song.timeSig || "4/4",
    tempo: song.bpm || 110,               // ♩ = N を楽譜の先頭に出す（縦の余白は増えない）
    barBeats: bb,
    // 詰めるぶん 1 段に多く入る。拍数の少ない拍子はさらに多く
    measuresPerRow: bb <= 3 ? 10 : 8,
    ottava: true,                         // 高すぎる・低すぎる音は 8va / 8vb でまとめる（五線から飛び出させない）
    marks: false,                         // 音符のハイライト枠は出さない（見るだけの楽譜。再生位置はカーソルの縦線が言う）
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
  // 部品を掴み、配線し、状態を初期化するだけ。描画はしない（曲を開くまで描くものが無い）。
  constructor(piano) {
    this.piano = piano;
    this.song = null;
    // 入力位置は 1 つだけ（ロールが持つ this.roll.at）。鍵盤・コード・進行はすべて
    // そこへ置かれて長さぶん進む。「選択」と「入力位置」を別々に持たないので、
    // どこに入るのかが常に 1 か所で読める。
    this.curBeats = 1;           // これから置く音の長さ（拍）。選択で勝手に書き換えない。
    // 鍵盤で弾いた音を楽譜に入れるか。オフなら音が鳴るだけ＝試し弾き。
    // 「入れずに音だけ確かめたい」場面が多いので、モードではなく1つのトグルで切り替える。
    this.kbdInput = true;
    this._live = null;           // 押鍵中に作っている音符 { mode:"insert"|"edit", track, idx }
    this.track = 0;              // 入力先パートの番号
    this.voice = 0;              // 入力先の声部（0=上・符幹上向き / 1=下・符幹下向き）
    this.playCtl = null;
    this.active = false;
    this.host = null;
    this.undoStack = [];         // 編集前スナップショットの履歴（Ctrl+Z）
    this.redoStack = [];

    this.lastDeleted = null;     // 直近に削除した曲（「元に戻す」用）
    this.blockId = null;         // ロールで開いているブロック（全体画面で選ぶ）
    this.view = "arrange";       // 基本の画面。ロールと楽譜はここから降りる先
    this.chordOct = 4;
    this.findElements();
    this.bindToolbar();
    this.bindSongIO();
    this.bindSongProps();
    this.bindTransport();
  }

  // 画面の部品を掴む。ここで掴んだものだけを触る（querySelector をあちこちに散らさない）
  findElements() {
    this.songListEl = document.getElementById("ed-song-list");
    this.restoreEl = document.getElementById("ed-restore");
    this.restoreLabel = document.getElementById("ed-restore-label");
    this.keySel = document.getElementById("ed-key");
    this.bpmLabel = document.getElementById("ed-bpm-label");
    this.modeSel = document.getElementById("ed-mode");        // 長調 / 短調
    this.timeSigSel = document.getElementById("ed-timesig");  // 拍子
    this.statusEl = document.getElementById("ed-status");
    this.staffEl = document.getElementById("ed-staff");
    this.rollEl = document.getElementById("ed-roll");
    this.arrEl = document.getElementById("ed-arrange");
    // 2 つの編集画面は、見えているかに関わらず作っておく。
    // どちらも「入力位置・選択・控え」という編集の状態を持っていて、それは
    // 楽譜を見ている間も生きている（入力位置は、位置のバーがどの画面でも出す）。
    // 表示のときだけ作ると、最初に開く画面が何かに挙動がぶら下がる。
    this.roll = this.rollEl ? new RollEditor(this.rollEl, this) : null;
    this.arr = this.arrEl ? new ArrangeView(this.arrEl, this) : null;
    const seekEl = document.getElementById("ed-seek");     // 曲の位置のバー。どの画面でも同じ場所に出る
    this.seek = seekEl ? new SeekBar(seekEl, this) : null;
  }

  // 上のツールバー（刻み・楽譜・拍子の選択肢・パート追加・鍵盤入力と音色・コード欄）。
  // 入力先と倍率は置かない。書く先はブロックで決まり、倍率はロールと全体の上の Ctrl＋ホイール
  bindToolbar() {
    const gridSel = document.getElementById("ed-roll-grid");
    if (gridSel) gridSel.addEventListener("change", () => { if (this.roll) this.roll.setGrid(parseFloat(gridSel.value)); });
    // 楽譜は曲全体の組み上がりなので、ブロックからではなくここから開く（もう一度押すと全体へ戻る）
    const scoreBtn = document.getElementById("ed-score-btn");
    if (scoreBtn) scoreBtn.addEventListener("click", () => this.setView(this.view === "score" ? "arrange" : "score"));
    // キー（調号）の選択肢。長調/短調は別セレクトなので、ここは主音だけ。
    this.refreshKeyOptions();
    Object.entries(ED_TIME_SIGS).forEach(([k, v]) => {
      const o = document.createElement("option");
      o.value = k; o.textContent = v.label;
      this.timeSigSel.appendChild(o);
    });
    // パートの管理は全体画面の操作盤に一本化してある。ここから足すと楽器が勝手に決まるので、
    // 「足す場所へ連れて行く」だけにする（入口を 2 つ持たない）。
    const partAdd = document.getElementById("ed-part-add");
    if (partAdd) partAdd.addEventListener("click", () => {
      this.setView("arrange");
      const sel = document.querySelector(".arr-add-inst");
      if (sel) sel.focus();
    });
    // 楽譜に入力するか / 試し弾きか
    this.kbdInputBtn = document.getElementById("kbd-input");
    if (this.kbdInputBtn) {
      try { this.kbdInput = localStorage.getItem("piano-kbd-input") !== "0"; } catch (e) {}
      this.kbdInputBtn.addEventListener("click", () => this.setKbdInput(!this.kbdInput));
      this.applyKbdInput();
    }
    this.bindKbdInst();
    this.setupChordPalette();     // ルート/種類選択・ダイアトニック・進行
  }

  // 曲の出し入れ（新規・削除の取り消し・書き出し・読み込み）
  bindSongIO() {
    document.getElementById("ed-new").addEventListener("click", () => this.newSong());
    document.getElementById("ed-restore-btn").addEventListener("click", () => this.restoreDeleted());
    const importBtn = document.getElementById("ed-import");
    this.importFileEl = document.getElementById("ed-import-file");
    if (!importBtn || !this.importFileEl) return;
    importBtn.addEventListener("click", () => this.importFileEl.click());
    this.importFileEl.addEventListener("change", () => {
      const f = this.importFileEl.files && this.importFileEl.files[0];
      if (f) this.importFromFile(f);
      this.importFileEl.value = "";     // 同じファイルを再選択できるようにリセット
    });
  }

  // 題名を変える。一覧の行から呼ばれる（上端に専用の欄は無い）
  renameSong(text) {
    if (!this.song) return;
    this.song.title = String(text || "").trim() || "無題の楽譜";
    this.save();
  }

  // 曲そのものの属性（キー・長短・拍子・テンポ）
  bindSongProps() {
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
    this.bindTempo();
  }

  // テンポはステッパー（±5）。スライダーだと目的の値に合わせにくく、数値も読み取りにくい。
  bindTempo() {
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
  }

  // 元に戻す・再生・表示の切り替え・キーボード
  bindTransport() {
    this.undoBtn = document.getElementById("ed-undo");
    this.redoBtn = document.getElementById("ed-redo");
    this.undoBtn.addEventListener("click", () => this.undo());
    this.redoBtn.addEventListener("click", () => this.redo());

    // 再生ボタンは再生 / 一時停止（seekbar.js）。■ は止めて、鳴らし始めた位置へ戻る
    document.getElementById("ed-play").addEventListener("click", () => (this.seek ? this.seek.toggle() : this.play()));
    document.getElementById("ed-stop").addEventListener("click", () => this.stopPlay());

    // ロールと楽譜は全体から降りる先なので、戻る道をここで持つ
    const back = document.getElementById("ed-back");
    if (back) back.addEventListener("click", () => this.setView("arrange"));
    // コードの帯は丸ボタンで開閉する
    const chordBtn = document.getElementById("ed-chords-btn");
    if (chordBtn) chordBtn.addEventListener("click", () => this.toggleChords());
    const loopBtn = document.getElementById("ed-loop");
    if (loopBtn) loopBtn.addEventListener("click", () => { if (this.arr) this.arr.toggleLoop(); });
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
    // 区間を引いた／消した操作を戻したら、オン/オフもそれに合わせる。
    // 区間だけ消えてオンが残ると、黙って曲全体の繰り返しに変わる
    if (this.arr && !!this.song.loop !== !!snap.song.loop) this.arr.loopOn = !!snap.song.loop;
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
      // 題名は一覧の行で直す。上端に専用の欄を持たない（曲は一覧に属するもので、
      // いま開いている曲の設定ではない）。開いている曲だけ直せる。
      const cur = this.song && s.id === this.song.id;
      const t = document.createElement(cur ? "input" : "span");
      t.className = "ed-song-title";
      if (cur) {
        t.value = s.title || "";
        t.placeholder = "無題の楽譜";
        t.maxLength = 48;
        t.title = "曲名";
        t.addEventListener("click", (e) => e.stopPropagation());
        t.addEventListener("input", () => this.renameSong(t.value));
      } else {
        t.textContent = s.title || "無題の楽譜";
      }
      const bars = Math.max(1, Math.ceil(songEnd(s) / edBarBeats(s)));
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
    if (!untitled || (song.parts || []).some((pt) => (pt.blocks || []).length)) return false;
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
    const migrated = !clean || !Array.isArray(s.parts) || s.parts.some((pt) => pt && !Array.isArray(pt.blocks));
    if (clean) { clean.id = s.id; clean.updatedAt = s.updatedAt; }
    const song = clean || { ...s, parts: [edNewPart("piano", "パート 1")] };
    delete song.treble; delete song.chord; delete song.bass;
    if (migrated) ScoreLibrary.save(song);
    this.song = song;
    this.track = 0;
    this.voice = 0;
    // 選択は曲に属する。ロールは音そのものを持つので曲が替われば自然に外れるが、
    // 全体は「何小節目の何パート」という座標なので、捨てないと次の曲に効いてしまう。
    if (this.roll) { this.roll.sel.clear(); this.roll.setAt(0); }
    if (this.arr) this.arr.reset();
    this.undoStack = []; this.redoStack = [];
    this.updateUndoBtns();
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

  // コピー・貼り付け・削除は、いま見ている側へ回す（楽譜は見るだけなので何もしない）
  // いま見ている画面へ編集操作を回す。**効かせたときだけ true。**
  // false のときにブラウザの既定（OS のコピー・ページ全選択）を奪うと、
  // 楽譜画面での Ctrl+C が「何も起きない」ではなく「奪って何も起きない」になる。
  viewEdit(fn, arg) {
    const v = this.onRoll() ? this.roll : this.onArrange() ? this.arr : null;
    if (!v || !v[fn]) return false;
    v[fn](arg);
    return true;
  }

  // ロールを見ていて、操作できる状態か
  onRoll() { return this.view === "roll" && !!this.roll; }
  // 全体を見ていて、ブロックを操作できる状態か
  onArrange() { return this.view === "arrange" && !!this.arr; }

  // 編集はロール、楽譜は組み上がりを見るだけ。切り替えても持っているデータは 1 つ。
  setView(v) {
    const next = ["roll", "arrange", "score"].includes(v) ? v : "roll";
    // ロールから上がるときは、ロールの入力位置を曲の位置として持ち帰る（書いていた場所から続けられる）
    if (this.view === "roll" && next !== "roll" && this.arr && this.roll && this.song) {
      this.arr.at = this.curBlockAt() + this.roll.at;
    }
    this.view = next;
    this.resumeAt = null;                              // ロールで一時停止した続きの位置は、画面を替えたら捨てる
    // 刻み（スナップ）は音を置くロールだけの操作。楽譜の丸ボタンは、楽譜を見ている間だけ点く
    document.querySelectorAll(".roll-only").forEach((el) => { el.hidden = this.view !== "roll"; });
    const sb = document.getElementById("ed-score-btn");
    if (sb) { sb.classList.toggle("on", this.view === "score"); sb.setAttribute("aria-pressed", String(this.view === "score")); }
    const where = document.getElementById("ed-where");
    if (where) where.hidden = this.view === "arrange";
    const hint = document.querySelector(".ed-hint-keys");
    if (hint) hint.textContent = this.view === "roll"
      ? "Shift＋押して置く ／ なぞって選ぶ ／ つかんで動かす ／ 右端で長さ ／ Ctrl＋ホイールで拡大縮小"
      : this.view === "arrange"
        ? "空きをなぞって作る ／ つかんで動かす ／ ダブルクリックで開く ／ 目盛りをなぞってループ ／ Ctrl＋ホイールで拡大縮小"
        : "ロールで編集した結果を組み上げた楽譜です";
    // 操作の手引きは、ロールと楽譜では「いまどこか」の帯の右へ（位置のバーの行を 2 段にしない）
    if (hint && where) (this.view === "arrange" ? document.querySelector(".ed-staff-bar") : where).appendChild(hint);
    [["roll", this.rollEl], ["arrange", this.arrEl], ["score", this.staffEl]].forEach(([name, el]) => {
      if (el) el.hidden = this.view !== name;
    });
    this.render();
  }

  // ---- 描画 ----
  render() {
    // 描き直しでは再生を止めない。鳴っていれば、描き直した中身で積み直す（末尾）。
    // 止めていた頃は、ループで聴きながら直すことができなかった
    // 音符を1つ足すたびに楽譜を作り直すが、スクロール位置は保つ（作り直しで先頭へ戻ると
    // 「上からスクロールし直す」ちらつきになるため）。作り直し前の位置を控えて即座に復元する。
    const prevScroll = this.staffEl.scrollTop;
    this.staffEl.innerHTML = "";
    this.host = null;
    this.refreshChordRootMarks();   // ダイアトニックチップを現在のキーに追従
    if (!this.song) { this.stopPlay(); this.renderRoll(); this.updateStatus(); return; }
    const host = renderSongStaff(this.song, this.staffEl.clientWidth || 700);
    this.host = host;
    this.staffEl.appendChild(host);
    this.setStaffScroll(prevScroll);   // 直前のスクロール位置を復元（アニメーションなし）
    this.renderRoll();
    this.renderArrange();
    this.renderPartTags();
    this.refreshRoundLabels();
    this.syncKeyboardInstrument();       // 曲を開いた・パートが増減したなど、入れる先が変わっていれば鍵盤の音色も
    this.updateStatus();
    if (this.playCtl) {
      // 鳴らしたまま楽器が替わる・パートが増えることがあるので、音源の用意も追いかける
      // （用意が済むまでは代わりの音で鳴り、読めたら差し替わる）
      if (this.piano.prepareVoices) this.piano.prepareVoices(this.song.parts.map((pt) => pt.inst)).catch(() => {});
      this.playCtl.refresh(this.song, this.host, this.loopRange());
    }
  }

  // ---- いま編集しているブロック ----
  // ロールは「そのブロックの中」を編集する画面。どのブロックかは全体画面で選んで決まる。
  // 選ばれていない／消えたときは、入力先パートの先頭のブロックへ落とす。
  curBlock() {
    const pt = this.curPart();
    if (!pt || !pt.blocks || !pt.blocks.length) return null;
    const hit = pt.blocks.find((b) => b.id === this.blockId);
    return hit || pt.blocks[0];
  }

  // いま開いているブロックの頭（曲の頭からの拍）。ロールの位置を曲の位置へ直すのに使う
  curBlockAt() { const b = this.curBlock(); return b ? b.at : 0; }

  // 弾いた音・置いたコードの書き込み先を用意する。箱が無ければ作る — 行き場が無くて音が消える、を作らない
  // （はみ出したら箱が伸びるのと同じ考え。置こうとした操作は正しく、無かったのは箱のほう）。
  // ロールは開いているブロックへ、全体と楽譜は入力位置の小節にあるブロックへ書く
  prepareInput() {
    if (!this.curPart() || !this.roll) return;
    if (this.onRoll()) this.roll.ensureBlock();
    else if (this.arr) this.arr.inputBlock();
  }

  // 全体・楽譜で書いたあと、入力位置を書いたぶんだけ送る（次の音がその後ろに続く）
  followInput() {
    if (!this.onRoll() && this.arr) this.arr.setAt(this.curBlockAt() + this.roll.at);
  }

  // 全体と楽譜の入力位置は小節ずつ動く。ロールは roll.moveAt（刻みずつ）
  move(step) { if (this.arr) this.arr.moveAt(step); }
  moveEnd(end) {
    if (this.onRoll()) this.roll.setAt(end ? this.roll.beats() : 0);
    else if (this.arr) this.arr.setAt(end ? songEnd(this.song) : 0);
  }

  // 空のブロックを足す（全体画面で空きをなぞる）
  addBlock(partIndex, at, len) {
    const pt = this.song && this.song.parts[partIndex];
    if (!pt) return;
    const bb = edBarBeats(this.song);
    this.pushUndo();
    if (!Array.isArray(pt.blocks)) pt.blocks = [];
    const b = { id: edNewId(), at: Math.max(0, at), len: Math.max(bb, len), roll: [] };
    pt.blocks.push(b);
    pt.blocks.sort((x, y) => x.at - y.at);
    this.setTrack(partIndex);
    this.blockId = b.id;
    if (this.arr) this.arr.selBlocks = new Set([b.id]);
    this.save(); this.render();
  }

  // ブロックを開く（全体画面の「編集」から呼ばれる）
  openBlock(partIndex, blockId) {
    this.setTrack(partIndex);
    this.blockId = blockId;
    if (this.roll) { this.roll.sel.clear(); this.roll.setAt(0); }
    this.setView("roll");
  }

  // ---- ループ ----
  // 繰り返す範囲（拍）。区間とオン/オフは、目盛りで引く全体画面が持つ（arrange.js）
  loopRange() { return this.arr ? this.arr.loopRange() : null; }


  // コードの帯。丸ボタンの「オンである」と、帯の出し入れを 1 か所で持つ
  toggleChords(on) {
    const band = document.getElementById("ed-chords");
    const btn = document.getElementById("ed-chords-btn");
    if (!band) return;
    const next = on == null ? band.hidden : !!on;
    band.hidden = !next;
    if (btn) { btn.classList.toggle("on", next); btn.setAttribute("aria-pressed", next ? "true" : "false"); }
  }

  // 丸ボタンに出す「いまの値」。ボタン自身が値を名乗るので、開かなくても読める
  refreshRoundLabels() {
    const set = (id, text) => {
      const b = document.getElementById(id);
      const t = b && b.querySelector("b");
      if (t) t.textContent = text;
    };
    const s = this.song;
    if (s) {
      const key = this.keySel && this.keySel.selectedOptions[0];
      set("rb-key", (key ? key.textContent : "C") + (s.mode === "minor" ? "m" : ""));
      set("rb-time", s.timeSig || "4/4");
      set("rb-bpm", String(s.bpm || 110));
    }
    const g = document.getElementById("ed-roll-grid");
    if (g && g.selectedOptions[0]) set("rb-grid", g.selectedOptions[0].textContent);
    if (this.arr) this.arr.refreshLoopBtn();
  }

  // 全体（アレンジ）を描き直す。
  renderArrange() {
    if (!this.arr || this.view !== "arrange") return;
    const left = this.arrEl.scrollLeft, top = this.arrEl.scrollTop;
    this.arr.render();
    this.arrEl.scrollLeft = left; this.arrEl.scrollTop = top;
  }

  // ロールを描き直す（表示していないときは触らない）。
  renderRoll() {
    if (!this.roll || this.view !== "roll") return;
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

  // 位置のバーと「いまどこか」の帯を描き直す（曲・位置・画面が変わるたびに呼ばれる）。
  // 状態表示の欄は一時的なメッセージ（flashStatus）だけ — 長さと位置はバー、ブロックの範囲は帯が出す
  updateStatus() {
    if (this.seek) this.seek.update();
    if (this.statusEl) this.statusEl.textContent = "";
    const t = document.getElementById("ed-where-t");
    if (!t || !this.song) return;
    t.innerHTML = "";
    if (this.view === "score") { t.textContent = "楽譜（曲全体）"; return; }
    const pt = this.curPart(), blk = this.curBlock();
    if (!pt) return;
    const sw = document.createElement("span");
    sw.className = "ed-where-sw";
    rollPaintNote(sw, this.track, 60, 48, 84);            // パートの色（全体の箱と同じ）
    const nm = document.createElement("b");
    nm.textContent = pt.name;
    t.append(sw, nm);
    if (blk) t.append(`${barsLabel(blk.at, blk.at + blk.len, edBarBeats(this.song))} 小節`);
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

  // 下の鍵盤の音色。ドックで選んでいればそれ、「パートに合わせる」なら入れる先のパートの楽器
  // （弾いた音がそのままそのパートに入るので、既定は音も一致させる）
  syncKeyboardInstrument() {
    const pt = this.curPart(), sel = this.kbdInstSel;
    if (sel && sel.options[0]) sel.options[0].textContent = pt ? `パートに合わせる（${instLabel(pt.inst)}）` : "パートに合わせる";
    const inst = (sel && sel.value) || (pt && pt.inst);
    if (!inst || !this.active || this.piano.instrument === inst) return;
    this.piano.setInstrument(inst);
  }

  // 鍵盤の音色の欄（ドック）。試し弾きで別の楽器を鳴らしたいときだけ選ぶ。選んだものは覚えておく
  bindKbdInst() {
    const sel = this.kbdInstSel = document.getElementById("kbd-inst");
    if (!sel) return;
    [["", "パートに合わせる"], ...PART_INSTRUMENTS.map((k) => [k, instLabel(k)])].forEach(([v, t]) => {
      const o = document.createElement("option");
      o.value = v; o.textContent = t;
      sel.appendChild(o);
    });
    try { sel.value = localStorage.getItem("piano-kbd-inst") || ""; } catch (e) {}
    if (sel.selectedIndex < 0) sel.value = "";
    sel.addEventListener("change", () => {
      try { localStorage.setItem("piano-kbd-inst", sel.value); } catch (e) {}
      this.syncKeyboardInstrument();
    });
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
  // 楽器を渡さなければ、まだ使っていない楽器から選ぶ（前の挙動）。
  // 画面からは楽器を選んでから呼ぶので、勝手に決まることはもう無い。
  addPart(instKey) {
    if (!this.song) return;
    if (this.song.parts.length >= ED_MAX_PARTS) return;
    const used = new Set(this.song.parts.map((p) => p.inst));
    const inst = INSTRUMENTS[instKey] ? instKey : (PART_INSTRUMENTS.find((k) => !used.has(k)) || "piano");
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

  // 鳴らす / 鳴らさない。ソロが 1 つでもあれば、ソロでないパートは鳴らない（playback.js）。
  // 再生中なら鳴らし直す — 押したのに次の再生まで変わらないと、効いたのか分からない。
  togglePartSound(i, key) {
    const pt = this.song && this.song.parts[i];
    if (!pt || (key !== "mute" && key !== "solo")) return;
    this.pushUndo();
    pt[key] = !pt[key];
    if (key === "solo" && pt.solo) pt.mute = false;   // ソロにしたのに無音、を作らない
    this.save();
    this.render();                 // 鳴っていれば、描き直しがそのまま積み直す
  }

  // パートの属性（名前・楽器・音部記号・音量）を変える。楽器を変えたら音部記号も既定へ合わせる。
  // redraw を false にすると描き直さない（全体のパートのメニューで名前を打つとき。描き直すとメニューが外れる）
  setPartProp(i, key, value, redraw = true) {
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
    } else if (key === "vol") {
      pt.vol = partVol({ vol: value });
    } else if (key === "name") {
      pt.name = String(value).slice(0, 24) || instLabel(pt.inst);
      pt._renamed = true;
    }
    this.save();
    if (redraw) this.render();
  }

  // パートを d 段動かす（段の並び順＝譜表の上下）。全体の操作盤で行をつかんで動かす・楽譜の札の ↑↓
  movePart(i, d) {
    if (!this.song) return;
    const parts = this.song.parts, j = i + d;
    if (!d || j < 0 || j >= parts.length) return;
    this.pushUndo();
    const cur = parts[this.track];
    parts.splice(j, 0, parts.splice(i, 1)[0]);
    this.track = parts.indexOf(cur);                  // 入力先は同じパートのまま
    this.save(); this.render();
  }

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

  // 各段の左に「どの楽器の段か」の札を出す。
  // 楽器や音部記号のセレクトは常設しない（普段は触らないので）。札をクリックすると
  // 入力先がその段に変わり、もう一度クリック（または⋯）で設定のポップオーバーが開く。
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
  // これから置く音の長さ。既にある音の長さはロールで右端を引いて変える。
  setDur(beats) {
    this.curBeats = beats;      // これから置く音の長さ。既にある音はロールで伸ばす
    this.render();
  }

  // 入力位置に音を置き、位置をその直後へ送る。
  // 置き先はロール。記譜の「何番目」ではなく拍位置で決まる。
  insertAtCaret(note) {
    // 休符は位置を送るだけ。音が無いので、書き込み先の箱を作らない
    // （作ると、楽譜で X を押しただけで見えない空の箱が曲に増える）
    if (note.rest) {
      const beats = note.beats || this.curBeats;
      if (this.onRoll()) this.roll.setAt(this.roll.at + beats);
      else if (this.arr) this.arr.setAt(this.arr.at + beats);
      return;
    }
    this.prepareInput();
    this.roll.insert(note.midis || [], note.beats, note.label ? { label: note.label } : null);
    this.followInput();
  }


  addRest() {
    if (!this.song) return;
    this.pushUndo();
    this.insertAtCaret({ rest: true, beats: this.curBeats });
  }

  // ---- コードパレット ----
  // ルート/種類/オクターブ・ダイアトニック・進行の各コントロールを初期化する。
  // 進行とコードを同じ読み方で置く帯（docs/design.md「コードを置く帯」）。
  // 上位（進行 / コード）→ カテゴリ → 的。的は押すと入力位置に置かれる。
  // ルート・分数・転回・オクターブは「押すたびに使い回す設定」なのでセレクトのまま。
  setupChordPalette() {
    this.chordRootSel = document.getElementById("ed-chord-root");
    this.chordOctSel = document.getElementById("ed-chord-oct");
    this.chordInvSel = document.getElementById("ed-chord-inv");
    this.chordBassSel = document.getElementById("ed-chord-bass");
    this.modeEl = document.getElementById("ed-chord-mode");
    this.catEl = document.getElementById("ed-chord-catlist");
    this.chipEl = document.getElementById("ed-chord-chips");
    this.modsEl = document.getElementById("ed-chord-mods");
    if (!this.chordRootSel || !this.chipEl) return;

    this.chordMode = "prog";                  // "prog" | "chord"
    this.chordCat = PROGRESSION_CATS[0];
    this.chordTypeCat = edChordTypeGroups()[0][0];

    for (let pc = 0; pc < 12; pc++) {
      const o = document.createElement("option");
      o.value = pc; o.textContent = NOTE_NAMES[pc];
      this.chordRootSel.appendChild(o);
    }
    const bassNone = document.createElement("option");
    bassNone.value = ""; bassNone.textContent = "なし";
    this.chordBassSel.appendChild(bassNone);
    for (let pc = 0; pc < 12; pc++) {
      const o = document.createElement("option");
      o.value = pc; o.textContent = "/ " + NOTE_NAMES[pc];
      this.chordBassSel.appendChild(o);
    }
    [2, 3, 4, 5].forEach((oc) => {
      const o = document.createElement("option");
      o.value = oc; o.textContent = oc === 4 ? "4（標準）" : String(oc);
      this.chordOctSel.appendChild(o);
    });
    this.chordOctSel.value = "4";

    this.chordOctSel.addEventListener("change", () => {
      this.chordOct = parseInt(this.chordOctSel.value, 10) || 4;
      this.refreshChordRootMarks();
    });
    // ルート・分数を変えると、的に出る「実際に鳴るコード名」も変わる
    this.chordRootSel.addEventListener("change", () => { this.refreshChordInvOptions(); this.fillChordChips(); });
    this.chordBassSel.addEventListener("change", () => this.fillChordChips());
    this.fillChordBar();
  }

  // 上位の切り替えとカテゴリのタブ。押すと的を組み直す
  fillChordBar() {
    const tab = (label, on, fn) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "chordbar-tab" + (on ? " on" : "");
      b.textContent = label;
      b.setAttribute("aria-pressed", on ? "true" : "false");
      b.addEventListener("click", fn);
      return b;
    };
    this.modeEl.innerHTML = "";
    [["進行", "prog"], ["コード", "chord"]].forEach((pair) => {
      this.modeEl.appendChild(tab(pair[0], this.chordMode === pair[1], () => {
        this.chordMode = pair[1];
        this.fillChordBar();
      }));
    });
    this.catEl.innerHTML = "";
    if (this.chordMode === "prog") {
      PROGRESSION_CATS.forEach((c) => this.catEl.appendChild(tab(c, this.chordCat === c, () => {
        this.chordCat = c; this.fillChordBar();
      })));
    } else {
      edChordTypeGroups().forEach((g) => this.catEl.appendChild(tab(g[0], this.chordTypeCat === g[0], () => {
        this.chordTypeCat = g[0]; this.refreshChordInvOptions(); this.fillChordBar();
      })));
    }
    // 設定のセレクトはコードのときだけ。進行は度数で決まるのでルートを取らない
    this.modsEl.hidden = this.chordMode !== "chord";
    this.fillChordChips();
  }

  // 的。上段が名前、下段が「そのキー・そのルートで実際に鳴るコード名」。
  // 度数（I–V–vi–IV）にしないのは、この画面の相手がコード名を知らない人だから。
  fillChordChips() {
    const chip = (name, sub, title, fn) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "chordbar-chip";
      b.title = title || "";
      b.disabled = !this.song;
      const nm = document.createElement("b");
      nm.textContent = name;
      const sb = document.createElement("u");
      sb.textContent = sub;
      b.appendChild(nm); b.appendChild(sb);
      b.addEventListener("click", fn);
      return b;
    };
    this.chipEl.innerHTML = "";
    if (this.chordMode === "prog") {
      Object.keys(PROGRESSIONS).forEach((k) => {
        const pr = PROGRESSIONS[k];
        if (pr.cat !== this.chordCat) return;
        this.chipEl.appendChild(chip(pr.name || pr.roman, this.progChordNames(pr), pr.desc,
          () => this.insertProgression(k)));
      });
    } else {
      const group = edChordTypeGroups().find((g) => g[0] === this.chordTypeCat);
      (group ? group[1] : []).forEach((key) => {
        const t = CHORD_TYPES[key];
        this.chipEl.appendChild(chip(t.label, this.builtChordName(key), t.symbol || t.label,
          () => this.addBuiltChord(key)));
      });
    }
  }

  // 進行が実際に鳴るときのコード名（そのキーで）。度数ではなく音で見せる
  progChordNames(p) {
    const tonic = this.song ? (this.song.tonicPc || 0) : 0;
    return (p.chords || []).map((c) =>
      makeChordName(this.pcNameInKey((tonic + c.semi) % 12, tonic), c.type)).join(" ");
  }

  // いま選んでいるルート・分数でその種類を置いたときのコード名
  builtChordName(typeKey) {
    const tonic = this.song ? (this.song.tonicPc || 0) : 0;
    const rootPc = parseInt(this.chordRootSel.value, 10) || 0;
    const plain = makeChordName(this.pcNameInKey(rootPc, tonic), typeKey);
    const bv = this.chordBassSel ? this.chordBassSel.value : "";
    return bv === "" ? plain : plain + "/" + this.pcNameInKey(parseInt(bv, 10), tonic);
  }

  // 転回の選択肢は構成音数で変わる。いま見ているカテゴリの先頭の種類を代表に使う
  refreshChordInvOptions() {
    const group = edChordTypeGroups().find((g) => g[0] === this.chordTypeCat);
    const typeKey = (group && group[1][0]) || "maj";
    const t = CHORD_TYPES[typeKey] || CHORD_TYPES.maj;
    this.fillInvOptions(this.chordInvSel, t.intervals.length,
      { rootPc: parseInt(this.chordRootSel.value, 10) || 0, typeKey });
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
  // ルートの選択肢に、このキーでの度数（・I など）を添える。
  // どれがキーに合うコードかを、的を並べ替えずに読めるようにするため。
  // 曲が替わればキーも替わるので、的の文字（実際に鳴るコード名）もここで作り直す。
  refreshChordRootMarks() {
    if (this.chordRootSel && this.song) {
      const mark = {};
      for (let deg = 0; deg < 7; deg++) {
        const c = this.diatonicChord(deg, "triad", "none", 0);
        mark[pitchClass(c.rootMidi)] = c.roman;
      }
      [...this.chordRootSel.options].forEach((o) => {
        const pc = parseInt(o.value, 10);
        o.textContent = NOTE_NAMES[pc] + (mark[pc] ? "  ・" + mark[pc] : "");
      });
    }
    if (this.chipEl) this.fillChordChips();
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
  addBuiltChord(typeKey) {
    if (!this.song) return;
    const tonic = this.song.tonicPc || 0;
    const rootPc = parseInt(this.chordRootSel.value, 10) || 0;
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
    this.prepareInput();
    chords.forEach((c) => this.roll.insert(c.midis, c.beats, { label: c.label }));
    this.followInput();
    this.audition({ midis: chords[0].midis });
  }

  // エディタ表示中のキー操作。入力欄やセレクトの一覧が開いている間は通さない
  // （通すと文字入力が音符の挿入になる）。
  onKeydown(e) {
    if (!this.active) return;
    const tag = (document.activeElement && document.activeElement.tagName || "").toLowerCase();
    if (["input", "select", "textarea"].includes(tag)) return;
    // セレクトの一覧は自前の div なので tag では弾けない。開いている間は譲る。
    if (typeof SelectMenu !== "undefined" && SelectMenu.isOpen()) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && (e.key === "z" || e.key === "Z")) { e.preventDefault(); e.shiftKey ? this.redo() : this.undo(); }
    else if (mod && (e.key === "y" || e.key === "Y")) { e.preventDefault(); this.redo(); }
    // コピー・切り取り・貼り付け・全選択は、いま見ている側で効かせる。
    // 楽譜画面には効かせる相手がいないので、そこでは奪わずブラウザへ通す。
    else if (mod && (e.key === "c" || e.key === "C")) { if (this.viewEdit("copySel", false)) e.preventDefault(); }
    else if (mod && (e.key === "x" || e.key === "X")) { if (this.viewEdit("copySel", true)) e.preventDefault(); }
    else if (mod && (e.key === "v" || e.key === "V")) { if (this.viewEdit("paste")) e.preventDefault(); }
    else if (mod && (e.key === "a" || e.key === "A")) { if (this.viewEdit("selectAll")) e.preventDefault(); }
    else if (mod && (e.key === "d" || e.key === "D")) { if (this.viewEdit("duplicate")) e.preventDefault(); }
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
    // Backspace / Delete = 選んだものを消す。Ctrl+C などと同じく、
    // 効かせたときだけブラウザの既定を奪う（楽譜画面には効かせる相手がいない）。
    else if (e.key === "Backspace" || e.key === "Delete") {
      if (this.viewEdit("removeSel")) e.preventDefault();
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
    else if (e.key === " " && tag !== "button") { e.preventDefault(); this.seek ? this.seek.toggle() : this.play(); }
    // Esc = 開いているメニューを閉じる → 再生停止 → ロールと楽譜なら全体へ戻る → 全体なら入力位置を先頭へ
    else if (e.key === "Escape") {
      e.preventDefault();
      if (this.arr && this.arr.gotoEl) this.arr.closeGoTo();
      else if (this.playCtl) this.stopPlay();
      else if (this.view !== "arrange") this.setView("arrange");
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
    const held = [...new Set(notes)].sort((a, b) => a - b);
    const writing = !!this.roll.rec;
    if (held.length && !writing) { this.pushUndo(); this.prepareInput(); }   // 箱を作るのも同じ 1 段に入れる
    this.roll.live(held);
    if (writing && !this.roll.rec) this.followInput();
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
    this.playCtl = playSong(this.piano, this.song, this.host, {
      startBeat: this.startBeat(),
      loop: this.loopRange(),
      scrollEl: this.staffEl,
      // 区間の折り返しは playSong が持つ。ここへ来るのは、ループせずに曲の終わりまで鳴ったとき
      onEnd: () => {
        this.playCtl = null;
        if (this.roll) this.roll.setPlayhead(null);
        if (this.arr) this.arr.setPlayhead(null);
      },
      onBeat: (b) => {
        if (this.roll) this.roll.setPlayhead(b);
        if (this.arr) this.arr.setPlayhead(b);
        if (this.seek) this.seek.setPlayhead(b);
      },
    });
  }

  // 入力位置（曲の頭からの拍）。ロールはブロックの中の位置なので、ブロックの頭を足す
  caretBeat() { return this.onRoll() ? this.roll.at + this.curBlockAt() : (this.arr ? this.arr.at : 0); }

  // 鳴らし始める位置（from を渡せば、そこから鳴らすとしたら）。ループ中は区間の中だけが鳴るので外なら区間の頭、
  // ループせずに曲の終わりから鳴らすなら頭から（押しても何も鳴らない、を作らない）
  // 何も渡さなければ、ロールで一時停止した続きの位置（resumeAt）か、入力位置
  startBeat(from) {
    const lp = this.loopRange();
    const b = from != null ? from : this.resumeAt != null ? this.resumeAt : this.caretBeat();
    if (lp) return b < lp.from - 1e-6 || b >= lp.to - 1e-6 ? lp.from : b;
    return b >= songEnd(this.song) - 1e-6 ? 0 : b;
  }

  stopPlay() {
    if (this.playCtl) { this.playCtl.stop(); this.playCtl = null; }
  }

  enter() {
    this.active = true;
    // 初期状態も setView を通す。ヒント文・aria-pressed・刻みの出し分けは
    // すべて setView が作るので、ここを通さないと「タブを一度押すまで出ない」ものができる。
    this.setView(this.view);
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

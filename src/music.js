// music.js — 音名・コード理論まわりの共通ロジック
// 音楽的な知識（コード定義、構成音の計算、コード判定）をここに集約する。

// 12音の音名（シャープ表記）。インデックスがピッチクラス(0=C 〜 11=B)に対応。
const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

// コードの種類。intervals はルートからの半音数。degrees は度数表記（表示用）。
//
// rank … コード判定(detectChordParts)の優先度。小さいほど優先。
//   構成音の集合が同じコードは必ず存在する（例: C6 と Am7 は同じ4音、Csus4 と Gsus2 も同じ3音）。
//   どちらの名前で呼ぶかは「よく使う読み」を優先したいので、辞書の並び順ではなく rank で決める。
//   これで、新しいコードを足しても既存コードの解釈を奪わない。
// detect:false … 辞書には載せるが判定には使わない（＝作るためだけの型）。
//   別のコードの転回と完全に同じ音になる型（四度堆積・alt など）に付ける。
const CHORD_TYPES = {
  maj:    { label: "メジャー",          symbol: "",      intervals: [0, 4, 7],      degrees: ["1", "3", "5"], rank: 10 },
  min:    { label: "マイナー",          symbol: "m",     intervals: [0, 3, 7],      degrees: ["1", "♭3", "5"], rank: 10 },
  dim:    { label: "ディミニッシュ",    symbol: "dim",   intervals: [0, 3, 6],      degrees: ["1", "♭3", "♭5"], rank: 14 },
  aug:    { label: "オーギュメント",    symbol: "aug",   intervals: [0, 4, 8],      degrees: ["1", "3", "#5"], rank: 16 },
  sus4:   { label: "サスフォー",        symbol: "sus4",  intervals: [0, 5, 7],      degrees: ["1", "4", "5"], rank: 14 },
  sus2:   { label: "サスツー",          symbol: "sus2",  intervals: [0, 2, 7],      degrees: ["1", "2", "5"], rank: 32 },
  maj7:   { label: "メジャーセブン",    symbol: "maj7",  intervals: [0, 4, 7, 11],  degrees: ["1", "3", "5", "7"], rank: 10 },
  min7:   { label: "マイナーセブン",    symbol: "m7",    intervals: [0, 3, 7, 10],  degrees: ["1", "♭3", "5", "♭7"], rank: 10 },
  dom7:   { label: "ドミナントセブン",  symbol: "7",     intervals: [0, 4, 7, 10],  degrees: ["1", "3", "5", "♭7"], rank: 10 },
  m7b5:   { label: "ハーフディミニッシュ", symbol: "m7♭5", intervals: [0, 3, 6, 10], degrees: ["1", "♭3", "♭5", "♭7"], rank: 12 },
  six:    { label: "シックス",          symbol: "6",     intervals: [0, 4, 7, 9],   degrees: ["1", "3", "5", "6"], rank: 30 },
  m6:     { label: "マイナーシックス",  symbol: "m6",    intervals: [0, 3, 7, 9],   degrees: ["1", "♭3", "5", "6"], rank: 30 },
  mM7:    { label: "マイナーメジャー7", symbol: "mM7",   intervals: [0, 3, 7, 11],  degrees: ["1", "♭3", "5", "7"], rank: 20 },
  add9:   { label: "アドナイン",        symbol: "add9",  intervals: [0, 4, 7, 14],  degrees: ["1", "3", "5", "9"], rank: 22 },
  // テンションコード（9th/11th/13th）
  dom9:   { label: "ナインス",          symbol: "9",     intervals: [0, 4, 7, 10, 14],     degrees: ["1", "3", "5", "♭7", "9"], rank: 20 },
  dom11:  { label: "イレブンス",        symbol: "11",    intervals: [0, 7, 10, 14, 17],    degrees: ["1", "5", "♭7", "9", "11"], rank: 26 },
  dom13:  { label: "サーティーン",      symbol: "13",    intervals: [0, 4, 10, 14, 21],    degrees: ["1", "3", "♭7", "9", "13"], rank: 26 },
  maj9:   { label: "メジャーナイン",    symbol: "maj9",  intervals: [0, 4, 7, 11, 14],     degrees: ["1", "3", "5", "7", "9"], rank: 20 },
  min9:   { label: "マイナーナイン",    symbol: "m9",    intervals: [0, 3, 7, 10, 14],     degrees: ["1", "♭3", "5", "♭7", "9"], rank: 20 },
  min11:  { label: "マイナーイレブン",  symbol: "m11",   intervals: [0, 3, 7, 10, 14, 17], degrees: ["1", "♭3", "5", "♭7", "9", "11"], rank: 24 },
  madd9:  { label: "マイナーアドナイン", symbol: "m(add9)", intervals: [0, 3, 7, 14],       degrees: ["1", "♭3", "5", "9"], rank: 22 },
  // 5度を変化させたコード（♭5 / ♯5）。CHORD_ALT から参照する。
  majb5:  { label: "メジャー♭5",        symbol: "(♭5)",  intervals: [0, 4, 6],             degrees: ["1", "3", "♭5"], rank: 34 },
  maj7b5: { label: "メジャーセブン♭5",  symbol: "maj7♭5", intervals: [0, 4, 6, 11],        degrees: ["1", "3", "♭5", "7"], rank: 34 },
  dom7b5: { label: "セブン♭5",          symbol: "7♭5",   intervals: [0, 4, 6, 10],         degrees: ["1", "3", "♭5", "♭7"], rank: 32 },
  min9b5: { label: "マイナーナイン♭5",  symbol: "m9♭5",  intervals: [0, 3, 6, 10, 14],     degrees: ["1", "♭3", "♭5", "♭7", "9"], rank: 36 },
  dom9b5: { label: "ナインス♭5",        symbol: "9♭5",   intervals: [0, 4, 6, 10, 14],     degrees: ["1", "3", "♭5", "♭7", "9"], rank: 36 },
  maj7s5: { label: "メジャーセブン♯5",  symbol: "maj7♯5", intervals: [0, 4, 8, 11],        degrees: ["1", "3", "#5", "7"], rank: 34 },
  dom7s5: { label: "セブン♯5",          symbol: "7♯5",   intervals: [0, 4, 8, 10],         degrees: ["1", "3", "#5", "♭7"], rank: 32 },
  maj9s5: { label: "メジャーナイン♯5",  symbol: "maj9♯5", intervals: [0, 4, 8, 11, 14],    degrees: ["1", "3", "#5", "7", "9"], rank: 36 },
  dom9s5: { label: "ナインス♯5",        symbol: "9♯5",   intervals: [0, 4, 8, 10, 14],     degrees: ["1", "3", "#5", "♭7", "9"], rank: 36 },

  // ---- 追加した和音（実務でよく使うもの） ----
  // 三和音・パワーコード
  five:    { label: "パワーコード",        symbol: "5",        intervals: [0, 7],                    degrees: ["1", "5"], rank: 18 },
  // 減七・増七まわり
  dim7:    { label: "ディミニッシュセブン", symbol: "dim7",    intervals: [0, 3, 6, 9],              degrees: ["1", "♭3", "♭5", "♭♭7"], rank: 12 },
  dimM7:   { label: "ディミニッシュメジャー7", symbol: "dimM7", intervals: [0, 3, 6, 11],            degrees: ["1", "♭3", "♭5", "7"], rank: 38 },
  // サスペンデッド系（ポップス・ゴスペルの定番）
  dom7sus4:  { label: "セブンサスフォー",   symbol: "7sus4",   intervals: [0, 5, 7, 10],             degrees: ["1", "4", "5", "♭7"], rank: 18 },
  dom9sus4:  { label: "ナインサスフォー",   symbol: "9sus4",   intervals: [0, 5, 7, 10, 14],         degrees: ["1", "4", "5", "♭7", "9"], rank: 30 },
  dom13sus4: { label: "サーティーンサスフォー", symbol: "13sus4", intervals: [0, 5, 10, 14, 21],     degrees: ["1", "4", "♭7", "9", "13"], rank: 34 },
  // 6/9・add 系（トニックの代理としてよく使う）
  sixnine: { label: "シックスナイン",      symbol: "6/9",      intervals: [0, 4, 7, 9, 14],          degrees: ["1", "3", "5", "6", "9"], rank: 24 },
  m6nine:  { label: "マイナーシックスナイン", symbol: "m6/9",   intervals: [0, 3, 7, 9, 14],          degrees: ["1", "♭3", "5", "6", "9"], rank: 28 },
  add11:   { label: "アドイレブン",        symbol: "add11",    intervals: [0, 4, 7, 17],             degrees: ["1", "3", "5", "11"], rank: 26 },
  madd11:  { label: "マイナーアドイレブン", symbol: "m(add11)", intervals: [0, 3, 7, 17],             degrees: ["1", "♭3", "5", "11"], rank: 26 },
  m7add11: { label: "マイナーセブンアドイレブン", symbol: "m7(add11)", intervals: [0, 3, 7, 10, 17], degrees: ["1", "♭3", "5", "♭7", "11"], rank: 28 },
  // 13th / マイナーメジャー9th
  maj13:   { label: "メジャーサーティーン", symbol: "maj13",   intervals: [0, 4, 7, 11, 14, 21],     degrees: ["1", "3", "5", "7", "9", "13"], rank: 26 },
  min13:   { label: "マイナーサーティーン", symbol: "m13",      intervals: [0, 3, 7, 10, 14, 21],     degrees: ["1", "♭3", "5", "♭7", "9", "13"], rank: 26 },
  mM9:     { label: "マイナーメジャーナイン", symbol: "mM9",    intervals: [0, 3, 7, 11, 14],         degrees: ["1", "♭3", "5", "7", "9"], rank: 26 },
  // リディアン系（♯11）。シティポップ・現代ポップスの色
  maj7s11: { label: "メジャーセブン♯11",   symbol: "maj7♯11",  intervals: [0, 4, 7, 11, 18],         degrees: ["1", "3", "5", "7", "#11"], rank: 30 },
  maj9s11: { label: "メジャーナイン♯11",   symbol: "maj9♯11",  intervals: [0, 4, 7, 11, 14, 18],     degrees: ["1", "3", "5", "7", "9", "#11"], rank: 32 },
  // オルタードテンション（ドミナントの緊張）
  dom7b9:  { label: "セブン♭9",            symbol: "7♭9",      intervals: [0, 4, 7, 10, 13],         degrees: ["1", "3", "5", "♭7", "♭9"], rank: 28 },
  dom7s9:  { label: "セブン♯9",            symbol: "7♯9",      intervals: [0, 4, 7, 10, 15],         degrees: ["1", "3", "5", "♭7", "#9"], rank: 28 },
  dom7s11: { label: "セブン♯11",           symbol: "7♯11",     intervals: [0, 4, 7, 10, 18],         degrees: ["1", "3", "5", "♭7", "#11"], rank: 30 },
  dom7b13: { label: "セブン♭13",           symbol: "7♭13",     intervals: [0, 4, 7, 10, 20],         degrees: ["1", "3", "5", "♭7", "♭13"], rank: 30 },
  dom7alt: { label: "オルタード",          symbol: "7alt",     intervals: [0, 4, 10, 15, 20],        degrees: ["1", "3", "♭7", "#9", "♭13"], rank: 40 },
  // 四度堆積（So What ヴォイシング）。別のコードの転回と同じ音になるので判定には使わない。
  quartal: { label: "四度堆積",            symbol: "quartal",  intervals: [0, 5, 10, 15],            degrees: ["1", "4", "♭7", "♭3"], rank: 60, detect: false },
};

// 5度の変化（♭5 / ♯5）。変化前の型 → 変化後の型。
// 表に無い組合せは変化させない（例: マイナー系の♯5 はメジャーコードの転回形と同じ音になり、
// コードとして成立しない。maj9♭5 は D13 と同じ音なので置かない）。
const CHORD_ALT = {
  b5: {
    maj: "majb5", min: "dim", dim: "dim", aug: "majb5",
    maj7: "maj7b5", min7: "m7b5", dom7: "dom7b5", m7b5: "m7b5",
    min9: "min9b5", dom9: "dom9b5",
  },
  s5: {
    maj: "aug", aug: "aug",
    maj7: "maj7s5", dom7: "dom7s5",
    maj9: "maj9s5", dom9: "dom9s5",
  },
};
const CHORD_ALT_MARK = { b5: "♭5", s5: "♯5" };

// 型に5度の変化を当てる。当てられない組合せは元の型のまま返す。
function alterChordType(typeKey, alt) {
  const table = CHORD_ALT[alt];
  return (table && table[typeKey]) || typeKey;
}

// コードタイプの簡単な解説（コードガイド用）。
const CHORD_DESC = {
  maj:  "明るく安定した響き。最も基本的なコード。",
  min:  "暗く切ない響き。3度が半音下がるだけでメジャーから変わる。",
  dim:  "緊張感のある不安定な響き。経過的に使われることが多い。",
  aug:  "ふわっと浮くような不安定な響き。",
  sus4: "解決を求めるような宙吊りの響き。majへ進みたくなる。",
  sus2: "開放的で澄んだ響き。",
  maj7: "おしゃれで柔らかい響き。",
  min7: "落ち着いたジャジーな響き。",
  dom7: "次へ進みたくなる推進力のある響き。ブルースの基本。",
  m7b5: "ジャズのツーファイブで使われる繊細な響き。",
  six:  "ポップで明るく軽快な響き。",
  add9: "広がりのあるきらびやかな響き。",
};

// ---- コード進行（ダイアトニックコード）まわり ----

// メジャースケールの各度数のルート(主音からの半音数)
const MAJOR_SCALE = [0, 2, 4, 5, 7, 9, 11];
// 各度数のダイアトニックコード(トライアド / セブンス / ナインス)。index 0=I 〜 6=vii
const DIATONIC_TRIAD = ["maj", "min", "min", "maj", "maj", "min", "dim"];
const DIATONIC_SEVENTH = ["maj7", "min7", "min7", "maj7", "dom7", "min7", "m7b5"];
// iii と vii は 9th を積むとキー外の音（C調で iii→F#, vii→C#）になるため、セブンスのまま据え置く。
// これで 9th モードでもキー内の音だけでコードが構成される。
const DIATONIC_NINTH = ["maj9", "min9", "min7", "maj9", "dom9", "min9", "m7b5"];
// ダイアトニックの積み方（コードパレットの「3和音 / 7th / 9th」に対応）
const DIATONIC_EXT = { triad: DIATONIC_TRIAD, seventh: DIATONIC_SEVENTH, ninth: DIATONIC_NINTH };
// ローマ数字表記（大文字=メジャー系, 小文字=マイナー系）
const ROMAN = ["I", "ii", "iii", "IV", "V", "vi", "vii°"];

// よく使われるコード進行。
//
// 各コードは { semi, type, roman, beats } で表す。
//   semi  … 主音からの半音数(0-11)。度数インデックスではなく半音で持つのがポイントで、
//           これで ♭VII・♭VI のような借用和音、V/vi のようなセカンダリードミナント、
//           ♭II7（裏コード）まで、ダイアトニックの外側をそのまま書ける。
//   type  … CHORD_TYPES のキー（進行ごとに和音の質を指定できる）。
//   roman … 表示用のローマ数字（機能を読み取れるように手で書く）。
//   beats … 長さ（拍）。省略時は4拍＝1小節。
// minor:true の進行は主音を短調のトニックとして解釈する（roman も短調表記）。
// cat は選択UIのグループ分けに使う。
const PROGRESSION_CATS = ["基本", "J-POP", "ジャズ", "ブルース", "マイナー", "モーダル", "クラシック"];
const PROGRESSIONS = {
  // ---- 基本 ----
  basic:    { cat: "基本", label: "基本進行 I–IV–V–I", desc: "最も基本的なスリーコード。多くの曲の土台。",
    chords: [{ semi: 0, type: "maj", roman: "I" }, { semi: 5, type: "maj", roman: "IV" }, { semi: 7, type: "maj", roman: "V" }, { semi: 0, type: "maj", roman: "I" }] },
  plagal:   { cat: "基本", label: "アーメン終止 IV–I", desc: "教会終止。おだやかに閉じる。",
    chords: [{ semi: 5, type: "maj", roman: "IV" }, { semi: 0, type: "maj", roman: "I" }] },
  deceptive:{ cat: "基本", label: "偽終止 V–vi", desc: "I へ行くと見せて vi へ。話がまだ続く感じになる。",
    chords: [{ semi: 7, type: "maj", roman: "V" }, { semi: 9, type: "min", roman: "vi" }] },
  half:     { cat: "基本", label: "半終止 I–IV–V", desc: "V で止めて宙吊りにする。Aメロの終わりなどに。",
    chords: [{ semi: 0, type: "maj", roman: "I" }, { semi: 5, type: "maj", roman: "IV" }, { semi: 7, type: "maj", roman: "V" }] },

  // ---- J-POP ----
  ohdo:     { cat: "J-POP", label: "王道進行 I–V–vi–IV", desc: "J-POPで最頻出。明るさと切なさが同居する。",
    chords: [{ semi: 0, type: "maj", roman: "I" }, { semi: 7, type: "maj", roman: "V" }, { semi: 9, type: "min", roman: "vi" }, { semi: 5, type: "maj", roman: "IV" }] },
  komuro:   { cat: "J-POP", label: "小室進行 vi–IV–V–I", desc: "マイナーで始まり高揚していく。90年代J-POPの定番。",
    chords: [{ semi: 9, type: "min", roman: "vi" }, { semi: 5, type: "maj", roman: "IV" }, { semi: 7, type: "maj", roman: "V" }, { semi: 0, type: "maj", roman: "I" }] },
  yonrokugo:{ cat: "J-POP", label: "4536進行 IV–V–iii–vi", desc: "J-POPのサビで頻出。浮遊感のある切なさ。",
    chords: [{ semi: 5, type: "maj", roman: "IV" }, { semi: 7, type: "maj", roman: "V" }, { semi: 4, type: "min", roman: "iii" }, { semi: 9, type: "min", roman: "vi" }] },
  rokuyongo:{ cat: "J-POP", label: "6451進行 vi–IV–V–I", desc: "小室進行の別名でも呼ばれる王道ループ。",
    chords: [{ semi: 9, type: "min", roman: "vi" }, { semi: 5, type: "maj", roman: "IV" }, { semi: 7, type: "maj", roman: "V" }, { semi: 0, type: "maj", roman: "I" }] },
  marunouchi:{ cat: "J-POP", label: "丸の内進行 IVmaj7–III7–vim7–I7", desc: "「Just the Two of Us」進行。シティポップの代表格。",
    chords: [{ semi: 5, type: "maj7", roman: "IVmaj7" }, { semi: 4, type: "dom7", roman: "III7" }, { semi: 9, type: "min7", roman: "vim7" }, { semi: 0, type: "dom7", roman: "I7" }] },
  kirimoji: { cat: "J-POP", label: "切ない進行 IV–V–vi", desc: "サビ頭でよく使う。ぐっと持ち上がる。",
    chords: [{ semi: 5, type: "maj", roman: "IV" }, { semi: 7, type: "maj", roman: "V" }, { semi: 9, type: "min", roman: "vi", beats: 8 }] },
  subdomMinor:{ cat: "J-POP", label: "サブドミナントマイナー IV–IVm–I", desc: "IVm の陰りが効く定番。ぐっと泣かせる。",
    chords: [{ semi: 5, type: "maj", roman: "IV" }, { semi: 5, type: "min", roman: "IVm" }, { semi: 0, type: "maj", roman: "I" }] },
  clicheMaj:{ cat: "J-POP", label: "クリシェ I–Imaj7–I7–IV", desc: "内声が B→B♭→A と半音で下りる。",
    chords: [{ semi: 0, type: "maj", roman: "I" }, { semi: 0, type: "maj7", roman: "Imaj7" }, { semi: 0, type: "dom7", roman: "I7" }, { semi: 5, type: "maj", roman: "IV" }] },
  fifties:  { cat: "J-POP", label: "50s進行 I–vi–IV–V", desc: "オールディーズの定番。優しく懐かしい。",
    chords: [{ semi: 0, type: "maj", roman: "I" }, { semi: 9, type: "min", roman: "vi" }, { semi: 5, type: "maj", roman: "IV" }, { semi: 7, type: "maj", roman: "V" }] },

  // ---- ジャズ ----
  twofive:  { cat: "ジャズ", label: "ツーファイブワン ii7–V7–Imaj7", desc: "ジャズの最重要進行。強い解決感。",
    chords: [{ semi: 2, type: "min7", roman: "ii7" }, { semi: 7, type: "dom7", roman: "V7" }, { semi: 0, type: "maj7", roman: "Imaj7", beats: 8 }] },
  twofiveMin:{ cat: "ジャズ", label: "マイナー・ツーファイブ iiø7–V7♭9–i", minor: true, desc: "短調のツーファイブ。V7 に♭9 で緊張を足す。",
    chords: [{ semi: 2, type: "m7b5", roman: "iiø7" }, { semi: 7, type: "dom7b9", roman: "V7♭9" }, { semi: 0, type: "mM7", roman: "imM7", beats: 8 }] },
  tritoneSub:{ cat: "ジャズ", label: "裏コード ii7–♭II7–Imaj7", desc: "V7 を半音上の♭II7 に置換。ベースが半音で下りる。",
    chords: [{ semi: 2, type: "min7", roman: "ii7" }, { semi: 1, type: "dom7", roman: "♭II7" }, { semi: 0, type: "maj7", roman: "Imaj7", beats: 8 }] },
  backdoor: { cat: "ジャズ", label: "バックドア iv7–♭VII7–Imaj7", desc: "裏口から I へ。ミクソリディアン的な解決。",
    chords: [{ semi: 5, type: "min7", roman: "iv7" }, { semi: 10, type: "dom7", roman: "♭VII7" }, { semi: 0, type: "maj7", roman: "Imaj7", beats: 8 }] },
  circle:   { cat: "ジャズ", label: "5度圏 III7–VI7–II7–V7", desc: "セカンダリードミナントの連鎖。5度ずつ下降。",
    chords: [{ semi: 4, type: "dom7", roman: "III7" }, { semi: 9, type: "dom7", roman: "VI7" }, { semi: 2, type: "dom7", roman: "II7" }, { semi: 7, type: "dom7", roman: "V7" }] },
  rhythmA:  { cat: "ジャズ", label: "リズムチェンジ A I–vi–ii–V", desc: "「I Got Rhythm」のA部。ジャズの基本形式。",
    chords: [{ semi: 0, type: "maj7", roman: "Imaj7", beats: 2 }, { semi: 9, type: "min7", roman: "vi7", beats: 2 }, { semi: 2, type: "min7", roman: "ii7", beats: 2 }, { semi: 7, type: "dom7", roman: "V7", beats: 2 }] },
  rhythmB:  { cat: "ジャズ", label: "リズムチェンジ B（サビ）", desc: "ブリッジ。ドミナントが5度ずつ下る。",
    chords: [{ semi: 4, type: "dom7", roman: "III7", beats: 8 }, { semi: 9, type: "dom7", roman: "VI7", beats: 8 }, { semi: 2, type: "dom7", roman: "II7", beats: 8 }, { semi: 7, type: "dom7", roman: "V7", beats: 8 }] },
  secondary:{ cat: "ジャズ", label: "セカンダリードミナント I–V7/vi–vi", desc: "vi を一時的なトニックに見立てて V7 を当てる。",
    chords: [{ semi: 0, type: "maj", roman: "I" }, { semi: 4, type: "dom7", roman: "V7/vi" }, { semi: 9, type: "min", roman: "vi" }] },
  passDim:  { cat: "ジャズ", label: "パッシングディミニッシュ I–♯Idim7–ii7", desc: "半音でベースを上げてつなぐ。",
    chords: [{ semi: 0, type: "maj", roman: "I" }, { semi: 1, type: "dim7", roman: "♯Idim7" }, { semi: 2, type: "min7", roman: "ii7" }] },

  // ---- ブルース ----
  blues12:  { cat: "ブルース", label: "12小節ブルース", desc: "最も基本的なブルース形式。I7–IV7–V7。",
    chords: [{ semi: 0, type: "dom7", roman: "I7" }, { semi: 0, type: "dom7", roman: "I7" }, { semi: 0, type: "dom7", roman: "I7" }, { semi: 0, type: "dom7", roman: "I7" },
             { semi: 5, type: "dom7", roman: "IV7" }, { semi: 5, type: "dom7", roman: "IV7" }, { semi: 0, type: "dom7", roman: "I7" }, { semi: 0, type: "dom7", roman: "I7" },
             { semi: 7, type: "dom7", roman: "V7" }, { semi: 5, type: "dom7", roman: "IV7" }, { semi: 0, type: "dom7", roman: "I7" }, { semi: 7, type: "dom7", roman: "V7" }] },
  blues12q: { cat: "ブルース", label: "12小節ブルース（クイックチェンジ）", desc: "2小節目で早めに IV7 へ動く形。",
    chords: [{ semi: 0, type: "dom7", roman: "I7" }, { semi: 5, type: "dom7", roman: "IV7" }, { semi: 0, type: "dom7", roman: "I7" }, { semi: 0, type: "dom7", roman: "I7" },
             { semi: 5, type: "dom7", roman: "IV7" }, { semi: 5, type: "dom7", roman: "IV7" }, { semi: 0, type: "dom7", roman: "I7" }, { semi: 0, type: "dom7", roman: "I7" },
             { semi: 2, type: "min7", roman: "ii7" }, { semi: 7, type: "dom7", roman: "V7" }, { semi: 0, type: "dom7", roman: "I7" }, { semi: 7, type: "dom7", roman: "V7" }] },
  bluesMin: { cat: "ブルース", label: "マイナーブルース12小節", minor: true, desc: "短調のブルース。暗く粘る。",
    chords: [{ semi: 0, type: "min7", roman: "i7" }, { semi: 0, type: "min7", roman: "i7" }, { semi: 0, type: "min7", roman: "i7" }, { semi: 0, type: "min7", roman: "i7" },
             { semi: 5, type: "min7", roman: "iv7" }, { semi: 5, type: "min7", roman: "iv7" }, { semi: 0, type: "min7", roman: "i7" }, { semi: 0, type: "min7", roman: "i7" },
             { semi: 8, type: "maj7", roman: "♭VImaj7" }, { semi: 7, type: "dom7b9", roman: "V7♭9" }, { semi: 0, type: "min7", roman: "i7" }, { semi: 7, type: "dom7b9", roman: "V7♭9" }] },

  // ---- マイナー ----
  minorPop: { cat: "マイナー", label: "i–♭VII–♭VI–♭VII", minor: true, desc: "自然短音階のループ。ロック・ゲーム音楽の定番。",
    chords: [{ semi: 0, type: "min", roman: "i" }, { semi: 10, type: "maj", roman: "♭VII" }, { semi: 8, type: "maj", roman: "♭VI" }, { semi: 10, type: "maj", roman: "♭VII" }] },
  andalusian:{ cat: "マイナー", label: "アンダルシア終止 i–♭VII–♭VI–V", minor: true, desc: "スペイン風。ベースが半音階的に下降する。",
    chords: [{ semi: 0, type: "min", roman: "i" }, { semi: 10, type: "maj", roman: "♭VII" }, { semi: 8, type: "maj", roman: "♭VI" }, { semi: 7, type: "maj", roman: "V" }] },
  minorHarm:{ cat: "マイナー", label: "i–iv–V7–i（和声的短音階）", minor: true, desc: "導音を持つ V7 で強く解決する短調の基本形。",
    chords: [{ semi: 0, type: "min", roman: "i" }, { semi: 5, type: "min", roman: "iv" }, { semi: 7, type: "dom7", roman: "V7" }, { semi: 0, type: "min", roman: "i" }] },
  minorCliche:{ cat: "マイナー", label: "クリシェ i–imM7–i7–i6", minor: true, desc: "内声が半音で下りる。ミステリアスな定番。",
    chords: [{ semi: 0, type: "min", roman: "i" }, { semi: 0, type: "mM7", roman: "imM7" }, { semi: 0, type: "min7", roman: "i7" }, { semi: 0, type: "m6", roman: "i6" }] },
  minorLoop:{ cat: "マイナー", label: "i–VI–III–VII", minor: true, desc: "エモーショナルな4和音ループ。",
    chords: [{ semi: 0, type: "min", roman: "i" }, { semi: 8, type: "maj", roman: "♭VI" }, { semi: 3, type: "maj", roman: "♭III" }, { semi: 10, type: "maj", roman: "♭VII" }] },

  // ---- モーダル ----
  dorian:   { cat: "モーダル", label: "ドリアン i–IV", minor: true, desc: "短調なのに IV が長三和音。ケルト／ジャズの浮遊感。",
    chords: [{ semi: 0, type: "min7", roman: "i7" }, { semi: 5, type: "dom7", roman: "IV7" }] },
  mixolydian:{ cat: "モーダル", label: "ミクソリディアン I–♭VII", desc: "導音がない明るさ。ロック・フォークの開放感。",
    chords: [{ semi: 0, type: "maj", roman: "I" }, { semi: 10, type: "maj", roman: "♭VII" }] },
  lydian:   { cat: "モーダル", label: "リディアン Imaj7–II", desc: "♯11 の浮遊感。夢見るような明るさ。",
    chords: [{ semi: 0, type: "maj7", roman: "Imaj7" }, { semi: 2, type: "maj", roman: "II" }] },
  phrygian: { cat: "モーダル", label: "フリジアン i–♭II", minor: true, desc: "主音の半音上。スペイン風のダークさ。",
    chords: [{ semi: 0, type: "min", roman: "i" }, { semi: 1, type: "maj", roman: "♭II" }] },
  modalInterchange:{ cat: "モーダル", label: "モーダルインターチェンジ ♭VI–♭VII–I", desc: "同主短調から借りた2和音でサビを締める。",
    chords: [{ semi: 8, type: "maj", roman: "♭VI" }, { semi: 10, type: "maj", roman: "♭VII" }, { semi: 0, type: "maj", roman: "I", beats: 8 }] },

  // ---- クラシック ----
  canon:    { cat: "クラシック", label: "カノン進行", desc: "パッヘルベルのカノン。壮大で感動的に展開する。",
    chords: [{ semi: 0, type: "maj", roman: "I" }, { semi: 7, type: "maj", roman: "V" }, { semi: 9, type: "min", roman: "vi" }, { semi: 4, type: "min", roman: "iii" },
             { semi: 5, type: "maj", roman: "IV" }, { semi: 0, type: "maj", roman: "I" }, { semi: 5, type: "maj", roman: "IV" }, { semi: 7, type: "maj", roman: "V" }] },
  neapolitan:{ cat: "クラシック", label: "ナポリの和音 ♭II–V–i", minor: true, desc: "♭II の大きな陰り。古典の劇的な終止。",
    chords: [{ semi: 1, type: "maj", roman: "♭II" }, { semi: 7, type: "dom7", roman: "V7" }, { semi: 0, type: "min", roman: "i", beats: 8 }] },
  romanesca:{ cat: "クラシック", label: "ロマネスカ I–V–vi–III", desc: "ルネサンス〜バロックの定型。カノンの親戚。",
    chords: [{ semi: 0, type: "maj", roman: "I" }, { semi: 7, type: "maj", roman: "V" }, { semi: 9, type: "min", roman: "vi" }, { semi: 4, type: "min", roman: "iii" }] },
  folia:    { cat: "クラシック", label: "フォリア i–V–i–♭VII", minor: true, desc: "17世紀から使われる変奏の定型。",
    chords: [{ semi: 0, type: "min", roman: "i" }, { semi: 7, type: "maj", roman: "V" }, { semi: 0, type: "min", roman: "i" }, { semi: 10, type: "maj", roman: "♭VII" }] },
};

// ローマ数字から、そのコードのルート音名を「正しい綴り」で作る。
//   例: C調の ♭II7 は C♯7 ではなく D♭7。Cm の ♭VI は G♯ ではなく A♭。
// ローマ数字が音度（何番目の音か）を持っているので、そこから音名の文字を決め、
// 実際の音高（主音＋semi）に合うように臨時記号を付ける＝異名同音を取り違えない。
const ROMAN_NUM = { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6, VII: 7 };
function romanRootName(roman, semi, tonicPc, tonicName) {
  // 長いものから順に並べる（"IV" より先に "I" を試すと IV が I に化ける）
  const m = String(roman).match(/^([♭♯b#]?)(VII|VI|V|IV|III|II|I)/i);
  const tm = String(tonicName || NOTE_NAMES[tonicPc]).match(/^([A-G])(#|b|)$/);
  const rootPc = (((tonicPc + semi) % 12) + 12) % 12;
  if (!m || !tm) return NOTE_NAMES[rootPc];
  const step = ROMAN_NUM[m[2].toUpperCase()];
  if (!step) return NOTE_NAMES[rootPc];
  const letterIdx = (LETTERS.indexOf(tm[1]) + step - 1) % 7;
  const letter = LETTERS[letterIdx];
  let acc = ((rootPc - LETTER_PC[letter]) % 12 + 12) % 12;
  if (acc > 6) acc -= 12;                                 // -5..6 に正規化
  const accStr = acc === 1 ? "#" : acc === 2 ? "##" : acc === -1 ? "b" : acc === -2 ? "bb" : "";
  return acc >= -2 && acc <= 2 ? letter + accStr : NOTE_NAMES[rootPc];
}

// キー(主音名)と進行キーから、各コードの情報を計算する。
// 返り値: [{ roman, rootName, rootPc, typeKey, chordName, semi, beats }]
// useSeventh を true にすると三和音を四和音へ「格上げ」する。
// 格上げは度数を見て決める（V は dom7、vii は m7♭5）。質を明示している進行の和音はそのまま。
const TRIAD_TO_SEVENTH = { maj: "maj7", min: "min7", dim: "m7b5", aug: "maj7s5", sus4: "dom7sus4" };
function buildProgression(keyRoot, progKey, useSeventh) {
  const prog = PROGRESSIONS[progKey];
  if (!prog) return [];
  // キー名はフラット表記（B♭ など）で渡ってくることがある。音高はシャープ表記に正規化して求め、
  // 綴りには元のキー名をそのまま使う（B♭調の IV は E♭ であって D♯ ではない）。
  const tonicPc = NOTE_NAMES.indexOf(FLAT_TO_SHARP[keyRoot] || keyRoot);
  if (tonicPc < 0) return [];
  return prog.chords.map((c) => {
    const rootPc = (tonicPc + c.semi) % 12;
    const rootName = romanRootName(c.roman, c.semi, tonicPc, keyRoot);
    let typeKey = c.type;
    let roman = c.roman;
    if (useSeventh && TRIAD_TO_SEVENTH[c.type]) {
      // ダイアトニックな度数なら、そのキーで正しい四和音にする（C調の V は Gmaj7 ではなく G7）
      const deg = MAJOR_SCALE.indexOf(c.semi);
      const dia = deg >= 0 ? DIATONIC_SEVENTH[deg] : null;
      // 進行が指定した3和音の性格（長/短）が保てる場合だけダイアトニック表を採用する
      const keepsQuality = dia && CHORD_TYPES[dia].intervals[1] === CHORD_TYPES[c.type].intervals[1];
      typeKey = keepsQuality ? dia : TRIAD_TO_SEVENTH[c.type];
      roman += typeKey === "m7b5" ? "ø7" : "7";
    }
    return { roman, rootName, rootPc, typeKey, chordName: makeChordName(rootName, typeKey), semi: c.semi, beats: c.beats == null ? 4 : c.beats };
  });
}

// コード文字列を {root, type} に解析する。例: "Am7" -> {root:"A", type:"min7"}
const FLAT_TO_SHARP = { Db: "C#", Eb: "D#", Gb: "F#", Ab: "G#", Bb: "A#" };
const SUFFIX_TO_TYPE = {
  "": "maj", "M": "maj", "maj": "maj",
  "m": "min", "min": "min", "-": "min",
  "7": "dom7", "dom7": "dom7",
  "maj7": "maj7", "M7": "maj7",
  "m7": "min7", "min7": "min7", "-7": "min7",
  // dim7 は減七（0,3,6,9）。以前は減三和音(dim)に潰れていて Bdim7 が B-D-F になっていた。
  "dim": "dim", "°": "dim", "dim7": "dim7", "°7": "dim7", "dimM7": "dimM7",
  "aug": "aug", "+": "aug", "aug7": "dom7s5", "+7": "dom7s5",
  "sus4": "sus4", "sus": "sus4", "sus2": "sus2",
  "6": "six", "add9": "add9", "m7b5": "m7b5", "ø": "m7b5", "ø7": "m7b5",
  // 追加した和音の表記ゆれ
  "5": "five", "m6": "m6", "mM7": "mM7", "m(maj7)": "mM7", "mMaj7": "mM7", "mM9": "mM9",
  "7sus4": "dom7sus4", "7sus": "dom7sus4", "9sus4": "dom9sus4", "13sus4": "dom13sus4",
  "6/9": "sixnine", "69": "sixnine", "m6/9": "m6nine",
  "add11": "add11", "add4": "add11", "m(add9)": "madd9", "madd9": "madd9", "m(add11)": "madd11",
  "9": "dom9", "11": "dom11", "13": "dom13",
  "maj9": "maj9", "M9": "maj9", "maj13": "maj13", "M13": "maj13",
  "m9": "min9", "min9": "min9", "m11": "min11", "min11": "min11", "m13": "min13", "min13": "min13",
  "7b9": "dom7b9", "7-9": "dom7b9", "7#9": "dom7s9", "7+9": "dom7s9",
  "7#11": "dom7s11", "7b13": "dom7b13", "7-13": "dom7b13", "alt": "dom7alt", "7alt": "dom7alt",
  "maj7#11": "maj7s11", "M7#11": "maj7s11", "maj9#11": "maj9s11",
  // 5度の変化。「-5」「+5」は ♭5 / ♯5 の別表記
  "7b5": "dom7b5", "7-5": "dom7b5", "maj7b5": "maj7b5", "M7b5": "maj7b5",
  "7#5": "dom7s5", "7+5": "dom7s5", "maj7#5": "maj7s5", "M7#5": "maj7s5",
  "m7-5": "m7b5", "9b5": "dom9b5", "9-5": "dom9b5", "9#5": "dom9s5", "9+5": "dom9s5",
};
function parseChord(str) {
  const m = String(str).match(/^([A-G])([#b]?)(.*)$/);
  if (!m) return { root: "C", type: "maj" };
  let root = m[1] + m[2];
  if (FLAT_TO_SHARP[root]) root = FLAT_TO_SHARP[root];
  const type = SUFFIX_TO_TYPE[m[3]] ?? "maj";
  return { root, type };
}

// キー(主音名)の中でのローマ数字表記を返す（ダイアトニック外は空文字）
function romanInKey(keyRoot, rootName, typeKey) {
  const tonicPc = NOTE_NAMES.indexOf(keyRoot);
  const pc = NOTE_NAMES.indexOf(rootName);
  const deg = MAJOR_SCALE.indexOf(((pc - tonicPc) % 12 + 12) % 12);
  if (deg === -1) return "";
  let r = ROMAN[deg];
  if (typeKey.includes("7")) r += "7";
  return r;
}

// MIDIノート番号 → 音名（オクターブ付き）。例: 60 -> "C4"
function midiToName(midi) {
  const name = NOTE_NAMES[midi % 12];
  const octave = Math.floor(midi / 12) - 1;
  return name + octave;
}

// MIDIノート番号 → ピッチクラス(0-11)
function pitchClass(midi) {
  return ((midi % 12) + 12) % 12;
}

// 音名(オクターブ付き、♯/♭可) → MIDIノート番号。例: "C4" -> 60, "Eb4" -> 63
function noteNameToMidi(name) {
  const m = String(name).match(/^([A-G])([#b]?)(-?\d+)$/);
  if (!m) return 60;
  const shift = m[2] === "#" ? 1 : m[2] === "b" ? -1 : 0;
  return NOTE_NAMES.indexOf(m[1]) + (parseInt(m[3], 10) + 1) * 12 + shift;
}

// ルート音名 + コードタイプ → MIDIノート番号の配列
// rootMidi はルートのMIDI番号（例: C4 = 60）
function chordNotes(rootMidi, typeKey) {
  const type = CHORD_TYPES[typeKey];
  return type.intervals.map((i) => rootMidi + i);
}

// コード名（表示用）。例: makeChordName("C", "maj7") -> "Cmaj7"
function makeChordName(rootName, typeKey) {
  return rootName + CHORD_TYPES[typeKey].symbol;
}

// コードを「正しい綴り」の音名配列にする（楽譜の和音表示用）。
//   例: spellChord("C","min",4) -> ["C4","Eb4","G4"]（D#ではなくEb）
//       spellChord("F","min",4) -> ["F4","Ab4","C5"]、spellChord("G","aug",4) -> ["G4","B4","D#4"]
// 度数(degrees)に基づいて音名の文字を決め、臨時記号は音高に合わせる。
const LETTERS = ["C", "D", "E", "F", "G", "A", "B"];
const LETTER_PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

function spellChord(root, type, baseOct) {
  baseOct = baseOct == null ? 4 : baseOct;
  const m = String(root).match(/^([A-G])(##|bb|#|b|)$/);
  if (!m) return [root + baseOct];
  const rootLetterIdx = LETTERS.indexOf(m[1]);
  const rootShift = m[2] === "#" ? 1 : m[2] === "##" ? 2 : m[2] === "b" ? -1 : m[2] === "bb" ? -2 : 0;
  const rootPc = ((LETTER_PC[m[1]] + rootShift) % 12 + 12) % 12;
  const t = CHORD_TYPES[type];
  if (!t) return [root + baseOct];

  return t.intervals.map((iv, idx) => {
    const degNum = parseInt(String(t.degrees[idx]).replace(/[^0-9]/g, ""), 10) || 1;
    const step = degNum - 1;                              // ルート文字からの音度ステップ
    const letterIdx = (rootLetterIdx + step) % 7;
    const octShift = Math.floor((rootLetterIdx + step) / 7);
    const targetPc = (rootPc + iv) % 12;
    let acc = ((targetPc - LETTER_PC[LETTERS[letterIdx]]) % 12 + 12) % 12;
    if (acc > 6) acc -= 12;                               // -5..6 に正規化
    const accStr = acc === 1 ? "#" : acc === 2 ? "##" : acc === -1 ? "b" : acc === -2 ? "bb" : "";
    return LETTERS[letterIdx] + accStr + (baseOct + octShift);
  });
}

// 転回形の名前
const INVERSION_NAMES = ["基本形", "第1転回形", "第2転回形", "第3転回形"];

// 転回形の名前（9th 等で構成音が5つ以上あっても名前を返す）
function inversionName(i) {
  return INVERSION_NAMES[i] || `第${i}転回形`;
}

// コードの転回形をすべて返す（[0]=基本形, [1]=第1転回形, ...）。
// 最低音を1オクターブ上へ移すことで転回していく。
function chordInversions(rootMidi, typeKey) {
  const base = chordNotes(rootMidi, typeKey).slice().sort((a, b) => a - b);
  const result = [base.slice()];
  let cur = base.slice();
  for (let i = 1; i < base.length; i++) {
    cur = cur.slice();
    cur.push(cur.shift() + 12);
    cur.sort((a, b) => a - b);
    result.push(cur);
  }
  return result;
}

// ルート音・コードタイプ・転回番号から和音(MIDI配列・昇順)を組む。
// inv 番目の構成音が最低音になるよう、他の音をその上へ積む。
// inv は構成音数で丸める（トライアドに第3転回形を指定しても壊れない）。
// chordInversions の「最低音を1オクターブ上げる」方式と違い、9th のように
// オクターブを超える構成音があっても、指定した音が必ず最低音になる。
function chordVoicing(rootMidi, typeKey, inv) {
  const intervals = CHORD_TYPES[typeKey].intervals;
  const i = Math.max(0, Math.min(intervals.length - 1, inv || 0));
  const bass = rootMidi + intervals[i];
  return intervals
    .map((iv) => { let m = rootMidi + iv; while (m < bass) m += 12; return m; })
    .sort((a, b) => a - b);
}

// コードタイプと転回番号から、最低音になる構成音のピッチクラスを求める。
function chordBassPc(rootPc, typeKey, inv) {
  const intervals = CHORD_TYPES[typeKey].intervals;
  const i = Math.max(0, Math.min(intervals.length - 1, inv || 0));
  return (((rootPc + intervals[i]) % 12) + 12) % 12;
}

// 和音(MIDI配列)が何番目の転回形かを調べる。
// 返り値: { rootPc, typeKey, inv, count } / 該当コードなしは null。
function chordInversionOf(midiNotes, preferRootPc) {
  const parts = detectChordParts(midiNotes, preferRootPc);
  if (!parts) return null;
  const intervals = CHORD_TYPES[parts.typeKey].intervals;
  const lowPc = pitchClass(Math.min(...midiNotes));
  const inv = intervals.findIndex((iv) => (parts.rootPc + iv) % 12 === lowPc);
  if (inv < 0) return null;
  return { rootPc: parts.rootPc, typeKey: parts.typeKey, inv, count: intervals.length };
}

// 押されている音(ピッチクラスの集合)から該当するコードの {rootPc, typeKey} を推定する。
// notes は MIDI番号の配列。一致するものがなければ null。
// 転回形も拾えるよう、すべてのルート候補で照合する。
//
// preferRootPc … 同じ音の並びが複数のコードとして読めるとき、このルートでの解釈を優先する。
//   7♭5 や aug は対称形で、どのルートで読んでも正しい（G7♭5 と D♭7♭5 は同じ音＝裏コード）。
//   指定が無いと常にピッチクラスの小さいルートが勝ち、編集のたびに名前が入れ替わってしまう。
// 判定に使う型を rank 順に並べておく（辞書の並び順に依存させないため）。
// 同じ構成音を持つコードは必ずあるので（C6 と Am7、Csus4 と Gsus2 など）、
// 「どちらの名前で呼ぶか」は rank＝よく使う読みの順で決める。
const CHORD_DETECT_LIST = Object.entries(CHORD_TYPES)
  .filter(([, t]) => t.detect !== false)
  .map(([key, t]) => ({ key, rank: t.rank == null ? 50 : t.rank, pcs: new Set(t.intervals.map((i) => ((i % 12) + 12) % 12)) }))
  .sort((a, b) => a.rank - b.rank);

function detectChordParts(midiNotes, preferRootPc) {
  const classes = [...new Set(midiNotes.map(pitchClass))].sort((a, b) => a - b);
  if (classes.length < 2) return null;                    // パワーコード(2音)まで判定する

  // 一致する読みを全部集めてから、rank の小さい＝よく使う読みを採る。
  // 「最初に見つかったもの」を返していた頃は、辞書に型を足すたびに既存の解釈が変わっていた。
  //
  // 最低音がルートの読みには rank をおまけする。ベースはたいていルートを示すので、
  // 同点の読みが並ぶとき（dim7 は4つの転回すべてが dim7）に正しいルートを選べる。
  // ただしおまけは 6 どまりなので、A-C-E-G のように「よく使う読み(Am7)」が
  // はっきり優先されるケースの解釈は変わらない。
  const BASS_BONUS = 6;
  const bassPc = pitchClass(midiNotes.reduce((a, b) => (b < a ? b : a)));
  const hits = [];
  for (const root of classes) {
    const relative = new Set(classes.map((c) => ((c - root + 12) % 12)));
    for (const t of CHORD_DETECT_LIST) {
      if (t.pcs.size !== relative.size) continue;
      let ok = true;
      for (const pc of t.pcs) if (!relative.has(pc)) { ok = false; break; }
      if (ok) hits.push({ rootPc: root, typeKey: t.key, rank: t.rank - (root === bassPc ? BASS_BONUS : 0) });
    }
  }
  if (!hits.length) return null;
  const best = (list) => list.reduce((a, b) => (b.rank < a.rank ? b : a));
  // 呼び元が「このルートで読みたい」と指定していれば、その読みを優先する
  // （7♭5 や aug のように対称で複数の読みが成立するコードで、今の名前を保つため）。
  if (preferRootPc != null) {
    const pref = hits.filter((h) => h.rootPc === preferRootPc);
    if (pref.length) { const b = best(pref); return { rootPc: b.rootPc, typeKey: b.typeKey }; }
  }
  const b = best(hits);
  return { rootPc: b.rootPc, typeKey: b.typeKey };
}

// 押されている音からコード名を推定する（該当なしは null）。
function detectChord(midiNotes) {
  const p = detectChordParts(midiNotes);
  return p ? makeChordName(NOTE_NAMES[p.rootPc], p.typeKey) : null;
}

// 与えられた音(MIDI)が、目標コードの構成音(ピッチクラス)を過不足なく満たすか判定。
// オクターブは無視する。クイズの正誤判定に使う。
function matchesChord(midiNotes, rootMidi, typeKey) {
  const want = new Set(chordNotes(rootMidi, typeKey).map(pitchClass));
  const got = new Set(midiNotes.map(pitchClass));
  if (want.size !== got.size) return false;
  return [...want].every((p) => got.has(p));
}

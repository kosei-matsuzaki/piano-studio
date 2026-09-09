// piano.js — 一段鍵盤の描画・PCキーマッピング・発音
// 白鍵 = A段、黒鍵 = Q段。オクターブは可変（鍵盤レイアウトは固定で音高だけシフト）。

// 白鍵に割り当てるPCキー（A段、左から順）
const WHITE_ROW = ["a", "s", "d", "f", "g", "h", "j", "k", "l", ";", ":", "]"];
// 黒鍵に割り当てるPCキー（Q段）。白鍵#k の直後の黒鍵が QROW[k+1] を使う配置。
const BLACK_ROW = ["q", "w", "e", "r", "t", "y", "u", "i", "o", "p", "@", "["];

// 画面に表示する最大オフセット（左端＝選択キーから約2.5オクターブ）。
const DISPLAY_MAX = 29;

// ピッチクラスが黒鍵か
function isBlackPc(pc) {
  return [1, 3, 6, 8, 10].includes(((pc % 12) + 12) % 12);
}

// オクターブの可動範囲
const MIN_OCTAVE = 1;
const MAX_OCTAVE = 7;


// グランドピアノのサンプル(Salamander Grand Piano / Tone.js ホスト)
const SALAMANDER = {
  urls: {
    A0: "A0.mp3", C1: "C1.mp3", "D#1": "Ds1.mp3", "F#1": "Fs1.mp3", A1: "A1.mp3",
    C2: "C2.mp3", "D#2": "Ds2.mp3", "F#2": "Fs2.mp3", A2: "A2.mp3",
    C3: "C3.mp3", "D#3": "Ds3.mp3", "F#3": "Fs3.mp3", A3: "A3.mp3",
    C4: "C4.mp3", "D#4": "Ds4.mp3", "F#4": "Fs4.mp3", A4: "A4.mp3",
    C5: "C5.mp3", "D#5": "Ds5.mp3", "F#5": "Fs5.mp3", A5: "A5.mp3",
    C6: "C6.mp3", "D#6": "Ds6.mp3", "F#6": "Fs6.mp3", A6: "A6.mp3",
    C7: "C7.mp3", "D#7": "Ds7.mp3", "F#7": "Fs7.mp3", A7: "A7.mp3", C8: "C8.mp3",
  },
  release: 1,
  baseUrl: "https://tonejs.github.io/audio/salamander/",
};

// ---- GM サウンドフォント（FluidR3_GM / CC-BY 3.0）----
// 弦・管・撥弦は合成音では実物と離れるので、実録のサンプルを当てる。
// 音名 → base64 mp3 の対応表が入った .js を読み、そのまま Tone.Sampler へ渡す
// （data URI も URL なので、ライブラリを足さずに済む）。
// 1 音色 1.6〜2.9MB あるので、選ばれた音色だけを読む。
// 取れなかったとき（オフライン・配信元が落ちている）は、各楽器の make() の合成音で鳴らす。
const GM_BASE = "https://gleitz.github.io/midi-js-soundfonts/FluidR3_GM/";
const _gmMaps = new Map();        // gm 名 → 対応表（読めなかったら null）
const _gmPending = new Map();     // gm 名 → 読み込み中の Promise

function gmMap(gm) {
  if (_gmMaps.has(gm)) return Promise.resolve(_gmMaps.get(gm));
  if (_gmPending.has(gm)) return _gmPending.get(gm);
  const p = fetch(GM_BASE + gm + "-mp3.js")
    .then((r) => { if (!r.ok) throw new Error("HTTP " + r.status); return r.text(); })
    .then((text) => {
      const from = text.indexOf("{", text.indexOf("MIDI.Soundfont." + gm));
      // 対応表の末尾に , が残る書き方なので、落としてからでないと JSON として読めない
      const body = text.slice(from, text.lastIndexOf("}") + 1).replace(/,\s*}$/, "}");
      return JSON.parse(body);
    })
    .catch(() => null)
    .then((map) => { _gmMaps.set(gm, map); _gmPending.delete(gm); return map; });
  _gmPending.set(gm, p);
  return p;
}

// ---- 音の出口 ----
// 全部の楽器がここへ流れ込む。楽器ごとに残響を持たせない
// （持たせると、パートが増えるほど残響が積み上がって濁る）。
// 部屋を 1 つにすると、別々の音色が同じ空間で鳴っているように聞こえる。
// wet は浅め。楽器の音そのものより残響が勝つと、音程と拍が読めなくなる。
let _outBus = null;
function outBus() {
  if (_outBus) return _outBus;
  const bus = new Tone.Gain(1).toDestination();
  try {
    const rev = new Tone.Reverb({ decay: 1.8, preDelay: 0.012, wet: 0.16 });
    bus.connect(rev);
    rev.toDestination();
  } catch (e) { /* 残響が作れない環境ではドライのまま鳴らす */ }
  _outBus = bus;
  return bus;
}

// 対応表が読めていれば Tone.Sampler を、まだ／読めなければ合成音を作る。
// 対応表は 88 音ぜんぶ入っているが、全部を取り込むと復号だけで待たされる。
// 3 半音ごとに間引き、あいだは Tone のピッチシフトに任せる
// （上の Salamander ピアノと同じ密度。1オクターブに 4 音）。
function makeVoiceNode(def) {
  const map = def.gm ? _gmMaps.get(def.gm) : null;
  if (!map) return def.make();
  // リリースは楽器で決まる。撞いて減衰する楽器（マリンバ・鉄琴・ベル）を 1 秒も
  // 伸ばすと濁り、弓や声（ストリングス・コーラス）を 1 秒で切ると不自然に途切れる。
  const sampler = new Tone.Sampler({ release: def.release == null ? 1 : def.release });
  Object.keys(map).forEach((note) => {
    if (Tone.Frequency(note).toMidi() % 3 === 0) sampler.add(note, map[note]);
  });
  sampler._sampled = true;
  return sampler;
}

// 選べる楽器。make() は Tone の発音ノードを生成する。
// sampled:true と gm 付きのものは音源ファイルのロード待ちが必要。
// gm はサンプルを当てる音色の名前で、make() はその音源が無いときのフォールバック。
const INSTRUMENTS = {
  piano: {
    release: 1.1, label: "グランドピアノ", sampled: true, volume: -6,
    make: () => new Tone.Sampler(SALAMANDER),
  },
  epiano: {
    release: 1.0, label: "エレクトリックピアノ", gm: "electric_piano_1", volume: -10,
    make: () => new Tone.PolySynth(Tone.FMSynth, {
      harmonicity: 3, modulationIndex: 10,
      envelope: { attack: 0.01, decay: 0.6, sustain: 0.2, release: 1.2 },
      modulation: { type: "sine" },
      modulationEnvelope: { attack: 0.01, decay: 0.4, sustain: 0, release: 0.5 },
    }),
  },
  organ: {
    release: 0.25, label: "オルガン", gm: "drawbar_organ", volume: -16,
    make: () => new Tone.PolySynth(Tone.Synth, {
      oscillator: { type: "fatsquare", count: 3, spread: 20 },
      envelope: { attack: 0.02, decay: 0.1, sustain: 0.9, release: 0.3 },
    }),
  },
  strings: {
    release: 1.8, label: "ストリングス", gm: "string_ensemble_1", volume: -12,
    make: () => new Tone.PolySynth(Tone.AMSynth, {
      harmonicity: 2,
      oscillator: { type: "sawtooth" },
      envelope: { attack: 0.4, decay: 0.3, sustain: 0.8, release: 1.5 },
    }),
  },
  synth: {
    release: 0.5, label: "シンセリード", volume: -12,
    make: () => new Tone.PolySynth(Tone.Synth, {
      oscillator: { type: "sawtooth" },
      envelope: { attack: 0.02, decay: 0.2, sustain: 0.5, release: 0.6 },
    }),
  },
  marimba: {
    release: 0.35, label: "マリンバ", gm: "marimba", volume: -6,
    make: () => new Tone.PolySynth(Tone.Synth, {
      oscillator: { type: "sine" },
      envelope: { attack: 0.001, decay: 0.4, sustain: 0, release: 0.4 },
    }),
  },
  bell: {
    release: 2.2, label: "ベル", gm: "tubular_bells", volume: -12,
    make: () => new Tone.PolySynth(Tone.FMSynth, {
      harmonicity: 5, modulationIndex: 12,
      envelope: { attack: 0.001, decay: 1.2, sustain: 0, release: 1.2 },
      modulationEnvelope: { attack: 0.001, decay: 0.5, sustain: 0, release: 0.5 },
    }),
  },

  // ---- 各パートに割り当てる楽器 ----
  // clef  … 楽譜の音部記号の既定値。range … その楽器の実用音域（MIDI）。
  // make() はサンプル音源が取れないときのフォールバック。音色の性格だけ合成音で作り分ける
  // （擦弦＝立ち上がりが遅くサステインが長い／撥弦＝立ち上がりが速く減衰する、など）。
  violin: {
    release: 1.4, label: "バイオリン", gm: "violin", volume: -14, clef: "treble", range: [55, 100],
    make: () => new Tone.PolySynth(Tone.AMSynth, {
      harmonicity: 2.5,
      oscillator: { type: "sawtooth" },
      envelope: { attack: 0.12, decay: 0.2, sustain: 0.85, release: 0.5 },
      modulation: { type: "sine" },
      modulationEnvelope: { attack: 0.3, decay: 0.1, sustain: 1, release: 0.4 },
    }),
  },
  viola: {
    release: 1.4, label: "ヴィオラ", gm: "viola", volume: -13, clef: "alto", range: [48, 91],
    make: () => new Tone.PolySynth(Tone.AMSynth, {
      harmonicity: 1.8,
      oscillator: { type: "sawtooth" },
      envelope: { attack: 0.14, decay: 0.25, sustain: 0.82, release: 0.6 },
      modulation: { type: "sine" },
      modulationEnvelope: { attack: 0.35, decay: 0.1, sustain: 1, release: 0.5 },
    }),
  },
  cello: {
    release: 1.6, label: "チェロ", gm: "cello", volume: -11, clef: "bass", range: [36, 81],
    make: () => new Tone.PolySynth(Tone.AMSynth, {
      harmonicity: 1.2,
      oscillator: { type: "sawtooth" },
      envelope: { attack: 0.16, decay: 0.3, sustain: 0.8, release: 0.8 },
      modulation: { type: "sine" },
      modulationEnvelope: { attack: 0.4, decay: 0.15, sustain: 1, release: 0.6 },
    }),
  },
  contrabass: {
    release: 1.6, label: "コントラバス", gm: "contrabass", volume: -10, clef: "bass", range: [28, 67],
    make: () => new Tone.PolySynth(Tone.AMSynth, {
      harmonicity: 0.5,
      oscillator: { type: "sawtooth" },
      envelope: { attack: 0.1, decay: 0.4, sustain: 0.7, release: 0.9 },
      modulation: { type: "sine" },
      modulationEnvelope: { attack: 0.3, decay: 0.2, sustain: 1, release: 0.7 },
    }),
  },
  bassguitar: {
    release: 0.5, label: "ベース（エレキ）", gm: "electric_bass_finger", volume: -9, clef: "bass", range: [28, 67],
    make: () => new Tone.PolySynth(Tone.MonoSynth, {
      oscillator: { type: "fmsquare", modulationType: "triangle", modulationIndex: 2 },
      envelope: { attack: 0.008, decay: 0.3, sustain: 0.4, release: 0.5 },
      filter: { Q: 2, type: "lowpass" },
      filterEnvelope: { attack: 0.01, decay: 0.2, sustain: 0.3, release: 0.4, baseFrequency: 120, octaves: 3 },
    }),
  },
  glockenspiel: {
    release: 1.6, label: "鉄琴（グロッケン）", gm: "glockenspiel", volume: -16, clef: "treble", range: [79, 108],
    make: () => new Tone.PolySynth(Tone.FMSynth, {
      harmonicity: 8, modulationIndex: 18,
      oscillator: { type: "sine" },
      envelope: { attack: 0.001, decay: 1.6, sustain: 0, release: 1.6 },
      modulationEnvelope: { attack: 0.001, decay: 0.2, sustain: 0, release: 0.2 },
    }),
  },
  harp: {
    release: 1.6, label: "ハープ", gm: "orchestral_harp", volume: -10, clef: "treble", range: [24, 103],
    make: () => new Tone.PolySynth(Tone.Synth, {
      oscillator: { type: "triangle8" },
      envelope: { attack: 0.004, decay: 1.4, sustain: 0.02, release: 1.4 },
    }),
  },
  flute: {
    release: 0.8, label: "フルート", gm: "flute", volume: -14, clef: "treble", range: [60, 96],
    make: () => new Tone.PolySynth(Tone.Synth, {
      oscillator: { type: "sine4" },
      envelope: { attack: 0.08, decay: 0.15, sustain: 0.9, release: 0.35 },
    }),
  },
  guitar: {
    release: 0.7, label: "ギター", gm: "acoustic_guitar_nylon", volume: -10, clef: "treble", range: [40, 88],
    make: () => new Tone.PolySynth(Tone.Synth, {
      oscillator: { type: "fmtriangle", modulationType: "square", modulationIndex: 1.5 },
      envelope: { attack: 0.005, decay: 0.9, sustain: 0.06, release: 0.9 },
    }),
  },
  choir: {
    release: 2.0, label: "コーラス", gm: "choir_aahs", volume: -13, clef: "treble", range: [48, 84],
    make: () => new Tone.PolySynth(Tone.AMSynth, {
      harmonicity: 1,
      oscillator: { type: "sine2" },
      envelope: { attack: 0.25, decay: 0.3, sustain: 0.85, release: 0.9 },
      modulation: { type: "triangle" },
      modulationEnvelope: { attack: 0.5, decay: 0.2, sustain: 1, release: 0.6 },
    }),
  },
};

// パートに割り当てられる楽器（表示順）。上の INSTRUMENTS のキー。
const PART_INSTRUMENTS = [
  "piano", "epiano", "organ", "harp", "guitar",
  "violin", "viola", "cello", "contrabass", "bassguitar",
  "strings", "choir", "flute", "glockenspiel", "marimba", "bell", "synth",
];
// 楽器の既定の音部記号（未指定の楽器はト音記号）
function instClef(key) {
  const d = INSTRUMENTS[key];
  return (d && d.clef) || "treble";
}
function instLabel(key) {
  const d = INSTRUMENTS[key];
  return (d && d.label) || key;
}

class Piano {
  constructor(rootEl) {
    this.rootEl = rootEl;
    this.octave = 4;               // ベースのオクターブ（C4 = MIDI60）
    this.tonic = 0;                // ベースのド(=Aキー)の音。Cからの半音数(0=C)
    this.keyEls = {};              // offset -> 鍵盤要素
    this.noteLabels = {};          // offset -> 音名ラベル要素
    this.activeOffsets = new Set();// 現在押されているオフセット
    this.node = null;              // 現在の楽器ノード
    this.instrument = "piano";     // 既定はグランドピアノ
    this.started = false;          // AudioContext開始済みか
    this.ready = false;            // 楽器ロード済みか
    this.listeners = [];
    this._build();
    this._refreshNoteLabels();
    this._updateOctaveLabel();
  }

  // ベースのド(Aキー)のMIDI番号（octave4 & tonic0 -> 60=C4）
  baseMidi() {
    return 12 * (this.octave + 1) + this.tonic;
  }

  // オフセット -> 実際のMIDI番号
  offMidi(off) {
    return this.baseMidi() + off;
  }

  // 現在押されている音を実MIDIの配列で返す
  activeMidi() {
    return [...this.activeOffsets].map((o) => this.offMidi(o)).sort((a, b) => a - b);
  }

  onChange(fn) {
    this.listeners.push(fn);
  }

  _notify() {
    const notes = this.activeMidi();
    this.listeners.forEach((fn) => fn(notes));
  }

  // PCキー -> オフセット の対応を返す
  offsetForKey(key) {
    return this.keyMap[key];
  }

  // 各オフセットが黒鍵か（選択キーtonicからの実際のピッチクラスで判定）
  _isBlack(off) {
    return isBlackPc(this.tonic + off);
  }

  // 鍵盤DOMを生成。左端＝選択キー(tonic)。白鍵/黒鍵は実際のピアノ配置に従う。
  // 白鍵にA段、黒鍵にQ段のPCキーを左から順に割り当てる。
  // 実際に描く最後のオフセット。末尾が黒鍵だとその黒鍵が鍵盤の右端からはみ出すため、
  // 白鍵で終わるところまで戻す（黒鍵は左隣の白鍵の右肩に乗るので、右に白鍵が無いと
  // 置き場所が無い）。C♯・D♯・G♯・A♯ のキーで起きていた。
  _lastOffset() {
    let last = DISPLAY_MAX;
    while (last > 0 && this._isBlack(last)) last--;
    return last;
  }

  _build() {
    this.keyMap = {};
    const lastOff = this._lastOffset();

    // 白鍵の位置を先に決める
    const whiteOffsets = [];
    for (let o = 0; o <= lastOff; o++) {
      if (!this._isBlack(o)) whiteOffsets.push(o);
    }
    const whiteWidth = 100 / whiteOffsets.length;
    const whitePos = {};
    whiteOffsets.forEach((o, i) => { whitePos[o] = i * whiteWidth; });

    // 左から順にPCキーを割り当てる（白鍵=A段, 黒鍵=Q段）
    let wi = 0;
    for (let o = 0; o <= lastOff; o++) {
      if (this._isBlack(o)) {
        const pcKey = BLACK_ROW[wi]; // 白鍵#(wi-1)の直後 → BLACK_ROW[wi]
        if (pcKey) this.keyMap[pcKey] = o;
      } else {
        const pcKey = WHITE_ROW[wi];
        if (pcKey) this.keyMap[pcKey] = o;
        wi++;
      }
    }
    const offToKey = {};
    for (const [k, o] of Object.entries(this.keyMap)) offToKey[o] = k;

    // 白鍵を描画
    for (const o of whiteOffsets) {
      this.rootEl.appendChild(this._makeKey(o, false, whitePos[o], whiteWidth, offToKey[o]));
    }
    // 黒鍵を描画（左隣の白鍵の右肩。左端が黒鍵のときは左端へ）
    for (let o = 0; o <= lastOff; o++) {
      if (!this._isBlack(o)) continue;
      let lw = o - 1;
      while (lw >= 0 && whitePos[lw] === undefined) lw--;
      const left = lw >= 0 ? whitePos[lw] + whiteWidth * 0.66 : 0;
      this.rootEl.appendChild(this._makeKey(o, true, left, whiteWidth * 0.66, offToKey[o]));
    }
  }

  // tonic変更時などに鍵盤を作り直す
  rebuild() {
    this.activeOffsets.clear();
    this.keyEls = {};
    this.noteLabels = {};
    this.rootEl.innerHTML = "";
    this._build();
    this._refreshNoteLabels();
  }

  _makeKey(off, black, leftPct, widthPct, pcKey) {
    const el = document.createElement("div");
    el.className = "key " + (black ? "black" : "white");
    el.style.left = leftPct + "%";
    el.style.width = widthPct + "%";

    // PCキー名（上）と音名（下）の2行ラベル
    const keyLabel = document.createElement("span");
    keyLabel.className = "key-label";
    keyLabel.textContent = pcKey ? pcKey.toUpperCase() : "";
    el.appendChild(keyLabel);

    const noteLabel = document.createElement("span");
    noteLabel.className = "key-note";
    el.appendChild(noteLabel);
    this.noteLabels[off] = noteLabel;

    el.addEventListener("mousedown", (e) => { e.preventDefault(); this.noteOn(off); });
    el.addEventListener("mouseup", () => this.noteOff(off));
    el.addEventListener("mouseleave", () => this.noteOff(off));

    this.keyEls[off] = el;
    return el;
  }

  _refreshNoteLabels() {
    for (const [off, el] of Object.entries(this.noteLabels)) {
      el.textContent = midiToName(this.offMidi(Number(off)));
    }
  }

  _updateOctaveLabel() {
    // キーのチップ表示も一緒に合わせる。どこから調を変えても表示がずれないよう、
    // 呼び出し側ではなく piano 側で面倒を見る。
    if (window.appSyncTonic) window.appSyncTonic();
    const label = document.getElementById("oct-label");
    // ラベルは「オクターブ」の見出しが左に付くので、値は音域だけを短く出す
    if (label) label.textContent = `${midiToName(this.baseMidi())}〜`;
  }

  // オクターブを設定（範囲内にクランプ）
  setOctave(n) {
    const clamped = Math.max(MIN_OCTAVE, Math.min(MAX_OCTAVE, n));
    if (clamped === this.octave) return;
    this.octave = clamped;
    this._refreshNoteLabels();
    this._updateOctaveLabel();
    this._notify();
  }

  shiftOctave(delta) {
    this.setOctave(this.octave + delta);
  }

  // ベースのド(左端)の音＝キー(調)を設定。pc は Cからの半音数(0-11)。
  // 鍵盤を作り直して、選択キーが左端に来るようスライドさせる。
  setTonic(pc) {
    const t = ((pc % 12) + 12) % 12;
    if (t === this.tonic) return;
    this.tonic = t;
    this.rebuild();
    this._updateOctaveLabel();
    this._notify();
  }

  // オクターブと左端音をまとめて設定（鍵盤の表示窓を一括で移動）。変化なしなら何もしない。
  setWindow(octave, tonic) {
    const o = Math.max(MIN_OCTAVE, Math.min(MAX_OCTAVE, octave));
    const t = ((tonic % 12) + 12) % 12;
    if (o === this.octave && t === this.tonic) return;
    this.octave = o;
    this.tonic = t;
    this.rebuild();
    this._updateOctaveLabel();
    this._notify();
  }

  _setStatus(text) {
    const status = document.getElementById("audio-status");
    if (status) status.textContent = text;
  }

  // 最初のユーザー操作時にAudioContextを開始し、既定の楽器をロード
  async ensureAudio() {
    if (this.started) return;
    await Tone.start();
    this.started = true;
    await this.loadInstrument(this.instrument);
  }

  // 楽器を生成して差し替える（サンプル音源はロードを待つ）
  async loadInstrument(name) {
    const def = INSTRUMENTS[name];
    if (!def) return;
    // 古いノードを破棄
    if (this.node) {
      try { this.node.releaseAll && this.node.releaseAll(); } catch (e) {}
      this.node.dispose();
      this.node = null;
    }
    this.ready = false;
    this._setStatus(`${def.label} を読み込み中…`);
    if (def.gm) await gmMap(def.gm);      // 取れなければ null が返り、合成音のまま進む
    const node = makeVoiceNode(def).connect(outBus());
    if (node.volume) node.volume.value = def.volume ?? -8;
    this.node = node;
    if (def.sampled || node._sampled) await Tone.loaded(); // 全バッファのロードを待つ
    this.ready = true;
    // 音源が取れず合成音で鳴らしているときは、そう見せる（音が違う理由が分からないため）
    this._setStatus(def.label + (def.gm && !_gmMaps.get(def.gm) ? "（合成音）" : ""));
  }

  // 楽器を切り替え（必要ならAudioContextも開始）
  async setInstrument(name) {
    this.instrument = name;
    if (!this.started) await this.ensureAudio();
    else await this.loadInstrument(name);
  }

  noteOn(off) {
    if (this.activeOffsets.has(off)) return;
    this.activeOffsets.add(off);
    const el = this.keyEls[off];
    if (el) el.classList.add("pressed");
    if (this.ready) this.node.triggerAttack(midiToName(this.offMidi(off)));
    this._notify();
  }

  noteOff(off) {
    if (!this.activeOffsets.has(off)) return;
    this.activeOffsets.delete(off);
    const el = this.keyEls[off];
    if (el) el.classList.remove("pressed");
    if (this.ready) this.node.triggerRelease(midiToName(this.offMidi(off)));
    this._notify();
  }

  // 指定の実MIDIを試聴。鍵盤はピッチクラスが一致するものを光らせる。
  playPreview(midiNotes, duration = "2n") {
    if (!this.ready) return;
    this.node.triggerAttackRelease(midiNotes.map(midiToName), duration);
    const pcs = new Set(midiNotes.map(pitchClass));
    for (let o = 0; o <= DISPLAY_MAX; o++) {
      if (pcs.has(pitchClass(this.offMidi(o))) && this.keyEls[o]) {
        const el = this.keyEls[o];
        el.classList.add("hint-flash");
        setTimeout(() => el.classList.remove("hint-flash"), 600);
      }
    }
  }

  // 単音/和音を鍵盤ハイライトなしで鳴らす（流れるメロディ用）。velocity(0-1,省略可)で強弱。
  // time を渡すとオーディオクロックの絶対時刻でスケジュールする（サンプル精度＝再生の揺れ防止）。
  // 省略時は従来どおり「今」発音（単発試聴・鍵盤入力用）。
  playTones(names, durationSec, velocity, time) {
    if (this.ready && names) this.node.triggerAttackRelease(names, durationSec, time, velocity);
  }

  // ---- パートごとの楽器 ----
  // 曲は複数パートを同時に鳴らすので、楽器ごとに音源ノードを1つ持って使い回す。
  // 鍵盤用の this.node とは別（鍵盤は「いま選んでいるパートの楽器」を鳴らす）。
  // 生成は初回に必要になったときだけ＝使わない楽器のノードは作らない。
  voice(instKey) {
    const def = INSTRUMENTS[instKey];
    if (!def) return null;
    // ピアノはサンプル音源で重いので、鍵盤用のノードをそのまま共用する
    if (instKey === this.instrument && this.node) return this.node;
    this._voices = this._voices || new Map();
    const cached = this._voices.get(instKey);
    // 合成音で作ってあっても、そのあと音源が読めていれば作り直す。
    // 試聴は prepareVoices を通らないので、ここで拾わないと合成音のまま固まる。
    if (cached && !(def.gm && !cached._sampled && _gmMaps.get(def.gm))) return cached;
    if (cached) { try { cached.dispose(); } catch (e) {} }
    if (!this.started) return null;                    // AudioContext 開始前は作らない
    let node = null;
    try {
      node = makeVoiceNode(def).connect(outBus());
      if (node.volume) node.volume.value = def.volume == null ? -8 : def.volume;
      // サンプル音源はバッファの読み込みが終わるまで鳴らせない（鳴らすとエラーになる）。
      // 読み込み中の印を付けておき、終わったら外す。
      if (def.sampled || node._sampled) {
        node._loading = true;
        Tone.loaded().then(() => { node._loading = false; }).catch(() => { node._loading = false; });
      }
    } catch (e) { node = null; }
    this._voices.set(instKey, node);
    return node;
  }

  // 再生前に、使う楽器の音源をまとめて用意する（サンプルの読み込みを先に始めさせる）。
  // 返り値は「サンプルの読み込みを待つ Promise」。
  async prepareVoices(instKeys) {
    const keys = [...new Set(instKeys || [])];
    // サンプルを当てる楽器は、対応表を先にそろえる。
    // ノードを作ってしまうと合成音で固まり、使い回されるあいだ合成音のままになる。
    await Promise.all(keys.map((k) => {
      const def = INSTRUMENTS[k];
      return def && def.gm ? gmMap(def.gm) : null;
    }));
    // 鍵盤側のノードも、合成音で作ってあれば読めた音源で作り直す
    const cur = INSTRUMENTS[this.instrument];
    if (cur && cur.gm && this.node && !this.node._sampled && _gmMaps.get(cur.gm)) {
      await this.loadInstrument(this.instrument);
    }
    let needWait = false;
    keys.forEach((k) => {
      const before = this._voices && this._voices.has(k);
      const node = this.voice(k);
      if (node && node._loading && !before) needWait = true;
    });
    return needWait && window.Tone ? Tone.loaded().catch(() => {}) : Promise.resolve();
  }

  // 指定した楽器で鳴らす（パート再生用）。楽器が用意できなければ既定の音源にフォールバックする。
  playTonesOn(instKey, names, durationSec, velocity, time) {
    if (!names || !names.length) return;
    const node = this.voice(instKey);
    if (!node) { this.playTones(names, durationSec, velocity, time); return; }
    if (node._loading) return;                         // 読み込み中は鳴らさない（例外で再生が止まらないように）
    try { node.triggerAttackRelease(names, durationSec, time, velocity); } catch (e) {}
  }

  // 鳴っている音を全部止める（停止時。パート用ノードも含めて解放する）。
  releaseAllVoices() {
    const stop = (n) => { try { n && n.releaseAll && n.releaseAll(); } catch (e) {} };
    stop(this.node);
    if (this._voices) this._voices.forEach(stop);
  }

  // 再生開始の基準となるオーディオクロック時刻（現在＋わずかな安全マージン）。
  // これに各音の相対秒を足して playTones の time に渡すと、setTimeout の揺れに依存しない発音になる。
  audioNow(offsetSec) {
    return (window.Tone ? Tone.now() : 0) + (offsetSec || 0);
  }

  // ---- リズム編用の合成ドラムキット（選択楽器とは独立）----
  // 遅延生成（AudioContext開始後にトリガーされる）。Tone.js の合成音でドラムを作る。
  _ensureDrums() {
    if (this._drums) return;
    const bus = new Tone.Gain(0.9).connect(outBus());
    // キック：低い MembraneSynth
    const kick = new Tone.MembraneSynth({ pitchDecay: 0.03, octaves: 5, oscillator: { type: "sine" }, envelope: { attack: 0.001, decay: 0.30, sustain: 0, release: 0.08 } });
    kick.volume.value = 2; kick.connect(bus);
    // スネア：白色ノイズ＋バンドパス
    const snare = new Tone.NoiseSynth({ noise: { type: "white" }, envelope: { attack: 0.001, decay: 0.16, sustain: 0 } });
    const snareFilt = new Tone.Filter(1700, "bandpass"); snareFilt.Q.value = 0.9;
    snare.connect(snareFilt); snareFilt.connect(bus); snare.volume.value = -5;
    // ハイハット：ごく短い白色ノイズ＋ハイパス
    const hat = new Tone.NoiseSynth({ noise: { type: "white" }, envelope: { attack: 0.001, decay: 0.03, sustain: 0 } });
    const hatFilt = new Tone.Filter(8000, "highpass"); hat.connect(hatFilt); hatFilt.connect(bus); hat.volume.value = -14;
    // 木魚系（拍のクリック／クラーベ）：短い MembraneSynth
    const wood = new Tone.MembraneSynth({ pitchDecay: 0.008, octaves: 2, oscillator: { type: "triangle" }, envelope: { attack: 0.001, decay: 0.11, sustain: 0, release: 0.02 } });
    wood.volume.value = -5; wood.connect(bus);
    this._drums = { bus, kick, snare, hat, wood };
  }

  // 層の pitch からドラムの種類を推定（curriculum の慣習：C2/3=キック, A=スネア, F#=ハイハット, E=クラーベ, C5/6=クリック）
  drumForPitch(pitch) {
    const p = pitch || "C5";
    if (p[0] === "C" && (p.indexOf("1") >= 0 || p.indexOf("2") >= 0 || p.indexOf("3") >= 0)) return "kick";
    if (p[0] === "A") return "snare";
    if (p.indexOf("F#") === 0 || p.indexOf("G#") === 0) return "hihat";
    if (p[0] === "E") return "clave";
    return "click";
  }

  // ドラムを1発鳴らす。accent=強拍（大きめ・明るめ）。
  playDrum(type, accent) {
    if (!this.started) return;
    this._ensureDrums();
    const d = this._drums;
    try {
      if (type === "kick") d.kick.triggerAttackRelease("C1", "8n", undefined, accent ? 1 : 0.82);
      else if (type === "snare") d.snare.triggerAttackRelease("16n", undefined, accent ? 1 : 0.7);
      else if (type === "hihat") d.hat.triggerAttackRelease("32n", undefined, accent ? 0.95 : 0.6);
      else if (type === "clave") d.wood.triggerAttackRelease(accent ? "C6" : "G5", "16n", undefined, accent ? 1 : 0.8);
      else d.wood.triggerAttackRelease(accent ? "C5" : "C4", "16n", undefined, accent ? 1 : 0.72); // click
    } catch (e) {}
  }

  // ヒント表示（ピッチクラスで一致する鍵盤を縁取り）。オクターブに依存しない。
  setHints(midiNotes) {
    const pcs = new Set(midiNotes.map(pitchClass));
    for (let o = 0; o <= DISPLAY_MAX; o++) {
      const el = this.keyEls[o];
      if (el) el.classList.toggle("hint", pcs.has(pitchClass(this.offMidi(o))));
    }
  }

  // 特定の実MIDI（その積み方＝ボイシング）だけを光らせる。転回形の可視化用。
  setHintsMidi(midiNotes) {
    const offs = new Set(midiNotes.map((m) => m - this.baseMidi()));
    for (let o = 0; o <= DISPLAY_MAX; o++) {
      const el = this.keyEls[o];
      if (el) el.classList.toggle("hint", offs.has(o));
    }
  }
}

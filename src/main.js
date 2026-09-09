// main.js — 全体の組み立て。鍵盤・ワークスペース・ドロワー・キーボード入力をつなぐ。
//
// このアプリの本体は「楽譜をつくること」＝楽譜エディタ。モードタブは持たない。
// AI生成と音楽Tipsは作業を中断させないドロワーとして開き、
// 自由演奏（弾いてコードを見る）は、鍵盤の上に浮く「いま鳴っている和音」に溶けている。

const piano = new Piano(document.getElementById("piano"));

// 各機能。editor が常時の作業対象で、compose / learn はドロワーの中身。
// free は「弾いた音の表示」だけを受け持つ（画面は鍵盤の上に浮くパネル）。
const modes = {
  free: new FreeMode(piano),
  learn: new LearnMode(piano),
  compose: new ComposeMode(piano),
  editor: new EditorMode(piano),
};

// いま鍵盤入力を受け取るもの。ドロワーを開いている間はそちらへ渡す。
let currentMode = "editor";

// 鍵盤の状態が変わるたびに通知する。
// 「いま鳴っている和音」は、どのモードにいても常に更新する
// （弾けば必ず今の和音が読める＝自由演奏が特別なモードでなくなる）。
piano.onChange((notes) => {
  modes.free.update(notes);
  const m = modes[currentMode];
  if (m && m !== modes.free && typeof m.update === "function") m.update(notes);
});

function switchMode(mode) {
  if (mode === currentMode) return;
  const prev = modes[currentMode];
  if (prev && typeof prev.leave === "function") prev.leave();
  currentMode = mode;
  document.body.dataset.mode = mode;
  const next = modes[mode];
  if (next && typeof next.enter === "function") next.enter();
}
document.body.dataset.mode = currentMode;

// ---- AI生成 / 音楽Tips（右上の道具）----
// どちらも曲づくりの本筋ではないので、曲の一覧と同じ列には並べない
// （docs/design.md「別枠のものを並べない」）。幅が要るのでドロワーとして左から出し、
// 開いている間はそちらが鍵盤入力を受け取る。閉じるとエディタへ戻る。
const scrim = document.getElementById("drawer-scrim");
const DRAWERS = {
  "drawer-ai": { btn: "tab-ai", mode: "compose" },
  "drawer-tips": { btn: "tab-tips", mode: "learn" },
};
let openDrawer = null;

function setDrawer(id) {
  Object.entries(DRAWERS).forEach(([did, d]) => {
    const el = document.getElementById(did);
    const on = did === id;
    if (el) el.hidden = !on;
    const btn = document.getElementById(d.btn);
    if (btn) {
      btn.classList.toggle("on", on);
      btn.setAttribute("aria-expanded", on ? "true" : "false");
    }
  });
  if (scrim) scrim.hidden = !id;
  document.body.classList.toggle("drawer-open", !!id);
  openDrawer = id;
  switchMode(id ? DRAWERS[id].mode : "editor");
}

// タブではなく開閉なので、開いているものをもう一度押したら閉じる。
Object.entries(DRAWERS).forEach(([id, d]) => {
  const btn = document.getElementById(d.btn);
  if (btn) btn.addEventListener("click", () => setDrawer(openDrawer === id ? null : id));
});
document.querySelectorAll("[data-close]").forEach((b) =>
  b.addEventListener("click", () => setDrawer(null)));
if (scrim) scrim.addEventListener("click", () => setDrawer(null));
window.addEventListener("keydown", (e) => {
  // Esc はドロワーを閉じる。エディタ側の Esc（選択解除）より先に処理する。
  if (e.key === "Escape" && openDrawer) { e.preventDefault(); e.stopPropagation(); setDrawer(null); }
}, true);

// ---- 丸ボタンの列：値を持つものは触れると開く ----
// ホバーで開き、クリック（Enter/Space も同じ）で固定する。ホバーだけにすると
// タッチとキーボードで届かないので、必ずクリックでも開けるようにしてある。
// 固定してあるものは、外を押すか Esc で閉じる。
(function initRoundPops() {
  const wraps = [...document.querySelectorAll(".rwrap[data-pop]")];
  let pinned = null;
  let hovered = null;

  // セレクトの一覧（selectmenu.js）は body 直下に出る。ポップの外側だが「中の続き」なので、
  // ここを外だと判定すると、選ぼうとした瞬間にポップごと閉じてしまう。
  const inside = (w, el) => !!(w && el && (w.contains(el) || (el.closest && el.closest(".selmenu"))));
  const menuOpen = () => typeof SelectMenu !== "undefined" && SelectMenu.isOpen();

  const setOpen = (w, on) => {
    w.classList.toggle("open", on);
    const b = w.querySelector(".rbtn");
    if (b) b.setAttribute("aria-expanded", on ? "true" : "false");
  };
  const unpin = () => { if (pinned) { setOpen(pinned, false); pinned = null; } };

  wraps.forEach((w) => {
    const btn = w.querySelector(".rbtn");
    w.addEventListener("pointerenter", () => {
      hovered = w;
      if (!pinned && !menuOpen()) setOpen(w, true);
    });
    w.addEventListener("pointerleave", () => {
      if (hovered === w) hovered = null;
      // 一覧が開いている間は閉じない（一覧はポップの外に出るので、
      // マウスがそちらへ移ると pointerleave が来る）
      if (pinned !== w && !menuOpen()) setOpen(w, false);
    });
    if (btn) btn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (pinned === w) { unpin(); return; }
      unpin();
      pinned = w;
      setOpen(w, true);
      // 開いたら中の最初の操作へフォーカスを移す（キーボードで辿り着けるように）
      const first = w.querySelector("select, button, input");
      if (first) first.focus();
    });
    // フォーカスが外れたら閉じる。ただし一覧へ移っただけのときは閉じない
    w.addEventListener("focusout", () => {
      setTimeout(() => {
        if (pinned === w || menuOpen()) return;
        if (!inside(w, document.activeElement)) setOpen(w, false);
      }, 0);
    });
  });

  // 外を押したら、開いているものは全部畳む。固定したものだけを見ていると、
  // ホバーで開いたまま一覧へ手が移ったものが取り残される（マウスがもう戻ってこない）。
  window.addEventListener("pointerdown", (e) => {
    wraps.forEach((w) => {
      if (!w.classList.contains("open")) return;
      if (inside(w, e.target)) return;
      setOpen(w, false);
      if (pinned === w) pinned = null;
    });
  }, true);
  // 一覧を閉じたあと、マウスがポップの外にあるなら畳む
  // （一覧のせいで開けたままになっていたものを片づける）
  window.addEventListener("pointerup", () => {
    setTimeout(() => {
      if (menuOpen()) return;
      wraps.forEach((w) => { if (w !== pinned && w !== hovered) setOpen(w, false); });
    }, 0);
  });
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && pinned && !menuOpen()) { e.stopPropagation(); unpin(); }
  }, true);
})();

// ---- 左の列の開閉 ----
// 楽譜の幅を最大化したいときに畳める。
[["lib-toggle", "lib-hidden", "サイドバー"]].forEach(([id, cls, name]) => {
  const btn = document.getElementById(id);
  if (!btn) return;
  const apply = (hidden) => {
    document.body.classList.toggle(cls, hidden);
    btn.title = `${name}を${hidden ? "開く" : "閉じる"}`;
    btn.setAttribute("aria-label", btn.title);
    try { localStorage.setItem("piano-" + cls, hidden ? "1" : "0"); } catch (e) {}
    if (modes.editor && typeof modes.editor.onResize === "function") modes.editor.onResize();
  };
  let hidden = false;
  try { hidden = localStorage.getItem("piano-" + cls) === "1"; } catch (e) {}
  apply(hidden);
  btn.addEventListener("click", () => { hidden = !hidden; apply(hidden); });
});

// ---- テーマ切り替え（ライト / ダーク） ----
// 明示指定が無いときは OS 設定に追従。トグルすると localStorage に保存して固定する。
(function initTheme() {
  const root = document.documentElement;
  const btn = document.getElementById("theme-toggle");
  if (!btn) return;
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  const effective = () => root.getAttribute("data-theme") || (media.matches ? "dark" : "light");
  const sync = () => btn.setAttribute("aria-pressed", effective() === "dark" ? "true" : "false");
  btn.addEventListener("click", () => {
    const next = effective() === "dark" ? "light" : "dark";
    root.setAttribute("data-theme", next);
    try { localStorage.setItem("piano-theme", next); } catch (e) {}
    sync();
  });
  // 明示指定が無い間は OS 設定の変化に追従
  media.addEventListener("change", () => { if (!root.getAttribute("data-theme")) sync(); });
  sync();
})();

// ---- ウィンドウリサイズ ----
// 画面左端ドッキングのサイドレール用に、ヘッダー・下部ドックの実高さをCSS変数へ反映
const appBarEl = document.querySelector(".topbar");
const pianoWrapEl = document.querySelector(".piano-wrap");
function updateRailBounds() {
  const st = document.documentElement.style;
  if (appBarEl) st.setProperty("--rail-top", appBarEl.offsetHeight + "px");
  if (pianoWrapEl) st.setProperty("--rail-bottom", pianoWrapEl.offsetHeight + "px");
}
updateRailBounds();
window.addEventListener("load", updateRailBounds);  // フォント読込等で高さが変わった後にも追従

// 画面幅は固定ではなくウィンドウに追従するため、幅に合わせて描画し直す必要がある
// モード（楽譜の段組みなど）へデバウンスして通知する。
let resizeTimer = null;
window.addEventListener("resize", () => {
  updateRailBounds();
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    const m = modes[currentMode];
    if (m && typeof m.onResize === "function") m.onResize();
  }, 200);
});

// AI生成ドロワーから「この楽譜に取り込む」ためのAPI。
// ドロワーを閉じて作業画面へ戻し、生成した曲を開く＝そのまま編集の続きに入れる。
window.appOpenInEditor = (songId) => {
  setDrawer(null);
  if (songId) modes.editor.loadSong(songId);
};

// ---- キー（左端の音）----
// 12音のチップで選ぶ。セレクトより「今どれか」が一目で分かり、隣の音へも1クリックで動ける。
// 音色は選ばせない（鍵盤は楽譜で選んでいるパートの楽器で鳴る）。
const TONIC_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
// 選べるのは幹音（CDEFGAB）だけ。左端が黒鍵になる調は鍵盤の見た目が崩れるうえ、
// 幹音を左端にすれば黒鍵は白鍵の間に収まるので、実用上これで足りる。
const TONIC_CHOICES = [0, 2, 4, 5, 7, 9, 11];
const tonicChipsEl = document.getElementById("tonic-chips");
const tonicChips = TONIC_CHOICES.map((pc) => {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "tonic-chip";
  b.textContent = TONIC_NAMES[pc];
  b.dataset.pc = pc;
  b.title = `キー: ${TONIC_NAMES[pc]}（PCキーの A がこの音になります）`;
  b.addEventListener("click", () => setTonic(pc));
  tonicChipsEl.appendChild(b);
  return b;
});
function syncTonicChips() {
  tonicChips.forEach((b) => {
    const on = parseInt(b.dataset.pc, 10) === piano.tonic;
    b.classList.toggle("active", on);
    b.setAttribute("aria-pressed", on ? "true" : "false");
  });
}
function setTonic(pc) {
  piano.setTonic(pc);
  syncTonicChips();
  const m = modes[currentMode];
  if (m && typeof m.onTranspose === "function") m.onTranspose();
}
syncTonicChips();
// 他所（AI生成など）が調を変えたときにもチップの選択を合わせる
window.appSyncTonic = syncTonicChips;

// ---- オクターブ操作 ----
document.getElementById("oct-down").addEventListener("click", () => piano.shiftOctave(-1));
document.getElementById("oct-up").addEventListener("click", () => piano.shiftOctave(1));

// ---- PCキーボード入力 ----
// 押しっぱなしのリピートを無視するため、押下中のキーを管理
const heldKeys = new Set();

window.addEventListener("keydown", async (e) => {
  if (e.repeat) return;
  // モード側（楽譜エディタ等）が処理済みのキーは無視
  if (e.defaultPrevented) return;
  // フォーム操作中（select等）はピアノ入力を無効化
  if (["select", "input", "textarea"].includes(document.activeElement.tagName.toLowerCase())) return;
  // セレクトの一覧（自前の div）を開いている間も、鍵盤へは流さない
  if (typeof SelectMenu !== "undefined" && SelectMenu.isOpen()) return;

  // 矢印上下でオクターブ変更
  if (e.key === "ArrowUp") { e.preventDefault(); piano.shiftOctave(1); return; }
  if (e.key === "ArrowDown") { e.preventDefault(); piano.shiftOctave(-1); return; }

  // Ctrl/Cmd/Alt 付きのショートカット（コピー・アンドゥ等）で発音しない
  if (e.ctrlKey || e.metaKey || e.altKey) return;

  const key = e.key.toLowerCase();
  const off = piano.offsetForKey(key);
  if (off === undefined) return;
  e.preventDefault();
  if (heldKeys.has(key)) return;
  // 「押している」の記録は await の前に行う。初回は音源の読み込みで ensureAudio が
  // 数百ms かかることがあり、その間に keyup が先に処理されると、あとから noteOn だけが
  // 走って音が鳴りっぱなしになる（＝音符も入りっぱなしになる）。
  heldKeys.add(key);
  await piano.ensureAudio();
  if (!heldKeys.has(key)) return;      // 待っている間に離されていたら鳴らさない
  piano.noteOn(off);
});

window.addEventListener("keyup", (e) => {
  const key = e.key.toLowerCase();
  const off = piano.offsetForKey(key);
  if (off === undefined) return;
  heldKeys.delete(key);
  piano.noteOff(off);
});

// マウス操作でも音声を有効化
document.body.addEventListener("mousedown", () => piano.ensureAudio(), { once: true });

// ---- メトロノーム ----
// 選択楽器とは独立した専用クリック音を、オーディオクロックの絶対時刻へ先読み予約する
// （setInterval の揺れに依存せず、一定テンポで刻む）。4拍子の頭(1拍目)を強拍として強調。
class Metronome {
  constructor(piano) {
    this.piano = piano;
    this.on = false;
    this.bpm = 110;
    this.beat = 0;
    this._synth = null;
    this._timer = null;
    this._next = 0;
    this._starting = false;
    this._songBound = false;   // 曲の再生に同期中は、単体のフリー刻みを止めて曲側から鳴らす
  }
  _ensureSynth() {
    if (this._synth || !window.Tone) return;
    // ポリ音源にする：フリー刻みが予約済みの未来クリックと曲同期クリックが時間的に前後しても、
    // 声部が分かれてモノ音源の「時刻は単調増加」制約に触れず、スケジュールエラーにならない。
    this._synth = new Tone.PolySynth(Tone.Synth, {
      oscillator: { type: "triangle" },
      envelope: { attack: 0.001, decay: 0.045, sustain: 0, release: 0.02 },
    }).toDestination();
    this._synth.volume.value = -6;
  }
  async toggle() {
    if (this.on) { this.stop(); return false; }
    await this.start();
    return this.on;
  }
  async start() {
    if (this._starting || this.on) return;
    this._starting = true;
    await this.piano.ensureAudio();          // AudioContext 開始（初回のみ）
    this._starting = false;
    this._ensureSynth();
    if (!this._synth) return;
    this.on = true;
    this.beat = 0;
    this._next = Tone.now() + 0.12;          // 先読みの余裕
    this._timer = setInterval(() => this._schedule(), 25);
    this._schedule();
  }
  // クリックを1回、オーディオクロックの絶対時刻 time で鳴らす（曲同期・フリー刻み共用）。
  _click(time, accent) {
    if (this._synth) this._synth.triggerAttackRelease(accent ? "C6" : "G5", 0.03, time, accent ? 1 : 0.6);
  }
  _schedule() {
    if (!this.on || !this._synth || this._songBound) return;   // 曲同期中はフリー刻みを止める
    const spb = 60 / this.bpm;               // 1拍の秒数
    const horizon = Tone.now() + 0.08;       // 先読み幅（狭くして曲同期開始時の重なりを抑える）
    while (this._next < horizon) {
      this._click(this._next, this.beat % 4 === 0);            // 4拍子の頭を強拍に
      this._next += spb;
      this.beat++;
    }
  }
  // 曲の再生から呼ぶ: その曲の拍位置(絶対時刻)にクリックを鳴らす。accent=小節頭。
  clickAt(time, accent) { this._click(time, accent); }
  // 曲の再生に同期する/しないを切り替える。同期中はフリー刻みを止め、解除時にフリーを頭から再開。
  bindSong(bound) {
    this._songBound = !!bound;
    if (!bound && window.Tone) { this._next = Tone.now() + 0.06; this.beat = 0; }
  }
  stop() {
    this.on = false;
    this._songBound = false;
    if (this._timer) { clearInterval(this._timer); this._timer = null; }
  }
  setBpm(v) {
    this.bpm = Math.max(30, Math.min(300, Math.round(v) || 110));  // 進行中でも次拍から新テンポに追従
    return this.bpm;
  }
}

const metro = new Metronome(piano);
piano.metronome = metro;   // 各モードの再生から参照できるようにする（曲に同期してクリック）
// メトロノームはトランスポート（再生・停止の隣）に置く。テンポは曲の設定に従うので、
// 専用の BPM 操作は持たない（同じ値を2か所で設定できると必ず食い違う）。
const metroToggle = document.getElementById("metro-toggle");
const songBpm = () => {
  const song = modes.editor && modes.editor.song;
  return (song && song.bpm) || 110;
};
metroToggle.addEventListener("click", async () => {
  metro.setBpm(songBpm());
  const on = await metro.toggle();
  metroToggle.classList.toggle("on", on);
  metroToggle.setAttribute("aria-pressed", on ? "true" : "false");
});
// 曲のテンポが変わったら、鳴っているメトロノームも次の拍から追従させる
window.appSyncMetroBpm = () => { if (metro.on) metro.setBpm(songBpm()); };

// ---- 鍵盤の表示 / 非表示 ----
// 画面下の鍵盤を隠して楽譜の作業領域を広げられる（PCキー入力は隠しても有効）。
const kbdToggle = document.getElementById("kbd-toggle");
const applyKbdHidden = (hidden) => {
  document.body.classList.toggle("kbd-hidden", hidden);
  kbdToggle.classList.toggle("on", hidden);
  kbdToggle.setAttribute("aria-pressed", hidden ? "true" : "false");
  const lbl = kbdToggle.querySelector(".kbd-toggle-txt");
  if (lbl) lbl.textContent = hidden ? "鍵盤を表示" : "鍵盤を隠す";
  updateRailBounds();                        // ドック高さが変わるのでサイドレールの下端を再計算
};
let kbdHidden = false;
try { kbdHidden = localStorage.getItem("piano-kbd-hidden") === "1"; } catch (e) {}
applyKbdHidden(kbdHidden);
kbdToggle.addEventListener("click", () => {
  kbdHidden = !kbdHidden;
  applyKbdHidden(kbdHidden);
  try { localStorage.setItem("piano-kbd-hidden", kbdHidden ? "1" : "0"); } catch (e) {}
});


// 初期表示。エディタが常時の作業対象なので、起動時にそのまま開く
// （以前はタブ切り替えが enter() を呼んでいた）。
modes.free.update([]);
modes.editor.enter();

// 空のまま放置された「無題の楽譜」は、ページを閉じるときに片付ける（一覧の散らかり防止）。
window.addEventListener("pagehide", () => {
  if (modes.editor && typeof modes.editor.cleanupIfEmpty === "function") modes.editor.cleanupIfEmpty(modes.editor.song);
});

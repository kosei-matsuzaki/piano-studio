// rolledit.js — ピアノロールの編集画面。
//
// 編集するのは **1 つのブロックの中**（editor.curBlock()）。音はブロックの頭からの相対位置で、
// 楽譜は roll.js が組み立てる見るだけの表示になる。
//
// 音は div で置く（canvas ではない）。数百個までなら十分速く、
// 当たり判定も見た目もアプリのトークンにそのまま乗るため。
// 縦＝音高（1 半音 1 行）、横＝時間（拍）。

// 鍵盤の全域。これより外を描かないと、鳴るのに掴めない音ができる
const ROLL_LOW = 21;              // A0
const ROLL_HIGH = 108;            // C8
const ROLL_ROW = 13;              // 1 半音ぶんの高さ(px)
const ROLL_BEAT = 56;             // 1 拍ぶんの幅(px)。ズームで変わる基準値
const ROLL_ZOOM = [28, 40, 56, 80, 112];
const ROLL_EDGE = 7;              // 右端をつかんで長さを変えられる幅(px)
const ROLL_BLACK = [1, 3, 6, 8, 10];
const WHEEL_STEP = 40;            // 倍率を 1 段変えるまでに溜めるホイールの量（トラックパッドの細かい量をまとめる）

// Ctrl（Mac は ⌘）＋ホイールで横の倍率を 1 段ずつ変える（ロールと全体で共通。倍率のボタンは置かない）。
// 指している拍が指の下に残るように、描き直したあとで横へ送る。トラックパッドのつまむ操作も同じ道で届く
function wheelZoom(view, e) {
  if (!(e.ctrlKey || e.metaKey) || !view.gridEl) return;
  e.preventDefault();                                   // ブラウザのページ拡大を奪う
  view.wheelAcc = (view.wheelAcc || 0) + (e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY);   // 行単位（Firefox）は px に直す
  if (Math.abs(view.wheelAcc) < WHEEL_STEP) return;
  const d = view.wheelAcc < 0 ? 1 : -1;
  view.wheelAcc = 0;
  const g = view.gridEl.getBoundingClientRect();
  const beat = view.beatOfX(e.clientX - g.left);
  const origin = g.left + view.el.scrollLeft;           // 横に流していないときの盤面の左端
  if (!view.setZoom(d)) return;
  view.el.scrollLeft = Math.max(0, origin + view.xOf(beat) - e.clientX);
}

class RollEditor {
  constructor(el, ed) {
    this.el = el;
    this._scrolled = false;
    this.ed = ed;
    this.grid = 0.25;             // スナップ（16分）
    this.zoom = 2;                // ROLL_ZOOM の何番目か
    this.sel = new Set();         // 選んでいる音（roll の要素そのもの）
    this.clip = [];               // 控えた音（相対位置で持つ）
    this.at = 0;                  // 最後に触った拍。貼り付け先になる
    this.drag = null;
    el.addEventListener("pointerdown", (e) => this.onDown(e));
    el.addEventListener("wheel", (e) => wheelZoom(this, e), { passive: false });   // Ctrl＋ホイールで倍率
    window.addEventListener("pointermove", (e) => this.onMove(e));
    window.addEventListener("pointerup", () => this.onUp());
  }

  // ---- 座標 ----
  // 横の長さ＝ブロックの長さ。ブロックの中だけを見せる画面なので、外は描かない
  beats() {
    const bb = edBarBeats(this.ed.song);
    const b = this.block();
    return b ? b.len : bb * 2;
  }
  get beatW() { return ROLL_ZOOM[this.zoom]; }
  xOf(beat) { return beat * this.beatW; }
  beatOfX(x) { return x / this.beatW; }
  yOf(midi) { return (ROLL_HIGH - midi) * ROLL_ROW; }
  snap(beat) { return Math.max(0, Math.round(beat / this.grid) * this.grid); }
  beatAt(x) { return this.snap(x / this.beatW); }
  midiAt(y) { return Math.max(ROLL_LOW, Math.min(ROLL_HIGH, ROLL_HIGH - Math.floor(y / ROLL_ROW))); }

  // 押した場所を盤面の座標に直す
  spot(e) {
    const g = this.gridEl.getBoundingClientRect();
    return { x: e.clientX - g.left, y: e.clientY - g.top };
  }

  // いま編集しているブロック。無ければ null（描くものが無い）
  block() { return this.ed.curBlock ? this.ed.curBlock() : null; }

  // 箱の無いパートへ Tab で移ってきたとき、書く前に箱を作る。ロールは頭から描いているので、頭に 1 小節
  ensureBlock() {
    const pt = this.ed.curPart();
    if (!pt || this.block()) return;
    const b = { id: edNewId(), at: 0, len: edBarBeats(this.ed.song), roll: [] };
    pt.blocks = [b];
    this.ed.blockId = b.id;
  }
  // ブロックの頭（曲の頭からの拍）。目盛りと再生ヘッドはこのぶんずらして読む
  origin() { const b = this.block(); return b ? b.at : 0; }

  rollOf(i) {
    // i はパート番号だが、書き込み先はそのパートの「いま開いているブロック」だけ。
    // ほかのパートは見えるだけなので、置き先は常に 1 つに絞られる。
    const b = i === this.ed.track ? this.block() : null;
    if (!b) return [];
    if (!Array.isArray(b.roll)) b.roll = [];
    return b.roll;
  }

  // ---- 描画 ----
  render() {
    const song = this.ed.song;
    this.el.innerHTML = "";
    if (!song) return;
    const bb = edBarBeats(song);
    const total = this.beats();

    const wrap = document.createElement("div");
    wrap.className = "roll";
    wrap.style.setProperty("--roll-w", this.xOf(total) + "px");
    wrap.style.setProperty("--roll-h", (ROLL_HIGH - ROLL_LOW + 1) * ROLL_ROW + "px");

    const grid = this.gridOf(song, total, bb);
    const lane = document.createElement("div");
    lane.className = "roll-lane";
    lane.appendChild(this.rulerOf(total, bb));
    lane.appendChild(grid);
    wrap.appendChild(this.keysOf());
    wrap.appendChild(lane);
    this.el.appendChild(wrap);
    this.gridEl = grid;
    this.paintLoop();
    // 初回だけ真ん中（C4 あたり）へ寄せる。上端は C8 で、まず使わない高さなので。
    // 呼び出し側がスクロール位置を戻すので、初回かどうかを渡せるようにしておく。
    this.first = !this._scrolled;
    if (this.first) {
      this._scrolled = true;
      this.el.scrollTop = Math.max(0, this.yOf(72) - this.el.clientHeight / 2);
    }
  }

  // 左の目盛りは鍵盤の形にする。黒鍵は幅を詰めて色を変え、
  // 縦がどの音かを数えずに読めるようにする。C だけ音名を出す。
  keysOf() {
    const keys = document.createElement("div");
    keys.className = "roll-keys";
    const keyPad = document.createElement("div");
    keyPad.className = "roll-keypad";                 // 小節目盛りのぶんの高さを合わせる
    keys.appendChild(keyPad);
    for (let m = ROLL_HIGH; m >= ROLL_LOW; m--) {
      const k = document.createElement("div");
      const black = ROLL_BLACK.includes(((m % 12) + 12) % 12);
      k.className = "roll-key" + (black ? " black" : "");
      if (m % 12 === 0) k.textContent = midiToName(m);
      k.title = midiToName(m);
      keys.appendChild(k);
    }
    return keys;
  }

  // 上端の小節目盛り。いま何小節目かが読めないと、長い曲で位置が分からない
  rulerOf(total, bb) {
    const ruler = document.createElement("div");
    ruler.className = "roll-ruler";
    for (let b = 0; b <= total + 1e-6; b += bb) {
      const mark = document.createElement("div");
      mark.className = "roll-tick";
      mark.style.left = this.xOf(b) + "px";
      mark.textContent = String(Math.round((b + this.origin()) / bb) + 1);
      ruler.appendChild(mark);
    }
    this.loopEl = document.createElement("div");
    this.loopEl.className = "roll-loop";
    ruler.appendChild(this.loopEl);
    // 押すとそこへ飛ぶ。止まっていれば入力位置、鳴っていれば再生の位置（位置のバーを押したのと同じ）
    ruler.addEventListener("pointerdown", (e) => {
      const at = this.beatAt(e.clientX - ruler.getBoundingClientRect().left);
      if (this.ed.seek) this.ed.seek.jump(this.origin() + at);
      else this.setAt(at);
    });
    return ruler;
  }

  // ループの区間を目盛りに出す。見るだけで、引くのは全体の目盛り。
  // ブロックの外へ続いている側は、端の線を出さない（そこは区間の端ではない）
  paintLoop() {
    if (!this.loopEl) return;
    const ed = this.ed;
    const lp = (ed.song && ed.song.loop) || ed.loopRange();
    const org = this.origin(), len = this.beats();
    const a = lp ? Math.max(0, lp.from - org) : 0, z = lp ? Math.min(len, lp.to - org) : 0;
    this.loopEl.hidden = !lp || z <= a;
    if (this.loopEl.hidden) return;
    this.loopEl.classList.toggle("on", !!(ed.arr && ed.arr.loopOn));
    this.loopEl.classList.toggle("whole", !ed.song.loop);
    this.loopEl.classList.toggle("open-l", lp.from < org);
    this.loopEl.classList.toggle("open-r", lp.to > org + len);
    this.loopEl.style.left = this.xOf(a) + "px";
    this.loopEl.style.width = this.xOf(z - a) + "px";
  }

  // 黒鍵の段・拍と小節の線・音・キャレット・選択の矩形・再生ヘッド
  gridOf(song, total, bb) {
    const grid = document.createElement("div");
    grid.className = "roll-grid";
    for (let m = ROLL_HIGH; m >= ROLL_LOW; m--) {
      if (!ROLL_BLACK.includes(((m % 12) + 12) % 12)) continue;
      const r = document.createElement("div");
      r.className = "roll-row";
      r.style.top = this.yOf(m) + "px";
      grid.appendChild(r);
    }
    // 拍の線は整数拍、小節線は拍子ぶん（9/8 や 7/8 は 4.5 / 3.5 拍で割り切れない）
    const line = (b, bar) => {
      const el = document.createElement("div");
      el.className = "roll-line" + (bar ? " bar" : "");
      el.style.left = this.xOf(b) + "px";
      grid.appendChild(el);
    };
    for (let b = 0; b <= total; b++) line(b, false);
    for (let b = 0; b <= total + 1e-6; b += bb) line(b, true);
    // 音。いま編集しているパートを主役に、ほかのパートは後ろへ引く
    // 編集しているブロックの音と、同じ時間帯に鳴るほかのパートの音（見えるだけ）。
    // ほかのパートを消すと「何に合わせて置いているのか」が分からなくなる。
    const org = this.origin(), len = this.beats();
    (song.parts || []).forEach((pt, pi) => {
      const notes = pi === this.ed.track ? (this.rollOf(pi) || []).map((n) => ({ ...n, _src: n }))
        : partNotes(pt).filter((n) => n.at + n.dur > org && n.at < org + len)
            .map((n) => ({ ...n, at: n.at - org }));
      const range = rollRange(notes);
      notes.forEach((n) => grid.appendChild(this.noteEl(n._src || n, pi, range, n.at)));
    });

    this.caretEl = document.createElement("div");
    this.caretEl.className = "roll-caret";
    this.caretEl.style.left = this.xOf(this.at) + "px";
    grid.appendChild(this.caretEl);
    this.bandEl = document.createElement("div");
    this.bandEl.className = "roll-band";
    this.bandEl.hidden = true;
    grid.appendChild(this.bandEl);
    this.headEl = document.createElement("div");
    this.headEl.className = "roll-head";
    this.headEl.hidden = true;
    grid.appendChild(this.headEl);
    return grid;
  }

  // at を別に受けるのは、ほかのパートの音を「ブロックの中の位置」に直して描くため
  noteEl(n, pi, range, at) {
    const el = document.createElement("div");
    el.className = "roll-note" + (pi === this.ed.track ? "" : " other") + (this.sel.has(n) ? " sel" : "");
    rollPaintNote(el, pi, n.midi, range.lo, range.hi);
    // 拍の線の内側（線の右隣から次の線まで）に置く。線に重ねると、音が左へずれて見える
    el.style.left = this.xOf(at == null ? n.at : at) + 1 + "px";
    el.style.top = this.yOf(n.midi) + "px";
    const w = Math.max(6, this.xOf(n.dur) - 1);
    el.style.width = w + "px";
    if (w >= 34) el.textContent = midiToName(n.midi);
    el.title = midiToName(n.midi) + " ・ " + n.dur + " 拍";
    el._note = n;
    el._part = pi;
    return el;
  }

  // ---- 操作 ----
  onDown(e) {
    if (e.button !== 0 || !this.ed.song) return;
    // 盤面の中だけを受ける。左の鍵盤目盛りや下の余白で受けると、
    // 座標が盤面の外になって 0 拍目・最低音に音が置かれてしまう。
    if (!this.gridEl || !this.gridEl.contains(e.target)) return;
    const hit = e.target.closest && e.target.closest(".roll-note");
    const at = this.spot(e);
    this.setAt(this.beatAt(at.x));
    if (hit && hit._part === this.ed.track) {
      const n = hit._note;
      if (e.shiftKey) { this.sel.has(n) ? this.sel.delete(n) : this.sel.add(n); this.paint(); return; }
      if (!this.sel.has(n)) this.sel = new Set([n]);
      this.ed.pushUndo();
      const mode = e.clientX > hit.getBoundingClientRect().right - ROLL_EDGE ? "size" : "move";
      this.drag = { mode, x: at.x, y: at.y, base: this.snapshot() };
    } else if (hit) {
      return;                                   // ほかのパートの音は触らない
    } else if (!e.shiftKey) {
      // 空きをなぞる＝範囲で選ぶ（押しただけなら選択が外れる）。音を置くのは Shift＋押す。
      // 押すたびに音が増えると、選択を外そうと空きを押す手癖で音が置かれてしまう
      this.drag = { mode: "band", x: at.x, y: at.y };
      this.sel = new Set();
      this.paint();
    } else {
      this.ed.pushUndo();
      this.ed.prepareInput();                   // 箱の無いパートなら、ここで作る（置いた音を消さない）
      const n = { midi: this.midiAt(at.y), at: this.beatAt(at.x), dur: this.ed.curBeats || 1 };
      // 置いた長さは覚えて、次に置くときと鍵盤入力の既定にする
      this.rollOf(this.ed.track).push(n);
      this.sel = new Set([n]);
      this.drag = { mode: "size", x: at.x, y: at.y, base: this.snapshot() };
      this.ed.audition({ midis: [n.midi] });
      this.commit();
    }
  }

  // 動かす前の位置を控える（相対で動かすため）
  snapshot() {
    return [...this.sel].map((n) => ({ n, at: n.at, dur: n.dur, midi: n.midi }));
  }

  onMove(e) {
    if (!this.drag) return;
    const at = this.spot(e);
    const d = this.drag;
    if (d.mode === "band") { this.band(d, at); return; }
    const dStep = Math.round((at.x - d.x) / this.beatW / this.grid) * this.grid;
    const dRow = Math.round((at.y - d.y) / ROLL_ROW);
    let moved = false;
    d.base.forEach((b) => {
      if (d.mode === "size") {
        const dur = Math.max(this.grid, b.dur + dStep);
        if (dur !== b.n.dur) { b.n.dur = dur; moved = true; }
      } else {
        const nat = Math.max(0, b.at + dStep);
        const midi = Math.max(ROLL_LOW, Math.min(ROLL_HIGH, b.midi - dRow));
        if (nat !== b.n.at || midi !== b.n.midi) {
          if (midi !== b.n.midi) this.ed.audition({ midis: [midi] });
          b.n.at = nat; b.n.midi = midi; moved = true;
        }
      }
    });
    if (moved) this.commit();
  }

  // 範囲の枠を引き、そこに掛かる音を選ぶ
  band(d, at) {
    const x1 = Math.min(d.x, at.x), x2 = Math.max(d.x, at.x);
    const y1 = Math.min(d.y, at.y), y2 = Math.max(d.y, at.y);
    if (this.bandEl) {
      this.bandEl.hidden = false;
      this.bandEl.style.left = x1 + "px"; this.bandEl.style.top = y1 + "px";
      this.bandEl.style.width = (x2 - x1) + "px"; this.bandEl.style.height = (y2 - y1) + "px";
    }
    const b1 = x1 / this.beatW, b2 = x2 / this.beatW;
    const hi = this.midiAt(y1), lo = this.midiAt(y2);
    this.sel = new Set(this.rollOf(this.ed.track).filter((n) =>
      n.at < b2 && n.at + n.dur > b1 && n.midi >= lo && n.midi <= hi));
    this.paint();
  }

  onUp() {
    if (!this.drag) return;
    const wasBand = this.drag.mode === "band";
    // 引いた長さを覚える。音価パレットの代わりで、次に置く音と鍵盤入力の既定になる
    if (this.drag.mode === "size" && this.sel.size === 1) {
      this.ed.curBeats = [...this.sel][0].dur;
    }
    this.drag = null;
    if (this.bandEl) this.bandEl.hidden = true;
    if (wasBand) { this.paint(); return; }
    this.grow();
    this.ed.save();
    this.ed.render();
  }

  // 置いた／動かした結果をロールに反映して描き直す（保存は指を離したときだけ）
  commit() {
    this.rollOf(this.ed.track).sort((a, b) => a.at - b.at || a.midi - b.midi);
    this.draw();
  }

  draw() { this.render(); }

  // 選び直しだけのときは、光り方だけ塗り替える（描き直すと枠が消える）
  paint() {
    if (!this.gridEl) return;
    this.gridEl.querySelectorAll(".roll-note").forEach((el) => {
      el.classList.toggle("sel", this.sel.has(el._note));
    });
  }

  // ---- 表示の倍率と刻み ----
  // 1 段ずつ（Ctrl＋ホイール、wheelZoom）。変わったら true
  setZoom(d) {
    const z = Math.max(0, Math.min(ROLL_ZOOM.length - 1, this.zoom + d));
    if (z === this.zoom) return false;
    this.zoom = z;
    this.ed.renderRoll();
    return true;
  }
  setGrid(g) { this.grid = g > 0 ? g : 0.25; }

  // 再生ヘッドが見えるように横へ追う
  follow(beat) {
    const x = this.xOf(beat), w = this.el.clientWidth;
    if (x < this.el.scrollLeft + 60) this.el.scrollLeft = Math.max(0, x - 60);
    else if (x > this.el.scrollLeft + w - 120) this.el.scrollLeft = x - w + 120;
  }

  // 置いた音がブロックからはみ出したら、小節単位で伸ばす。
  // 「置けない」で止めず、置いたぶんだけ箱が育つ（決めた挙動）。
  // 伸びて同じパートの次の箱に当たったら、ひとつにまとめる（箱は重ねない。中の音はそのまま残す）
  grow() {
    const b = this.block();
    if (!b) return;
    const bb = edBarBeats(this.ed.song);
    const need = rollEnd(b.roll);
    if (need <= b.len) return;
    b.len = Math.ceil(need / bb) * bb;
    const pt = this.ed.curPart();
    const hitOf = () => pt.blocks.find((x) => x !== b && x.at >= b.at && x.at < b.at + b.len - 1e-6);
    for (let x = hitOf(); x; x = hitOf()) {
      (x.roll || []).forEach((n) => b.roll.push({ ...n, at: n.at + x.at - b.at }));
      b.len = Math.max(b.len, x.at + x.len - b.at);
      pt.blocks = pt.blocks.filter((y) => y !== x);
    }
  }

  // ---- 入力位置 ----
  // 鍵盤・コード・進行は、ここへ置かれて長さぶん進む。
  setAt(beat) {
    this.at = Math.max(0, this.snap(beat));
    this.ed.resumeAt = null;                    // 入力位置を動かしたら、一時停止した続きの位置よりこちらが勝つ
    if (this.caretEl) this.caretEl.style.left = this.xOf(this.at) + "px";
    this.follow(this.at);
    this.ed.updateStatus();                     // 位置のバーも付いてくる
  }
  moveAt(step) { this.setAt(this.at + step * this.grid); }

  // 音をまとめて置く（和音は同じ拍に並べる）。extra は強弱などの添え物。
  insert(midis, beats, extra) {
    if (!this.ed.song) return;
    const arr = this.rollOf(this.ed.track);
    const dur = beats > 0 ? beats : (this.ed.curBeats || 1);
    (midis || []).forEach((m) => arr.push({ midi: m, at: this.at, dur, ...(extra || {}) }));
    this.setAt(this.at + dur);
    this.grow();
    this.ed.save();
    this.ed.render();
  }

  // ---- 鍵盤で書く ----
  // 押している間は、その和音の音をロールに置いたまま増減させる。
  // 和音は 3 つの鍵盤を物理的に同時には離せないので、短時間に続く離鍵は
  // 「指を離す動作」とみなし、直前に安定していた集合へ戻す。
  live(held) {
    if (!held || !held.length) return this.liveEnd();
    // 履歴は呼ぶ側（editor.update）が、書き込み先の箱を用意する前に 1 段だけ積む
    if (!this.rec) this.rec = { at: this.at, dur: this.ed.curBeats || 1, map: new Map(), set: [], t: 0, stable: null };
    const L = this.rec;
    const now = performance.now();
    if (L.set.length && now - L.t >= ED_LIFT_MS) L.stable = L.set;
    L.set = held.slice();
    L.t = now;
    this.applyLive(held);
  }

  applyLive(midis) {
    const L = this.rec;
    if (!L) return;
    const arr = this.rollOf(this.ed.track);
    [...L.map.keys()].forEach((m) => {
      if (midis.includes(m)) return;
      const i = arr.indexOf(L.map.get(m));
      if (i >= 0) arr.splice(i, 1);
      L.map.delete(m);
    });
    midis.forEach((m) => {
      if (L.map.has(m)) return;
      const n = { midi: m, at: L.at, dur: L.dur };
      arr.push(n);
      L.map.set(m, n);
    });
    this.commit();
  }

  liveEnd() {
    const L = this.rec;
    if (!L) return;
    this.rec = null;
    if (L.stable && L.stable.length > L.set.length && performance.now() - L.t < ED_LIFT_MS) {
      this.rec = L;
      this.applyLive(L.stable);
      this.rec = null;
    }
    if (L.map.size) this.setAt(L.at + L.dur);
    this.grow();
    this.ed.save();
    this.ed.render();
  }

  // ---- 消す・控える・貼る ----
  removeSel() {
    if (!this.sel.size) return;
    const arr = this.rollOf(this.ed.track);
    this.ed.pushUndo();
    [...this.sel].forEach((n) => { const i = arr.indexOf(n); if (i >= 0) arr.splice(i, 1); });
    this.sel = new Set();
    this.grow();
    this.ed.save();
    this.ed.render();
  }

  // 控えるのは相対位置。貼るときは「最後に触った拍」を起点にする。
  copySel(cut) {
    if (!this.sel.size) return;
    const base = Math.min(...[...this.sel].map((n) => n.at));
    this.clip = [...this.sel].map((n) => ({ ...n, at: n.at - base }));
    if (cut) this.removeSel();
  }

  paste() {
    if (!this.clip.length || !this.ed.song) return;
    this.ed.pushUndo();
    this.ed.prepareInput();                   // 箱の無いパートなら、ここで作る（貼った音を消さない）
    const arr = this.rollOf(this.ed.track);
    const put = this.clip.map((n) => ({ ...n, at: this.snap(this.at + n.at) }));
    arr.push(...put);
    this.sel = new Set(put);
    this.grow();
    this.ed.save();
    this.ed.render();
  }

  selectAll() {
    this.sel = new Set(this.rollOf(this.ed.track));
    this.paint();
  }

  // 再生ヘッドは曲の頭からの拍で来る。この画面はブロックの中なので、頭のぶんを引く。
  // ブロックの外を鳴らしているあいだは出さない（出すと端に貼り付いて嘘になる）
  setPlayhead(beat) {
    if (!this.headEl) return;
    const b = beat == null ? null : beat - this.origin();
    this.headEl.hidden = b == null || b < 0 || b > this.beats();
    if (this.headEl.hidden) return;
    this.headEl.style.left = this.xOf(b) + "px";
    this.follow(b);
  }
}

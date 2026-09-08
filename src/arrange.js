// arrange.js — 全パートを俯瞰する画面。
//
// ロールが「1 パートを拡大して音を編集する」ところなのに対し、ここは
// 「曲全体を見て、小節のかたまりを動かす」ところ。
//
// 縦がパート、横が小節。DAW のアレンジ画面と同じ読み方で、
// 音そのものは小さな印としてだけ描く（読むのは形と密度）。
//
// ブロック＝1 パート × 1 小節。掴む単位がこれなので、コピーも貼り付けも
// 「パートの範囲 × 小節の範囲」で決まる。

const ARR_LANE = 56;              // 1 パートぶんの高さ(px)。styles.css の --arr-lane と同じ事実
const ARR_NAME = 116;             // 左のパート名の幅(px)。styles.css の .arr-names の width と同じ事実
// 1 小節ぶんの幅(px)。縮小が要るのは俯瞰する側なので、ロールより下まで刻みを持つ
// （32 小節を 1 画面に入れられる 40px を下端にした）。
const ARR_ZOOM = [40, 60, 92, 140, 200];

class ArrangeView {
  constructor(el, ed) {
    this.el = el;
    this.ed = ed;
    this.zoom = 2;                // ARR_ZOOM の何番目か
    this.sel = null;              // { p0, p1, b0, b1 }（両端を含む）
    this.clip = null;             // { bars, parts:[[rollNote...]] } 相対位置で持つ
    this.drag = null;
    el.addEventListener("pointerdown", (e) => this.onDown(e));
    window.addEventListener("pointermove", (e) => this.onMove(e));
    window.addEventListener("pointerup", () => this.onUp());
  }

  get barW() { return ARR_ZOOM[this.zoom]; }
  // 倍率は 1 段ずつ。姉妹の RollEditor.setZoom と同じ引数の意味にしておく
  // （editor.js の倍率ボタンが、どちらの画面にも同じ呼び方で届く）。
  setZoom(d) {
    const z = Math.max(0, Math.min(ARR_ZOOM.length - 1, this.zoom + d));
    if (z === this.zoom) return;
    this.zoom = z;
    this.ed.render();
  }

  bb() { return edBarBeats(this.ed.song); }
  parts() { return (this.ed.song && this.ed.song.parts) || []; }

  bars() {
    const end = songEnd(this.ed.song);
    // 画面の幅ぶんは必ず引く。曲より短いと、罫の無い白い帯が右に残って読めなくなる
    const fit = Math.ceil((this.el.clientWidth - ARR_NAME) / this.barW);
    return Math.max(4, fit, Math.ceil(end / this.bb()) + 1);
  }

  // 押した場所 → どのパートの何小節目か
  cellAt(e) {
    const g = this.gridEl.getBoundingClientRect();
    return {
      p: Math.max(0, Math.min(this.parts().length - 1, Math.floor((e.clientY - g.top) / ARR_LANE))),
      b: Math.max(0, Math.floor((e.clientX - g.left) / this.barW)),
    };
  }

  render() {
    this.el.innerHTML = "";
    if (!this.ed.song) return;
    const bb = this.bb(), bars = this.bars(), parts = this.parts();

    const wrap = document.createElement("div");
    wrap.className = "arr";
    wrap.style.setProperty("--arr-w", bars * this.barW + "px");
    wrap.style.setProperty("--arr-h", parts.length * ARR_LANE + "px");

    const grid = this.gridOf(parts, bars, bb);
    const lane = document.createElement("div");
    lane.className = "arr-lanes";
    lane.appendChild(this.rulerOf(bars, bb));
    lane.appendChild(grid);
    wrap.appendChild(this.namesOf(parts));
    wrap.appendChild(lane);
    this.el.appendChild(wrap);
    this.gridEl = grid;
    this.paint();
  }

  // 左のパート名。横に流れても残る（sticky）
  namesOf(parts) {
    const names = document.createElement("div");
    names.className = "arr-names";
    const pad = document.createElement("div");
    pad.className = "arr-namepad";
    names.appendChild(pad);
    parts.forEach((pt, i) => {
      const n = document.createElement("div");
      n.className = "arr-name" + (i === this.ed.track ? " cur" : "");
      n.innerHTML = `<span class="arr-name-t">${pt.name || "パート " + (i + 1)}</span>` +
        `<span class="arr-name-i">${instLabel(pt.inst)}</span>`;
      n.title = "クリックで入力先にする／ダブルクリックでロールを開く";
      n.addEventListener("click", () => this.ed.setTrack(i));
      n.addEventListener("dblclick", () => { this.ed.setTrack(i); this.ed.setView("roll"); });
      names.appendChild(n);
    });
    return names;
  }

  // 上端の小節目盛り
  rulerOf(bars, bb) {
    const ruler = document.createElement("div");
    ruler.className = "arr-ruler";
    for (let b = 0; b < bars; b++) {
      const t = document.createElement("div");
      t.className = "arr-tick";
      t.style.left = b * this.barW + "px";
      t.textContent = String(b + 1);
      // 目盛りを押す＝そこから再生する。ロールの目盛りと同じ意味にしておかないと、
      // 画面を替えただけで「Space がどこから鳴るか」が変わってしまう。
      t.addEventListener("pointerdown", () => this.ed.roll.setAt(b * bb));
      ruler.appendChild(t);
    }
    return ruler;
  }

  // レーン・小節線・音・選択の箱・再生ヘッド
  gridOf(parts, bars, bb) {
    const grid = document.createElement("div");
    grid.className = "arr-grid";
    // 罫を先に敷いてから音を置く。逆にすると 1px の小節線が 3px の音を横切って刻む
    parts.forEach((pt, i) => {
      const lane = document.createElement("div");
      lane.className = "arr-lane" + (i === this.ed.track ? " cur" : "");
      lane.style.top = i * ARR_LANE + "px";
      grid.appendChild(lane);
    });
    for (let b = 0; b <= bars; b++) {
      const line = document.createElement("div");
      line.className = "arr-line";
      line.style.left = b * this.barW + "px";
      grid.appendChild(line);
    }
    parts.forEach((pt, i) => this.drawNotes(grid, pt, i, bb));

    this.boxEl = document.createElement("div");
    this.boxEl.className = "arr-sel";
    this.boxEl.hidden = true;
    grid.appendChild(this.boxEl);
    this.headEl = document.createElement("div");
    this.headEl.className = "arr-head";
    this.headEl.hidden = true;
    grid.appendChild(this.headEl);
    return grid;
  }

  // 音は小さな印。そのパートの音域に合わせて縦に散らす（形と密度だけ読めればよい）。
  // 色はロールと同じ規則（色相＝パート、明度＝そのパートの中での音高）なので、
  // 画面を替えても同じ音が同じ色で出る。
  drawNotes(grid, pt, i, bb) {
    const roll = pt.roll || [];
    if (!roll.length) return;
    const { lo, hi } = rollRange(roll);
    const top = i * ARR_LANE;
    roll.forEach((n) => {
      const el = document.createElement("div");
      el.className = "arr-note";
      rollPaintNote(el, i, n.midi, lo, hi);
      el.style.left = (n.at / bb) * this.barW + "px";
      el.style.width = Math.max(2, (n.dur / bb) * this.barW - 1) + "px";
      el.style.top = (top + 8 + (1 - (n.midi - lo) / (hi - lo)) * (ARR_LANE - 20)) + "px";
      grid.appendChild(el);
    });
  }

  // ---- 選ぶ ----
  onDown(e) {
    if (e.button !== 0 || !this.gridEl || !this.gridEl.contains(e.target)) return;
    const c = this.cellAt(e);
    this.drag = c;
    this.sel = { p0: c.p, p1: c.p, b0: c.b, b1: c.b };
    this.paint();
  }

  onMove(e) {
    if (!this.drag) return;
    const c = this.cellAt(e);
    this.sel = {
      p0: Math.min(this.drag.p, c.p), p1: Math.max(this.drag.p, c.p),
      b0: Math.min(this.drag.b, c.b), b1: Math.max(this.drag.b, c.b),
    };
    this.paint();
  }

  onUp() { this.drag = null; }

  paint() {
    if (!this.boxEl) return;
    const s = this.sel;
    this.boxEl.hidden = !s;
    if (!s) return;
    this.boxEl.style.left = s.b0 * this.barW + "px";
    this.boxEl.style.top = s.p0 * ARR_LANE + "px";
    this.boxEl.style.width = (s.b1 - s.b0 + 1) * this.barW + "px";
    this.boxEl.style.height = (s.p1 - s.p0 + 1) * ARR_LANE + "px";
  }

  // ---- ブロックを控える・貼る・消す ----
  // 控えるのは「選んだ小節の範囲に始まる音」を、範囲の頭からの相対位置で。
  copySel(cut) {
    const s = this.sel;
    if (!s) return;
    const bb = this.bb(), from = s.b0 * bb, to = (s.b1 + 1) * bb;
    this.clip = { bars: s.b1 - s.b0 + 1, parts: [] };
    for (let p = s.p0; p <= s.p1; p++) {
      const roll = (this.parts()[p] || {}).roll || [];
      this.clip.parts.push(roll.filter((n) => n.at >= from && n.at < to)
        .map((n) => ({ ...n, at: n.at - from })));
    }
    if (cut) this.removeSel();
  }

  paste() {
    const s = this.sel, clip = this.clip;
    if (!s || !clip) return;
    const bb = this.bb(), at = s.b0 * bb;
    this.ed.pushUndo();
    clip.parts.forEach((notes, k) => {
      const pt = this.parts()[s.p0 + k];
      if (!pt) return;
      if (!Array.isArray(pt.roll)) pt.roll = [];
      pt.roll.push(...notes.map((n) => ({ ...n, at: n.at + at })));
      pt.roll.sort((a, b) => a.at - b.at || a.midi - b.midi);
    });
    this.sel = { ...s, b1: s.b0 + clip.bars - 1, p1: Math.min(s.p0 + clip.parts.length - 1, this.parts().length - 1) };
    this.ed.save();
    this.ed.render();
  }

  removeSel() {
    const s = this.sel;
    if (!s) return;
    const bb = this.bb(), from = s.b0 * bb, to = (s.b1 + 1) * bb;
    this.ed.pushUndo();
    for (let p = s.p0; p <= s.p1; p++) {
      const pt = this.parts()[p];
      if (!pt || !Array.isArray(pt.roll)) continue;
      pt.roll = pt.roll.filter((n) => !(n.at >= from && n.at < to));
    }
    this.ed.save();
    this.ed.render();
  }

  // 再生ヘッドが見えるように横へ追う（ロールと同じ）
  follow(x) {
    const w = this.el.clientWidth;
    if (x < this.el.scrollLeft + 60) this.el.scrollLeft = Math.max(0, x - 60);
    else if (x > this.el.scrollLeft + w - 120) this.el.scrollLeft = x - w + 120;
  }

  setPlayhead(beat) {
    if (!this.headEl) return;
    this.headEl.hidden = beat == null || beat < 0;
    if (this.headEl.hidden) return;
    const x = (beat / this.bb()) * this.barW;
    this.headEl.style.left = x + "px";
    this.follow(x + ARR_NAME);
  }

  // ブロックを全部選ぶ（Ctrl+A）。ロールの「そのパートの音を全部」に対して、
  // ここは「全パート × 曲の全小節」＝この画面で掴める最大の範囲。
  selectAll() {
    const n = this.parts().length;
    if (!n) return;
    this.sel = { p0: 0, p1: n - 1, b0: 0, b1: Math.max(0, Math.ceil(songEnd(this.ed.song) / this.bb()) - 1) };
    this.paint();
  }
}

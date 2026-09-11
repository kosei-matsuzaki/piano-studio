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

const ARR_LANE = 72;              // 1 パートぶんの高さ(px)。styles.css の --arr-lane と同じ事実
const ARR_NAME = 188;             // 左の操作盤の幅(px)。styles.css の .arr-names の width と同じ事実
// 1 小節ぶんの幅(px)。縮小が要るのは俯瞰する側なので、ロールより下まで刻みを持つ
// （32 小節を 1 画面に入れられる 40px を下端にした）。
const ARR_ZOOM = [40, 60, 92, 140, 200];
const ARR_GRIP = 8;               // ブロックの右端をつかんで長さを変えられる幅(px)

class ArrangeView {
  constructor(el, ed) {
    this.el = el;
    this.ed = ed;
    this.zoom = 2;                // ARR_ZOOM の何番目か
    // 選ぶのはブロック。マス目の矩形ではなく「どの箱を掴んでいるか」で持つ
    this.selBlocks = new Set();   // ブロックの id
    this.sel = null;              // なぞっている最中の矩形（{p0,p1,b0,b1}）。掴む道具
    this.clip = null;             // 控えたブロック [{ part, at, len, roll }]（相対位置）
    this.drag = null;
    el.addEventListener("pointerdown", (e) => this.onDown(e));
    window.addEventListener("pointermove", (e) => this.onMove(e));
    window.addEventListener("pointerup", (e) => this.onUp(e));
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
    this.closeGoTo();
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

  // 左はパートの操作盤。横に流れても残る（sticky）。
  // ここが「縦にパートが並んでいるのに何もできない」場所だったので、
  // 名前・楽器・並べ替え・削除・ミュート/ソロを全部ここで完結させる。
  // 楽譜画面の札を 2 回クリックしないと設定に辿り着けない、という導線をやめる。
  namesOf(parts) {
    const names = document.createElement("div");
    names.className = "arr-names";
    const pad = document.createElement("div");
    pad.className = "arr-namepad";
    names.appendChild(pad);
    const anySolo = parts.some((p) => p.solo);
    parts.forEach((pt, i) => {
      const n = document.createElement("div");
      n.className = "arr-name" + (i === this.ed.track ? " cur" : "")
        + ((anySolo ? !pt.solo : pt.mute) ? " off" : "");
      n.appendChild(this.nameHead(pt, i));
      n.appendChild(this.nameTools(pt, i, parts.length));
      names.appendChild(n);
    });
    const add = document.createElement("div");
    add.className = "arr-add";
    add.appendChild(this.addRow());
    names.appendChild(add);
    return names;
  }

  // 名前と楽器。名前はその場で直せる（別の画面へ行かせない）。
  // どちらも触れるまで枠を出さない。操作盤は「設定の画面」ではないので、
  // 箱が常に並んでいると、読むものより操作するものが多い列に見える。
  nameHead(pt, i) {
    const head = document.createElement("div");
    head.className = "arr-name-head";
    const nm = document.createElement("input");
    nm.className = "arr-name-t";
    nm.value = pt.name || "パート " + (i + 1);
    nm.maxLength = 24;
    nm.title = "パート名";
    nm.addEventListener("focus", () => this.ed.setTrack(i));
    nm.addEventListener("change", () => this.ed.setPartProp(i, "name", nm.value));
    const inst = document.createElement("select");
    inst.className = "arr-name-i";
    inst.title = "楽器";
    PART_INSTRUMENTS.forEach((k) => {
      const o = document.createElement("option");
      o.value = k; o.textContent = instLabel(k);
      inst.appendChild(o);
    });
    inst.value = pt.inst;
    inst.addEventListener("change", () => this.ed.setPartProp(i, "inst", inst.value));
    head.appendChild(nm);
    head.appendChild(selBox(inst, "sm quiet"));
    return head;
  }

  // 鳴らす/鳴らさない と 並べ替え・削除
  nameTools(pt, i, count) {
    const row = document.createElement("div");
    row.className = "arr-name-tools";
    const btn = (cls, label, title, on, fn, disabled) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "arr-tool " + cls + (on ? " on" : "");
      b.textContent = label;
      b.title = title;
      b.disabled = !!disabled;
      b.setAttribute("aria-pressed", on ? "true" : "false");
      b.addEventListener("click", (e) => { e.stopPropagation(); fn(); });
      return b;
    };
    row.appendChild(btn("m", "M", "このパートを鳴らさない", pt.mute, () => this.ed.togglePartSound(i, "mute")));
    row.appendChild(btn("s", "S", "このパートだけ鳴らす", pt.solo, () => this.ed.togglePartSound(i, "solo")));
    const sp = document.createElement("span");
    sp.className = "arr-tool-sp";
    row.appendChild(sp);
    row.appendChild(btn("mv", "↑", "1つ上へ", false, () => this.ed.movePart(i, -1), i === 0));
    row.appendChild(btn("mv", "↓", "1つ下へ", false, () => this.ed.movePart(i, 1), i === count - 1));
    row.appendChild(btn("del", "✕", "このパートを削除", false, () => this.ed.removePart(i), count <= 1));
    return row;
  }

  // パートを足す。楽器を選んでから足す（勝手に決めない）。
  // 選ぶ欄と足すボタンを横に並べると、188px の列では楽器名が字の途中で切れる。
  // 縦に積んで、どちらにも列の幅をぜんぶ渡す（下は空いているので縦は惜しくない）。
  addRow() {
    const row = document.createElement("div");
    row.className = "arr-add-row";
    const sel = document.createElement("select");
    sel.className = "arr-add-inst";
    sel.title = "足すパートの楽器";
    PART_INSTRUMENTS.forEach((k) => {
      const o = document.createElement("option");
      o.value = k; o.textContent = instLabel(k);
      sel.appendChild(o);
    });
    const used = new Set(this.parts().map((p) => p.inst));
    sel.value = PART_INSTRUMENTS.find((k) => !used.has(k)) || "piano";
    const b = document.createElement("button");
    b.type = "button";
    b.className = "arr-add-btn";
    b.textContent = "＋ 追加";
    b.title = "この楽器でパートを足す";
    b.addEventListener("click", () => this.ed.addPart(sel.value));
    row.appendChild(selBox(sel, "sm"));
    row.appendChild(b);
    return row;
  }

  // 上端の小節目盛り。押すと入力位置、なぞるとループ区間。
  // 同じ場所に 2 つ載せているのは、どちらも「時間のどこか」を指す操作だから。
  // 押しただけか引いたかで分ける（引いた距離が半小節に満たなければ「押した」）。
  rulerOf(bars, bb) {
    const ruler = document.createElement("div");
    ruler.className = "arr-ruler";
    for (let b = 0; b < bars; b++) {
      const t = document.createElement("div");
      t.className = "arr-tick";
      t.style.left = b * this.barW + "px";
      t.textContent = String(b + 1);
      ruler.appendChild(t);
    }
    // 引いてあるループ区間。目盛りの上に帯で出す
    const lp = this.ed.song && this.ed.song.loop;
    if (lp) {
      const band = document.createElement("div");
      band.className = "arr-loop" + (this.ed.loopOn ? " on" : "");
      band.style.left = (lp.from / bb) * this.barW + "px";
      band.style.width = Math.max(2, ((lp.to - lp.from) / bb) * this.barW) + "px";
      band.title = "ループ区間。目盛りをなぞると引き直せます（右クリックで消す）";
      ruler.appendChild(band);
    }
    const beatAt = (clientX) => {
      const r = ruler.getBoundingClientRect();
      return Math.max(0, ((clientX - r.left) / this.barW)) * bb;
    };
    const snap = (beat) => Math.round(beat / bb) * bb;      // 小節に吸い付く
    let from = null;
    ruler.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      from = beatAt(e.clientX);
      ruler.setPointerCapture && ruler.setPointerCapture(e.pointerId);
    });
    ruler.addEventListener("pointerup", (e) => {
      if (from == null) return;
      const to = beatAt(e.clientX);
      const far = Math.abs(to - from) >= bb / 2;
      if (far) this.ed.setLoopRange(snap(from), snap(to));
      else this.ed.roll.setAt(snap(from));
      from = null;
    });
    // 右クリックで区間を消す（引いたものを取り消す道が要る）
    ruler.addEventListener("contextmenu", (e) => {
      if (!this.ed.song || !this.ed.song.loop) return;
      e.preventDefault();
      this.ed.clearLoopRange();
    });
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
    const anySolo = parts.some((p) => p.solo);
    parts.forEach((pt, i) => this.drawBlocks(grid, pt, i, bb, anySolo ? !pt.solo : pt.mute));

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

  // ブロックを描く。箱そのものが掴めるもので、中の音は形と密度だけの小さな印。
  // 選んであるブロックは枠を立て、鳴らさないパートのものは薄くする。
  drawBlocks(grid, pt, i, bb, off) {
    (pt.blocks || []).forEach((b) => {
      const el = document.createElement("div");
      el.className = "arr-block" + (off ? " off" : "")
        + (this.selBlocks.has(b.id) ? " sel" : "");
      el.style.left = (b.at / bb) * this.barW + "px";
      el.style.width = Math.max(6, (b.len / bb) * this.barW - 2) + "px";
      el.style.top = (i * ARR_LANE + 4) + "px";
      el.style.height = (ARR_LANE - 9) + "px";
      el.dataset.block = b.id;
      el.dataset.part = String(i);
      el.title = (pt.name || "") + " ・ " + Math.round(b.len / bb) + " 小節";
      rollPaintNote(el, i, 60, 48, 84);            // 色相はパート。箱の色もそこから
      this.drawNotes(el, b, i, bb);
      // 右端をつかむと長さを変えられる
      const grip = document.createElement("span");
      grip.className = "arr-grip";
      el.appendChild(grip);
      grid.appendChild(el);
    });
  }

  // ブロックの中の音。箱の中に相対位置で散らす（読むのは形と密度だけ）
  drawNotes(box, b, i, bb) {
    const roll = b.roll || [];
    if (!roll.length) return;
    const { lo, hi } = rollRange(roll);
    const w = (b.len / bb) * this.barW;
    roll.forEach((n) => {
      const el = document.createElement("div");
      el.className = "arr-note";
      el.style.left = ((n.at / b.len) * 100) + "%";
      el.style.width = Math.max(2, (n.dur / bb) * this.barW - 1) + "px";
      el.style.top = (6 + (1 - (n.midi - lo) / (hi - lo)) * (ARR_LANE - 26)) + "px";
      rollPaintNote(el, i, n.midi, lo, hi);
      box.appendChild(el);
    });
  }

  // ---- 掴む・作る ----
  // ブロックの上を押したら掴む（動かす／右端なら伸ばす）。
  // 空いているところをなぞったら、その長さの空のブロックを作る。
  onDown(e) {
    if (e.button !== 0 || !this.gridEl || !this.gridEl.contains(e.target)) return;
    const bb = this.bb();
    const box = e.target.closest && e.target.closest(".arr-block");
    const cell = this.cellAt(e);
    if (box) {
      const b = this.blockById(box.dataset.block);
      if (!b) return;
      if (!e.shiftKey && !this.selBlocks.has(b.id)) this.selBlocks.clear();
      this.selBlocks.add(b.id);
      const r = box.getBoundingClientRect();
      this.drag = {
        mode: e.clientX > r.right - ARR_GRIP ? "size" : "move",
        part: Number(box.dataset.part), id: b.id,
        at0: b.at, len0: b.len, beat0: this.beatAt(e),
      };
      this.paint();
      return;
    }
    // 空き。なぞって作る
    this.selBlocks.clear();
    this.drag = { mode: "make", part: cell.p, from: cell.b * bb, to: (cell.b + 1) * bb };
    this.sel = { p0: cell.p, p1: cell.p, b0: cell.b, b1: cell.b };
    this.paint();
  }

  onMove(e) {
    const d = this.drag;
    if (!d) return;
    const bb = this.bb();
    if (d.mode === "make") {
      const c = this.cellAt(e);
      this.sel = { p0: d.part, p1: d.part, b0: Math.min(d.sel0 == null ? c.b : d.sel0, c.b), b1: Math.max(d.sel0 == null ? c.b : d.sel0, c.b) };
      if (d.sel0 == null) d.sel0 = c.b;
      this.sel.b0 = Math.min(d.sel0, c.b); this.sel.b1 = Math.max(d.sel0, c.b);
      this.paint();
      return;
    }
    const b = this.blockById(d.id);
    if (!b) return;
    const delta = Math.round((this.beatAt(e) - d.beat0) / bb) * bb;    // 小節に吸い付く
    if (d.mode === "move") b.at = Math.max(0, d.at0 + delta);
    else b.len = Math.max(bb, d.len0 + delta);
    this.ed.render();
  }

  // 離したとき。作る／確定する／1 つ押しただけなら行き先を出す
  onUp(e) {
    const d = this.drag;
    this.drag = null;
    if (!d) return;
    const bb = this.bb();
    if (d.mode === "make") {
      const from = this.sel.b0 * bb, to = (this.sel.b1 + 1) * bb;
      this.ed.addBlock(d.part, from, to - from);
      this.sel = null;
      return;
    }
    this.ed.save();
    this.ed.render();
    // 動かしていないなら「押した」＝行き先を聞く
    if (e && d.mode === "move" && Math.abs(this.beatAt(e) - d.beat0) < bb / 2) {
      this.openGoTo(e, d.part, d.id);
    }
  }

  blockById(id) {
    let hit = null;
    this.parts().forEach((pt) => (pt.blocks || []).forEach((b) => { if (b.id === id) hit = b; }));
    return hit;
  }
  beatAt(e) {
    const g = this.gridEl.getBoundingClientRect();
    return Math.max(0, (e.clientX - g.left) / this.barW) * this.bb();
  }

  // 行き先。ロール（そのパートを編集する）と楽譜（組み上がりを見る）。
  // 押した場所のすぐ隣に出す — 何について聞かれているのかが位置で分かる。
  openGoTo(e, partIndex, blockId) {
    this.closeGoTo();
    const pop = document.createElement("div");
    pop.className = "arr-goto";
    const item = (icon, label, sub, fn) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "arr-goto-item";
      b.innerHTML = ICONS.svg(icon, 15);
      const t = document.createElement("span");
      t.className = "arr-goto-t";
      t.textContent = label;
      const u = document.createElement("span");
      u.className = "arr-goto-s";
      u.textContent = sub;
      b.appendChild(t); b.appendChild(u);
      b.addEventListener("click", () => { this.closeGoTo(); fn(); });
      return b;
    };
    const name = (this.parts()[partIndex] || {}).name || "このパート";
    pop.appendChild(item("pencil", "編集", name + " のこのブロックを開く", () => {
      this.ed.openBlock(partIndex, blockId);
    }));
    pop.appendChild(item("score", "楽譜で見る", "組み上がった譜面", () => this.ed.setView("score")));
    const box = this.el.getBoundingClientRect();
    pop.style.left = Math.max(4, e.clientX - box.left + this.el.scrollLeft + 6) + "px";
    pop.style.top = Math.max(4, e.clientY - box.top + this.el.scrollTop + 6) + "px";
    this.el.appendChild(pop);
    this.gotoEl = pop;
    // 外を押したら閉じる。次のクリックで拾う（いま起きているクリックでは閉じない）
    setTimeout(() => {
      this._closeGoTo = (ev) => { if (!pop.contains(ev.target)) this.closeGoTo(); };
      window.addEventListener("pointerdown", this._closeGoTo, true);
    }, 0);
  }

  closeGoTo() {
    if (this._closeGoTo) { window.removeEventListener("pointerdown", this._closeGoTo, true); this._closeGoTo = null; }
    if (this.gotoEl) { this.gotoEl.remove(); this.gotoEl = null; }
  }

  paint() {
    if (!this.boxEl) return;
    const s = this.drag && this.drag.mode === "make" ? this.sel : null;
    this.boxEl.hidden = !s;
    if (!s) return;
    this.boxEl.style.left = s.b0 * this.barW + "px";
    this.boxEl.style.top = s.p0 * ARR_LANE + "px";
    this.boxEl.style.width = (s.b1 - s.b0 + 1) * this.barW + "px";
    this.boxEl.style.height = (s.p1 - s.p0 + 1) * ARR_LANE + "px";
  }

  // ---- ブロックを控える・貼る・消す ----
  // 掴んでいるブロックをそのまま控える。中の音は相対位置のままなので、
  // 貼るときに位置を書き換えるのは箱の at だけで済む。
  copySel(cut) {
    const picked = this.picked();
    if (!picked.length) return;
    const base = Math.min(...picked.map((x) => x.b.at));
    this.clip = picked.map((x) => ({
      part: x.part,
      at: x.b.at - base,                      // 先頭のブロックからの相対
      len: x.b.len,
      roll: x.b.roll.map((n) => ({ ...n })),
    }));
    if (cut) this.removeSel();
  }

  // 貼る先は入力位置の小節。パートは控えたときの並びを保つ
  paste() {
    if (!this.clip || !this.clip.length) return;
    const bb = this.bb();
    const at = Math.round((this.ed.roll ? this.ed.roll.at + this.ed.curBlockAt() : 0) / bb) * bb;
    this.ed.pushUndo();
    const made = [];
    this.clip.forEach((c) => {
      const pt = this.parts()[c.part];
      if (!pt) return;
      if (!Array.isArray(pt.blocks)) pt.blocks = [];
      const b = { id: edNewId(), at: at + c.at, len: c.len, roll: c.roll.map((n) => ({ ...n })) };
      pt.blocks.push(b);
      pt.blocks.sort((x, y) => x.at - y.at);
      made.push(b.id);
    });
    this.selBlocks = new Set(made);
    this.ed.save();
    this.ed.render();
  }

  removeSel() {
    const picked = this.picked();
    if (!picked.length) return;
    this.ed.pushUndo();
    picked.forEach((x) => {
      const pt = this.parts()[x.part];
      if (pt) pt.blocks = (pt.blocks || []).filter((b) => b.id !== x.b.id);
    });
    this.selBlocks.clear();
    this.ed.save();
    this.ed.render();
  }

  // 全部のブロックを選ぶ
  selectAll() {
    this.selBlocks = new Set();
    this.parts().forEach((pt) => (pt.blocks || []).forEach((b) => this.selBlocks.add(b.id)));
    this.ed.render();
  }

  // 掴んでいるブロックを、パート番号つきで取り出す
  picked() {
    const out = [];
    this.parts().forEach((pt, i) => (pt.blocks || []).forEach((b) => {
      if (this.selBlocks.has(b.id)) out.push({ part: i, b });
    }));
    return out;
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

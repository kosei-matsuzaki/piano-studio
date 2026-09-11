// arrange.js — 全パートを俯瞰する画面。
//
// ロールが「1 パートを拡大して音を編集する」ところなのに対し、ここは
// 「曲全体を見て、小節のかたまりを動かす」ところ。
//
// 縦がパート、横が小節。DAW のアレンジ画面と同じ読み方で、
// 音そのものは小さな印としてだけ描く（読むのは形と密度）。
//
// 掴む単位はブロック（1 パートの、1 小節以上のかたまり）。写すのも複製も消すのもブロックごとで、
// 中の音はブロックからの相対位置なので、動かすときは箱の at を書き換えるだけで済む。
// 時間の上の位置（入力位置とループ区間）もここが持つ。どちらも曲の頭からの拍で、目盛りで決める。

const ARR_LANE = 72;              // 1 パートぶんの高さ(px)。styles.css の --arr-lane と同じ事実
const ARR_NAME = 188;             // 左の操作盤の幅(px)。styles.css の .arr-names の width と同じ事実
// 1 小節ぶんの幅(px)。縮小が要るのは俯瞰する側なので、ロールより下まで刻みを持つ
// （32 小節を 1 画面に入れられる 40px を下端にした）。
const ARR_ZOOM = [40, 60, 92, 140, 200];
const ARR_GRIP = 8;               // ブロックの右端をつかんで長さを変えられる幅(px)
const ARR_EDGE = 5;               // ループの帯の端をつかめる幅(px)
const ARR_SLOP = 4;               // これより動かなければ「押しただけ」(px)

class ArrangeView {
  constructor(el, ed) {
    this.el = el;
    this.ed = ed;
    this.zoom = 2;                // ARR_ZOOM の何番目か
    // 選ぶのはブロック。マス目の矩形ではなく「どの箱を掴んでいるか」で持つ
    this.selBlocks = new Set();   // ブロックの id
    this.sel = null;              // なぞって作っている最中の範囲（{p,b0,b1}）
    this.clip = null;             // 控えたブロック [{ part, at, len, roll }]（先頭からの相対位置）
    this.drag = null;
    // 入力位置（曲の頭からの拍）。貼り付け先で、鳴らし始める位置で、全体で弾いた音の置き先。
    // ロールの入力位置はブロックの中の位置なので、ここは別に持つ
    this.at = 0;
    this.loopOn = false;          // 繰り返すか。区間は曲が持つ（song.loop）
    el.addEventListener("pointerdown", (e) => this.onDown(e));
    el.addEventListener("dblclick", (e) => this.onDouble(e));
    el.addEventListener("contextmenu", (e) => this.onContext(e));
    el.addEventListener("wheel", (e) => wheelZoom(this, e), { passive: false });   // Ctrl＋ホイールで倍率
    window.addEventListener("pointermove", (e) => this.onMove(e));
    window.addEventListener("pointerup", (e) => this.onUp(e));
    window.addEventListener("pointercancel", () => this.cancelDrag());
  }

  get barW() { return ARR_ZOOM[this.zoom]; }
  // 倍率は 1 段ずつ（Ctrl＋ホイール。rolledit.js の wheelZoom が姉妹の RollEditor と同じ呼び方で呼ぶ）。
  // 変わったら true
  setZoom(d) {
    const z = Math.max(0, Math.min(ARR_ZOOM.length - 1, this.zoom + d));
    if (z === this.zoom) return false;
    this.zoom = z;
    this.ed.renderArrange();
    return true;
  }

  bb() { return edBarBeats(this.ed.song); }
  parts() { return (this.ed.song && this.ed.song.parts) || []; }
  xOf(beat) { return (beat / this.bb()) * this.barW; }
  beatOfX(x) { return (x / this.barW) * this.bb(); }

  bars() {
    const bb = this.bb();
    const end = songEnd(this.ed.song);
    const lp = this.ed.song && this.ed.song.loop;
    // 画面の幅ぶんは必ず引く。曲より短いと、罫の無い白い帯が右に残って読めなくなる。
    // 入力位置とループの区間も入れる（曲の外にあっても、見えないところに置かない）
    const fit = Math.ceil((this.el.clientWidth - ARR_NAME) / this.barW);
    return Math.max(4, fit, Math.ceil(end / bb) + 1, Math.floor(this.at / bb) + 2, lp ? Math.ceil(lp.to / bb) + 1 : 0);
  }

  // 曲を開き直したときに捨てるもの。選択と入力位置は「何小節目の何パート」という座標なので、
  // 残すと次の曲に効いてしまう
  reset() {
    this.selBlocks.clear();
    this.sel = null;
    this.drag = null;
    this.at = 0;
    this.closeGoTo();
  }

  // 押した場所 → どのパートの何小節目か
  cellAt(e) {
    const g = this.gridEl.getBoundingClientRect();
    return {
      p: Math.max(0, Math.min(this.parts().length - 1, Math.floor((e.clientY - g.top) / ARR_LANE))),
      b: Math.max(0, Math.floor((e.clientX - g.left) / this.barW)),
    };
  }
  beatAt(e) {
    const g = this.gridEl.getBoundingClientRect();
    return Math.max(0, (e.clientX - g.left) / this.barW) * this.bb();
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
    this.drawnBars = bars;
    this.paint();
    this.paintLoop();
  }

  // 左はパートの操作盤。横に流れても残る（sticky）。
  // 行は読むためのもので、常に出すのは鳴らす/鳴らさない（M / S）と音量だけ。
  // 名前・楽器・削除は行を押して出すメニューに、並べ替えは行を上下へつかんで動かす操作に置く。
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
      n.appendChild(this.nameTools(pt, i));
      n.addEventListener("pointerdown", (e) => this.partDown(e, i, n));
      names.appendChild(n);
    });
    this.dropEl = document.createElement("div");       // 並べ替えで落とす先の線
    this.dropEl.className = "arr-name-drop";
    this.dropEl.hidden = true;
    names.appendChild(this.dropEl);
    const add = document.createElement("div");
    add.className = "arr-add";
    add.appendChild(this.addRow());
    names.appendChild(add);
    return names;
  }

  // 名前と楽器。読むための字で、箱は出さない（設定の箱が常に並ぶと、読むものより操作するものが多い列に見える）
  nameHead(pt, i) {
    const head = document.createElement("div");
    head.className = "arr-name-head";
    head.title = "押すと名前・楽器・削除。上下へつかんで動かすと並べ替え";
    const nm = document.createElement("span");
    nm.className = "arr-name-t";
    nm.textContent = pt.name || "パート " + (i + 1);
    const inst = document.createElement("span");
    inst.className = "arr-name-i";
    inst.textContent = instLabel(pt.inst);
    head.appendChild(nm);
    head.appendChild(inst);
    return head;
  }

  // 鳴らす/鳴らさない と 音量。音量は曲を聴きながら何度も触るので、メニューの奥に入れない。
  // 曲へ書くのは指を離したとき（動かすたびに書くと、そのたびに楽譜まで組み直す）
  nameTools(pt, i) {
    const row = document.createElement("div");
    row.className = "arr-name-tools";
    const btn = (cls, label, title, on, fn) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "arr-tool " + cls + (on ? " on" : "");
      b.textContent = label;
      b.title = title;
      b.setAttribute("aria-pressed", on ? "true" : "false");
      b.addEventListener("click", (e) => { e.stopPropagation(); fn(); });
      return b;
    };
    row.appendChild(btn("m", "M", "このパートを鳴らさない", pt.mute, () => this.ed.togglePartSound(i, "mute")));
    row.appendChild(btn("s", "S", "このパートだけ鳴らす", pt.solo, () => this.ed.togglePartSound(i, "solo")));
    const vol = document.createElement("input");
    vol.type = "range"; vol.min = "0"; vol.max = "100"; vol.step = "1";
    vol.className = "arr-vol";
    vol.value = String(Math.round(partVol(pt) * 100));
    const say = () => { vol.title = `音量 ${vol.value}%`; };
    say();
    vol.setAttribute("aria-label", (pt.name || "パート") + " の音量");
    vol.addEventListener("input", say);
    vol.addEventListener("change", () => this.ed.setPartProp(i, "vol", Number(vol.value) / 100));
    row.appendChild(vol);
    return row;
  }

  // 楽器のセレクト（パートを足す行と、パートのメニュー）
  instSelect(value) {
    const sel = document.createElement("select");
    PART_INSTRUMENTS.forEach((k) => {
      const o = document.createElement("option");
      o.value = k; o.textContent = instLabel(k);
      sel.appendChild(o);
    });
    sel.value = value;
    return sel;
  }

  // パートを足す。楽器を選んでから足す（勝手に決めない）。
  // 選ぶ欄と足すボタンを横に並べると、188px の列では楽器名が字の途中で切れる。
  // 縦に積んで、どちらにも列の幅をぜんぶ渡す（下は空いているので縦は惜しくない）。
  addRow() {
    const row = document.createElement("div");
    row.className = "arr-add-row";
    const used = new Set(this.parts().map((p) => p.inst));
    const sel = this.instSelect(PART_INSTRUMENTS.find((k) => !used.has(k)) || "piano");
    sel.className = "arr-add-inst";
    sel.title = "足すパートの楽器";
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
  // 引いてある帯は、端をつかむと伸び縮み、中をつかむと動く。
  // 同じ場所に載せているのは、どれも「時間のどこか」を指す操作だから。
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
    this.loopEl = document.createElement("div");
    this.loopEl.className = "arr-loop";
    ruler.appendChild(this.loopEl);
    this.bindRuler(ruler, bb);
    return ruler;
  }

  // 押しただけか引いたかは、動いた距離で分ける（ARR_SLOP）
  bindRuler(ruler, bb) {
    const xIn = (e) => e.clientX - ruler.getBoundingClientRect().left;
    let rd = null;
    ruler.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || !this.ed.song) return;
      const x = xIn(e), lp = this.ed.song.loop;
      rd = { mode: this.loopSpot(x), x0: x, beat0: this.rulerBeat(x), lp0: lp ? { ...lp } : null, range: null };
      ruler.setPointerCapture(e.pointerId);
      this.closeGoTo();
    });
    ruler.addEventListener("pointermove", (e) => {
      const x = xIn(e);
      if (!rd) { ruler.dataset.spot = this.loopSpot(x); return; }
      if (!rd.range && Math.abs(x - rd.x0) < ARR_SLOP) return;
      rd.range = this.loopDrag(rd, this.rulerBeat(x), bb);
      this.paintLoop(rd.range);            // なぞっている間も帯を出す。離すまで何も見えない、を作らない
    });
    ruler.addEventListener("pointerup", () => {
      if (!rd) return;
      const d = rd;
      rd = null;
      // 押しただけ ＝ その小節の頭へ飛ぶ。鳴っていれば再生も（位置のバーを押したのと同じ）
      const at = Math.floor(d.beat0 / bb) * bb;
      if (d.range) this.setLoopRange(d.range.from, d.range.to);
      else if (this.ed.seek) this.ed.seek.jump(at);
      else this.setAt(at);
    });
    ruler.addEventListener("pointercancel", () => { rd = null; this.paintLoop(); });
    ruler.addEventListener("pointerleave", () => { if (!rd) delete ruler.dataset.spot; });
    // 右クリックで区間を消す（ループも一緒に切れる）
    ruler.addEventListener("contextmenu", (e) => { e.preventDefault(); this.clearLoopRange(); });
  }

  rulerBeat(x) { return Math.max(0, x / this.barW) * this.bb(); }

  // 目盛りのその場所で何ができるか。カーソルの形もこれで変える（押せるものに見せる）
  loopSpot(x) {
    const lp = this.ed.song && this.ed.song.loop;
    if (!lp) return "new";
    const l = this.xOf(lp.from), r = this.xOf(lp.to);
    if (Math.abs(x - l) <= ARR_EDGE) return "from";
    if (Math.abs(x - r) <= ARR_EDGE) return "to";
    return x > l && x < r ? "move" : "new";
  }

  // 目盛りをつかんで動かしている間の区間。端と帯は小節線に吸い付き、1 小節より短くしない
  loopDrag(rd, beat, bb) {
    const bar = (v) => Math.round(v / bb) * bb, lp = rd.lp0;
    if (rd.mode === "from") return { from: Math.max(0, Math.min(bar(beat), lp.to - bb)), to: lp.to };
    if (rd.mode === "to") return { from: lp.from, to: Math.max(bar(beat), lp.from + bb) };
    if (rd.mode === "move") {
      const from = Math.max(0, lp.from + bar(beat - rd.beat0));
      return { from, to: from + (lp.to - lp.from) };
    }
    // なぞった小節をすべて含む。数字の「2」から「4」までなぞれば 2〜4 小節
    const a = Math.floor(Math.min(rd.beat0, beat) / bb), z = Math.floor(Math.max(rd.beat0, beat) / bb);
    return { from: a * bb, to: (z + 1) * bb };
  }

  // レーン・小節線・ブロック・ループの外・作っている範囲・入力位置・再生ヘッド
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
    if (!parts.some((p) => (p.blocks || []).length)) grid.appendChild(this.ghostOf(bb));
    const layer = (cls) => {
      const el = document.createElement("div");
      el.className = cls;
      el.hidden = true;
      grid.appendChild(el);
      return el;
    };
    this.outL = layer("arr-out l");
    this.outR = layer("arr-out r");
    this.boxEl = layer("arr-sel");
    this.caretEl = layer("arr-caret");
    this.caretEl.hidden = false;
    this.caretEl.style.left = this.xOf(this.at) + "px";
    this.headEl = layer("arr-head");
    return grid;
  }

  // 曲にブロックが 1 つも無いとき（最初の画面）は、作れる場所を 1 つだけ操作として置く。
  // 空のレーンだけでは「なぞって作る」に気づけず、何もできない画面に見える
  ghostOf(bb) {
    const g = document.createElement("button");
    g.type = "button";
    g.className = "arr-ghost";
    g.textContent = "押してブロックを作る";
    g.title = "4 小節の空のブロックを作ります。空きをなぞれば好きな長さで作れます";
    this.placeEl(g, this.ed.track, 0, 4 * bb);
    g.addEventListener("click", () => this.ed.addBlock(this.ed.track, 0, 4 * bb));
    return g;
  }

  // ブロックを描く。箱そのものが掴めるもので、中の音は形と密度だけの小さな印。
  // 選んであるブロックは枠を立て、鳴らさないパートのものは薄くする。
  drawBlocks(grid, pt, i, bb, off) {
    (pt.blocks || []).forEach((b) => {
      const el = document.createElement("div");
      el.className = "arr-block" + (off ? " off" : "")
        + (this.selBlocks.has(b.id) ? " sel" : "");
      this.placeEl(el, i, b.at, b.len);
      el.dataset.block = b.id;
      el.dataset.part = String(i);
      el.title = (pt.name || "") + " ・ " + Math.round(b.len / bb) + " 小節（ダブルクリックで開く）";
      rollPaintNote(el, i, 60, 48, 84);            // 色相はパート。箱の色もそこから
      this.drawNotes(el, b, i, bb);
      // 右端をつかむと長さを変えられる
      const grip = document.createElement("span");
      grip.className = "arr-grip";
      el.appendChild(grip);
      grid.appendChild(el);
    });
  }

  // 箱は小節線の内側に、左右 1px ずつ空けて置く（線の上に重ねると、箱が左へずれて見える）
  placeEl(el, part, at, len) {
    el.style.left = this.xOf(at) + 2 + "px";
    el.style.width = Math.max(6, this.xOf(len) - 3) + "px";
    el.style.top = (part * ARR_LANE + 4) + "px";
    el.style.height = (ARR_LANE - 9) + "px";
  }

  // ブロックの中の音。箱の中に相対位置で散らす（読むのは形と密度だけ）
  drawNotes(box, b, i, bb) {
    const roll = b.roll || [];
    if (!roll.length) return;
    const { lo, hi } = rollRange(roll);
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
  // 空いているところは、押しただけなら入力位置をそこへ、なぞったらその長さの空の箱を作る。
  // 押しただけで箱を作らないのは、選択を外そうとして空きを押す手癖で、箱が増えていくため。
  onDown(e) {
    if (e.button !== 0 || !this.gridEl || !this.gridEl.contains(e.target)) return;
    if (e.target.closest(".arr-ghost")) return;          // 押すと作る。なぞる始点にはしない
    const box = e.target.closest(".arr-block");
    const c = this.cellAt(e);
    if (!box) {
      this.drag = { mode: "make", part: c.p, anchor: c.b, x0: e.clientX, y0: e.clientY, moved: false };
      return;
    }
    const id = box.dataset.block;
    // Shift は選び足す／外すだけ。メニューは出さない（足すたびにメニューが開くと、続けて選べない）
    if (e.shiftKey) {
      if (this.selBlocks.has(id)) this.selBlocks.delete(id); else this.selBlocks.add(id);
      this.paintSel();
      return;
    }
    if (!this.selBlocks.has(id)) this.selBlocks = new Set([id]);
    this.paintSel();
    this.pickTrack(Number(box.dataset.part));         // 押したブロックのパートが、鍵盤で入れる先になる
    const r = box.getBoundingClientRect();
    const els = new Map();
    this.gridEl.querySelectorAll(".arr-block").forEach((el) => els.set(el.dataset.block, el));
    this.drag = {
      mode: e.clientX > r.right - ARR_GRIP ? "size" : "move",
      id, part: Number(box.dataset.part), part0: c.p, beat0: this.beatAt(e),
      x0: e.clientX, y0: e.clientY, moved: false,
      // 動かしている間は描き直さず、箱の位置だけを変える。曲に書くのは離したとき
      // （動かすたびに楽譜まで組み直すと重く、Ctrl+Z も 1 回で戻らない）
      picks: this.picked().map((x) => ({ ...x, at: x.b.at, len: x.b.len })), els,
      shift: null,          // move: { beat, part }、size: 新しい len。収まる場所が無ければ null のまま
    };
  }

  onMove(e) {
    if (this.partDrag) { this.dragPart(e); return; }
    const d = this.drag;
    if (!d) return;
    if (!d.moved && Math.hypot(e.clientX - d.x0, e.clientY - d.y0) < ARR_SLOP) return;
    if (!d.moved) { d.moved = true; this.closeGoTo(); }
    if (d.mode === "make") {
      const s = this.freeSpan(d.part, d.anchor, this.cellAt(e).b);
      this.sel = s ? { p: d.part, b0: s.b0, b1: s.b1 } : null;
      this.paint();
      return;
    }
    const bb = this.bb();
    const step = Math.round((this.beatAt(e) - d.beat0) / bb) * bb;       // 小節に吸い付く
    if (d.mode === "size") this.dragSize(d, step, bb);
    else this.dragMove(d, step, this.cellAt(e).p - d.part0);
  }

  // 重なる先へは行かない。収まる位置に来たときだけ動く
  // （隣にぶつかると止まるが、飛び越えた向こうの空きには行ける）
  dragSize(d, step, bb) {
    const x = d.picks.find((p) => p.b.id === d.id);
    if (!x) return;
    const len = Math.max(bb, x.len + step);
    if (this.collides(x.part, x.at, len, [x.b.id])) return;
    d.shift = len;
    this.placeEl(d.els.get(x.b.id), x.part, x.at, len);
  }

  // 選んでいる箱をまとめて動かす。横は小節、縦はパート
  dragMove(d, step, rows) {
    const n = this.parts().length;
    const lo = Math.min(...d.picks.map((p) => p.part)), hi = Math.max(...d.picks.map((p) => p.part));
    const dp = Math.max(-lo, Math.min(n - 1 - hi, rows));
    const db = Math.max(-Math.min(...d.picks.map((p) => p.at)), step);
    const ids = d.picks.map((p) => p.b.id);
    if (d.picks.some((p) => this.collides(p.part + dp, p.at + db, p.len, ids))) return;
    d.shift = { beat: db, part: dp };
    d.picks.forEach((p) => this.placeEl(d.els.get(p.b.id), p.part + dp, p.at + db, p.len));
  }

  onUp(e) {
    if (this.partDrag) { this.endPartDrag(e); return; }
    const d = this.drag;
    this.drag = null;
    if (!d) return;
    if (d.mode === "make") { this.endMake(d); return; }
    // 押しただけ ＝ メニュー（編集と、このブロックへの操作）を出す
    if (!d.moved) { if (d.mode === "move" && e) this.openGoTo(e, d.part, d.id); return; }
    this.commitDrag(d);
  }

  // なぞり終えたら箱を作る。押しただけなら選択を外して、入力位置をその小節の頭へ
  endMake(d) {
    const s = this.sel, bb = this.bb();
    this.sel = null;
    this.paint();
    if (!d.moved) { this.selBlocks.clear(); this.paintSel(); this.setAt(d.anchor * bb); return; }
    if (s) this.ed.addBlock(d.part, s.b0 * bb, (s.b1 - s.b0 + 1) * bb);
  }

  // 動かし終えた位置を曲に書く。変わっていなければ、元の位置で描き直すだけ
  commitDrag(d) {
    const x = d.picks.find((p) => p.b.id === d.id);
    const same = d.shift == null
      || (d.mode === "size" ? d.shift === x.len : !d.shift.beat && !d.shift.part);
    if (same) { this.ed.render(); return; }
    this.ed.pushUndo();
    if (d.mode === "size") {
      x.b.len = d.shift;
    } else {
      const parts = this.parts();
      d.picks.forEach((p) => {
        const from = parts[p.part], to = parts[p.part + d.shift.part];
        from.blocks = from.blocks.filter((b) => b !== p.b);
        p.b.at = p.at + d.shift.beat;
        if (!Array.isArray(to.blocks)) to.blocks = [];
        to.blocks.push(p.b);
      });
      parts.forEach((pt) => (pt.blocks || []).sort((a, b) => a.at - b.at));
      // 掴んでいた箱がパートを移ったら、入力先もそこへ付いていく
      if (d.shift.part) this.ed.setTrack(d.part + d.shift.part);
    }
    this.ed.save();
    this.ed.render();
  }

  // タッチがキャンセルされたら、掴んでいたものを放す（曲には書いていないので、描き直せば元どおり）
  cancelDrag() {
    if (this.partDrag) { this.partDrag = null; this.ed.renderArrange(); return; }
    if (!this.drag) return;
    const moved = this.drag.moved;
    this.drag = null;
    this.sel = null;
    this.paint();
    if (moved) this.ed.render();
  }

  // ダブルクリック。ブロックならその中を開く（メニューを経る手間を省く）。空きなら 1 小節の箱を作る
  onDouble(e) {
    if (!this.gridEl || !this.gridEl.contains(e.target)) return;
    const box = e.target.closest && e.target.closest(".arr-block");
    this.closeGoTo();
    if (box) { this.ed.openBlock(Number(box.dataset.part), box.dataset.block); return; }
    const c = this.cellAt(e), bb = this.bb();
    if (!this.collides(c.p, c.b * bb, bb, [])) this.ed.addBlock(c.p, c.b * bb, bb);
  }

  // 右クリック。ブロックならメニューを出す（ブラウザのメニューを出さない）
  onContext(e) {
    if (!this.gridEl || !this.gridEl.contains(e.target)) return;
    const box = e.target.closest && e.target.closest(".arr-block");
    if (!box) return;
    e.preventDefault();
    if (!this.selBlocks.has(box.dataset.block)) {
      this.selBlocks = new Set([box.dataset.block]);
      this.paintSel();
    }
    this.openGoTo(e, Number(box.dataset.part), box.dataset.block);
  }

  // part の中で [at, at+len) がほかのブロックに掛かるか（exclude の id は数えない）
  collides(part, at, len, exclude) {
    const pt = this.parts()[part];
    return ((pt && pt.blocks) || []).some((b) =>
      !exclude.includes(b.id) && b.at < at + len - 1e-6 && at < b.at + b.len - 1e-6);
  }

  // なぞって作る範囲。押した小節から指している小節まで、ほかの箱に当たる手前で止める
  freeSpan(part, anchor, cur) {
    const bb = this.bb();
    const free = (b) => b >= 0 && !this.collides(part, b * bb, bb, []);
    if (!free(anchor)) return null;
    let b0 = anchor, b1 = anchor;
    const dir = cur < anchor ? -1 : 1;
    for (let b = anchor + dir; dir < 0 ? b >= cur : b <= cur; b += dir) {
      if (!free(b)) break;
      if (dir < 0) b0 = b; else b1 = b;
    }
    return { b0, b1 };
  }

  // ブロックのメニュー。編集（ロールへ降りる）と、このブロックへの操作（複製・消す）。
  // 押した場所のすぐ隣に出す — 何について聞かれているのかが位置で分かる。
  // 操作もここに置くのは、キー操作を知らなくても届くようにするため。
  // 楽譜は曲全体を見るもの（丸ボタン）、ループは時間の操作（目盛り）なので、ここには置かない
  openGoTo(e, partIndex, blockId) {
    const pop = this.popAt(e, "arr-goto");
    const name = (this.parts()[partIndex] || {}).name || "このパート";
    const picked = this.picked();
    const many = picked.length > 1 ? `選んだ ${picked.length} 個を` : "";
    const item = (...a) => pop.appendChild(this.gotoItem(...a));
    item("pencil", "編集", name + " のこのブロックを開く", () => this.ed.openBlock(partIndex, blockId));
    pop.appendChild(this.sepEl());
    item("copy", many + "右に複製", "Ctrl+D", () => this.duplicate());
    item("trash", many + "消す", "Delete", () => this.removeSel(), "danger");
  }

  // 押した場所のすぐ隣に出す浮き窓（ブロックとパートのメニュー）。外を押したら閉じる。
  // 次のクリックで拾う（いま起きているクリックでは閉じない）。セレクトの一覧は body に出るので、外に数えない
  popAt(e, cls) {
    this.closeGoTo();
    const pop = document.createElement("div");
    pop.className = cls;
    const box = this.el.getBoundingClientRect();
    pop.style.left = Math.max(4, e.clientX - box.left + this.el.scrollLeft + 6) + "px";
    pop.style.top = Math.max(4, e.clientY - box.top + this.el.scrollTop + 6) + "px";
    this.el.appendChild(pop);
    this.gotoEl = pop;
    setTimeout(() => {
      if (this.gotoEl !== pop) return;
      this._closeGoTo = (ev) => { if (!pop.contains(ev.target) && !ev.target.closest(".selmenu")) this.closeGoTo(); };
      window.addEventListener("pointerdown", this._closeGoTo, true);
    }, 0);
    return pop;
  }

  sepEl() {
    const s = document.createElement("div");
    s.className = "arr-goto-sep";
    return s;
  }

  gotoItem(icon, label, sub, fn, cls) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "arr-goto-item" + (cls ? " " + cls : "");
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
  }

  closeGoTo() {
    if (this._closeGoTo) { window.removeEventListener("pointerdown", this._closeGoTo, true); this._closeGoTo = null; }
    const pop = this.gotoEl;
    if (!pop) return;
    this.gotoEl = null;
    if (pop.contains(document.activeElement)) document.activeElement.blur();   // 打ちかけの名前を捨てない
    pop.remove();
  }

  // ---- パートの行 ----
  // 押したら入力先をそのパートにしてメニューを出す。上下へつかんで動かしたら並べ替え
  partDown(e, i, row) {
    if (e.button !== 0 || e.target.closest("button, input, select")) return;
    const rects = [...this.el.querySelectorAll(".arr-name")].map((r) => r.getBoundingClientRect());
    this.partDrag = { i, row, y0: e.clientY, moved: false, to: i, rects };
  }

  // つかんだ行を指に付けて動かし、落とす先に線を出す。つかんだ行は浮かせず枠で示す（UI は浮かせない）
  dragPart(e) {
    const d = this.partDrag;
    const dy = e.clientY - d.y0;
    if (!d.moved && Math.abs(dy) < ARR_SLOP) return;
    if (!d.moved) { d.moved = true; d.row.classList.add("dragging"); this.closeGoTo(); }
    d.row.style.transform = `translateY(${dy}px)`;
    // 行き先。半行ぶん動かせば 1 段移る（行は同じ高さなので、動かした距離を行の高さで割る）。
    // 指が隣の行の中ほどを越えるまで待つと、行を丸ごと重ねても並べ替わらない
    const h = d.rects[0].height;
    d.to = Math.max(0, Math.min(d.rects.length - 1, d.i + Math.round(dy / h)));
    const top = this.dropEl.parentElement.getBoundingClientRect().top;
    const r = d.rects[d.to];
    this.dropEl.hidden = d.to === d.i;
    this.dropEl.style.top = (d.to > d.i ? r.bottom : r.top) - top + "px";
  }

  endPartDrag(e) {
    const d = this.partDrag;
    this.partDrag = null;
    if (!d.moved) { this.pickTrack(d.i); this.openPartMenu(e, d.i, true); return; }
    if (d.to !== d.i) this.ed.movePart(d.i, d.to - d.i);
    else this.ed.renderArrange();
  }

  // 入力先（鍵盤で入れる先）をそのパートにする。描き直さずに、行とレーンの印だけ替える
  pickTrack(i) {
    if (this.ed.track !== i) this.ed.setTrack(i);
    this.el.querySelectorAll(".arr-name").forEach((r, k) => r.classList.toggle("cur", k === i));
    this.el.querySelectorAll(".arr-lane").forEach((r, k) => r.classList.toggle("cur", k === i));
  }

  // パートのメニュー。名前と楽器はその場で直し、削除もここ（ブロックのメニューと同じ出方）。
  // 名前は描き直さずに行の字だけ替える（描き直すとメニューが外れ、そのとき押していた物にも届かない）。
  // 楽器を替えたら描き直して、同じ場所に開き直す。at は押した場所（clientX / clientY）
  openPartMenu(at, i, focusName) {
    const pt = this.parts()[i];
    if (!pt) return;
    this.pmAt = { clientX: at.clientX, clientY: at.clientY };
    const pop = this.popAt(this.pmAt, "arr-goto arr-partmenu");
    const nm = document.createElement("input");
    nm.className = "arr-pm-name";
    nm.value = pt.name || "";
    nm.maxLength = 24;
    nm.addEventListener("keydown", (ev) => {
      if (ev.key !== "Enter" && ev.key !== "Escape") return;
      ev.preventDefault();
      ev.stopPropagation();                  // 画面全体の Esc（停止・入力位置を頭へ）へは渡さない
      if (ev.key === "Escape") { nm.value = pt.name || ""; this.closeGoTo(); } else nm.blur();
    });
    nm.addEventListener("change", () => this.renamePart(i, nm.value));
    const inst = this.instSelect(pt.inst);
    inst.addEventListener("change", () => {
      this.ed.setPartProp(i, "inst", inst.value);
      this.openPartMenu(this.pmAt, i, false);
    });
    pop.appendChild(this.pmField("名前", nm));
    pop.appendChild(this.pmField("楽器", selBox(inst, "sm")));
    pop.appendChild(this.sepEl());
    const last = this.parts().length <= 1;
    const del = this.gotoItem("trash", "このパートを削除", last ? "最後の 1 つは消せません" : "中のブロックも消えます（Ctrl+Z で戻せる）",
      () => this.ed.removePart(i), "danger");
    del.disabled = last;
    pop.appendChild(del);
    if (focusName) { nm.focus(); nm.select(); }
  }

  // 名前だけ直す。描き直さずに行の字を差し替える
  renamePart(i, name) {
    this.ed.setPartProp(i, "name", name, false);
    const pt = this.parts()[i], row = this.el.querySelectorAll(".arr-name")[i];
    const t = row && row.querySelector(".arr-name-t");
    if (pt && t) t.textContent = pt.name;
  }

  pmField(label, control) {
    const row = document.createElement("label");
    row.className = "arr-pm-field";
    const k = document.createElement("span");
    k.className = "arr-pm-k";
    k.textContent = label;
    row.appendChild(k);
    row.appendChild(control);
    return row;
  }

  // なぞって作っている範囲の枠
  paint() {
    if (!this.boxEl) return;
    const s = this.sel;
    this.boxEl.hidden = !s;
    if (!s) return;
    this.boxEl.style.left = s.b0 * this.barW + "px";
    this.boxEl.style.top = s.p * ARR_LANE + "px";
    this.boxEl.style.width = (s.b1 - s.b0 + 1) * this.barW + "px";
    this.boxEl.style.height = ARR_LANE + "px";
  }

  // 選び直しだけのときは、枠だけ塗り替える（描き直さない）
  paintSel() {
    if (!this.gridEl) return;
    this.gridEl.querySelectorAll(".arr-block").forEach((el) => {
      el.classList.toggle("sel", this.selBlocks.has(el.dataset.block));
    });
  }

  // ---- ループ ----
  // 区間は曲が持ち（保存される）、オン/オフは画面の状態。
  // 区間が無いままオンにしたら曲全体を繰り返す ＝ 押しても何も起きない、を作らない。
  // どの操作も再生を止めない。鳴っていれば、次に積むところから効く（playback.js）
  toggleLoop(on) {
    this.loopOn = on == null ? !this.loopOn : !!on;
    this.loopChanged();
  }

  // 繰り返す範囲（拍）。区間が無ければ曲全体。オフなら null
  loopRange() {
    const song = this.ed.song;
    if (!this.loopOn || !song) return null;
    if (song.loop) return { from: song.loop.from, to: song.loop.to };
    const end = songEnd(song);
    return end > 0 ? { from: 0, to: end } : null;
  }

  // 区間を引く・動かす・伸ばす（目盛り。時間の操作は目盛りに集め、ブロックのメニューには置かない）。
  // 引いたら自動でオン ＝ 引いたのに鳴らない、を作らない。
  // Ctrl+Z に積むのは区間が変わったときだけ（同じ区間でオンにするのは、ボタンを押したのと同じ）
  setLoopRange(fromBeat, toBeat) {
    const song = this.ed.song;
    const next = song && edLoopOf({ from: fromBeat, to: toBeat });
    if (!next) return;
    const lp = song.loop;
    if (!lp || lp.from !== next.from || lp.to !== next.to) {
      this.ed.pushUndo();
      song.loop = next;
      this.ed.save();
    }
    this.loopOn = true;
    this.loopChanged();
  }

  // 区間を消したら、ループも切る。区間だけ消えてオンが残ると、黙って曲全体の繰り返しに変わる
  clearLoopRange() {
    const song = this.ed.song;
    if (!song || !song.loop) return;
    this.ed.pushUndo();
    song.loop = null;
    this.loopOn = false;
    this.ed.save();
    this.loopChanged();
  }

  // ループの見た目（ボタン・全体とロールの帯）をそろえ、鳴っている再生に効かせる
  loopChanged() {
    const ed = this.ed;
    this.refreshLoopBtn();
    if (ed.onArrange()) this.paintLoop();
    if (ed.onRoll()) ed.roll.paintLoop();
    if (ed.seek) ed.seek.update();
    if (ed.playCtl) ed.playCtl.setLoop(this.loopRange());
  }

  // ボタンは区間を名乗る（「3–6」）。曲全体を繰り返すときは印だけ
  refreshLoopBtn() {
    const b = document.getElementById("ed-loop");
    const song = this.ed.song;
    if (!b) return;
    const lp = song && song.loop;
    const bars = lp ? barsLabel(lp.from, lp.to, edBarBeats(song)) : "";
    const t = b.querySelector("b");
    if (t) { t.textContent = bars; t.hidden = !bars; }
    b.classList.toggle("rbtn-v", !!bars);
    b.classList.toggle("on", this.loopOn);
    b.setAttribute("aria-pressed", this.loopOn ? "true" : "false");
    b.setAttribute("aria-label", lp ? `ループ ${bars} 小節` : "ループ");
    b.title = (lp ? `ループ ${bars} 小節` : "ループ（区間が無ければ曲全体）")
      + "。全体の目盛りをなぞると区間を引けます（右クリックで消す）";
  }

  // ループの帯（目盛り）と、面の上の区間。
  // range はなぞっている最中の範囲で、引けば自動でオンになるので点いた姿で出す。
  // 区間を引かずにオンにしたときは曲全体を帯で出す（何を繰り返しているのかを読めるように）。
  // ループ中は区間の外を薄くする — 鳴らないところは薄く、はミュートしたパートと同じ読み方
  paintLoop(range) {
    if (!this.loopEl || !this.ed.song) return;
    const song = this.ed.song;
    const lp = range || song.loop || this.loopRange();
    const on = !!range || this.loopOn;
    this.loopEl.hidden = !lp;
    this.outL.hidden = this.outR.hidden = !(lp && on);
    if (!lp) return;
    this.loopEl.classList.toggle("on", on);
    this.loopEl.classList.toggle("whole", !range && !song.loop);
    this.loopEl.style.left = this.xOf(lp.from) + "px";
    this.loopEl.style.width = Math.max(2, this.xOf(lp.to - lp.from)) + "px";
    this.outL.style.width = this.xOf(lp.from) + "px";
    this.outR.style.left = this.xOf(lp.to) + "px";
  }

  // ---- 入力位置 ----
  // 押した小節の頭・書き進めた位置・貼ったものの後ろ、へ動く。
  // 見えないところへ送ったら、面を引き直してそこまで伸ばす
  setAt(beat) {
    this.at = Math.max(0, beat);
    if (this.drawnBars && this.at / this.bb() > this.drawnBars - 1) this.ed.renderArrange();
    if (this.caretEl) this.caretEl.style.left = this.xOf(this.at) + "px";
    if (!this.el.hidden) this.follow(this.xOf(this.at));
    this.ed.updateStatus();
  }

  // 小節ずつ動かす。小節の途中にいたら、まずその小節の頭（または次の頭）へ
  moveAt(step) {
    const bb = this.bb();
    const bar = step < 0 ? Math.ceil(this.at / bb - 1e-6) : Math.floor(this.at / bb + 1e-6);
    this.setAt(Math.max(0, bar + step) * bb);
  }

  // 全体・楽譜で書くときの書き込み先。入力位置の小節にある箱か、ちょうど終わったところの箱
  // （書き進めて箱の終わりに来たら、同じ箱を伸ばして続ける。1 小節ごとに別の箱に割れない）。
  // どちらも無ければ 1 小節の箱を作る。ロールの入力位置を、その箱の中の位置に合わせる
  inputBlock() {
    const pt = this.ed.curPart();
    if (!Array.isArray(pt.blocks)) pt.blocks = [];
    const at = this.at, bb = this.bb();
    const hit = pt.blocks.find((b) => b.at <= at + 1e-6 && at < b.at + b.len - 1e-6)
      || pt.blocks.find((b) => Math.abs(b.at + b.len - at) < 1e-6);
    const b = hit || { id: edNewId(), at: Math.floor(at / bb + 1e-6) * bb, len: bb, roll: [] };
    if (!hit) {
      pt.blocks.push(b);
      pt.blocks.sort((x, y) => x.at - y.at);
    }
    this.ed.blockId = b.id;
    this.ed.roll.at = at - b.at;
  }

  // ---- ブロックを控える・貼る・複製する・消す ----
  // 掴んでいるブロックをそのまま控える。中の音は相対位置のままなので、
  // 貼るときに位置を書き換えるのは箱の at だけで済む。
  // 控えたら、入力位置をそのすぐ後ろへ送る。続けて Ctrl+V で後ろに並ぶ
  // （元の箱にぴったり重なって「貼れていない」ように見える、を作らない）。切り取りなら元の場所へ
  copySel(cut) {
    const picked = this.picked();
    if (!picked.length) return;
    const { from, to } = this.spanOf(picked);
    this.clip = picked.map((x) => ({ part: x.part, at: x.b.at - from, len: x.b.len, roll: (x.b.roll || []).map((n) => ({ ...n })) }));
    if (cut) this.removeSel();
    this.setAt(cut ? from : to);
  }

  // 貼る先は入力位置の小節。パートは控えたときの並びを保つ
  paste() {
    if (!this.clip || !this.clip.length) return;
    const bb = this.bb();
    this.place(this.clip, Math.floor(this.at / bb + 1e-6) * bb);
  }

  // 選んでいるブロックを、すぐ後ろへ同じ並びで写す。短いかたまりを並べて曲にしていく、いちばん速い道
  duplicate() {
    const picked = this.picked();
    if (!picked.length) return;
    const { from, to } = this.spanOf(picked);
    const bb = this.bb();
    const len = Math.ceil((to - from) / bb - 1e-6) * bb;
    this.place(picked.map((x) => ({ part: x.part, at: x.b.at - from, len: x.b.len, roll: x.b.roll || [] })), from + len);
  }

  // 控えた形（先頭からの相対位置）を at から置く。置いた箱を選び、入力位置をその後ろへ送る。
  // 足す動作で、置き先にある箱は消さない。重なるなら、収まるところまで小節ずつ後ろへずらす
  // （箱は重ねない。重なった箱は見分けが付かず、音だけが二重に鳴る）
  place(items, at) {
    const parts = this.parts();
    const ok = items.filter((c) => parts[c.part]);
    if (!ok.length) return;
    const bb = this.bb();
    while (ok.some((c) => this.collides(c.part, at + c.at, c.len, []))) at += bb;
    this.ed.pushUndo();
    const made = [];
    let end = at;
    ok.forEach((c) => {
      const pt = parts[c.part];
      if (!Array.isArray(pt.blocks)) pt.blocks = [];
      const b = { id: edNewId(), at: at + c.at, len: c.len, roll: c.roll.map((n) => ({ ...n })) };
      pt.blocks.push(b);
      pt.blocks.sort((x, y) => x.at - y.at);
      made.push(b.id);
      end = Math.max(end, b.at + b.len);
    });
    this.selBlocks = new Set(made);
    this.at = end;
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

  // 全部のブロックを選ぶ（Ctrl+A）。ロールの「そのブロックの音を全部」に対して、
  // ここは「全パートの全ブロック」＝この画面で掴める最大の範囲。
  selectAll() {
    this.selBlocks = new Set();
    this.parts().forEach((pt) => (pt.blocks || []).forEach((b) => this.selBlocks.add(b.id)));
    this.paintSel();
  }

  // 掴んでいるブロックを、パート番号つきで取り出す
  picked() {
    const out = [];
    this.parts().forEach((pt, i) => (pt.blocks || []).forEach((b) => {
      if (this.selBlocks.has(b.id)) out.push({ part: i, b });
    }));
    return out;
  }

  // 取り出したブロックが占める時間（曲の頭からの拍）
  spanOf(picked) {
    return {
      from: Math.min(...picked.map((x) => x.b.at)),
      to: Math.max(...picked.map((x) => x.b.at + x.b.len)),
    };
  }

  // 再生ヘッドや入力位置が見えるように横へ追う。左の操作盤は面の上に貼り付いているので、
  // 見えている幅はそのぶん狭い
  follow(x) {
    const w = this.el.clientWidth - ARR_NAME;
    if (x < this.el.scrollLeft + 24) this.el.scrollLeft = Math.max(0, x - 24);
    else if (x > this.el.scrollLeft + w - 80) this.el.scrollLeft = x - w + 80;
  }

  setPlayhead(beat) {
    if (!this.headEl) return;
    this.headEl.hidden = beat == null || beat < 0;
    if (this.headEl.hidden) return;
    const x = this.xOf(beat);
    this.headEl.style.left = x + "px";
    this.follow(x);
  }
}

// 小節の範囲を人の数え方で（1 から数え、終わりはその小節を含む）。同じ小節なら 1 つだけ
function barsLabel(from, to, bb) {
  const a = Math.floor(from / bb + 1e-6) + 1, z = Math.max(a, Math.ceil(to / bb - 1e-6));
  return a === z ? String(a) : `${a}–${z}`;
}

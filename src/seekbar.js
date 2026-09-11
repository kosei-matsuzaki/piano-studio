// seekbar.js — 曲の位置のバー（再生バー）。
//
// 曲全体の長さの中で、いまどこを鳴らしているか（止まっていれば、次にどこから鳴るか）を 1 本で見せ、
// 押す・つかむとその位置へ飛ぶ。全体は目盛りで位置が読めるが、ロールはブロックの中しか見せず、
// 楽譜は段が折り返すので、画面を替えると曲のどこにいるのかが読めなくなる。
// だからどの画面でも上の帯に置き、曲全体を同じ縮尺で描く。
//
// 溝の中に描くのは、ブロックのある場所（曲の形）・ループの区間・ロールで開いているブロック・
// 再生中に鳴らし終えたところ・位置のつまみ。ランプの色で点くのはつまみとループだけ。
// 再生ボタンの「再生 / 一時停止」もここが持つ。止め方が 2 つあるのは、止めた位置の扱いが違うから
// （一時停止はそこから続ける。■ は鳴らし始めた位置へ戻る）。

class SeekBar {
  constructor(el, ed) {
    this.el = el;
    this.ed = ed;
    this.playing = null;          // 再生中の拍。止まっていれば null（つまみは次に鳴らし始める位置を指す）
    this.dragging = null;         // つかんでいる間の拍。離すまで位置も再生も動かさない
    this.playBtn = document.getElementById("ed-play");
    el.innerHTML =
      '<span class="seek-pos"></span>' +
      '<div class="seek-track" tabindex="0" role="slider" aria-label="曲の位置" aria-valuemin="0">' +
      '<div class="seek-groove"><div class="seek-segs"></div><div class="seek-fill"></div></div>' +
      '<div class="seek-loop" hidden></div><div class="seek-win" hidden></div><div class="seek-head"></div>' +
      "</div>" +
      '<span class="seek-len"></span>';
    const q = (c) => el.querySelector(c);
    this.posEl = q(".seek-pos");
    this.lenEl = q(".seek-len");
    this.track = q(".seek-track");
    this.segsEl = q(".seek-segs");
    this.fillEl = q(".seek-fill");
    this.loopEl = q(".seek-loop");
    this.winEl = q(".seek-win");
    this.headEl = q(".seek-head");
    this.track.title = "濃いところはブロックがあるところ。押す・つかむとその位置へ飛びます（←→ で 1 拍ずつ）";
    this.bind();
  }

  // つかんでいる間はつまみだけが付いてくる。飛ぶのは離したとき
  // （動かすたびに鳴らし直すと、つかんでいる間じゅう音が途切れる）
  bind() {
    const t = this.track;
    t.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || !this.ed.song) return;
      t.setPointerCapture(e.pointerId);
      this.dragging = this.beatOf(e.clientX);
      this.paint();
    });
    t.addEventListener("pointermove", (e) => {
      if (this.dragging == null) return;
      this.dragging = this.beatOf(e.clientX);
      this.paint();
    });
    t.addEventListener("pointerup", () => {
      if (this.dragging == null) return;
      const b = this.dragging;
      this.dragging = null;
      this.jump(b);
      this.paint();
    });
    t.addEventListener("pointercancel", () => { this.dragging = null; this.paint(); });
    t.addEventListener("keydown", (e) => this.onKey(e));
  }

  // バーに焦点があるときの ←→ は、このつまみを動かす（スライダーと名乗っているので）。
  // 画面全体の ←→（入力位置を小節ずつ）へは渡さない
  onKey(e) {
    if (!this.ed.song) return;
    const bb = edBarBeats(this.ed.song), end = this.total() - 1;
    const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    const to = step ? this.headBeat() + step * (e.shiftKey ? bb : 1)
      : e.key === "Home" ? 0 : e.key === "End" ? end : null;
    if (to == null) return;
    e.preventDefault();
    e.stopPropagation();
    this.jump(Math.max(0, Math.min(end, to)));
  }

  // その位置へ飛ぶ（このバー・全体とロールの目盛り）。
  // 鳴っていれば再生だけが飛ぶ（入力位置は動かさない。■ で止めれば鳴らし始めた位置へ戻る）。
  // 止まっていれば入力位置になる。どちらもループ中は区間の中だけ（editor.startBeat）
  jump(beat) {
    const ed = this.ed, b = Math.max(0, beat);
    if (ed.playCtl) ed.playCtl.seek(ed.startBeat(b));
    else this.moveCaret(b);
  }

  // 入力位置を曲の b 拍目へ。ロールで開いているのと別のブロックなら、それを開く
  moveCaret(beat) {
    const ed = this.ed, t = this.caretFor(beat);
    if (!ed.onRoll()) { if (ed.arr) ed.arr.setAt(t.beat); return; }
    if (t.block && t.block !== ed.curBlock()) {
      ed.blockId = t.block.id;
      ed.roll.sel.clear();
      ed.render();
    }
    ed.roll.setAt(t.beat - (t.block ? t.block.at : 0));
  }

  // 入力位置として置ける場所と、そのとき開くブロック。ロールの入力位置はブロックの中にしか置けないので、
  // 押した場所に同じパートのブロックがあればそれ、無ければ開いているブロックの中へ寄せる
  caretFor(beat) {
    const ed = this.ed, b = Math.max(0, beat);
    if (!ed.onRoll()) return { beat: b, block: null };
    const pt = ed.curPart();
    const hit = pt && (pt.blocks || []).find((x) => x.at <= b + 1e-6 && b < x.at + x.len - 1e-6);
    const blk = hit || ed.curBlock();
    if (!blk) return { beat: Math.min(b, ed.roll.beats()), block: null };
    return { beat: Math.min(Math.max(b, blk.at), blk.at + blk.len), block: blk };
  }

  // つまみが指している拍。つかんでいる間は行き着く先（離したとたんに跳ねない）、
  // 鳴っていれば再生の位置、止まっていれば次に鳴らし始める位置
  headBeat() {
    const ed = this.ed;
    if (this.dragging != null) return ed.startBeat(ed.playCtl ? this.dragging : this.caretFor(this.dragging).beat);
    return this.playing != null ? this.playing : ed.startBeat();
  }

  // 描く長さ。曲の終わり（ブロックの箱の終わり）で測り、空の曲でも 1 小節ぶんは引く
  total() { return Math.max(songEnd(this.ed.song), edBarBeats(this.ed.song)); }

  beatOf(clientX) {
    const r = this.track.getBoundingClientRect();
    const f = Math.max(0, Math.min(1, (clientX - r.left) / Math.max(1, r.width)));
    // 拍に吸い付く。右端は最後の拍の頭まで（曲の終わりちょうどは「頭から鳴らす」に当たり、再生が頭へ飛ぶ）
    return Math.min(this.total() - 1, Math.round(f * this.total()));
  }

  pct(beat) { return (Math.max(0, Math.min(this.total(), beat)) / this.total()) * 100 + "%"; }

  // 拍を「分:秒」に。動画と同じ読み方で、小節を知らなくても長さと位置が読める
  clock(beat) {
    const s = Math.floor((beat * 60) / (this.ed.song.bpm || 110));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  }

  // 曲の形・ループ・開いているブロックを描き直す（曲が変わった、位置が動いた、画面を替えた）
  update() {
    const song = this.ed.song;
    this.el.hidden = !song;
    if (!song) return;
    this.segsEl.innerHTML = "";
    this.spans(song).forEach(([a, z]) => {
      const s = document.createElement("div");
      s.className = "seek-seg";
      this.place(s, a, z);
      this.segsEl.appendChild(s);
    });
    const lp = this.ed.loopRange() || song.loop;
    this.loopEl.hidden = !lp;
    if (lp) this.place(this.loopEl, lp.from, lp.to);
    this.loopEl.classList.toggle("on", !!this.ed.loopRange());
    this.loopEl.classList.toggle("whole", !song.loop);
    const blk = this.ed.onRoll() ? this.ed.curBlock() : null;
    this.winEl.hidden = !blk;
    if (blk) this.place(this.winEl, blk.at, blk.at + blk.len);
    this.track.setAttribute("aria-valuemax", String(this.total()));
    this.paint();
  }

  place(el, from, to) {
    const t = this.total();
    el.style.left = this.pct(from);
    el.style.width = ((Math.min(to, t) - Math.min(from, t)) / t) * 100 + "%";
  }

  // ブロックのある時間を、パートをまたいで 1 本にまとめる（重なる・接するものはつなぐ）
  spans(song) {
    const all = [];
    (song.parts || []).forEach((p) => (p.blocks || []).forEach((b) => all.push([b.at, b.at + b.len])));
    all.sort((x, y) => x[0] - y[0]);
    const out = [];
    all.forEach(([a, z]) => {
      const last = out[out.length - 1];
      if (last && a <= last[1] + 1e-6) last[1] = Math.max(last[1], z);
      else out.push([a, z]);
    });
    return out;
  }

  // つまみと数字。左は小節と拍、右は「いまの時間 / 曲の長さ」
  paint() {
    const song = this.ed.song;
    if (!song) return;
    const b = this.headBeat(), bb = edBarBeats(song);
    this.headEl.style.left = this.pct(b);
    this.headEl.classList.toggle("play", this.playing != null);
    this.fillEl.style.width = this.playing != null ? this.pct(this.playing) : "0";
    const time = `${this.clock(b)} / ${this.clock(songEnd(song))}`;
    if (this.lenEl.textContent !== time) this.lenEl.textContent = time;
    const label = `${Math.floor(b / bb + 1e-6) + 1}小節 ${Math.floor((b % bb) + 1e-6) + 1}拍目`;
    if (this.posEl.textContent === label) return;
    this.posEl.textContent = label;
    this.track.setAttribute("aria-valuenow", String(Math.round(b)));
    this.track.setAttribute("aria-valuetext", label);
  }

  // 再生の位置（毎フレーム）。null で止まった。再生ボタンの名乗りもここで切り替える
  setPlayhead(beat) {
    const on = beat != null && beat >= 0;
    this.playing = on ? beat : null;
    if (on !== this.shownPlaying) this.showPlaying(on);
    this.paint();
  }

  // 再生ボタンは、鳴っている間は一時停止を名乗る
  showPlaying(on) {
    this.shownPlaying = on;
    const b = this.playBtn;
    if (!b) return;
    b.innerHTML = ICONS.svg(on ? "pause" : "play", 16);
    b.setAttribute("aria-label", on ? "一時停止" : "再生");
    b.title = on ? "一時停止 (Space)。止めた位置から続けられます" : "再生 (Space)";
  }

  // 再生 / 一時停止（再生ボタンと Space）
  toggle() {
    if (this.ed.playCtl) this.pause();
    else this.ed.play();
  }

  // 一時停止。もう一度鳴らせば止めた位置から続く。全体と楽譜では止めた位置を入力位置にする。
  // ロールの入力位置はブロックの中にしか置けないので、動かさずに続きの位置（resumeAt）として覚える
  pause() {
    const ed = this.ed, ctl = ed.playCtl;
    const b = ctl ? ctl.position() : null;
    ed.stopPlay();
    if (b == null) return;
    if (ed.onRoll()) { ed.resumeAt = b; this.paint(); } else this.moveCaret(b);
  }
}

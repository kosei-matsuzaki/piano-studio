// playback.js — 曲データを鳴らす。
//
// 楽譜のハイライト・鍵盤のヒント・メトロノーム・再生カーソルを、
// 同じ拍時計に乗せて追従させる。始めるのは editor.js の play() だけ（位置を飛ばすのは seekbar.js から）
// （AI 生成側は piano.playTonesOn を直に叩く別経路）。
//
// 鳴らす予定は頭で全部積まず、少し先（PLAY_AHEAD_MS）までを積み足していく。
// 全部積むと、ループの折り返しが「曲の終わりを待って鳴らし直す」になって継ぎ目が空き、
// 区間の後ろの予定も消えずに鳴り続けた。再生中の編集やループの切り替えも、
// 止めて鳴らし直すしかなかった。少しずつ積めば、先の予定を捨てて積み直すだけで効く。

const PLAY_AHEAD_MS = 160;   // どこまで先を積んでおくか
const PLAY_TICK_MS = 40;     // 積み足す間隔。PLAY_AHEAD_MS より十分短くして、途切れさせない
const PLAY_TAIL_MS = 150;    // 曲の終わりから片付けまでの間（最後の音の立ち上がりを切らない）

// 再生を 1 回始める。返り値は { stop(), setLoop(range), refresh(song, host, range), seek(beat), position() }。
// opts: { startBeat, loop: {from,to}|null, scrollEl, onBeat(beat|null), onEnd() }
function playSong(piano, song, host, opts) {
  return new SongPlayer(piano, song, host, opts || {});
}

// 楽譜の枠のうち j 番目だけを光らせる（-1 で全部消す）
function playMarks(marks, j) {
  (marks || []).forEach((m, k) => m && m.classList.toggle("on", k === j));
}

// 区間として使える形か。裏返った・長さの無い区間は「ループしない」
function playLoopOf(r) {
  return r && r.to > r.from ? { from: Math.max(0, r.from), to: r.to } : null;
}

// 1 回の再生が持つ状態（鳴らす予定・拍時計・区間）をまとめて持つ
class SongPlayer {
  constructor(piano, song, host, opts) {
    this.piano = piano;
    this.metro = piano.metronome;   // メトロノームがオンなら曲の拍に合わせてクリックを鳴らす
    this.song = song;
    this.host = host;
    this.opts = opts;
    // まだ鳴っていない予定（id → 鳴らす時刻）。積み直すときは、時刻がまだ来ていないものだけ捨てる
    this.pending = new Map();
    this.endTimer = 0;
    // 鍵盤ヒントは段ごとに保持して合成する（段は独立に鳴るので、まとめると消し合う）
    this.state = {};                // "パート.声部" → いま鳴っている音
    this.scrolledRow = -1;
    this.loop = playLoopOf(opts.loop);
    this.done = false;              // 曲の終わりまで積み終えた
    this.finished = false;          // 片付けた（もう何も効かない）
    this.drawFn = () => this.draw();
    this.build();
    const start = Math.max(0, opts.startBeat || 0);
    if (this.metro && this.metro.on) this.metro.bindSong(true);
    this.follow(start);             // 開始位置の段が見えるようスクロール（先頭なら先頭へ）
    this.carryFrom = -Infinity;     // 開始位置をまたいで鳴っている音も、途中から拾う
    const now = performance.now();
    this.segs = [{ t: now, b: start }];
    this.next = { t: now, b: start };
    this.pump();
    this.ticker = setInterval(() => this.pump(), PLAY_TICK_MS);
    this.raf = requestAnimationFrame(this.drawFn);
  }

  // ---- 曲を「鳴らす予定の列」に直す ----
  // 楽譜と同じ組み立て方でロールを記譜の形へ直す。ハイライトの枠は
  // その並びに付いているので、鳴らす側も同じ並びを歩く必要がある。
  // ソロが 1 つでもあれば、ソロでないパートは鳴らさない（ミュートより強い）。
  build() {
    const song = this.song;
    this.beatMs = 60000 / (song.bpm || 110);
    this.barBeats = edBarBeats(song);     // 小節の長さは拍子で決まる（4/4 固定ではない）
    const parts = song.parts || [];
    const anySolo = parts.some((p) => p && p.solo);
    this.events = [];
    // 曲の終わりはブロックの箱で測る（全体画面の見た目と同じ）。音がはみ出していればそこまで
    this.endBeat = songEnd(song);
    parts.forEach((p, pi) => {
      // 音量 0 のパートも鳴らさない（強さには下限 0.05 があるので、掛けるだけでは黙らない）
      const on = (anySolo ? !!(p && p.solo) : !(p && p.mute)) && partVol(p) > 0;
      this.endBeat = Math.max(this.endBeat, this.partEvents(p, pi, on));
    });
    this.events.sort((a, b) => a.pos - b.pos);
  }

  // パート 1 つぶんの予定を足し、そのパートの終わり（拍）を返す。鳴らさないパートも長さには数える。
  // 強さは音符が持つ（強弱記号と vel）。ここでパートに掛けるのは「混ぜ方」とパートの音量だけで、
  // 先頭のパート＝主旋律をわずかに前へ出す。声部を持つパートは 2 本ぶん流す
  partEvents(p, pi, on) {
    const scored = rollToNotes(partNotes(p));
    const gain = (pi === 0 ? 1 : 0.82) * partVol(p);
    let end = 0;
    [scored.notes, scored.notes2].forEach((arr, voice) => {
      if (!arr || !arr.length) return;
      const marks = trackMarks(this.host, pi, voice);
      let cur = 0;
      let dyn = null;                     // 強弱記号は「そこから先ずっと」効くので持ち回る
      arr.forEach((n, i) => {
        const pos = cur;
        cur += n.beats;
        if (n.dyn) dyn = n.dyn;
        if (!on) return;
        this.events.push({
          pos, beats: n.beats, marks, i,
          key: pi + "." + voice,
          rest: edIsRest(n),
          midis: n.midis || [],
          inst: p.inst || "piano",        // パートごとの楽器で鳴らす
          vel: Math.max(0.05, Math.min(1, rollVelocity(n, dyn) * gain)),
          gate: rollGate(n),
        });
      });
      end = Math.max(end, cur);
    });
    return end;
  }

  // ---- 拍時計 ----
  // 「時刻 t（performance.now の ms）に b 拍目にいた」という点を持ち、折り返すたびに足す。
  // いまの拍はそこから経過時間で読む（一定テンポなので、それで正確に出る）
  beatNow(now) {
    while (this.segs.length > 1 && this.segs[1].t <= now) this.segs.shift();
    const s = this.segs[0];
    return s.b + (now - s.t) / this.beatMs;
  }

  later(ms, fn) {
    const due = performance.now() + Math.max(0, ms);
    const id = setTimeout(() => { this.pending.delete(id); fn(); }, Math.max(0, ms));
    this.pending.set(id, due);
  }

  // 少し先まで積み足す。区間の終わりに来たら頭へ折り返す（そこで拍時計に点を足す）。
  // 区間より後ろにいるときは、ループは効かせず曲の終わりまで鳴らす。
  // 終わりちょうどは「区間の中」に数える — そこがまさに折り返す瞬間なので
  pump() {
    const now = performance.now();
    const horizon = now + PLAY_AHEAD_MS;
    for (let guard = 0; !this.done && this.next.t < horizon && guard < 64; guard++) {
      const lp = this.loop && this.next.b <= this.loop.to + 1e-6 ? this.loop : null;
      const stop = lp ? lp.to : this.endBeat;
      if (this.next.b >= stop - 1e-6) {
        if (!lp) { this.end(now); break; }
        this.next = { t: this.next.t, b: lp.from };
        this.segs.push({ ...this.next });
        continue;
      }
      const upto = Math.min(stop, this.next.b + (horizon - this.next.t) / this.beatMs);
      this.emit(this.next.b, upto, this.next.t, stop, now);
      this.next = { t: this.next.t + (upto - this.next.b) * this.beatMs, b: upto };
    }
  }

  end(now) {
    this.done = true;
    this.endTimer = setTimeout(() => {
      this.finish();
      if (this.opts.onEnd) this.opts.onEnd();
    }, Math.max(0, this.next.t - now + PLAY_TAIL_MS));
  }

  // b0〜b1 拍のあいだに始まる音を積む。t0 が b0 の時刻、cut はそこで音を切る拍（区間の終わり）。
  // carryFrom があれば、そこから b0 までに始まってまだ鳴っているはずの音も、b0 から途中で拾う
  emit(b0, b1, t0, cut, now) {
    const when = (b) => t0 + (b - b0) * this.beatMs - now;
    const cf = this.carryFrom;
    this.carryFrom = null;
    this.events.forEach((ev) => {
      const carry = cf != null && ev.pos >= cf - 1e-6 && ev.pos < b0 - 1e-6 && ev.pos + ev.beats > b0 + 1e-6;
      if (!carry && (ev.pos < b0 - 1e-6 || ev.pos >= b1 - 1e-6)) return;
      const from = Math.max(ev.pos, b0);
      const len = Math.min(ev.pos + ev.beats, cut) - from;
      this.later(when(from), () => this.sound(ev, from, len));
    });
    this.clicks(b0, b1, when);
  }

  sound(ev, from, len) {
    this.follow(from);
    playMarks(ev.marks, ev.i);
    this.state[ev.key] = ev.rest ? [] : ev.midis;
    this.piano.setHintsMidi(Object.keys(this.state).flatMap((k) => this.state[k]));
    if (ev.rest || len <= 0) return;
    this.piano.playTonesOn(ev.inst, ev.midis.map(midiToName), len * this.beatMs / 1000 * ev.gate, ev.vel);
  }

  // メトロノーム: オンなら曲の各拍でクリック（音符と同じ「今」発音でタイミングを揃える）。
  // 途中でオンにしても効くよう、積むたびに見る。小節頭を強拍に
  clicks(b0, b1, when) {
    const m = this.metro;
    if (!m || !m.on) return;
    m.bindSong(true);                     // フリー刻みを止めて、曲の拍から鳴らす
    for (let k = Math.ceil(b0 - 1e-6); k < b1 - 1e-6; k++) {
      this.later(when(k), () => m.clickAt(this.piano.audioNow(0), k % this.barBeats === 0));
    }
  }

  // b 拍目から積み直す。時刻がまだ来ていない予定は捨て、来ている予定はそのまま鳴らす
  // （描き直しの間は予定が走れず待たされる。捨てると、その間の音が落ちる）。
  // carryFrom から b までに始まって、b でまだ鳴っているはずの音は途中から拾う（null なら拾わない）
  rebase(b, carryFrom, now) {
    this.pending.forEach((due, id) => {
      if (due > now) { clearTimeout(id); this.pending.delete(id); }
    });
    if (this.endTimer) { clearTimeout(this.endTimer); this.endTimer = 0; }
    this.carryFrom = carryFrom;
    this.done = false;
    this.segs = [{ t: now, b }];
    this.next = { t: now, b };
    this.pump();
    if (!this.raf) this.raf = requestAnimationFrame(this.drawFn);
  }

  // 積んであったところより先へ時計が進んでいたら（描き直しで待たされた）、その間に始まるはずだった音の起点
  missedFrom(b) { return this.next.b <= b + 1e-6 ? this.next.b : null; }

  // 再生カーソル（縦線）。拍時計から毎フレーム読む
  draw() {
    const b = this.beatNow(performance.now());
    const h = this.host;
    if (this.done && b >= this.endBeat) {
      this.raf = 0;
      if (h && h.setPlayCursor) h.setPlayCursor(-1);
      if (this.opts.onBeat) this.opts.onBeat(null);
      return;
    }
    if (h && h.setPlayCursor) h.setPlayCursor(Math.floor(b / this.barBeats), (b % this.barBeats) / this.barBeats);
    if (this.opts.onBeat) this.opts.onBeat(b);
    this.raf = requestAnimationFrame(this.drawFn);
  }

  // opts.scrollEl を渡すと、再生位置の段が見えるようスクロールを追従させる（エディタ用）
  follow(beatPos) {
    const el = this.opts.scrollEl, h = this.host;
    if (!el || !h || !h._measureRow) return;
    const mi = Math.floor(beatPos / this.barBeats);
    const row = h._measureRow[mi];
    if (row == null || row === this.scrolledRow) return;
    this.scrolledRow = row;
    const anchor = (h._rowAnchor && h._rowAnchor[row]) || (h._measureMark && h._measureMark[mi]);
    if (!anchor) return;
    const delta = anchor.getBoundingClientRect().top - el.getBoundingClientRect().top - 12;
    if (Math.abs(delta) > 2) el.scrollBy({ top: delta, behavior: "smooth" });
  }

  finish() {
    this.finished = true;
    clearInterval(this.ticker);
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    if (this.opts.onBeat) this.opts.onBeat(null);          // 再生ヘッドを消す（停止でも通る道）
    this.unlight();
    if (this.piano.releaseAllVoices) this.piano.releaseAllVoices();   // パート用の音源も止める
    if (this.host && this.host.setPlayCursor) this.host.setPlayCursor(-1);
    if (this.metro) this.metro.bindSong(false);   // フリー刻みに戻す
  }

  // 鍵盤のヒントと楽譜の光りを消す（止めたとき・飛んだとき。残すと、鳴っていない音を指し続ける）
  unlight() {
    Object.keys(this.state).forEach((k) => { this.state[k] = []; });
    ((this.song && this.song.parts) || []).forEach((_, i) => [0, 1].forEach((v) => playMarks(trackMarks(this.host, i, v), -1)));
    this.piano.setHints([]);
  }

  // いま鳴らしている拍（一時停止したとき、そこを入力位置にするため）
  position() { return this.finished ? null : this.beatNow(performance.now()); }

  stop() {
    this.pending.forEach((_, id) => clearTimeout(id));
    this.pending.clear();
    clearTimeout(this.endTimer);
    if (!this.finished) this.finish();
  }

  // ループの区間を差し替える（null で切る）。止めずに、次に積むところから効く。
  // 区間の外を鳴らしているときは区間の頭へ移る — 鳴らし始めと同じ決まり（引いたのに鳴らない、を作らない）
  setLoop(r) {
    if (this.finished) return;
    const now = performance.now();
    const b = this.beatNow(now);
    const lp = this.loop = playLoopOf(r);
    const jump = lp && (b < lp.from - 1e-6 || b >= lp.to - 1e-6);
    this.rebase(jump ? lp.from : b, jump ? null : this.missedFrom(b), now);
  }

  // 位置を飛ばす（位置のバー・目盛り）。鳴っている音と光りを消し、飛んだ先でまだ鳴っているはずの音から拾う。
  // ループ中に区間の外を指したときの寄せ方は、呼ぶ側（editor.startBeat）が決める
  seek(b) {
    if (this.finished) return;
    this.pending.forEach((_, id) => clearTimeout(id));
    this.pending.clear();
    this.unlight();
    if (this.piano.releaseAllVoices) this.piano.releaseAllVoices();
    this.rebase(Math.max(0, b), -Infinity, performance.now());
  }

  // 曲が編集されたら、いまの拍から新しい中身で積み直す。楽譜は描き直されているので host も替える。
  // 区間も渡し直す（曲全体を繰り返しているときは、ブロックを足せば区間も伸びる）
  refresh(s, h, r) {
    if (this.finished) return;
    const now = performance.now();
    const b = this.beatNow(now);          // テンポが変わる前の時計で読む
    this.song = s;
    this.host = h;
    this.scrolledRow = -1;
    if (r !== undefined) this.loop = playLoopOf(r);
    this.build();
    this.rebase(b, this.missedFrom(b), now);
  }
}

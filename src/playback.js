// playback.js — 曲データを鳴らす。
//
// 楽譜のハイライト・鍵盤のヒント・メトロノーム・再生カーソルを、
// 同じ拍時計に乗せて追従させる。呼ぶのは editor.js の play() だけ
// （AI 生成側は piano.playTones を直に叩く別経路）。
// editor.js から切り出したもので、切り出したあとに声部と音ごとのタイへ対応させている。

// 曲データを再生する共通ヘルパ（エディタ・自由演奏で共用）。
// 楽譜ハイライト（各段の marks）と鍵盤ヒント（ピッチクラス発光）を追従させる。
// 返り値: { stop() } のコントローラ。
function playSong(piano, song, host, opts) {
  opts = opts || {};
  const bpm = opts.bpm || song.bpm || 110;
  const beatMs = 60000 / bpm;
  const startBeat = Math.max(0, opts.startBeat || 0);   // 任意の拍位置から再生（既定=先頭）
  const timers = [];
  const metro = piano.metronome;   // メトロノームがオンなら曲の拍に合わせてクリックを鳴らす
  // 鍵盤ヒントは段ごとに保持して合成する（段は独立に鳴るので、まとめると消し合う）。
  // 楽譜どおりの実音（オクターブ指定）だけを光らせる＝全オクターブは光らせない。
  const parts = song.parts || [];
  const state = {};                  // "パート.声部" → いま鳴っている音（鍵盤のヒント用）
  const refresh = () => piano.setHintsMidi(Object.keys(state).flatMap((k) => state[k]));
  const barBeats = edBarBeats(song);          // 小節の長さは拍子で決まる（4/4 固定ではない）
  const marksOn = (marks, j) => (marks || []).forEach((m, k) => m && m.classList.toggle("on", k === j));
  // opts.scrollEl を渡すと、再生位置の段が見えるようスクロールを追従させる（エディタ用）
  const scrollEl = opts.scrollEl || null;
  let scrolledRow = -1;
  const follow = (beatPos) => {
    if (!scrollEl || !host || !host._measureRow) return;
    const mi = Math.floor(beatPos / barBeats);
    const row = host._measureRow[mi];
    if (row == null || row === scrolledRow) return;
    scrolledRow = row;
    const anchor = (host._rowAnchor && host._rowAnchor[row]) || (host._measureMark && host._measureMark[mi]);
    if (!anchor) return;
    const delta = anchor.getBoundingClientRect().top - scrollEl.getBoundingClientRect().top - 12;
    if (Math.abs(delta) > 2) scrollEl.scrollBy({ top: delta, behavior: "smooth" });
  };
  if (scrollEl) follow(startBeat);   // 開始位置の段が見えるようスクロール（先頭なら先頭へ）
  // 楽譜と同じ組み立て方でロールを記譜の形へ直す。ハイライトの枠は
  // その並びに付いているので、鳴らす側も同じ並びを歩く必要がある。
  const scored = parts.map((p) => rollToNotes(partNotes(p)));
  const schedule = (pi, gain, voice) => {
    const part = parts[pi] || {};
    const arr = (voice === 1 ? scored[pi].notes2 : scored[pi].notes) || [];
    const inst = part.inst || "piano";
    const marks = trackMarks(host, pi, voice || 0);
    let cur = 0;
    let dyn = null;                       // 強弱記号は「そこから先ずっと」効くので持ち回る
    arr.forEach((n, i) => {
      const pos = cur;
      cur += n.beats;
      if (n.dyn) dyn = n.dyn;
      const vel = Math.max(0.05, Math.min(1, rollVelocity(n, dyn) * gain));
      if (cur <= startBeat + 1e-6) return;                          // 開始位置より前に終わる音符は飛ばす
      const when = Math.max(0, (pos - startBeat) * beatMs);         // 開始位置を起点にした時刻
      const heads = (n.midis || []).map((m) => ({ midi: m, beats: n.beats }));
      timers.push(setTimeout(() => {
        follow(Math.max(pos, startBeat));
        marksOn(marks, i);
        state[pi + "." + (voice || 0)] = edIsRest(n) ? [] : n.midis;
        refresh();
        // パートごとの楽器で鳴らす（複数パートが同時に、それぞれの音色で鳴る）
        if (!edIsRest(n)) heads.forEach(({ midi, beats }) => {
          const dur = (pos + beats) - Math.max(pos, startBeat);
          if (dur > 0) piano.playTonesOn(inst, [midiToName(midi)], dur * beatMs / 1000 * rollGate(n), vel);
        });
      }, when));
    });
    return cur;
  };
  // 強さは音符が持つ（強弱記号と vel）。ここでパートに掛けるのは「混ぜ方」だけで、
  // 先頭のパート＝主旋律をわずかに前へ出す。以前はここで強さを決め打ちしていたので、
  // 楽譜に書かれた強弱も AI が付けた強弱も、音にならなかった。
  // ソロが 1 つでもあれば、ソロでないパートは鳴らさない（ミュートより強い）。
  const anySolo = parts.some((p) => p && p.solo);
  const audible = (p) => (anySolo ? !!(p && p.solo) : !(p && p.mute));
  // 声部を持つパートは 2 本ぶん流す（同じ段の上下の声部）
  const ends = parts.flatMap((p, i) => {
    if (!audible(p)) return [rollEnd(partNotes(p))];          // 鳴らさないが曲の長さには数える
    const gain = i === 0 ? 1 : 0.82;
    const out = [schedule(i, gain, 0)];
    if (scored[i].notes2 && scored[i].notes2.length) out.push(schedule(i, gain, 1));
    return out;
  });
  // ループ区間があれば、その終わりで曲を終える（そこから先は鳴らさない）
  const loopTo = opts.loop ? opts.loop.to : null;
  const totalBeats = loopTo != null ? loopTo : Math.max(0, ...ends);
  const playBeats = totalBeats - startBeat;                         // 実際に再生する長さ（拍）
  // メトロノーム: オンなら曲の各拍でクリック（音符と同じ「今」発音でタイミングを揃える）。
  // フリー刻みは bindSong(true) の間だけ止める。小節頭を強拍に。開始位置以降だけ鳴らす。
  if (metro && metro.on) {
    metro.bindSong(true);
    for (let k = Math.ceil(startBeat - 1e-6); k < Math.ceil(totalBeats - 0.001); k++) {
      timers.push(setTimeout(() => piano.metronome.clickAt(piano.audioNow(0), k % barBeats === 0), (k - startBeat) * beatMs));
    }
  }
  // 再生カーソル（縦線）：一定テンポなので経過時間→拍位置をそのまま毎フレーム反映（起点=startBeat）
  let cursorRaf = 0;
  if (host && host.setPlayCursor && playBeats > 0) {
    const t0 = performance.now();
    const tick = () => {
      const b = (performance.now() - t0) / beatMs + startBeat;
      if (b >= totalBeats) { host.setPlayCursor(-1); if (opts.onBeat) opts.onBeat(null); return; }
      host.setPlayCursor(Math.floor(b / barBeats), (b % barBeats) / barBeats);
      if (opts.onBeat) opts.onBeat(b);
      cursorRaf = requestAnimationFrame(tick);
    };
    cursorRaf = requestAnimationFrame(tick);
  }
  const finish = () => {
    if (opts.onBeat) opts.onBeat(null);          // 再生ヘッドを消す（停止でも通る道）
    Object.keys(state).forEach((k) => { state[k] = []; });
    parts.forEach((_, i) => [0, 1].forEach((v) => marksOn(trackMarks(host, i, v), -1)));
    piano.setHints([]);
    if (piano.releaseAllVoices) piano.releaseAllVoices();   // パート用の音源も止める
    if (cursorRaf) { cancelAnimationFrame(cursorRaf); cursorRaf = 0; }
    if (host && host.setPlayCursor) host.setPlayCursor(-1);
    if (metro) metro.bindSong(false);   // フリー刻みに戻す
  };
  timers.push(setTimeout(() => { finish(); if (opts.onEnd) opts.onEnd(); }, Math.max(0, playBeats) * beatMs + 150));
  return { stop() { timers.forEach(clearTimeout); finish(); } };
}

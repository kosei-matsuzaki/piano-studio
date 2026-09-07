// notepop.js — 「選択中の音符」を、その音符に付けて浮かせる。
//
// 常設のインスペクタ（右に 288px）をやめた。大半の時間は「音符を選ぶか、下の鍵盤を
// 弾いてください」しか出ていない枠だったので、出す理由があるときだけ出す。
//
// 中身と表示・非表示は editor.js の #ed-selbar がそのまま持っている。この層は
// 「どこに出すか」だけを持つ。楽譜は縦にも横にもスクロールするので、中に入れずに
// body 直下の fixed に置き、位置は毎回 rect から取り直す。

const NotePop = (() => {
  const GAP = 12;            // 音符とポップアップの間
  const EDGE = 10;           // 画面の端に残す余白
  const TAIL = 16;           // しっぽが端に寄りすぎない最小値

  let pop = null;
  let bound = false;

  // 選択中の音符は楽譜 SVG の中の rect。描き直しのたびに作り直されるので毎回引き直す。
  function anchorEl() {
    return document.querySelector(".staff-note-hl.sel");
  }

  // 下の限界は画面の下端ではなく鍵盤のドックの上端。ここを見ないと鍵盤の裏に潜る。
  function floorY() {
    const dock = document.querySelector(".piano-wrap");
    return dock ? dock.getBoundingClientRect().top : window.innerHeight;
  }

  function place(anchor) {
    const a = anchor.getBoundingClientRect();
    const w = pop.offsetWidth;
    const h = pop.offsetHeight;
    const room = floorY() - a.bottom - GAP;
    const above = room < h && a.top > room;
    const mid = a.left + a.width / 2;
    const left = Math.max(EDGE, Math.min(mid - w / 3, window.innerWidth - w - EDGE));
    pop.style.left = left + "px";
    pop.style.top = (above ? Math.max(EDGE, a.top - h - GAP) : a.bottom + GAP) + "px";
    pop.classList.toggle("above", above);
    pop.style.setProperty("--tail", Math.max(TAIL, Math.min(mid - left, w - TAIL)) + "px");
  }

  function bind() {
    if (bound) return;
    bound = true;
    // 楽譜の横スクロールでも動かすので、capture で内側のスクロールまで拾う。
    window.addEventListener("scroll", sync, true);
    window.addEventListener("resize", sync);
  }

  // editor.js が #ed-selbar を出し入れしたあとに呼ぶ。
  function sync() {
    if (!pop) pop = document.getElementById("ed-selbar");
    if (!pop) return;
    const anchor = pop.hidden ? null : anchorEl();
    if (!anchor) { pop.classList.remove("in"); return; }
    place(anchor);
    pop.classList.add("in");
    bind();
  }

  return { sync };
})();

// selectmenu.js — セレクトを開いたときの一覧を、自前のものに差し替える。
//
// ネイティブの <select> はそのまま残す。値・選択肢・change イベントは select が
// 持ち続けるので、使う側 (editor.js / compose.js) は 1 行も変えずに済む。
// 閉じているときの表示もブラウザが描くため、値を同期するコードも要らない。
//
// 対象は .selbox で囲まれた select だけ。document への委譲で拾うので、
// あとから作った select（パートのポップオーバー・音を足す）も登録なしで動く。
// キーボードは ↑↓ でネイティブのまま値が変わり、Enter / Space / Alt+↓ でこの一覧が開く。

const SelectMenu = (() => {
  const TYPE_GAP = 900;      // 文字入力を「続けて打った」とみなす間隔(ms)

  let cur = null;            // 開いている 1 つ。同時に 2 つ開かない

  function options(sel) {
    return Array.prototype.slice.call(sel.options);
  }

  function span(cls, text) {
    const el = document.createElement("span");
    el.className = cls;
    el.textContent = text;
    return el;
  }

  // 1 行 ＝ 名前 ＋ 度数(data-deg) ＋ 説明(title)。後ろ 2 つは無ければ出ない。
  function makeRow(opt) {
    const row = document.createElement("div");
    row.className = "selmenu-opt";
    row.setAttribute("role", "option");
    row.setAttribute("aria-selected", opt.selected ? "true" : "false");
    row.dataset.value = opt.value;
    const line = document.createElement("div");
    line.className = "selmenu-line";
    line.appendChild(span("selmenu-name", opt.dataset.name || opt.textContent));
    if (opt.dataset.deg) line.appendChild(span("selmenu-deg", opt.dataset.deg));
    const body = document.createElement("div");
    body.className = "selmenu-body";
    body.appendChild(line);
    if (opt.title) body.appendChild(span("selmenu-desc", opt.title));
    row.appendChild(body);
    return row;
  }

  function makeGroup(label) {
    const el = document.createElement("div");
    el.className = "selmenu-group";
    el.setAttribute("role", "presentation");
    el.textContent = label;
    return el;
  }

  function fillList(menu, sel) {
    let lastGroup = null;
    options(sel).forEach((opt) => {
      const parent = opt.parentElement;
      const group = parent.tagName === "OPTGROUP" ? parent.label : null;
      if (group && group !== lastGroup) menu.appendChild(makeGroup(group));
      lastGroup = group;
      menu.appendChild(makeRow(opt));
    });
  }

  function labelFor(sel, wrap) {
    const cap = wrap.querySelector(".selcap");
    return (cap && cap.textContent) || sel.getAttribute("aria-label") || sel.title || "選択";
  }

  function build(sel, wrap) {
    const menu = document.createElement("div");
    menu.className = "selmenu";
    menu.setAttribute("role", "listbox");
    menu.setAttribute("aria-label", labelFor(sel, wrap));
    menu.tabIndex = -1;
    fillList(menu, sel);
    return menu;
  }

  // 一覧の文字が、閉じているときの値と同じ位置に来るように select の左端へ合わせる。
  // 下に入り切らなければ上へ返す。上端バーは overflow するので body 直下に固定で置く。
  function place(menu, sel, wrap) {
    const box = wrap.getBoundingClientRect();
    const val = sel.getBoundingClientRect();
    menu.style.minWidth = Math.max(box.right - val.left + 5, 180) + "px";
    menu.style.maxWidth = Math.min(380, window.innerWidth - 24) + "px";
    const height = menu.offsetHeight;
    const room = window.innerHeight - box.bottom - 10;
    const up = room < height && box.top > room;
    menu.style.left = Math.max(8, Math.min(val.left - 5, window.innerWidth - menu.offsetWidth - 8)) + "px";
    menu.style.top = (up ? Math.max(8, box.top - height - 6) : box.bottom + 6) + "px";
  }

  function moveTo(i) {
    const rows = cur.rows;
    if (!rows.length) return;
    cur.at = Math.max(0, Math.min(rows.length - 1, i));
    rows.forEach((row, n) => row.classList.toggle("at", n === cur.at));
    rows[cur.at].scrollIntoView({ block: "nearest" });
    cur.menu.setAttribute("aria-activedescendant", rows[cur.at].id);
  }

  // 値を書き戻すのは select。input と change を投げるので、使う側の処理はそのまま動く。
  function commit(value) {
    const sel = cur.sel;
    close(true);
    if (sel.value === value) return;
    sel.value = value;
    sel.dispatchEvent(new Event("input", { bubbles: true }));
    sel.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function close(refocus) {
    if (!cur) return;
    const open = cur;
    cur = null;
    open.menu.remove();
    open.wrap.classList.remove("open");
    window.removeEventListener("scroll", open.reflow, true);
    window.removeEventListener("resize", open.reflow);
    document.removeEventListener("pointerdown", open.outside, true);
    if (refocus) open.sel.focus();
  }

  // ネイティブの select と同じで、打った文字から始まる項目へ飛ぶ。
  function typeAhead(ch) {
    const now = Date.now();
    cur.typed = now - cur.typedAt > TYPE_GAP ? ch : cur.typed + ch;
    cur.typedAt = now;
    const want = cur.typed.toLowerCase();
    for (let n = 1; n <= cur.rows.length; n++) {
      const i = (cur.at + n) % cur.rows.length;
      if (cur.rows[i].textContent.trim().toLowerCase().indexOf(want) === 0) { moveTo(i); return; }
    }
  }

  function onMenuKey(e) {
    // 一覧を開いている間、キーはここで止める。外へ漏らすと楽譜側のショートカット
    // （↑↓ で移調・文字で発音と挿入・Space で再生）が同時に走る。
    e.stopPropagation();
    const key = e.key;
    if (key === "Escape" || key === "Tab") { close(true); return; }
    if (!cur.rows.length) { close(true); return; }
    if (key === "Enter" || key === " ") { commit(cur.rows[cur.at].dataset.value); }
    else if (key === "ArrowDown") moveTo(cur.at + 1);
    else if (key === "ArrowUp") moveTo(cur.at - 1);
    else if (key === "Home") moveTo(0);
    else if (key === "End") moveTo(cur.rows.length - 1);
    else if (key.length === 1) { e.preventDefault(); typeAhead(key); return; }
    else return;
    e.preventDefault();
  }

  function bindRows(menu) {
    const rows = Array.prototype.slice.call(menu.querySelectorAll('[role="option"]'));
    rows.forEach((row, n) => {
      row.id = "selmenu-opt-" + n;
      row.addEventListener("click", () => commit(row.dataset.value));
      row.addEventListener("pointerenter", () => moveTo(n));
    });
    return rows;
  }

  function open(sel) {
    const wrap = sel.closest(".selbox");
    if (!wrap || sel.disabled) return;
    if (cur && cur.sel === sel) { close(true); return; }
    close(false);
    const menu = build(sel, wrap);
    document.body.appendChild(menu);
    cur = { sel, wrap, menu, rows: [], at: 0, typed: "", typedAt: 0 };
    cur.reflow = () => place(menu, sel, wrap);
    cur.outside = (e) => { if (!menu.contains(e.target) && !wrap.contains(e.target)) close(false); };
    cur.rows = bindRows(menu);
    place(menu, sel, wrap);
    wrap.classList.add("open");
    requestAnimationFrame(() => menu.classList.add("in"));
    menu.addEventListener("keydown", onMenuKey);
    window.addEventListener("scroll", cur.reflow, true);
    window.addEventListener("resize", cur.reflow);
    document.addEventListener("pointerdown", cur.outside, true);
    moveTo(Math.max(0, cur.rows.findIndex((r) => r.getAttribute("aria-selected") === "true")));
    menu.focus();
  }

  // 押されたのがどの select かを決める。1 つの箱に 2 つ入ることがある（キー＋長調/短調）ので、
  // 的の中の select → その枠の select → 箱の先頭、の順に探す。
  function selectAt(target, wrap) {
    const own = target.closest("select");
    if (own) return own;
    const slot = target.closest(".selv");
    return (slot && slot.querySelector("select")) || wrap.querySelector("select");
  }

  // 箱のどこを押しても開く（札の部分も的にする）。preventDefault でネイティブの一覧を止める。
  document.addEventListener("pointerdown", (e) => {
    const wrap = e.target.closest && e.target.closest(".selbox");
    if (!wrap) return;
    const sel = selectAt(e.target, wrap);
    if (!sel || sel.disabled) return;
    e.preventDefault();
    sel.focus();
    open(sel);
  });

  document.addEventListener("keydown", (e) => {
    const sel = e.target;
    if (!sel.matches || !sel.matches(".selbox select")) return;
    if (e.key !== "Enter" && e.key !== " " && !(e.altKey && e.key === "ArrowDown")) return;
    e.preventDefault();
    open(sel);
  });

  // 開いている一覧があるか。楽譜側のキー処理が自分を止めるのに使う。
  function isOpen() { return !!cur; }

  return { open, close, isOpen };
})();

// select を .selv の枠に入れる。矢印はこの枠が描き、SelectMenu はこれを目印に一覧を出す。
function selSlot(sel) {
  const slot = document.createElement("span");
  slot.className = "selv";
  slot.appendChild(sel);
  return slot;
}

// select を .selbox ごと組み立てる。素の <select> を画面に直接置かないための入口
// （置くとブラウザの矢印と切り詰めが出て、寸法も一覧もこのアプリのものにならない）。
// mods は寸法（"sm" / "lg"）などの修飾クラス。
function selBox(sel, mods) {
  const box = document.createElement("span");
  box.className = "selbox" + (mods ? " " + mods : "");
  box.appendChild(selSlot(sel));
  return box;
}

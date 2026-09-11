// icons.js — UI アイコン（線画 SVG）
// 絵文字は OS ごとに絵柄・彩度が変わって UI から浮くため、UI 側の記号はすべてここに集約した
// 24×24 / stroke: currentColor のインライン SVG に置き換える（外部ライブラリ不要）。
//
// 使い方:
//   HTML  … <span class="ico" data-icon="play"></span>  → 読み込み時に ICONS.apply() が中身を差し込む
//   JS    … el.innerHTML = ICONS.svg("trash")
// 楽譜そのものの記号（音価・強弱記号など）は VexFlow / セリフ書体の担当なのでここには入れない。

const ICONS = (() => {
  // stroke 系（線画）: 24×24・stroke-width 1.7・角丸。
  const S = {
    play: '<path d="M8 5.5v13l11-6.5z"/>',
    stop: '<rect x="6.5" y="6.5" width="11" height="11" rx="1.5"/>',
    // 一時停止。再生ボタンが鳴っている間に名乗る
    pause: '<rect x="7" y="5.5" width="3.5" height="13" rx="1"/><rect x="13.5" y="5.5" width="3.5" height="13" rx="1"/>',
    dice: '<rect x="3.5" y="3.5" width="17" height="17" rx="4"/><circle cx="8.6" cy="8.6" r="1.15" fill="currentColor" stroke="none"/><circle cx="15.4" cy="15.4" r="1.15" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.15" fill="currentColor" stroke="none"/>',
    pencil: '<path d="M4 20h4l10-10a2.6 2.6 0 0 0-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>',
    keyboard: '<rect x="2.5" y="6" width="19" height="12" rx="2"/><path d="M9 6v7M15 6v7"/><path d="M6 15.5h12"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.2 5.2l1.4 1.4M17.4 17.4l1.4 1.4M18.8 5.2l-1.4 1.4M6.6 17.4l-1.4 1.4"/>',
    moon: '<path d="M20 14.4A8.2 8.2 0 0 1 9.6 4 8.4 8.4 0 1 0 20 14.4z"/>',
    trash: '<path d="M4.5 6.5h15"/><path d="M9.5 6.5V4.8a1.3 1.3 0 0 1 1.3-1.3h2.4a1.3 1.3 0 0 1 1.3 1.3v1.7"/><path d="M6.5 6.5l.9 12.2a1.6 1.6 0 0 0 1.6 1.5h6a1.6 1.6 0 0 0 1.6-1.5l.9-12.2"/>',
    upload: '<path d="M12 16V4"/><path d="M7.5 8.5L12 4l4.5 4.5"/><path d="M4.5 16v2.5a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V16"/>',
    download: '<path d="M12 4v12"/><path d="M7.5 11.5L12 16l4.5-4.5"/><path d="M4.5 16v2.5a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V16"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    sliders: '<path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/>',
    score: '<path d="M4 18.5V6.2a1 1 0 0 1 .8-1l12-2.2a1 1 0 0 1 1.2 1v12.5"/><circle cx="6.6" cy="18.5" r="2.6"/><circle cx="15.4" cy="16.5" r="2.6"/><path d="M9.2 17.6V8.5l8.8-1.6"/>',
    undo: '<path d="M4 9h10a5.5 5.5 0 0 1 0 11h-4"/><path d="M7.5 5.5L4 9l3.5 3.5"/>',
    redo: '<path d="M20 9H10a5.5 5.5 0 0 0 0 11h4"/><path d="M16.5 5.5L20 9l-3.5 3.5"/>',
    metro: '<path d="M9.2 3.5h5.6l3.7 17H5.5z"/><path d="M7.4 14.5h9.2"/><path d="M15.6 6.5L9.6 17"/>',
    book: '<path d="M4 4.5h5.5A2.5 2.5 0 0 1 12 7v13a2 2 0 0 0-2-2H4z"/><path d="M20 4.5h-5.5A2.5 2.5 0 0 0 12 7v13a2 2 0 0 1 2-2h6z"/>',
    close: '<path d="M6 6l12 12M18 6L6 18"/>',
    // 複製。同じ箱が 2 つ重なっている形
    copy: '<rect x="8.5" y="8.5" width="11" height="11" rx="2"/><path d="M15.5 8.5V6.5a2 2 0 0 0-2-2h-7a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h2"/>',
    // ループ。矢印が輪になって戻る。区間を繰り返すことを形で言う
    loop: '<path d="M4.5 9.5h11a3.5 3.5 0 0 1 0 7H8.5"/><path d="M11.5 6L9 8.5l2.5 2.5"/><path d="M12.5 20L15 17.5 12.5 15"/>',
    // コード。3 つの音が縦に重なっている形
    chord: '<ellipse cx="8" cy="17" rx="3" ry="2.2"/><path d="M11 17V5.5"/><path d="M11 5.5l7-1.4v3.2l-7 1.4"/><path d="M11 11.2l7-1.4"/>',
    // ステッパーの「−」。plus と対にして使う（文字の ＋ と − は幅も太さも揃わない）
    minus: '<path d="M5 12h14"/>',
    // パネルの開閉。左右は transform: scaleX(-1) ではなく別々に持つ（線端の丸みが反転しない）
    chevronLeft: '<path d="M14.5 5.5L8 12l6.5 6.5"/>',
    chevronRight: '<path d="M9.5 5.5L16 12l-6.5 6.5"/>',
  };

  // ブランドマーク（塗り）: 黒い角丸の鍵盤ブロック。白鍵3本＋黒鍵2本。
  const BRAND =
    '<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" class="brand-mark">' +
    '<rect x="1.5" y="3" width="21" height="18" rx="3.4" fill="currentColor"/>' +
    '<rect x="4.2" y="6" width="4.6" height="12" rx="1" fill="#fff"/>' +
    '<rect x="9.7" y="6" width="4.6" height="12" rx="1" fill="#fff"/>' +
    '<rect x="15.2" y="6" width="4.6" height="12" rx="1" fill="#fff"/>' +
    '<rect x="7.5" y="6" width="2.9" height="7.2" rx="0.9" fill="currentColor"/>' +
    '<rect x="13" y="6" width="2.9" height="7.2" rx="0.9" fill="currentColor"/>' +
    "</svg>";

  // 名前から SVG 文字列を作る。size は px（既定 18）。
  function svg(name, size) {
    if (name === "brand") return BRAND;
    const body = S[name];
    if (!body) return "";
    const s = size || 18;
    return (
      `<svg viewBox="0 0 24 24" width="${s}" height="${s}" fill="none" stroke="currentColor" ` +
      'stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      body +
      "</svg>"
    );
  }

  // data-icon 属性を持つ要素へ中身を差し込む（data-icon-size で大きさ指定）。
  function apply(root) {
    (root || document).querySelectorAll("[data-icon]").forEach((el) => {
      if (el._iconDone) return;
      const html = svg(el.dataset.icon, parseInt(el.dataset.iconSize, 10) || undefined);
      if (!html) return;
      el.innerHTML = html;
      el._iconDone = true;
    });
  }

  return { svg, apply };
})();

document.addEventListener("DOMContentLoaded", () => ICONS.apply());

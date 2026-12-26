/* 画出第一帧之前先定好深浅，免得闪一下。 */
(() => {
  const r = document.documentElement, m = matchMedia('(prefers-color-scheme: dark)');
  window.setLook = () => {
    let l; try { l = localStorage.look; } catch {}
    const dark = l === 'dark' || (l !== 'light' && m.matches);
    r.toggleAttribute('data-dark', dark);
    for (const t of document.querySelectorAll('meta[name=theme-color]')) { t.removeAttribute('media'); t.content = dark ? '#0b110f' : '#dfe9e5'; }
  };
  setLook(); m.addEventListener('change', setLook);
  // 十分钟内刚用过，就不重放开屏
  try { if (Date.now() - (+localStorage.seen || 0) < 6e5) r.dataset.quick = 1; } catch {}
})();

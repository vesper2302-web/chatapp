(() => {
  if (window.starInsets) return;
  const doc = document.documentElement;
  // The web frontend owns chat, pairing and audio. This adapter only knows the UI.
  const style = document.createElement('style');
  style.textContent = `
    .app-shell { padding-inline: var(--star-left) var(--star-right); }
    .timeline { --gutter:10px; padding-left:calc(var(--gutter) + var(--star-left));padding-right:calc(var(--gutter) + var(--star-right)); }
    @media(max-width:360px){.timeline{--gutter:10px}}
    .top-frost {
      --falloff:linear-gradient(#000 0%,#000c var(--safe-top),#0003 76%,transparent);
      background:linear-gradient(var(--bar-bg),transparent 87%);
      -webkit-backdrop-filter:blur(3px);backdrop-filter:blur(3px);
    }
    .modal-backdrop { padding-block:calc(12px + var(--safe-top)) calc(12px + var(--safe-bottom)); }
    .modal-card { max-height:100%;overflow:auto; }
    .sheet-card { max-height:calc(100dvh - var(--safe-top) - 12px); }
    .app-shell::after {
      position:absolute; inset:auto 0 0; height:calc(var(--safe-bottom) + 9px);
      content:""; pointer-events:none; z-index:2;
      background:linear-gradient(transparent,color-mix(in srgb,var(--bar-bg) 68%,transparent));
    }
  `;
  document.head.append(style);
  window.starHaptic = kind => window.prompt('xingyu:haptic', kind);
  window.starInsets = (left,top,right,bottom) => {
    const px = value => Math.ceil(value / (devicePixelRatio || 1)) + 'px';
    for (const [key,value] of Object.entries({'--star-left':left,'--safe-top':top,
      '--star-right':right,'--safe-bottom':bottom})) {
      doc.style.setProperty(key,px(value));
    }
  };
  const theme = () => window.prompt('xingyu:theme', doc.dataset.theme || 'light');
  new MutationObserver(theme).observe(doc,{attributes:true,attributeFilter:['data-theme']});
  theme();
  window.starBack = () => {
    const modal = document.querySelector('dialog[open]');
    if (modal) { modal.close(); return true; }
    const close = document.querySelector('.sheet-backdrop:not(.hidden) [data-close-sheet]');
    if (close) { close.click(); return true; }
    const open = document.querySelector('button[aria-expanded=true][aria-controls]');
    if (open) { document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'})); return true; }
    return false;
  };
  document.addEventListener('click',async event => {
    const link = event.target.closest('a[download]');
    if (!link || !event.isTrusted || !link.href.startsWith('blob:')) return;
    event.preventDefault();
    try {
      const image = await (await fetch(link.href)).blob();
      if (image.size > 10 * 1024 * 1024) throw Error();
      const reader = new FileReader();
      reader.onload = () => window.prompt('xingyu:save',reader.result);
      reader.onerror = () => alert('图片读取失败');
      reader.readAsDataURL(image);
    } catch { alert('图片过大或读取失败'); }
  },true);
})();

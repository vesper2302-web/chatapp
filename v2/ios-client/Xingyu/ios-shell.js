(() => {
  if (window.starInsets) return;
  const doc = document.documentElement;
  const post = (name, value) => {
    try {
      window.webkit?.messageHandlers?.[name]?.postMessage(value);
    } catch {}
  };

  window.__xingyuNativeNav = true;
  doc.classList.add('native-nav');

  const applyLayoutClasses = (layout) => {
    if (!layout || typeof layout !== 'object') return;
    window.__xingyuLayout = layout;
    doc.classList.toggle('ipad-layout', Boolean(layout.isPad));
    doc.classList.toggle('ipad-split', Boolean(layout.isSplit));
    doc.classList.toggle('ipad-sidebar-collapsed', Boolean(layout.sidebarCollapsed));
    try {
      window.dispatchEvent(new CustomEvent('xingyu-layout-change', { detail: layout }));
    } catch {}
  };
  window.__xingyuSetLayout = applyLayoutClasses;
  if (window.__xingyuLayout) applyLayoutClasses(window.__xingyuLayout);

  const style = document.createElement('style');
  style.textContent = `
    .app-shell { padding-inline: var(--star-left, 0px) var(--star-right, 0px); }
    .timeline { --gutter:10px; padding-left:calc(var(--gutter) + var(--star-left, 0px)); padding-right:calc(var(--gutter) + var(--star-right, 0px)); }
    .modal-backdrop { padding-block:calc(12px + var(--safe-top)) calc(12px + var(--safe-bottom)); }
    .modal-card { max-height:100%; overflow:auto; }
    .sheet-card { max-height:calc(100dvh - var(--safe-top) - 12px); }
    input, textarea, select { font-size: 16px; }
  `;
  document.head.append(style);

  window.starHaptic = kind => post('xingyuHaptic', String(kind || 'tap'));

  window.starInsets = (left, top, right, bottom) => {
    for (const [key, value] of Object.entries({
      '--star-left': left,
      '--safe-top': top,
      '--star-right': right,
      '--safe-bottom': bottom,
    })) {
      doc.style.setProperty(key, `${Math.ceil(Number(value) || 0)}px`);
    }
  };

  const syncTheme = () => post('xingyuTheme', doc.dataset.theme || 'light');
  new MutationObserver(syncTheme).observe(doc, { attributes: true, attributeFilter: ['data-theme'] });
  syncTheme();

  window.starBack = () => {
    const modal = document.querySelector('dialog[open]');
    if (modal) { modal.close(); return true; }
    const close = document.querySelector('.sheet-backdrop:not(.hidden) [data-close-sheet]');
    if (close) { close.click(); return true; }
    const open = document.querySelector('button[aria-expanded=true][aria-controls]');
    if (open) { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); return true; }
    return false;
  };

  document.addEventListener('click', async event => {
    const link = event.target.closest('a[download]');
    if (!link || !event.isTrusted || !link.href.startsWith('blob:')) return;
    event.preventDefault();
    try {
      const image = await (await fetch(link.href)).blob();
      if (image.size > 10 * 1024 * 1024) throw new Error('too_large');
      const reader = new FileReader();
      reader.onload = () => post('xingyuSaveImage', String(reader.result || ''));
      reader.readAsDataURL(image);
    } catch {
      alert('图片过大或读取失败');
    }
  }, true);
})();

(() => {
  if (window.starInsets) return;
  const doc = document.documentElement;
  const send = (channel, payload) => {
    try {
      const value = typeof payload === 'string' ? payload : JSON.stringify(payload ?? '');
      window.prompt(channel, value);
    } catch {}
  };

  // Native 120Hz Android Home & Tablet Split bridge (100% protocol parity with iOS/iPadOS)
  window.__xingyuNativeNav = true;
  doc.classList.add('native-nav', 'android-native');

  window.webkit = window.webkit || {};
  window.webkit.messageHandlers = window.webkit.messageHandlers || {};
  window.webkit.messageHandlers.xingyuNav = {
    postMessage: payload => send('xingyu:nav', payload),
  };
  window.webkit.messageHandlers.xingyuVoice = {
    postMessage: action => send('xingyu:voice', String(action || '')),
  };
  window.webkit.messageHandlers.xingyuTheme = {
    postMessage: theme => send('xingyu:theme', String(theme || 'light')),
  };
  window.webkit.messageHandlers.xingyuHaptic = {
    postMessage: kind => send('xingyu:haptic', String(kind || 'tap')),
  };
  window.webkit.messageHandlers.xingyuSaveImage = {
    postMessage: dataUrl => send('xingyu:save', String(dataUrl || '')),
  };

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

  // GPU-friendly styles: no backdrop-filter blur over chat timeline (prevents Android 120Hz frame drops)
  const style = document.createElement('style');
  style.textContent = `
    html.native-nav #xingyuSplash { display: none !important; }
    .app-shell { padding-inline: var(--star-left, 0px) var(--star-right, 0px); }
    .timeline { --gutter:10px; padding-left:calc(var(--gutter) + var(--star-left, 0px)); padding-right:calc(var(--gutter) + var(--star-right, 0px)); }
    @media(max-width:360px){.timeline{--gutter:10px}}
    .top-frost {
      background: linear-gradient(var(--bar-bg), transparent 88%);
      -webkit-backdrop-filter: none !important;
      backdrop-filter: none !important;
    }
    .modal-backdrop { padding-block:calc(12px + var(--safe-top)) calc(12px + var(--safe-bottom)); }
    .modal-card { max-height:100%; overflow:auto; }
    .sheet-card { max-height:calc(100dvh - var(--safe-top) - 12px); }
    input, textarea, select { font-size: 16px; }
  `;
  document.head.append(style);

  window.starHaptic = kind => send('xingyu:haptic', String(kind || 'tap'));

  window.starInsets = (left, top, right, bottom) => {
    const px = value => Math.ceil((Number(value) || 0) / (devicePixelRatio || 1)) + 'px';
    for (const [key, value] of Object.entries({
      '--star-left': left,
      '--safe-top': top,
      '--star-right': right,
      '--safe-bottom': bottom,
    })) {
      doc.style.setProperty(key, px(value));
    }
  };

  const syncTheme = () => send('xingyu:theme', doc.dataset.theme || 'light');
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
      if (image.size > 10 * 1024 * 1024) throw Error();
      const reader = new FileReader();
      reader.onload = () => send('xingyu:save', String(reader.result || ''));
      reader.onerror = () => alert('图片读取失败');
      reader.readAsDataURL(image);
    } catch { alert('图片过大或读取失败'); }
  }, true);

  // Trigger an immediate chat/state sync into native Android Home/Sidebar once handlers are live
  setTimeout(() => {
    try { window.__xingyuRefreshChats?.(); } catch {}
  }, 60);
})();

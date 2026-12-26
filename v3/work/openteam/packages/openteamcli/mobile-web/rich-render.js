// Xingyu v3 Rich Renderer: Full Marked Markdown + KaTeX Math + Highlight.js + DOMPurify + Copy Code + Timestamp Jump
// Shared by Desktop (/desktop/) and Mobile/iPad Web (/)
(() => {
  const escapeHtml = (str = '') =>
    String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

  let markedConfigured = false;
  function ensureMarked() {
    if (markedConfigured || typeof window.marked === 'undefined') return;
    markedConfigured = true;
    const renderer = new window.marked.Renderer();
    renderer.code = function (codeOrToken, maybeLang) {
      const isObj = codeOrToken && typeof codeOrToken === 'object';
      const code = isObj ? String(codeOrToken.text || '') : String(codeOrToken || '');
      const lang = (isObj ? String(codeOrToken.lang || '') : String(maybeLang || '')).trim().split(/\s+/)[0].toLowerCase();
      let highlighted = escapeHtml(code);
      if (typeof window.hljs !== 'undefined') {
        try {
          if (lang && window.hljs.getLanguage(lang)) {
            highlighted = window.hljs.highlight(code, { language: lang, ignoreIllegals: true }).value;
          } else {
            highlighted = window.hljs.highlightAuto(code).value;
          }
        } catch {}
      }
      const label = lang ? escapeHtml(lang) : 'code';
      return `<div class="xy-code-wrap"><div class="xy-code-bar"><span class="xy-code-lang">${label}</span><button type="button" class="xy-code-copy" data-copy-code="1">复制</button></div><pre><code class="hljs${lang ? ` language-${escapeHtml(lang)}` : ''}">${highlighted}</code></pre></div>`;
    };
    window.marked.setOptions({
      gfm: true,
      breaks: true,
      renderer,
    });
  }

  function renderMathInText(src) {
    if (typeof window.katex === 'undefined') return { text: src, slots: [] };
    const slots = [];
    const stash = (expr, displayMode) => {
      const idx = slots.length;
      try {
        const html = window.katex.renderToString(expr.trim(), {
          displayMode,
          throwOnError: false,
          strict: 'ignore',
        });
        slots.push(displayMode ? `<div class="xy-math-block">${html}</div>` : `<span class="xy-math-inline">${html}</span>`);
      } catch {
        slots.push(escapeHtml(displayMode ? `$$${expr}$$` : `$${expr}$`));
      }
      return `@@XYMATH${idx}@@`;
    };

    // Temporarily mask fenced/inline code so we never parse $ inside code blocks
    const codeMasks = [];
    let masked = String(src || '').replace(/```[\s\S]*?```|`[^`\n]+`/g, m => {
      const i = codeMasks.length;
      codeMasks.push(m);
      return `@@XYCODE${i}@@`;
    });

    // Display math: $$...$$ and \[...\]
    masked = masked.replace(/\$\$([\s\S]+?)\$\$/g, (_, expr) => stash(expr, true));
    masked = masked.replace(/\\\[([\s\S]+?)\\\]/g, (_, expr) => stash(expr, true));
    // Inline math: $...$ (single line, non-empty, not currency like $50) and \(...\)
    masked = masked.replace(/(^|[^\\$])\$([^\n$]+?)\$(?!\d)/g, (full, pre, expr) => {
      if (/^\s|\s$/.test(expr) || /^\d+(\.\d+)?$/.test(expr)) return full;
      return `${pre}${stash(expr, false)}`;
    });
    masked = masked.replace(/\\\(([^\n]+?)\\\)/g, (_, expr) => stash(expr, false));

    // Restore code masks
    masked = masked.replace(/@@XYCODE(\d+)@@/g, (_, i) => codeMasks[Number(i)] ?? '');
    return { text: masked, slots };
  }

  function linkifyTimestamps(html) {
    // Convert [01:25] or [1:02:30] outside HTML tags into clickable timestamp pills
    return html.replace(/(>[^<]*?)(\[(\d{1,2}:)?(\d{2}):(\d{2})\])/g, (full, before, badge, hPart, mStr, sStr) => {
      const h = hPart ? Number(hPart.slice(0, -1)) : 0;
      const sec = h * 3600 + Number(mStr) * 60 + Number(sStr);
      return `${before}<button type="button" class="xy-ts-pill" data-ts-sec="${sec}" title="跳转到 ${escapeHtml(badge.slice(1, -1))}">▶ ${escapeHtml(badge.slice(1, -1))}</button>`;
    });
  }

  function renderRichMarkdown(raw = '') {
    const str = String(raw || '');
    if (!str.trim()) return '';
    ensureMarked();
    const { text: mathMasked, slots } = renderMathInText(str);
    let html = '';
    if (typeof window.marked !== 'undefined') {
      html = typeof window.marked.parse === 'function' ? window.marked.parse(mathMasked) : window.marked(mathMasked);
    } else {
      html = escapeHtml(mathMasked).replace(/\n/g, '<br>');
    }
    if (typeof window.DOMPurify !== 'undefined') {
      html = window.DOMPurify.sanitize(html, {
        ADD_TAGS: ['button'],
        ADD_ATTR: ['data-copy-code', 'data-ts-sec', 'type', 'title', 'target', 'rel'],
      });
    }
    if (slots.length) {
      html = html.replace(/@@XYMATH(\d+)@@/g, (_, i) => slots[Number(i)] ?? '');
    }
    html = linkifyTimestamps(html);
    return html;
  }

  // Global copy-code handler (delegated once)
  document.addEventListener('click', event => {
    const btn = event.target.closest?.('[data-copy-code]');
    if (!btn) return;
    const wrap = btn.closest('.xy-code-wrap');
    const codeText = wrap?.querySelector('code')?.textContent || '';
    if (!codeText) return;
    navigator.clipboard?.writeText(codeText).then(() => {
      const prev = btn.textContent;
      btn.textContent = '已复制 ✓';
      setTimeout(() => { btn.textContent = prev || '复制'; }, 1400);
    }).catch(() => {});
  });

  window.xingyuRichRender = renderRichMarkdown;
})();

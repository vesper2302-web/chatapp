// Xingyu v3 Rich Renderer (ESM): Marked v18 + KaTeX + Highlight.js v11 + DOMPurify v3 + Copy Code + Timestamp Pills
// Loaded via <script type="module" src="/rich-render.js"> by both Desktop (/desktop/) and Mobile/iPad Web (/)
import { marked, Renderer } from '/vendor/marked.js';
import DOMPurify from '/vendor/purify.js';
import katex from '/vendor/katex.js';
import hljs from '/vendor/highlight.js';

const escapeHtml = (str = '') =>
  String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const CODE_FOLD_LINE_THRESHOLD = 14;
const renderer = new Renderer();
renderer.code = function (codeOrToken, maybeLang) {
  const isObj = codeOrToken && typeof codeOrToken === 'object';
  const code = isObj ? String(codeOrToken.text || '') : String(codeOrToken || '');
  const lang = (isObj ? String(codeOrToken.lang || '') : String(maybeLang || '')).trim().split(/\s+/)[0].toLowerCase();
  let highlighted = escapeHtml(code);
  try {
    if (lang && hljs.getLanguage(lang)) {
      highlighted = hljs.highlight(code, { language: lang, ignoreIllegals: true }).value;
    } else if (code.trim().length > 8) {
      highlighted = hljs.highlightAuto(code).value;
    }
  } catch {}
  const lines = code.length ? code.replace(/\n$/, '').split('\n').length : 0;
  const isLong = lines >= CODE_FOLD_LINE_THRESHOLD;
  const label = lang ? escapeHtml(lang) : 'code';
  const lineBadge = lines > 1 ? ` · ${lines} 行` : '';
  const toggleBtn = isLong
    ? `<button type="button" class="xy-code-toggle" data-toggle-code="1" aria-expanded="false">展开 (${lines} 行)</button>`
    : '';
  const bottomFade = isLong
    ? `<button type="button" class="xy-code-expand-fade" data-toggle-code="1">▾ 展开全部 ${lines} 行代码</button>`
    : '';
  return `<div class="xy-code-wrap${isLong ? ' xy-code-collapsed' : ''}" data-code-lines="${lines}"><div class="xy-code-bar"><span class="xy-code-lang">${label}${lineBadge}</span><span class="xy-code-actions">${toggleBtn}<button type="button" class="xy-code-copy" data-copy-code="1">复制</button></span></div><pre><code class="hljs${lang ? ` language-${escapeHtml(lang)}` : ''}">${highlighted}</code></pre>${bottomFade}</div>`;
};

marked.use({
  gfm: true,
  breaks: true,
  renderer,
});

function renderMathInText(src) {
  const slots = [];
  const stash = (expr, displayMode) => {
    const idx = slots.length;
    try {
      const html = katex.renderToString(expr.trim(), {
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

  const codeMasks = [];
  let masked = String(src || '').replace(/```[\s\S]*?```|`[^`\n]+`/g, m => {
    const i = codeMasks.length;
    codeMasks.push(m);
    return `@@XYCODE${i}@@`;
  });

  masked = masked.replace(/\$\$([\s\S]+?)\$\$/g, (_, expr) => stash(expr, true));
  masked = masked.replace(/\\\[([\s\S]+?)\\\]/g, (_, expr) => stash(expr, true));
  masked = masked.replace(/(^|[^\\$])\$([^\n$]+?)\$(?!\d)/g, (full, pre, expr) => {
    if (/^\s|\s$/.test(expr) || /^\d+(\.\d+)?$/.test(expr)) return full;
    return `${pre}${stash(expr, false)}`;
  });
  masked = masked.replace(/\\\(([^\n]+?)\\\)/g, (_, expr) => stash(expr, false));

  masked = masked.replace(/@@XYCODE(\d+)@@/g, (_, i) => codeMasks[Number(i)] ?? '');
  return { text: masked, slots };
}

function linkifyTimestamps(html) {
  // Replace every [MM:SS] or [H:MM:SS] outside HTML tags with a clickable timestamp pill
  return html.replace(/(<[^>]+>)|(\[(\d{1,2}:)?(\d{2}):(\d{2})\])/g, (full, tag, badge, hPart, mStr, sStr) => {
    if (tag) return tag;
    const h = hPart ? Number(hPart.slice(0, -1)) : 0;
    const sec = h * 3600 + Number(mStr) * 60 + Number(sStr);
    const label = badge.slice(1, -1);
    return `<button type="button" class="xy-ts-pill" data-ts-sec="${sec}" title="点击复制时间戳 ${escapeHtml(label)}">▶ ${escapeHtml(label)}</button>`;
  });
}

function renderRichMarkdown(raw = '') {
  const str = String(raw || '');
  if (!str.trim()) return '';
  const { text: mathMasked, slots } = renderMathInText(str);
  let html = marked.parse(mathMasked);
  html = DOMPurify.sanitize(html, {
    ADD_TAGS: ['button'],
    ADD_ATTR: ['data-copy-code', 'data-toggle-code', 'data-code-lines', 'data-ts-sec', 'aria-expanded', 'type', 'title', 'target', 'rel'],
  });
  if (slots.length) {
    html = html.replace(/@@XYMATH(\d+)@@/g, (_, i) => slots[Number(i)] ?? '');
  }
  html = linkifyTimestamps(html);
  return html;
}

window.xingyuRichRender = renderRichMarkdown;
window.dispatchEvent(new CustomEvent('xingyu:rich-ready'));

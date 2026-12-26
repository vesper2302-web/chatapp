/* 把回答排成能看的样子。先渲染，再消毒，最后补上公式、代码颜色和时间点。 */
import { $$, copy, el, esc, ic, toast } from './util.js';

const base = new URL('../vendor/', import.meta.url).href;
let ready = null, marked, purify, katex, hljs;
const lib = n => import(base + n);
export function load() {
  return ready ||= (async () => {
    const [m, p] = await Promise.all([lib('marked.js'), lib('purify.js')]);
    marked = new m.Marked({ gfm: true, breaks: true, async: false });
    purify = p.default;
    const math = (name, level, start, rx, block) => ({
      name, level, start: s => { const i = s.search(start); return i < 0 ? undefined : i; },
      tokenizer(s) { const m = rx.exec(s); if (m) return { type: name, raw: m[0], text: (m[1] ?? m[2] ?? '').trim() }; },
      renderer: t => `<${block ? 'div' : 'span'} class="math" data-b="${block ? 1 : ''}">${esc(t.text)}</${block ? 'div' : 'span'}>` });
    marked.use({
      extensions: [
        math('mathb', 'block', /\$\$|\\\[/, /^ {0,3}(?:\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\])[ \t]*(?:\n|$)/, true),
        math('mathc', 'inline', /\$\$|\\\[/, /^(?:\$\$([^$\n]+?)\$\$|\\\[([\s\S]+?)\\\])/, true),
        // 按规范，**加粗** 紧挨着中文标点时不生效，而模型常这么写，所以自己认
        { name: 'bold', level: 'inline', start: s => { const i = s.indexOf('**'); return i < 0 ? undefined : i; },
          tokenizer(s) { const m = /^\*\*(?![\s*])((?:`[^`\n]*`|[^\n])*?[^\s*])\*\*(?!\*)/.exec(s); if (m) return { type: 'bold', raw: m[0], tokens: this.lexer.inlineTokens(m[1]) }; },
          renderer(t) { return `<strong>${this.parser.parseInline(t.tokens)}</strong>`; } },
        math('mathi', 'inline', /\$|\\\(/, /^(?:\$(?![\s$])((?:\\.|[^$\n\\])+?)(?<![\s\\])\$(?!\d)|\\\(([\s\S]+?)\\\))/, false),
      ],
      renderer: {
        image: t => `<a href="${esc(t.href)}">${esc(t.text || '图片')}</a>`,
        html: t => esc(t.text),
        listitem(t) { return `<li${t.task ? ` class="task${t.checked ? ' done' : ''}"` : ''}>${this.parser.parse(t.tokens)}</li>`; },
        checkbox: () => '',
        code(t) { const lang = (t.lang || '').trim().split(/\s/)[0].slice(0, 24); return `<div class="code"><div class="code-top"><span>${esc(lang)}</span></div><pre><code data-l="${esc(lang.toLowerCase())}">${esc(t.text)}</code></pre></div>`; },
        table(t) { const row = (c, k) => `<tr>${c.map(x => `<${k}${x.align ? ` align="${x.align}"` : ''}>${this.parser.parseInline(x.tokens)}</${k}>`).join('')}</tr>`; return `<div class="tbl"><table><thead>${row(t.header, 'th')}</thead><tbody>${t.rows.map(r => row(r, 'td')).join('')}</tbody></table></div>`; },
      } });
    purify.addHook('afterSanitizeAttributes', n => { if (n.tagName === 'A') { n.target = '_blank'; n.rel = 'noopener noreferrer'; } });
  })();
}
const made = new Map();
export function html(id, rev, text) {
  const k = id + ':' + rev;
  let h = made.get(k);
  if (!h) {
    if (!marked) return `<p>${esc(text)}</p>`;
    h = purify.sanitize(marked.parse(text), { ALLOWED_URI_REGEXP: /^(https?|mailto):/i, FORBID_TAGS: ['style', 'form', 'input', 'button', 'textarea', 'select'], ADD_ATTR: ['target', 'data-b', 'data-l'], ADD_URI_SAFE_ATTR: ['start', 'align'] });
    if (made.size > 400) made.delete(made.keys().next().value);
    made.set(k, h);
  }
  return h;
}
/* 画进页面之后的润色。video 是这一轮里的视频，时间点点了能跳过去。 */
export function polish(root, video) {
  for (const o of $$('ol[start]', root)) o.style.setProperty('--from', o.start - 1);
  const maths = $$('.math', root);
  if (maths.length) formula().then(() => maths.forEach(m => { try { katex.render(m.textContent, m, { displayMode: !!m.dataset.b, throwOnError: false, errorColor: 'inherit', output: 'html' }); } catch {} }));
  const codes = $$('.code', root);
  codes.forEach(c => { const b = el(`<button class="ib" aria-label="复制代码" title="复制代码">${ic('copy')}</button>`); b.onclick = async e => { e.stopPropagation(); await copy(c.querySelector('code').textContent) && toast('已复制'); }; c.firstChild.append(b); });
  if (codes.length) colors().then(() => codes.forEach(paint));
  if (video) times(root, video);
}
const css = n => document.head.append(Object.assign(document.createElement('link'), { rel: 'stylesheet', href: base + n }));
let fp, cp;
const formula = () => fp ||= (css('katex.css'), lib('katex.js').then(m => { katex = m.default; }));
const colors = () => cp ||= lib('highlight.js').then(m => { hljs = m.default; });
const EXTRA = ['cmake', 'dart', 'dockerfile', 'haskell', 'julia', 'latex', 'matlab', 'nginx', 'powershell', 'protobuf', 'scala', 'x86asm'], ALIAS = { ps1: 'powershell', ps: 'powershell', tex: 'latex', docker: 'dockerfile', hs: 'haskell', proto: 'protobuf', asm: 'x86asm' };
async function paint(c) {
  const code = c.querySelector('code'), t = code.textContent; let l = ALIAS[code.dataset.l] || code.dataset.l;
  if (!l || t.length > 60000) return;
  if (!hljs.getLanguage(l) && EXTRA.includes(l)) await lib(`hl/${l}.js`).then(m => hljs.registerLanguage(l, m.default), () => {});
  if (hljs.getLanguage(l)) code.innerHTML = hljs.highlight(t, { language: l, ignoreIllegals: true }).value;
}
export async function tint(code, lang, text) { await colors(); code.dataset.l = lang; code.textContent = text; const c = { querySelector: () => code }; await paint(c); }
function times(root, video) {
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, n => n.parentElement.closest('pre,code,a,.math,.tc') ? 2 : 1), L = [];
  while (w.nextNode()) if (/\d:\d\d/.test(w.currentNode.data)) L.push(w.currentNode);
  for (const n of L) {
    const f = document.createDocumentFragment(); let i = 0;
    for (const m of n.data.matchAll(/\[?\b((?:\d{1,2}:)?[0-5]?\d:[0-5]\d)\b\]?/g)) {
      const t = m[1].split(':').reduce((a, b) => a * 60 + +b, 0);
      if (video.dur && t > video.dur + 1) continue;
      f.append(n.data.slice(i, m.index), el(`<button class="tc" data-act="seek" data-f="${video.id}" data-t="${t}">${m[1]}</button>`)); i = m.index + m[0].length;
    }
    if (i) { f.append(n.data.slice(i)); n.replaceWith(f); }
  }
}

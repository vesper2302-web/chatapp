// Safe zero-dependency Markdown renderer with fenced code copy buttons and @mention pills
(function (global) {
  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatInline(escaped) {
    let out = escaped;
    // Inline code
    const inlineCodes = [];
    out = out.replace(/`([^`\n]+)`/g, (_, code) => {
      const idx = inlineCodes.length;
      inlineCodes.push(`<code>${code}</code>`);
      return `\u0000IC${idx}\u0000`;
    });

    // Links [text](https://...)
    out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, url) => {
      return `<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`;
    });

    // Bold & italic
    out = out.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    out = out.replace(/\*([^*\n]+)\*/g, '<em>$1</em>');
    out = out.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');

    // Mention badges
    out = out.replace(/(^|\s)(@gemini)\b/gi, '$1<span class="mention-pill mention-gemini">$2</span>');
    out = out.replace(/(^|\s)(@(?:chatgpt|gpt))\b/gi, '$1<span class="mention-pill mention-chatgpt">$2</span>');
    out = out.replace(/(^|\s)(@(?:both|all|全体))/gi, '$1<span class="mention-pill mention-both">$2</span>');

    out = out.replace(/\u0000IC(\d+)\u0000/g, (_, i) => inlineCodes[Number(i)] || '');
    return out;
  }

  function renderMarkdown(raw) {
    const text = String(raw || '');
    if (!text) return '';

    const codeBlocks = [];
    const replaced = text.replace(/```([a-zA-Z0-9_+-]*)\n([\s\S]*?)```/g, (_, lang, code) => {
      const idx = codeBlocks.length;
      const safeLang = escapeHtml(lang || 'text');
      const safeCode = escapeHtml(code.replace(/\n$/, ''));
      codeBlocks.push(
        `<div class="code-block"><div class="code-block-head"><span>${safeLang}</span><button type="button" class="code-copy-btn" data-copy-code="${idx}">复制</button></div><pre><code data-code-idx="${idx}">${safeCode}</code></pre></div>`
      );
      return `\n\u0000CB${idx}\u0000\n`;
    });

    const lines = replaced.split(/\r?\n/);
    const html = [];
    let inUl = false;
    let inOl = false;

    const closeLists = () => {
      if (inUl) { html.push('</ul>'); inUl = false; }
      if (inOl) { html.push('</ol>'); inOl = false; }
    };

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const trimmed = line.trim();

      const cbMatch = trimmed.match(/^\u0000CB(\d+)\u0000$/);
      if (cbMatch) {
        closeLists();
        html.push(codeBlocks[Number(cbMatch[1])] || '');
        continue;
      }

      if (!trimmed) {
        closeLists();
        continue;
      }

      const heading = trimmed.match(/^(#{1,4})\s+(.+)$/);
      if (heading) {
        closeLists();
        const level = heading[1].length;
        html.push(`<h${level + 1}>${formatInline(escapeHtml(heading[2]))}</h${level + 1}>`);
        continue;
      }

      if (trimmed.startsWith('> ')) {
        closeLists();
        html.push(`<blockquote>${formatInline(escapeHtml(trimmed.slice(2)))}</blockquote>`);
        continue;
      }

      const ulMatch = trimmed.match(/^[-*+]\s+(.+)$/);
      if (ulMatch) {
        if (inOl) { html.push('</ol>'); inOl = false; }
        if (!inUl) { html.push('<ul>'); inUl = true; }
        html.push(`<li>${formatInline(escapeHtml(ulMatch[1]))}</li>`);
        continue;
      }

      const olMatch = trimmed.match(/^\d+\.\s+(.+)$/);
      if (olMatch) {
        if (inUl) { html.push('</ul>'); inUl = false; }
        if (!inOl) { html.push('<ol>'); inOl = true; }
        html.push(`<li>${formatInline(escapeHtml(olMatch[1]))}</li>`);
        continue;
      }

      closeLists();
      html.push(`<p>${formatInline(escapeHtml(line))}</p>`);
    }

    closeLists();
    return html.join('');
  }

  global.XingyuMarkdown = { renderMarkdown, escapeHtml };
})(window);

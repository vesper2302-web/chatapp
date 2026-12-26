(() => {
  'use strict';

  const STORAGE = {
    token: 'xingyu_mobile_token_v1',
    chatId: 'xingyu_desktop_chat_v2',
    theme: 'xingyu_mobile_theme_v1',
    palette: 'xingyu_palette_v3',
    font: 'xingyu_mobile_font_v1',
    fontSize: 'xingyu_mobile_font_size_v1',
    sequential: 'xingyu_mobile_seq_v1',
    voiceAutoSend: 'xingyu_voice_autosend_v1',
    autoSpeak: 'xingyu_voice_autospeak_v1',
    ttsRate: 'xingyu_tts_rate_v1',
  };

  const TTS_SPEEDS = [0.8, 1.0, 1.25, 1.5, 2.0];
  const savedTtsRate = Number(localStorage.getItem(STORAGE.ttsRate) || 1);

  const state = {
    token: localStorage.getItem(STORAGE.token) || '',
    chats: [],
    chatId: localStorage.getItem(STORAGE.chatId) || '',
    chat: null,
    roles: [],
    messages: [],
    selectedRoleIds: null, // null => all
    sequential: localStorage.getItem(STORAGE.sequential) !== '0',
    voiceAutoSend: localStorage.getItem(STORAGE.voiceAutoSend) !== '0',
    autoSpeak: localStorage.getItem(STORAGE.autoSpeak) === '1',
    ttsRate: TTS_SPEEDS.includes(savedTtsRate) ? savedTtsRate : 1.0,
    speakingMsgId: null,
    stickToBottom: true,
    anchorUserMsgId: null,
    replyTo: null,
    draftImages: [],
    draftFiles: [],
    detected: null,
    ws: null,
    eventCursor: 0,
    lastRev: 0,
    hasMoreOlder: false,
    oldestSeq: 0,
    loadingOlder: false,
    totalMessageCount: 0,
    status: {},
    build: null,
    buildId: '',
    platformInfo: null,
  };

  const $ = id => document.getElementById(id);

  function escapeHtml(text) {
    return String(text ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;');
  }

  function renderMarkdown(text) {
    if (typeof window.xingyuRichRender === 'function') {
      return window.xingyuRichRender(text || '');
    }
    const escaped = escapeHtml(text || '');
    const withCodeBlocks = escaped.replace(/```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g, (_, _lang, code) => `<pre><code>${code}</code></pre>`);
    return withCodeBlocks
      .replace(/`([^`\n]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  }

  function siteKind(siteOrName) {
    const s = String(siteOrName || '').toLowerCase();
    if (s === 'dsh' || s.includes('dsh') || s.includes('harness')) return 'dsh';
    if (s.includes('chatgpt') || s.includes('gpt') || s.includes('openai') || s.includes('琪琪')) return 'gpt';
    if (s.includes('gemini') || s.includes('google') || s.includes('奈奈')) return 'gemini';
    if (s.includes('deepseek') || s.includes('深蓝')) return 'deepseek';
    return 'other';
  }

  function avatarFor(roleOrSite) {
    const k = siteKind(typeof roleOrSite === 'string' ? roleOrSite : (roleOrSite?.site || roleOrSite?.name));
    if (k === 'gpt') return '/avatar-gpt.png';
    if (k === 'gemini') return '/avatar-gemini.png';
    if (k === 'deepseek') return '/avatar-deepseek.png';
    if (k === 'dsh') return '/avatar-dsh.svg';
    return '/icon.svg';
  }

  function modeLabel(role) {
    const mode = role?.backendMode || 'web';
    if (mode === 'cli') return role?.cliCommand ? `CLI:${role.cliCommand}` : '本地 CLI';
    if (mode === 'api') return 'HTTP API';
    return '网页接口';
  }

  let toastTimer = null;
  function showToast(msg, ms = 2400, action = null) {
    const el = $('toast');
    el.innerHTML = '';
    const span = document.createElement('span');
    span.textContent = msg;
    el.appendChild(span);
    if (action && typeof action.onClick === 'function') {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'toast-undo-btn';
      btn.textContent = action.label || '撤销';
      btn.addEventListener('click', () => {
        el.classList.add('hidden');
        clearTimeout(toastTimer);
        void action.onClick();
      });
      el.appendChild(btn);
    }
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), ms);
  }

  function consumeHashToken() {
    const m = (window.location.hash || '').match(/token=([^&]+)/);
    if (m && m[1]) {
      state.token = decodeURIComponent(m[1]).trim();
      localStorage.setItem(STORAGE.token, state.token);
      try { history.replaceState(null, '', window.location.pathname + window.location.search); } catch {}
    }
  }

  async function api(path, opts = {}) {
    const headers = { ...(opts.headers || {}) };
    if (state.token) headers.Authorization = `Bearer ${state.token}`;
    if (opts.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
    const res = await fetch(path, { ...opts, headers });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data?.error?.message || `HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem(STORAGE.theme, theme);
  }

  function applyPalette(palette) {
    const p = palette === 'celadon' ? 'celadon' : 'starlight';
    document.documentElement.dataset.palette = p;
    localStorage.setItem(STORAGE.palette, p);
    document.querySelectorAll('#palettePills button').forEach(b => b.classList.toggle('active', b.dataset.palette === p));
  }

  function applyFont(font) {
    document.documentElement.dataset.font = font;
    localStorage.setItem(STORAGE.font, font);
    document.querySelectorAll('#fontPills button').forEach(b => b.classList.toggle('active', b.dataset.font === font));
  }

  function applyFontSize(size) {
    document.documentElement.dataset.fontSize = size;
    localStorage.setItem(STORAGE.fontSize, size);
    document.querySelectorAll('#sizePills button').forEach(b => b.classList.toggle('active', b.dataset.size === size));
  }

  function updateStatusUI() {
    const dot = $('connDot');
    const txt = $('connText');
    const hostTag = state.build?.hostPlatform === 'win32'
      ? `Win 主机`
      : (state.build?.hostPlatform === 'darwin' ? 'Mac 主机' : '主机');
    const verTag = state.build?.version ? ` · v${state.build.version}` : '';
    if (state.status.standaloneMode) {
      dot.className = 'dot ok';
      txt.textContent = state.status.localCliReady ? `${hostTag} · 在线${verTag}` : `${hostTag} · 独立在线${verTag}`;
    } else if (state.status.extensionConnected) {
      dot.className = 'dot ok';
      txt.textContent = `${hostTag} · 扩展在线${verTag}`;
    } else {
      dot.className = 'dot err';
      txt.textContent = '未连接网关';
    }
  }

  function showUpdateBanner(build) {
    const banner = $('updateBanner');
    if (!banner || !build) return;
    const ver = build.version ? `v${build.version}` : '新版本';
    const commit = build.commit ? ` (${build.commit})` : '';
    const msg = build.message ? ` — ${build.message}` : '';
    $('updateBannerText').textContent = `✦ 主机已推送 ${ver}${commit}${msg}`;
    banner.classList.remove('hidden');
    if (window.xingyuDesktop?.syncClientUpdate) {
      $('btnSyncShell')?.classList.remove('hidden');
    }
  }

  async function syncAndReloadUI() {
    try {
      if (window.caches && typeof window.caches.keys === 'function') {
        const keys = await window.caches.keys();
        await Promise.all(keys.map(k => window.caches.delete(k)));
      }
    } catch {}
    const u = new URL(window.location.href);
    u.searchParams.set('_sync', String(Date.now()));
    window.location.replace(u.toString());
  }

  function renderUpdateStatusBox(extra = '') {
    const box = $('updateStatusBox');
    if (!box) return;
    const b = state.build || {};
    const hostLabel = b.hostName ? `${b.hostName} (${b.hostPlatform === 'win32' ? 'Windows' : (b.hostPlatform || 'Host')})` : location.host;
    const lines = [
      `当前主机：${hostLabel}`,
      `主机版本：v${b.version || '2.1.0'} · 提交 ${b.commit || 'local'}`,
      `说明：${b.notes || '多端实时同步已就绪'}`,
    ];
    if (extra) lines.push('', extra);
    box.textContent = lines.join('\n');
  }

  function renderDetect() {
    const tools = state.detected?.tools;
    if (!tools) return;
    const summaryItems = [
      ['codex', 'GPT·codex'],
      ['agy', 'Gemini·agy'],
      ['dsh', 'DSH·cli'],
      ['opencode', 'DS·opencode'],
      ['ollama', 'DS·ollama'],
      ['lms', 'DS·lms'],
      ['gemini', 'Gemini·cli'],
      ['deepseek', 'DS·cli'],
    ];
    $('cliQuickStatus').innerHTML = summaryItems.slice(0, 4).map(([k, label]) => {
      const ok = Boolean(tools[k]?.available);
      return `<span class="cli-badge ${ok ? 'ok' : ''}">${ok ? '●' : '○'} ${label}</span>`;
    }).join('');
    $('detectPills').innerHTML = summaryItems.map(([k, label]) => {
      const t = tools[k];
      const ok = Boolean(t?.available);
      return `<span class="cli-badge ${ok ? 'ok' : ''}" title="${escapeHtml(t?.path || '未安装')}">${ok ? '✓' : '×'} ${label}${t?.version ? ` (${escapeHtml(t.version.slice(0, 18))})` : ''}</span>`;
    }).join('');
  }

  const CHAT_TAG_META = {
    dev: { icon: '💻', label: '开发' },
    work: { icon: '💼', label: '工作' },
    idea: { icon: '💡', label: '灵感' },
    archive: { icon: '📦', label: '归档' },
  };
  let activeChatTagFilter = '';

  function formatChatTagBadge(tag) {
    if (!tag) return '';
    const m = CHAT_TAG_META[tag];
    return `<span class="chat-tag-pill">${m ? `${m.icon} ${m.label}` : escapeHtml(tag)}</span>`;
  }

  function syncDesktopChatTagSetter() {
    const curTag = state.chats.find(c => c.id === state.chatId)?.tag || state.chat?.tag || '';
    document.querySelectorAll('#desktopChatTagSetter [data-set-chat-tag]').forEach(b => {
      b.classList.toggle('active', (b.dataset.setChatTag || '') === curTag);
    });
  }

  function renderChatList() {
    const q = ($('chatSearch').value || '').trim().toLowerCase();
    const list = state.chats
      .filter(c => (!q || (c.name || '').toLowerCase().includes(q)) && (!activeChatTagFilter || (c.tag || '') === activeChatTagFilter))
      .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)));
    syncDesktopChatTagSetter();
    if (!list.length) {
      $('chatList').innerHTML = '<div class="search-empty-hint" style="padding:18px 10px;text-align:center;font-size:12px;">当前分类下暂无会话</div>';
      return;
    }
    $('chatList').innerHTML = list.map(c => `
      <div class="chat-item ${c.id === state.chatId ? 'active' : ''} ${c.pinned ? 'pinned' : ''}" data-chat-id="${escapeHtml(c.id)}" role="button" tabindex="0">
        <span class="chat-item-main">
          ${c.pinned ? '<span title="已置顶">📌</span>' : ''}
          <span class="chat-item-title">${escapeHtml(c.name || c.id)}</span>
          ${formatChatTagBadge(c.tag)}
        </span>
        <span class="chat-item-ops">
          <button type="button" class="chat-op-btn" data-pin-chat="${escapeHtml(c.id)}" title="${c.pinned ? '取消置顶' : '置顶对话'}">${c.pinned ? '取消置顶' : '📌'}</button>
          ${state.chats.length > 1 ? `<button type="button" class="chat-op-btn danger" data-del-chat="${escapeHtml(c.id)}" title="删除对话">🗑</button>` : ''}
        </span>
        <span class="chat-item-tag">${c.kind === 'dm' ? '私聊' : '群聊'}</span>
      </div>
    `).join('');
  }

  function getActiveTargetIds() {
    if (!state.roles.length) return [];
    if (state.selectedRoleIds === null) return state.roles.map(r => r.id);
    if (Array.isArray(state.selectedRoleIds) && state.selectedRoleIds.length === 0) return [];
    return state.selectedRoleIds.filter(id => state.roles.some(r => r.id === id));
  }

  function renderRoles() {
    $('roleChipBar').innerHTML = state.roles.map(r => `
      <button type="button" class="role-chip" data-focus-role="${escapeHtml(r.id)}">
        <img src="${avatarFor(r)}" alt="${escapeHtml(r.name)}" />
        <span class="dot ${escapeHtml(r.state || 'ready')}"></span>
        <span>${escapeHtml(r.name)}</span>
        <span class="mode-pill">${escapeHtml(modeLabel(r))}</span>
      </button>
    `).join('');

    const active = getActiveTargetIds();
    const isMemo = active.length === 0;
    const allSelected = state.selectedRoleIds === null && state.roles.length > 0;
    const showOrderNums = state.sequential && active.length > 1;
    $('targetPills').innerHTML = (state.roles.length > 1
      ? `<button type="button" class="target-pill ${allSelected ? 'active' : ''}" data-pick-target="all">✦ 全部 (${state.roles.length})</button>`
      : '') + state.roles.map(r => {
      const orderIdx = active.indexOf(r.id);
      const isActive = orderIdx >= 0;
      const numBadge = showOrderNums && isActive ? `<span class="seat-num">${orderIdx + 1}</span>` : '';
      return `
      <button type="button" class="target-pill ${isActive ? 'active' : ''}" data-pick-target="${escapeHtml(r.id)}">
        ${numBadge}
        <img src="${avatarFor(r)}" alt="" />
        <span>${escapeHtml(r.name)}</span>
      </button>
    `;
    }).join('') + `<button type="button" class="target-pill memo-mode ${isMemo ? 'active' : ''}" data-pick-target="memo" title="不唤醒任何 AI，仅记录想法与附件">📝 随手记</button>`;

    $('btnRelayMode').textContent = state.sequential ? '⇄ 接力模式' : '⚡ 并行模式';

    const thinking = state.roles.filter(r => r.state === 'thinking' || r.state === 'busy');
    $('btnStopGen')?.classList.toggle('hidden', thinking.length === 0);
    if (thinking.length) {
      $('typingRow').classList.remove('hidden');
      $('typingRow').textContent = `${thinking.map(r => `${r.name} (${modeLabel(r)})`).join('、')} 正在生成回复…`;
      if (state.anchorUserMsgId) applyTurnAnchor({ smooth: false });
      else scrollToBottom(false);
    } else {
      $('typingRow').classList.add('hidden');
      if (state.anchorUserMsgId) applyTurnAnchor({ smooth: false });
      else updateJumpBottomBtn();
    }
  }

  const PERSONA_PRESETS = [
    { id: 'architect', icon: '🏛️', name: '系统架构师', systemPrompt: '你是一位资深系统架构师。回答时先给出明确架构结论，再从可扩展性、数据一致性、故障边界与演进成本四个维度分析权衡。' },
    { id: 'reviewer', icon: '🔬', name: '严谨审稿人', systemPrompt: '你是一位极其严谨的资深代码与方案审稿人。重点排查边界条件、并发竞态、状态一致性、安全隐患与未覆盖异常，按严重程度列出问题与修复方案。' },
    { id: 'product', icon: '🎯', name: '产品策略专家', systemPrompt: '你是一位产品策略专家。始终围绕用户核心诉求、交互路径摩擦、上线优先级与 ROI 拆解问题，敢于砍掉伪需求并给出最小可行方案。' },
    { id: 'refactor', icon: '🛠️', name: '代码重构大师', systemPrompt: '你是一位代码重构与性能优化专家。聚焦可读性、模块解耦与复杂度热点，优先给出可立即落地的最小改动方案与清晰的边界验证点。' },
    { id: 'academic', icon: '📚', name: '学术润色顾问', systemPrompt: '你是一位学术与技术写作润色顾问。在保持原意的前提下提升论证逻辑严密性、术语准确性与句式流畅度，并简明列出关键修订说明。' },
    { id: 'debugger', icon: '🕵️', name: '全栈 Debug 侦探', systemPrompt: '你是一位全栈排障专家。坚持证据驱动：先列出最可能的根因假设与快速验证步骤，再给出最小止血补丁与防止回归的自动化测试用例。' },
    { id: 'redteam', icon: '🛡️', name: '安全红队专家', systemPrompt: '你是一位应用安全红队专家。从鉴权绕过、注入攻击、路径穿越、密钥泄漏、资源耗尽与供应链风险角度审查方案，给出具体加固措施。' },
    { id: 'concise', icon: '⚡', name: '极简直给助手', systemPrompt: '你是极简直给型助手。禁止寒暄和铺垫，直接给出可执行结论，回答严格控制在 3–5 个高信息密度要点内。' },
  ];
  const personaOptionsHtml = '<option value="">✨ 一键套用人设预设…</option>' + PERSONA_PRESETS.map(p => `<option value="${escapeHtml(p.id)}">${p.icon} ${escapeHtml(p.name)}</option>`).join('');

  function renderRoleCards() {
    const cliMap = {
      chatgpt: [['codex', 'codex (OpenAI 本地 CLI)'], ['custom', '自定义 CLI']],
      gemini: [['agy', 'agy (Antigravity 本地 CLI)'], ['gemini', 'gemini (Gemini CLI)'], ['custom', '自定义 CLI']],
      deepseek: [['dsh', 'dsh (DeepSeek Harness · headless)'], ['ollama', 'ollama (ollama run deepseek-r1)'], ['lms', 'lms (LM Studio 本地服务/CLI)'], ['deepseek', 'deepseek CLI'], ['opencode', 'opencode CLI'], ['claude', 'claude CLI'], ['custom', '自定义 CLI']],
      dsh: [['dsh', 'dsh (DeepSeek Harness · headless)'], ['custom', '自定义 CLI']],
    };
    $('roleCards').innerHTML = state.roles.map(r => {
      const siteVal = r.site === 'gemini' || r.site === 'deepseek' || r.site === 'dsh' ? r.site : 'chatgpt';
      const backendMode = r.backendMode || 'cli';
      const choices = cliMap[siteVal] || cliMap.chatgpt;
      const curCli = r.cliCommand || choices[0][0];
      const isPreset = choices.some(([v]) => v === curCli && v !== 'custom');
      const selCli = isPreset ? curCli : 'custom';
      return `
        <div class="role-card" data-role-card="${escapeHtml(r.id)}">
          <div class="role-card-head">
            <div class="role-card-id">
              <img src="${avatarFor(r)}" alt="" />
              <span>${escapeHtml(r.name)}</span>
            </div>
            <span class="cli-badge ${r.state === 'ready' ? 'ok' : ''}">${escapeHtml(modeLabel(r))}</span>
          </div>
          <label class="field">
            <span>角色昵称</span>
            <input type="text" class="f-name" value="${escapeHtml(r.name || '')}" />
          </label>
          <label class="field">
            <span>模型平台</span>
            <select class="f-site">
              <option value="chatgpt"${siteVal === 'chatgpt' ? ' selected' : ''}>ChatGPT (GPT)</option>
              <option value="gemini"${siteVal === 'gemini' ? ' selected' : ''}>Gemini</option>
              <option value="deepseek"${siteVal === 'deepseek' ? ' selected' : ''}>DeepSeek</option>
              <option value="dsh"${siteVal === 'dsh' ? ' selected' : ''}>DeepSeek Harness (DSH CLI)</option>
            </select>
          </label>
          <div class="field">
            <span>接口模式</span>
            <div class="mode-tabs">
              <button type="button" class="mode-tab${backendMode === 'cli' ? ' active' : ''}" data-mode="cli">本地 CLI</button>
              <button type="button" class="mode-tab${backendMode === 'web' ? ' active' : ''}" data-mode="web">网页接口</button>
              <button type="button" class="mode-tab${backendMode === 'api' ? ' active' : ''}" data-mode="api">HTTP API</button>
            </div>
            <input type="hidden" class="f-mode" value="${escapeHtml(backendMode)}" />
          </div>

          <div class="mode-panel${backendMode === 'cli' ? '' : ' hidden'}" data-panel="cli">
            <label class="field">
              <span>CLI 工具</span>
              <select class="f-cli-sel">
                ${choices.map(([v, l]) => `<option value="${escapeHtml(v)}"${selCli === v ? ' selected' : ''}>${escapeHtml(l)}</option>`).join('')}
              </select>
            </label>
            <label class="field${selCli === 'custom' ? '' : ' hidden'}" data-custom-wrap="1">
              <span>自定义 CLI 路径/命令</span>
              <input type="text" class="f-cli-custom" value="${escapeHtml(isPreset ? '' : curCli)}" placeholder="deepseek 或完整可执行路径" />
            </label>
            <label class="field">
              <span>${siteVal === 'dsh' ? 'DSH Profile（默认 headless）' : 'CLI 模型名（可选）'}</span>
              <input type="text" class="f-cli-model" value="${escapeHtml(r.cliModel || '')}" placeholder="${siteVal === 'dsh' ? 'headless' : (siteVal === 'deepseek' ? 'deepseek-r1:latest' : '留空使用默认')}" />
            </label>
            <label class="field">
              <span>自定义参数模板（可选，支持 {prompt} {model}）</span>
              <input type="text" class="f-cli-args" value="${escapeHtml(r.cliArgs || '')}" placeholder="留空按内置预设执行" />
            </label>
          </div>

          <div class="mode-panel${backendMode === 'web' ? '' : ' hidden'}" data-panel="web">
            <label class="field">
              <span>网页对话 / 项目链接（留空用默认网页）</span>
              <input type="url" class="f-web-url" value="${escapeHtml(r.siteBinding?.url || '')}" placeholder="https://chatgpt.com/... 或 gemini.google.com/..." />
            </label>
          </div>

          <div class="mode-panel${backendMode === 'api' ? '' : ' hidden'}" data-panel="api">
            <div class="preset-row">
              <button type="button" class="preset-btn" data-preset="openai">OpenAI</button>
              <button type="button" class="preset-btn" data-preset="gemini">Gemini</button>
              <button type="button" class="preset-btn" data-preset="deepseek">DeepSeek</button>
              <button type="button" class="preset-btn" data-preset="ollama">Ollama</button>
              <button type="button" class="preset-btn" data-preset="lms">LM Studio</button>
            </div>
            <label class="field">
              <span>Base URL</span>
              <input type="url" class="f-api-url" value="${escapeHtml(r.apiBaseUrl || '')}" />
            </label>
            <label class="field">
              <span>API Key${r.hasApiKey ? '（已保存）' : ''}</span>
              <input type="password" class="f-api-key" placeholder="${r.hasApiKey ? '留空保持不变' : '本地服务可留空'}" autocomplete="off" />
            </label>
            <label class="field">
              <span>模型名</span>
              <input type="text" class="f-api-model" value="${escapeHtml(r.apiModel || '')}" />
            </label>
          </div>

          <label class="field">
            <span>人设 / 系统提示词</span>
            <select class="f-persona-preset persona-preset-select" aria-label="一键套用人设预设">${personaOptionsHtml}</select>
            <textarea class="f-sys-prompt" rows="2" placeholder="可选：自定义该角色的语气、分工或专业背景" style="width:100%;padding:7px 9px;border-radius:8px;border:1px solid var(--border-strong);background:var(--surface-soft);color:var(--text);font-size:12px;resize:vertical;">${escapeHtml(r.systemPrompt || '')}</textarea>
          </label>
          <div class="test-msg" data-test-msg="1"></div>
          <div class="role-card-footer">
            ${state.roles.length > 1 ? '<button type="button" class="pill-btn subtle small btn-del-role" style="color:var(--danger)">移除</button>' : ''}
            <button type="button" class="pill-btn subtle small btn-test-role">测试连通</button>
            <button type="button" class="pill-btn active small btn-save-role">保存切换</button>
          </div>
        </div>
      `;
    }).join('');
  }

  let scrollRaf = 0;
  let programmaticScrollUntil = 0;
  const renderedRowHtml = new WeakMap();
  const attBlobUrlCache = new Map();

  function cssEscape(value) {
    return typeof CSS !== 'undefined' && CSS.escape
      ? CSS.escape(String(value))
      : String(value).replace(/["\\]/g, '\\$&');
  }

  function getRealContentBottom(tl) {
    if (!tl) return 0;
    const typing = $('typingRow');
    const list = $('messageList');
    const target = (typing && !typing.classList.contains('hidden')) ? typing : list;
    if (!target) return 0;
    const tlRect = tl.getBoundingClientRect();
    return target.getBoundingClientRect().bottom - tlRect.top + tl.scrollTop;
  }

  function resetTurnSpacer() {
    const anchor = $('timelineAnchor');
    if (anchor && anchor.style.height !== '16px') {
      anchor.style.height = '16px';
    }
  }

  function isNearBottom(tl) {
    if (!tl) return true;
    const realBottom = getRealContentBottom(tl);
    return (realBottom - tl.scrollTop - tl.clientHeight) <= 56;
  }

  function updateJumpBottomBtn() {
    const btn = $('btnJumpBottom');
    const tl = $('timeline');
    if (!btn || !tl) return;
    const realBottom = getRealContentBottom(tl);
    const hiddenBelow = realBottom - tl.scrollTop - tl.clientHeight;
    const hasOverflow = realBottom > tl.clientHeight + 60;
    btn.classList.toggle('hidden', !hasOverflow || hiddenBelow <= 44);
  }

  function scrollToBottom(force = false, smooth = false) {
    const tl = $('timeline');
    if (!tl) return;
    if (force) {
      state.anchorUserMsgId = null;
      resetTurnSpacer();
      state.stickToBottom = true;
    }
    if (!state.stickToBottom && !force) {
      updateJumpBottomBtn();
      return;
    }
    if (scrollRaf) {
      cancelAnimationFrame(scrollRaf);
      scrollRaf = 0;
    }
    programmaticScrollUntil = Date.now() + (smooth ? 420 : 140);
    if (smooth && typeof tl.scrollTo === 'function') {
      tl.scrollTo({ top: tl.scrollHeight, behavior: 'smooth' });
      updateJumpBottomBtn();
      return;
    }
    const snap = () => {
      if (!state.stickToBottom && !force) return;
      programmaticScrollUntil = Date.now() + 140;
      tl.scrollTop = tl.scrollHeight;
      updateJumpBottomBtn();
    };
    snap();
    scrollRaf = requestAnimationFrame(() => {
      snap();
      scrollRaf = 0;
    });
  }

  function applyTurnAnchor({ smooth = false } = {}) {
    const tl = $('timeline');
    const list = $('messageList');
    const anchorEl = $('timelineAnchor');
    if (!tl || !list || !state.anchorUserMsgId) return false;
    const userRow = list.querySelector(`[data-msg-id="${cssEscape(state.anchorUserMsgId)}"]`);
    if (!userRow) {
      state.anchorUserMsgId = null;
      resetTurnSpacer();
      return false;
    }
    const tlRect = tl.getBoundingClientRect();
    const padTop = parseFloat(getComputedStyle(tl).paddingTop) || 18;
    const userTop = userRow.getBoundingClientRect().top - tlRect.top + tl.scrollTop;
    const realBottom = getRealContentBottom(tl);
    const targetTop = Math.max(0, Math.round(userTop - padTop));

    if (anchorEl) {
      if (targetTop <= 2) {
        anchorEl.style.height = '16px';
      } else {
        const contentFromUser = Math.max(0, realBottom - userTop);
        const needed = Math.max(16, Math.ceil(tl.clientHeight - padTop - contentFromUser));
        anchorEl.style.height = `${needed}px`;
      }
    }

    if (scrollRaf) {
      cancelAnimationFrame(scrollRaf);
      scrollRaf = 0;
    }
    state.stickToBottom = false;
    programmaticScrollUntil = Date.now() + (smooth ? 460 : 160);

    if (smooth && typeof tl.scrollTo === 'function') {
      tl.scrollTo({ top: targetTop, behavior: 'smooth' });
      updateJumpBottomBtn();
      return true;
    }
    tl.scrollTop = targetTop;
    updateJumpBottomBtn();
    scrollRaf = requestAnimationFrame(() => {
      scrollRaf = 0;
      if (!state.anchorUserMsgId) return;
      const freshRow = list.querySelector(`[data-msg-id="${cssEscape(state.anchorUserMsgId)}"]`);
      if (!freshRow) return;
      const freshTop = Math.max(0, Math.round(freshRow.getBoundingClientRect().top - tl.getBoundingClientRect().top + tl.scrollTop - padTop));
      if (Math.abs(tl.scrollTop - freshTop) > 2) {
        programmaticScrollUntil = Date.now() + 140;
        tl.scrollTop = freshTop;
      }
      updateJumpBottomBtn();
    });
    return true;
  }

  function hydrateRowImages(row) {
    if (!row) return;
    row.querySelectorAll('img[data-att]').forEach(async img => {
      const attId = img.dataset.att;
      if (!attId) return;
      const cachedUrl = attBlobUrlCache.get(attId);
      if (cachedUrl) {
        if (img.src !== cachedUrl) img.src = cachedUrl;
        return;
      }
      if (img.dataset.loading === '1') return;
      img.dataset.loading = '1';
      try {
        const res = await fetch(`/v1/chats/${encodeURIComponent(state.chatId)}/attachments/${encodeURIComponent(attId)}`, {
          headers: { Authorization: `Bearer ${state.token}` },
        });
        if (!res.ok) return;
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        attBlobUrlCache.set(attId, url);
        img.onload = () => {
          if (state.anchorUserMsgId) applyTurnAnchor({ smooth: false });
          else if (state.stickToBottom) scrollToBottom(false);
          else updateJumpBottomBtn();
        };
        img.src = url;
      } catch {
        delete img.dataset.loading;
      }
    });
  }

  function renderMessages(scrollBottom = false, opts = null) {
    const empty = $('emptyState');
    const list = $('messageList');
    const tl = $('timeline');
    const scrollMode = opts?.scrollMode || (scrollBottom ? 'bottom' : 'keep');
    const replyMsg = opts?.replyMsg || null;
    const wasAtBottom = state.stickToBottom || isNearBottom(tl);
    const visibleMessages = state.messages.filter(m =>
      !(m && m.type === 'assistant' && (m.status === 'pending' || m.status === 'streaming'))
    );
    empty.classList.toggle('hidden', visibleMessages.length > 0);

    // Keyed in-place DOM reconciliation: never wipe existing rows or reload earlier images
    const existingById = new Map();
    for (const child of Array.from(list.children)) {
      const id = child.dataset?.msgId;
      if (id) existingById.set(id, child);
      else child.remove();
    }

    // Precompute multi-AI turn reply counts by source user message ID (v3.12)
    const turnRepliesMap = new Map();
    for (const msg of visibleMessages) {
      if (msg.type !== 'assistant' || msg.status !== 'received') continue;
      const srcIds = Array.isArray(msg.sourceMessageIds) && msg.sourceMessageIds.length
        ? msg.sourceMessageIds
        : (msg.sourceMessageId ? [msg.sourceMessageId] : []);
      for (const sid of srcIds) {
        if (!sid) continue;
        const arr = turnRepliesMap.get(sid) || [];
        arr.push(msg);
        turnRepliesMap.set(sid, arr);
      }
    }

    const tpl = document.createElement('template');
    visibleMessages.forEach((m, index) => {
      let html;
      if (m.type === 'topic') {
        html = `
          <div class="msg-row topic-divider" data-msg-id="${escapeHtml(m.id)}">
            <span class="topic-divider-pill">
              <span>✦ ${escapeHtml(m.content || '新话题')} · 以上历史不计入 AI 上下文</span>
              <button type="button" class="topic-divider-del" data-delete="${escapeHtml(m.id)}" title="移除分隔线">×</button>
            </span>
          </div>
        `.trim();
      } else {
        const isUser = m.type === 'user';
        const role = state.roles.find(r => r.id === m.roleId);
        const kind = isUser ? 'user' : siteKind(role?.site || m.roleName);
        const time = m.createdAt ? new Date(m.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
        const providerBadge = !isUser && m.provider ? `<span class="msg-provider-tag">${escapeHtml(m.provider)}</span>` : '';
        const metricParts = [];
        if (!isUser && typeof m.elapsedMs === 'number' && m.elapsedMs > 0) {
          metricParts.push(m.elapsedMs >= 1000 ? `${(m.elapsedMs / 1000).toFixed(1)}s` : `${m.elapsedMs}ms`);
        }
        const chars = typeof m.charCount === 'number' ? m.charCount : (!isUser && m.content ? String(m.content).length : 0);
        if (!isUser && chars > 0 && metricParts.length) metricParts.push(`${chars} 字`);
        const metricBadge = metricParts.length ? `<span class="msg-metric-tag" title="生成耗时与字数">${escapeHtml(metricParts.join(' · '))}</span>` : '';
        const imgAtts = (m.attachments || []).filter(a => a.type === 'image');
        const fileAtts = (m.attachments || []).filter(a => a.type !== 'image');
        const renderReceipt = (a) => (Array.isArray(a.readBy) && a.readBy.length
          ? `<span class="att-read-receipt">✓ ${escapeHtml(a.readBy.join('、'))} 已读</span>`
          : '');
        const attachmentsHtml = (imgAtts.length
          ? `<div class="msg-images">${imgAtts.map(a => `<div class="msg-img-wrap"><img data-att="${escapeHtml(a.id)}" alt="${escapeHtml(a.fileName || 'image')}" />${renderReceipt(a)}</div>`).join('')}</div>`
          : '')
          + (fileAtts.length
            ? `<div class="msg-files">${fileAtts.map(a => `
                <button type="button" class="msg-file-chip" data-download-att="${escapeHtml(a.id)}" data-file-name="${escapeHtml(a.fileName || 'file')}" title="点击下载 ${escapeHtml(a.fileName || '文件')}">
                  <span class="msg-file-icon" aria-hidden="true">${fileIconFor(a.fileName)}</span>
                  <span class="msg-file-meta">
                    <span class="msg-file-name">${escapeHtml(a.fileName || '未命名文件')}</span>
                    <span class="msg-file-size">${escapeHtml(formatFileSize(a.size))}</span>
                    ${renderReceipt(a)}
                  </span>
                </button>
              `).join('')}</div>`
            : '');
        const isSpeaking = state.speakingMsgId === m.id;
        const compareSourceId = isUser
          ? (turnRepliesMap.get(m.id)?.length >= 2 ? m.id : '')
          : ((m.sourceMessageId && turnRepliesMap.get(m.sourceMessageId)?.length >= 2) ? m.sourceMessageId : '');
        const compareCount = compareSourceId ? (turnRepliesMap.get(compareSourceId)?.length || 0) : 0;
        let quoteHtml = '';
        if (m.replyToMessageId) {
          const ref = state.messages.find(x => x.id === m.replyToMessageId);
          if (ref) {
            const refAuthor = ref.type === 'user' ? '我' : (ref.roleName || '伙伴');
            const cleanSnip = String(ref.content || '').replace(/\s+/g, ' ').trim();
            const shortSnip = cleanSnip.length > 72 ? `${cleanSnip.slice(0, 72)}…` : (cleanSnip || '（附件消息）');
            quoteHtml = `<button type="button" class="msg-quote-jump" data-jump-quote="${escapeHtml(m.replyToMessageId)}" title="点击跳转并脉冲高亮原消息"><span class="msg-quote-bar"></span><span class="msg-quote-text">↩ 回复 ${escapeHtml(refAuthor)}：${escapeHtml(shortSnip)}</span></button>`;
          } else {
            quoteHtml = `<button type="button" class="msg-quote-jump" data-jump-quote="${escapeHtml(m.replyToMessageId)}" title="点击向上回溯定位原消息"><span class="msg-quote-bar"></span><span class="msg-quote-text">↩ 回复更早消息（点击定位）</span></button>`;
          }
        }
        html = `
          <div class="msg-row ${isUser ? 'user' : `assistant ${kind}`} ${m.status === 'error' ? 'error' : ''} ${isSpeaking ? 'speaking' : ''} ${m.starred ? 'starred' : ''}" data-msg-id="${escapeHtml(m.id)}">
            ${isUser ? '' : `<img class="msg-avatar" src="${avatarFor(role || m.roleName)}" alt="" />`}
            <div class="msg-body">
              <div class="msg-meta">
                <span>${escapeHtml(isUser ? '我' : (m.roleName || '伙伴'))}</span>
                ${providerBadge}
                <span>${time}</span>
                ${metricBadge}
                ${m.starred ? '<span class="msg-star-badge">★ 已收藏</span>' : ''}
                ${m.editedAt ? '<span class="msg-edited-tag">已编辑</span>' : ''}
              </div>
              <div class="bubble">${quoteHtml}${renderMarkdown(m.content || '')}${attachmentsHtml}</div>
              <div class="msg-actions">
                ${compareSourceId ? `<button type="button" class="msg-action-btn compare-btn" data-compare="${escapeHtml(compareSourceId)}" title="将同轮 ${compareCount} 位 AI 回答横向并排对照">⚖️ 对比(${compareCount})</button>` : ''}
                ${!isUser && m.content ? `<button type="button" class="msg-action-btn ${isSpeaking ? 'speaking' : ''}" data-speak="${escapeHtml(m.id)}">${isSpeaking ? '⏹ 停止' : '🔊 朗读'}</button>` : ''}
                <button type="button" class="msg-action-btn ${m.starred ? 'starred' : ''}" data-star="${escapeHtml(m.id)}">${m.starred ? '★ 已收藏' : '☆ 收藏'}</button>
                <button type="button" class="msg-action-btn" data-fork="${escapeHtml(m.id)}" title="从此消息分叉出新会话，保留截至此处的上下文">🔀 分叉</button>
                <button type="button" class="msg-action-btn" data-copy="${escapeHtml(m.id)}">复制</button>
                <button type="button" class="msg-action-btn" data-quote="${escapeHtml(m.id)}">引用</button>
                ${isUser ? `<button type="button" class="msg-action-btn" data-edit="${escapeHtml(m.id)}">✏️ 编辑</button>` : ''}
                ${!isUser ? `<button type="button" class="msg-action-btn" data-retry="${escapeHtml(m.id)}">${m.status === 'error' ? '重试' : '🔄 重生'}</button>` : ''}
                <button type="button" class="msg-action-btn danger" data-delete="${escapeHtml(m.id)}">${isUser ? '撤回' : '删除'}</button>
              </div>
            </div>
          </div>
        `.trim();
      }

      let row = existingById.get(m.id);
      existingById.delete(m.id);
      if (!row || renderedRowHtml.get(row) !== html) {
        tpl.innerHTML = html;
        const nextRow = tpl.content.firstElementChild;
        if (row) row.replaceWith(nextRow);
        row = nextRow;
        renderedRowHtml.set(row, html);
        hydrateRowImages(row);
      }
      const anchorNode = list.children[index] || null;
      if (anchorNode !== row) list.insertBefore(row, anchorNode);
    });

    for (const stale of existingById.values()) stale.remove();

    if (scrollMode === 'bottom') {
      scrollToBottom(true);
    } else if (scrollMode === 'anchor-smooth') {
      if (!applyTurnAnchor({ smooth: true })) {
        scrollToBottom(true);
      }
    } else if (scrollMode === 'reply' && replyMsg) {
      if (state.anchorUserMsgId) {
        applyTurnAnchor({ smooth: false });
      } else if (wasAtBottom) {
        const sourceId = replyMsg.sourceMessageId || (Array.isArray(replyMsg.sourceMessageIds) ? replyMsg.sourceMessageIds[0] : null);
        if (sourceId) {
          state.anchorUserMsgId = sourceId;
          applyTurnAnchor({ smooth: false });
        } else {
          scrollToBottom(false);
        }
      } else {
        // Off-screen new reply pill (inspired by Qushui): point straight to the start of the new reply
        const jbtn = $('btnJumpBottom');
        if (jbtn) {
          jbtn.textContent = `↓ ${replyMsg.roleName || 'AI'} 发来新回复`;
          jbtn.dataset.jumpMsgId = replyMsg.id;
          jbtn.classList.remove('hidden');
        }
      }
    } else if (state.anchorUserMsgId) {
      applyTurnAnchor({ smooth: false });
    } else if (wasAtBottom) {
      scrollToBottom(false);
    } else {
      updateJumpBottomBtn();
    }
  }

  function shouldKeepExistingTurnAnchor(newUserMsg) {
    if (!state.anchorUserMsgId || !newUserMsg) return false;
    const tl = $('timeline');
    const list = $('messageList');
    if (!tl || !list) return false;
    const anchorRow = list.querySelector(`[data-msg-id="${cssEscape(state.anchorUserMsgId)}"]`);
    if (!anchorRow) return false;
    const anchorIdx = state.messages.findIndex(m => m.id === state.anchorUserMsgId);
    const newIdx = state.messages.findIndex(m => m.id === newUserMsg.id);
    if (anchorIdx < 0 || newIdx <= anchorIdx) return false;
    // Keep the earlier user message as the turn anchor only if no visible assistant reply has arrived in between
    // and the turn still fits cleanly in the upper 55% of the viewport.
    for (let i = anchorIdx + 1; i < newIdx; i++) {
      const mid = state.messages[i];
      if (mid && mid.type === 'assistant' && mid.status !== 'pending' && mid.status !== 'streaming') {
        return false;
      }
    }
    const anchorRect = anchorRow.getBoundingClientRect();
    const listBottom = list.getBoundingClientRect().bottom;
    return (listBottom - anchorRect.top) <= tl.clientHeight * 0.55;
  }

  function upsertMessage(msg) {
    const idx = state.messages.findIndex(m => m.id === msg.id);
    const prev = idx >= 0 ? state.messages[idx] : null;
    const prevVisible = Boolean(prev && !(prev.type === 'assistant' && (prev.status === 'pending' || prev.status === 'streaming')));
    if (idx >= 0) state.messages[idx] = { ...prev, ...msg };
    else state.messages.push(msg);
    state.messages.sort((a, b) => (a.seq || 0) - (b.seq || 0));
    const nowVisible = !(msg.type === 'assistant' && (msg.status === 'pending' || msg.status === 'streaming'));

    // Skip DOM churn completely for hidden pending/streaming placeholders
    if (!nowVisible && !prevVisible) return;

    const isNewUserMsg = msg.type === 'user' && !prev;
    const isNewAssistantReply = msg.type === 'assistant' && nowVisible && !prevVisible;

    if (isNewUserMsg) {
      if (!shouldKeepExistingTurnAnchor(msg)) {
        state.anchorUserMsgId = msg.id;
      }
      renderMessages(false, { scrollMode: 'anchor-smooth' });
    } else if (isNewAssistantReply) {
      renderMessages(false, { scrollMode: 'reply', replyMsg: msg });
    } else {
      renderMessages(false);
    }

    const merged = idx >= 0 ? state.messages[idx] : msg;
    if (state.autoSpeak && merged.type === 'assistant' && merged.status === 'received' && merged.content &&
        (!prev || prev.status !== 'received')) {
      void speakMessage(merged.id, true);
    }
  }

  // ===== Unified Voice System (STT: 16kHz WAV -> /v1/voice/transcribe, TTS: /v1/voice/tts) =====
  let activeAudio = null;
  let activeAudioUrl = null;
  const spokenAutoIds = new Set();

  function stopSpeaking() {
    if (activeAudio) {
      try { activeAudio.pause(); activeAudio.src = ''; } catch {}
      activeAudio = null;
    }
    if (activeAudioUrl) {
      try { URL.revokeObjectURL(activeAudioUrl); } catch {}
      activeAudioUrl = null;
    }
    if (state.speakingMsgId) {
      state.speakingMsgId = null;
      renderMessages(false);
    }
  }

  async function speakMessage(msgId, isAuto = false) {
    if (isAuto && spokenAutoIds.has(msgId)) return;
    const m = state.messages.find(x => x.id === msgId);
    if (!m || !m.content) return;
    if (!isAuto && state.speakingMsgId === msgId) {
      stopSpeaking();
      return;
    }
    if (isAuto) spokenAutoIds.add(msgId);
    stopSpeaking();
    state.speakingMsgId = msgId;
    renderMessages(false);
    const role = state.roles.find(r => r.id === m.roleId);
    try {
      const res = await fetch('/v1/voice/tts', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(state.token ? { Authorization: `Bearer ${state.token}` } : {}),
        },
        body: JSON.stringify({
          text: m.content,
          roleSite: role?.site || '',
          roleName: m.roleName || role?.name || '',
        }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      if (state.speakingMsgId !== msgId) return;
      activeAudioUrl = URL.createObjectURL(blob);
      activeAudio = new Audio(activeAudioUrl);
      activeAudio.playbackRate = state.ttsRate || 1.0;
      activeAudio.onended = () => stopSpeaking();
      activeAudio.onerror = () => stopSpeaking();
      await activeAudio.play();
    } catch (err) {
      stopSpeaking();
      if (!isAuto) showToast(`语音播报失败：${err.message}`, 3000);
    }
  }

  function updateVoiceToggleUI() {
    const autoSendBtn = $('btnVoiceAutoSend');
    if (autoSendBtn) {
      autoSendBtn.classList.toggle('active', state.voiceAutoSend);
      autoSendBtn.textContent = state.voiceAutoSend ? '⚡ 语音直发' : '✏️ 语音填入';
    }
    const autoSpeakBtn = $('btnAutoSpeak');
    if (autoSpeakBtn) {
      autoSpeakBtn.classList.toggle('active', state.autoSpeak);
      autoSpeakBtn.textContent = state.autoSpeak ? '🔊 自动播报' : '🔇 自动播报';
    }
    const speedBtn = $('btnTtsSpeed');
    if (speedBtn) {
      const rate = Number(state.ttsRate || 1);
      speedBtn.textContent = `🔊 ${rate.toFixed(rate % 1 === 0 ? 1 : (rate * 100 % 10 === 0 ? 1 : 2))}×`;
      speedBtn.classList.toggle('active', rate !== 1.0);
    }
  }

  const voiceRec = {
    recording: false,
    transcribing: false,
    stream: null,
    ctx: null,
    source: null,
    processor: null,
    chunks: [],
    sampleRate: 48000,
    startedAt: 0,
    timer: null,
  };

  function encodeWav16k(chunks, inputSampleRate) {
    let totalLen = 0;
    for (const c of chunks) totalLen += c.length;
    const merged = new Float32Array(totalLen);
    let offset = 0;
    for (const c of chunks) { merged.set(c, offset); offset += c.length; }
    const targetRate = 16000;
    let samples;
    if (inputSampleRate === targetRate) {
      samples = merged;
    } else {
      const ratio = inputSampleRate / targetRate;
      const newLen = Math.max(1, Math.round(merged.length / ratio));
      samples = new Float32Array(newLen);
      for (let i = 0; i < newLen; i++) {
        const idx = i * ratio;
        const i0 = Math.floor(idx);
        const i1 = Math.min(i0 + 1, merged.length - 1);
        const frac = idx - i0;
        samples[i] = merged[i0] * (1 - frac) + merged[i1] * frac;
      }
    }
    const buffer = new ArrayBuffer(44 + samples.length * 2);
    const view = new DataView(buffer);
    const writeStr = (pos, str) => { for (let i = 0; i < str.length; i++) view.setUint8(pos + i, str.charCodeAt(i)); };
    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + samples.length * 2, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, targetRate, true);
    view.setUint32(28, targetRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, samples.length * 2, true);
    let p = 44;
    for (let i = 0; i < samples.length; i++, p += 2) {
      const s = Math.max(-1, Math.min(1, samples[i]));
      view.setInt16(p, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    }
    return new Blob([buffer], { type: 'audio/wav' });
  }

  function cleanupRecorder() {
    clearInterval(voiceRec.timer);
    voiceRec.timer = null;
    try { voiceRec.processor?.disconnect(); } catch {}
    try { voiceRec.source?.disconnect(); } catch {}
    try { voiceRec.stream?.getTracks().forEach(t => t.stop()); } catch {}
    try { voiceRec.ctx?.close(); } catch {}
    voiceRec.processor = null;
    voiceRec.source = null;
    voiceRec.stream = null;
    voiceRec.ctx = null;
    voiceRec.recording = false;
  }

  function setVoiceBarState(mode, text = '') {
    const composer = document.querySelector('.composer');
    const bar = $('voiceBar');
    const btn = $('btnVoiceInput');
    const label = $('voiceStatusText');
    const stopBtn = $('btnVoiceStop');
    const stopLabel = $('voiceStopLabel');
    const cancelBtn = $('btnVoiceCancel');
    const active = mode !== 'idle';
    if (composer) composer.classList.toggle('is-voice-active', active);
    if (bar) {
      bar.classList.toggle('hidden', !active);
      bar.classList.toggle('is-transcribing', mode === 'transcribing');
    }
    if (label && text) label.textContent = text;
    if (stopBtn) stopBtn.classList.toggle('hidden', mode !== 'recording');
    if (stopLabel) stopLabel.textContent = state.voiceAutoSend ? '发送' : '转文字';
    if (cancelBtn) cancelBtn.disabled = mode === 'transcribing';
    if (btn) {
      btn.classList.toggle('recording', mode === 'recording');
      btn.classList.toggle('transcribing', mode === 'transcribing');
    }
  }

  async function startVoiceRecording() {
    if (voiceRec.recording || voiceRec.transcribing) return;
    if (window.xingyuDesktop?.requestMicPermission) {
      const granted = await window.xingyuDesktop.requestMicPermission().catch(() => true);
      if (!granted) {
        showToast('请在系统设置 → 隐私与安全性 → 麦克风 中允许「星语」使用麦克风', 4500);
        return;
      }
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      showToast('当前环境不支持麦克风录音，请更新桌面端客户端或使用 HTTPS/本机地址', 4000);
      return;
    }
    try {
      stopSpeaking();
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      const ctx = new AudioCtx();
      const source = ctx.createMediaStreamSource(stream);
      const processor = ctx.createScriptProcessor(4096, 1, 1);
      voiceRec.stream = stream;
      voiceRec.ctx = ctx;
      voiceRec.source = source;
      voiceRec.processor = processor;
      voiceRec.chunks = [];
      voiceRec.sampleRate = ctx.sampleRate || 48000;
      voiceRec.recording = true;
      voiceRec.startedAt = Date.now();
      processor.onaudioprocess = ev => {
        if (!voiceRec.recording) return;
        const data = ev.inputBuffer.getChannelData(0);
        voiceRec.chunks.push(new Float32Array(data));
      };
      source.connect(processor);
      processor.connect(ctx.destination);
      setVoiceBarState('recording', '00:00');
      voiceRec.timer = setInterval(() => {
        const sec = Math.floor((Date.now() - voiceRec.startedAt) / 1000);
        const mm = String(Math.floor(sec / 60)).padStart(2, '0');
        const ss = String(sec % 60).padStart(2, '0');
        setVoiceBarState('recording', `${mm}:${ss}`);
        if (sec >= 90) void stopVoiceRecording();
      }, 250);
    } catch (err) {
      cleanupRecorder();
      setVoiceBarState('idle');
      showToast(`无法打开麦克风：${err.message || err.name}`, 4000);
    }
  }

  function cancelVoiceRecording() {
    cleanupRecorder();
    voiceRec.chunks = [];
    setVoiceBarState('idle');
    showToast('已取消录音');
  }

  async function stopVoiceRecording() {
    if (!voiceRec.recording) return;
    const chunks = voiceRec.chunks.slice();
    const rate = voiceRec.sampleRate;
    const elapsed = Date.now() - voiceRec.startedAt;
    cleanupRecorder();
    voiceRec.chunks = [];
    if (!chunks.length || elapsed < 350) {
      setVoiceBarState('idle');
      showToast('录音时间太短，请按住或说话久一点');
      return;
    }
    voiceRec.transcribing = true;
    setVoiceBarState('transcribing', '极速识别中…');
    try {
      const wavBlob = encodeWav16k(chunks, rate);
      const res = await fetch('/v1/voice/transcribe?language=zh', {
        method: 'POST',
        headers: {
          'Content-Type': 'audio/wav',
          ...(state.token ? { Authorization: `Bearer ${state.token}` } : {}),
        },
        body: wavBlob,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        throw new Error(data?.error?.message || data?.error || `HTTP ${res.status}`);
      }
      const text = String(data.text || '').trim();
      if (!text) {
        showToast('未识别到清晰语音，请重试');
        return;
      }
      const input = $('msgInput');
      const existing = input.value.trim();
      input.value = existing ? `${existing} ${text}` : text;
      input.style.height = 'auto';
      input.style.height = `${Math.min(input.scrollHeight, 160)}px`;
      updateSendEnabled();
      if (state.voiceAutoSend && !existing) {
        showToast(`🎙 已识别并发送：「${text.slice(0, 24)}${text.length > 24 ? '…' : ''}」`, 2600);
        await sendMessage();
      } else {
        input.focus();
        showToast('🎙 语音已转为文字，按 Enter 发送', 2600);
      }
    } catch (err) {
      showToast(`语音识别失败：${err.message}`, 4000);
    } finally {
      voiceRec.transcribing = false;
      setVoiceBarState('idle');
    }
  }

  function connectWs() {
    if (state.ws) {
      try { state.ws.close(); } catch {}
    }
    if (!state.token || !state.chatId) return;
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${location.host}/v1/events`);
    state.ws = ws;
    ws.addEventListener('open', () => ws.send(JSON.stringify({ type: 'auth', token: state.token })));
    ws.addEventListener('message', ({ data }) => {
      let ev;
      try { ev = JSON.parse(data); } catch { return; }
      if (ev.type === 'auth.ok') {
        if (ev.build?.buildId) {
          if (state.buildId && state.buildId !== ev.build.buildId) {
            showUpdateBanner(ev.build);
          }
          state.build = ev.build;
          state.buildId = ev.build.buildId;
          updateStatusUI();
        }
        ws.send(JSON.stringify({ type: 'subscribe', chatId: state.chatId, afterEventId: state.eventCursor }));
        if (state.lastRev > 0) void syncDeltaSinceLastRev();
        return;
      }
      if (ev.type === 'app.update') {
        if (ev.data) {
          state.build = { ...(state.build || {}), ...ev.data };
          if (ev.data.buildId) state.buildId = ev.data.buildId;
          updateStatusUI();
          showUpdateBanner(ev.data);
          showToast('收到主机推送更新，点击顶部「立即同步刷新」即可同步', 4500);
          api('/v1/chats').then(({ chats }) => {
            if (Array.isArray(chats)) {
              state.chats = chats;
              renderChatList();
            }
          }).catch(() => {});
        }
        return;
      }
      if (ev.eventId) state.eventCursor = Math.max(state.eventCursor, ev.eventId);
      if (ev.chatId && ev.chatId !== state.chatId) return;
      if (ev.type === 'message.created' || ev.type === 'message.updated') upsertMessage(ev.data);
      else if (ev.type === 'message.deleted') {
        const delId = ev.data?.id;
        if (delId) {
          if (state.speakingMsgId === delId) stopSpeaking();
          if (state.replyTo?.id === delId) { state.replyTo = null; $('replyBar').classList.add('hidden'); }
          state.messages = state.messages.filter(m => m.id !== delId);
          renderMessages(false);
        }
      } else if (ev.type === 'role.updated') {
        const idx = state.roles.findIndex(r => r.id === ev.data.id);
        if (idx >= 0) state.roles[idx] = { ...state.roles[idx], ...ev.data };
        renderRoles();
      } else if (ev.type === 'chat.updated') {
        $('chatTitle').textContent = ev.data.name;
        const c = state.chats.find(x => x.id === ev.data.id);
        if (c) c.name = ev.data.name;
        renderChatList();
      } else if (ev.type === 'resync_required') {
        void selectChat(state.chatId);
      }
    });
    ws.addEventListener('close', () => {
      if (state.ws === ws) setTimeout(connectWs, 2500);
    });
  }

  async function selectChat(chatId) {
    state.chatId = chatId;
    localStorage.setItem(STORAGE.chatId, chatId);
    state.selectedRoleIds = null;
    const detail = await api(`/v1/chats/${encodeURIComponent(chatId)}`);
    state.chat = detail;
    state.roles = detail.roles || [];
    state.eventCursor = detail.eventCursor || 0;
    $('chatTitle').textContent = detail.name || '星语群聊';
    $('renameInput').value = detail.name || '';
    renderContextNoteBanner(false);
    // Restore per-chat saved draft
    const savedDraft = localStorage.getItem(`xingyu_draft_${chatId}`) || '';
    const msgInputEl = $('msgInput');
    if (msgInputEl) {
      msgInputEl.value = savedDraft;
      msgInputEl.style.height = 'auto';
      if (savedDraft) msgInputEl.style.height = Math.min(msgInputEl.scrollHeight, 160) + 'px';
      updateSendEnabled();
    }
    renderChatList();
    renderRoles();
    renderRoleCards();
    const history = await api(`/v1/chats/${encodeURIComponent(chatId)}/messages?tail=1&limit=80`);
    state.messages = history.messages || [];
    state.hasMoreOlder = Boolean(history.hasMoreOlder);
    state.oldestSeq = Number(history.oldestSeq) || (state.messages[0]?.seq || 0);
    state.totalMessageCount = Number(history.totalCount) || state.messages.length;
    state.loadingOlder = false;
    updateLoadOlderUI();
    if (typeof history.rev === 'number' && history.rev > 0) state.lastRev = history.rev;
    if (window.xingyuIdbCache) {
      void window.xingyuIdbCache.saveChatMessages(chatId, state.messages, state.roles);
      if (history.rev) void window.xingyuIdbCache.saveRev(history.rev);
    }
    state.anchorUserMsgId = null;
    resetTurnSpacer();
    state.stickToBottom = true;
    renderMessages(true);
    connectWs();
  }

  const DESK_RASTER_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
  const MAX_DESK_FILE_BYTES = 500 * 1024 * 1024; // v3: up to 500 MB via chunked binary upload!
  const INLINE_UPLOAD_THRESHOLD = 2 * 1024 * 1024; // <= 2 MB inline Base64, > 2 MB chunked binary

  function fileIconFor(name = '') {
    const ext = String(name || '').toLowerCase().match(/\.[^.]+$/)?.[0] || '';
    if (ext === '.md' || ext === '.markdown' || ext === '.txt') return '📝';
    if (ext === '.pdf') return '📕';
    if (ext === '.doc' || ext === '.docx') return '📘';
    if (ext === '.xls' || ext === '.xlsx' || ext === '.csv' || ext === '.tsv') return '📊';
    if (ext === '.ppt' || ext === '.pptx') return '📙';
    if (['.mp4', '.mov', '.webm', '.mkv', '.avi', '.m4v', '.flv'].includes(ext)) return '🎬';
    if (['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py', '.json', '.yaml', '.yml', '.toml', '.html', '.css', '.sql', '.sh', '.ps1', '.java', '.swift', '.go', '.rs', '.c', '.cpp'].includes(ext)) return '💻';
    return '📄';
  }

  function fileTypeLabelFor(name = '', mimeType = '') {
    const ext = String(name || '').toLowerCase().match(/\.[^.]+$/)?.[0] || '';
    if (ext === '.md' || ext === '.markdown') return 'Markdown';
    if (ext === '.txt' || ext === '.log') return '文本';
    if (ext === '.pdf') return 'PDF';
    if (ext === '.doc' || ext === '.docx') return 'Word';
    if (ext === '.xls' || ext === '.xlsx') return 'Excel';
    if (ext === '.csv' || ext === '.tsv') return '表格';
    if (ext === '.ppt' || ext === '.pptx') return 'PPT';
    if (['.mp4', '.mov', '.webm', '.mkv', '.avi', '.m4v', '.flv'].includes(ext) || String(mimeType || '').toLowerCase().startsWith('video/')) return '视频';
    if (['.json', '.jsonl', '.yaml', '.yml', '.toml', '.xml', '.ini', '.env'].includes(ext)) return '配置/数据';
    if (['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py', '.html', '.htm', '.css', '.scss', '.sql', '.sh', '.bash', '.zsh', '.ps1', '.cmd', '.java', '.kt', '.swift', '.go', '.rs', '.c', '.cpp', '.h', '.cs', '.rb', '.php', '.vue', '.svelte'].includes(ext)) return '代码';
    if (String(mimeType || '').toLowerCase().startsWith('image/') || /\.(jpe?g|png|webp|gif)$/i.test(ext)) return '图片';
    return ext ? ext.slice(1).toUpperCase() : '文件';
  }

  function isRasterImageFile(file) {
    const mime = String(file?.type || '').toLowerCase();
    if (DESK_RASTER_TYPES.has(mime)) return true;
    if (!mime && /\.(jpe?g|png|webp|gif)$/i.test(String(file?.name || ''))) return true;
    return false;
  }

  function inferClientRasterMime(file) {
    const mime = String(file?.type || '').toLowerCase();
    if (DESK_RASTER_TYPES.has(mime)) return mime;
    const ext = String(file?.name || '').toLowerCase().match(/\.[^.]+$/)?.[0] || '';
    if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
    if (ext === '.webp') return 'image/webp';
    if (ext === '.gif') return 'image/gif';
    return 'image/png';
  }

  function hasDraggedFiles(e) {
    const types = e?.dataTransfer?.types;
    if (!types) return false;
    try {
      return Array.from(types).includes('Files');
    } catch {
      return Boolean(types.contains?.('Files'));
    }
  }

  async function traverseEntryFiles(entry, out, limit = 24) {
    if (!entry || out.length >= limit) return;
    if (entry.isFile) {
      await new Promise(resolve => {
        entry.file(f => {
          if (f && out.length < limit) out.push(f);
          resolve();
        }, () => resolve());
      });
      return;
    }
    if (entry.isDirectory) {
      const reader = entry.createReader();
      await new Promise(resolve => {
        const readBatch = () => {
          reader.readEntries(async entries => {
            if (!entries || !entries.length) return resolve();
            for (const child of entries) {
              if (out.length >= limit) break;
              await traverseEntryFiles(child, out, limit);
            }
            readBatch();
          }, () => resolve());
        };
        readBatch();
      });
    }
  }

  async function extractDroppedFilesAsync(dataTransfer) {
    const files = [];
    const items = dataTransfer?.items;
    if (items && items.length) {
      for (const item of Array.from(items)) {
        if (item.kind !== 'file') continue;
        const entry = typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null;
        if (entry) {
          await traverseEntryFiles(entry, files, 24);
        } else {
          const f = item.getAsFile?.();
          if (f) files.push(f);
        }
      }
    }
    if (!files.length && dataTransfer?.files?.length) {
      files.push(...Array.from(dataTransfer.files));
    }
    return files;
  }

  async function uploadFileChunked(file) {
    const init = await api('/v1/uploads/init', {
      method: 'POST',
      body: JSON.stringify({
        chatId: state.chatId || '',
        fileName: file.name || 'file.bin',
        mimeType: file.type || 'application/octet-stream',
        size: file.size || 0,
      }),
    });
    const chunkSize = init.chunkSize || (4 * 1024 * 1024);
    for (let offset = 0; offset < file.size; offset += chunkSize) {
      const end = Math.min(file.size, offset + chunkSize);
      const pct = file.size > 0 ? Math.min(99, Math.round((end / file.size) * 100)) : 100;
      showToast(`分块上传「${file.name}」${pct}% (${formatFileSize(end)} / ${formatFileSize(file.size)})`, 6000);
      const slice = file.slice(offset, end);
      const res = await fetch(`/v1/uploads/${encodeURIComponent(init.uploadId)}/chunk?offset=${offset}`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${state.token}`, 'Content-Type': 'application/octet-stream' },
        body: slice,
      });
      if (!res.ok) throw new Error(`分块上传失败 (HTTP ${res.status})`);
    }
    const done = await api(`/v1/uploads/${encodeURIComponent(init.uploadId)}/complete`, { method: 'POST', body: '{}' });
    return done.attachment;
  }

  function formatFileSize(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n <= 0) return '文件';
    if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
    if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${n} B`;
  }

  async function downloadAttachmentFile(attId, fileName) {
    try {
      const res = await fetch(`/v1/chats/${encodeURIComponent(state.chatId)}/attachments/${encodeURIComponent(attId)}`, {
        headers: { Authorization: `Bearer ${state.token}` },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName || 'attachment';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
    } catch (err) {
      showToast(`下载失败：${err.message}`);
    }
  }

  async function sendMessage() {
    const input = $('msgInput');
    const text = input.value.trim();
    if (!text && !state.draftImages.length && !state.draftFiles.length) return;

    // v3.2 Power-User Slash Commands (/topic, /memo, /search, /export, /stop, /clear)
    if (!state.draftImages.length && !state.draftFiles.length && /^\/[a-z]+(\s|$)/i.test(text)) {
      const [cmd, ...restParts] = text.split(/\s+/);
      const arg = restParts.join(' ').trim();
      const lower = cmd.toLowerCase();
      if (['/topic', '/memo', '/search', '/bookmarks', '/star', '/fork', '/compare', '/templates', '/note', '/select', '/export', '/import', '/stop', '/clear', '/stats', '/cleanup', '/diag', '/help'].includes(lower)) {
        input.value = '';
        input.style.height = 'auto';
        if (state.chatId) localStorage.removeItem(`xingyu_draft_${state.chatId}`);
        updateSendEnabled();
        if (lower === '/topic') {
          const res = await api(`/v1/chats/${encodeURIComponent(state.chatId)}/topic`, { method: 'POST', body: JSON.stringify({ label: arg || '新话题' }) });
          if (res?.message) upsertMessage(res.message);
          showToast(`✂ 已开启「${arg || '新话题'}」`);
        } else if (lower === '/memo') {
          state.selectedRoleIds = Array.isArray(state.selectedRoleIds) && state.selectedRoleIds.length === 0 ? null : [];
          renderRoles();
          showToast(state.selectedRoleIds?.length === 0 ? '📝 已切换为随手记模式' : '✦ 已恢复全员回复');
        } else if (lower === '/search') {
          await openGlobalSearch();
          if (arg && $('globalSearchInput')) {
            $('globalSearchInput').value = arg;
            $('globalSearchInput').dispatchEvent(new Event('input'));
          }
        } else if (lower === '/bookmarks' || lower === '/star') {
          await openBookmarks('all');
        } else if (lower === '/fork') {
          await forkCurrentChat('', arg);
        } else if (lower === '/compare') {
          openLatestCompareModal();
        } else if (lower === '/templates') {
          await openTemplatesDialog();
        } else if (lower === '/note') {
          if (arg) {
            await saveContextNoteValue(arg);
          } else {
            renderContextNoteBanner(true);
          }
        } else if (lower === '/select') {
          setBatchMode(!batchMode);
        } else if (lower === '/stats' || lower === '/cleanup' || lower === '/diag' || lower === '/help') {
          await openHelpStats((lower === '/stats' || lower === '/cleanup' || lower === '/diag') ? 'stats' : 'shortcuts');
          if (lower === '/cleanup') $('btnCleanupStorage')?.click();
          if (lower === '/diag') $('btnCopyDiagnostics')?.click();
        } else if (lower === '/import') {
          $('importChatInput')?.click();
        } else if (lower === '/export') {
          const fmtArg = arg.toLowerCase();
          void exportCurrentChat(fmtArg === 'json' ? 'json' : (fmtArg === 'html' ? 'html' : 'md'));
        } else if (lower === '/stop') {
          $('btnStopGen')?.click();
        } else if (lower === '/clear') {
          $('btnClearChat')?.click();
        }
        return;
      }
    }

    const targetRoleIds = getActiveTargetIds();
    const isMemoMode = targetRoleIds.length === 0;

    input.value = '';
    input.style.height = 'auto';
    if (state.chatId) localStorage.removeItem(`xingyu_draft_${state.chatId}`);
    updateSendEnabled();
    const images = state.draftImages.map(({ name, mimeType, dataBase64 }) => ({ name, mimeType, dataBase64 }));
    const inlineFiles = state.draftFiles.filter(f => !f.chunkedId).map(({ name, mimeType, dataBase64 }) => ({ name, mimeType, dataBase64 }));
    const attachmentIds = state.draftFiles.filter(f => f.chunkedId).map(f => f.chunkedId);
    state.draftImages = [];
    state.draftFiles = [];
    renderDraftImages();
    const replyToMessageId = state.replyTo?.id;
    state.replyTo = null;
    $('replyBar').classList.add('hidden');

    try {
      const res = await api(`/v1/chats/${encodeURIComponent(state.chatId)}/messages`, {
        method: 'POST',
        body: JSON.stringify({
          clientMessageId: `desk-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          text,
          targetRoleIds,
          mode: state.sequential ? 'sequential' : 'parallel',
          ...(replyToMessageId ? { replyToMessageId } : {}),
          ...(images.length ? { images } : {}),
          ...(inlineFiles.length ? { files: inlineFiles } : {}),
          ...(attachmentIds.length ? { attachmentIds } : {}),
        }),
      });
      if (res?.message) upsertMessage(res.message);
      if (isMemoMode) showToast('📝 已记入随手记（未唤醒 AI）', 1800);
    } catch (err) {
      showToast(`发送失败：${err.message}`, 3200);
    }
  }

  function renderDraftImages() {
    const wrap = $('draftImages');
    const hasAny = state.draftImages.length > 0 || state.draftFiles.length > 0;
    wrap.classList.toggle('hidden', !hasAny);
    const imgHtml = state.draftImages.map((img, i) => `
      <div class="draft-thumb">
        <img src="${img.preview}" alt="" />
        <button type="button" data-rm-img="${i}">×</button>
      </div>
    `).join('');
    const fileHtml = state.draftFiles.map((f, i) => `
      <div class="draft-file-chip" title="${escapeHtml(f.name)}">
        <span aria-hidden="true">${fileIconFor(f.name)}</span>
        <span class="draft-file-meta">
          <span class="draft-file-name">${escapeHtml(f.name)}</span>
          <span class="draft-file-size">${escapeHtml(fileTypeLabelFor(f.name, f.mimeType))} · ${escapeHtml(formatFileSize(f.size))} · <span class="draft-file-badge">已识别</span></span>
        </span>
        <button type="button" data-rm-file="${i}" aria-label="移除文件">×</button>
      </div>
    `).join('');
    wrap.innerHTML = imgHtml + fileHtml;
  }

  function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(reader.error || new Error('读取文件失败'));
      reader.readAsDataURL(file);
    });
  }

  async function addUploadedFiles(fileList, options = {}) {
    const incoming = Array.from(fileList || []);
    if (!incoming.length) return;
    const addedLabels = [];
    for (const file of incoming) {
      if (file.size > MAX_DESK_FILE_BYTES) {
        showToast(`文件「${file.name}」超过 500 MB 上限`);
        continue;
      }
      const isRasterImg = isRasterImageFile(file);
      if (isRasterImg && file.size <= INLINE_UPLOAD_THRESHOLD) {
        if (state.draftImages.length >= 4) {
          showToast('单条消息最多附加 4 张图片');
          continue;
        }
        try {
          const dataUrl = await readFileAsDataUrl(file);
          const base64 = dataUrl.split(',')[1] || '';
          const mime = inferClientRasterMime(file);
          state.draftImages.push({ name: file.name || 'image.png', mimeType: mime, dataBase64: base64, preview: dataUrl });
          addedLabels.push({ name: file.name || '图片', typeLabel: '图片' });
        } catch {
          showToast(`无法读取图片「${file.name || '未命名'}」`);
        }
      } else if (file.size > INLINE_UPLOAD_THRESHOLD) {
        if (state.draftFiles.length >= 12) {
          showToast('单条消息最多附加 12 个文件');
          continue;
        }
        try {
          showToast(`正在分块上传大文件「${file.name}」(${formatFileSize(file.size)})…`, 5000);
          const att = await uploadFileChunked(file);
          state.draftFiles.push({
            chunkedId: att.id,
            name: att.fileName || file.name,
            mimeType: att.mimeType || file.type || 'application/octet-stream',
            size: att.size || file.size || 0,
          });
          addedLabels.push({ name: file.name, typeLabel: `${fileTypeLabelFor(file.name, file.type)}·分块已传` });
        } catch (err) {
          showToast(`分块上传失败：${err.message}`, 3500);
        }
      } else {
        if (state.draftFiles.length >= 12) {
          showToast('单条消息最多附加 12 个文件');
          continue;
        }
        try {
          const dataUrl = await readFileAsDataUrl(file);
          const base64 = dataUrl.split(',')[1] || '';
          const mimeType = file.type || 'application/octet-stream';
          state.draftFiles.push({
            name: file.name || 'document.txt',
            mimeType,
            size: file.size || 0,
            dataBase64: base64,
          });
          addedLabels.push({ name: file.name || 'document.txt', typeLabel: fileTypeLabelFor(file.name, mimeType) });
        } catch {
          showToast(`无法读取文件「${file.name || '未命名'}」`);
        }
      }
    }
    renderDraftImages();
    updateSendEnabled();
    if (addedLabels.length) {
      if (options.focusInput !== false) {
        try { $('msgInput')?.focus(); } catch {}
      }
      if (addedLabels.length === 1) {
        const first = addedLabels[0];
        showToast(`已识别「${first.name}」（${first.typeLabel}），按回车或点发送即可上传`);
      } else {
        showToast(`已识别并载入 ${addedLabels.length} 个文件，按回车或点发送即可上传`);
      }
    }
  }

  function updateSendEnabled() {
    $('btnSend').disabled = !$('msgInput').value.trim() && !state.draftImages.length && !state.draftFiles.length;
  }

  function collectRoleForm(card) {
    const cliSel = card.querySelector('.f-cli-sel').value;
    return {
      name: card.querySelector('.f-name').value.trim(),
      site: card.querySelector('.f-site').value,
      backendMode: card.querySelector('.f-mode').value,
      cliCommand: cliSel === 'custom' ? card.querySelector('.f-cli-custom').value.trim() : cliSel,
      cliModel: card.querySelector('.f-cli-model').value.trim(),
      cliArgs: card.querySelector('.f-cli-args').value.trim(),
      apiBaseUrl: card.querySelector('.f-api-url').value.trim(),
      apiKey: card.querySelector('.f-api-key').value.trim(),
      apiModel: card.querySelector('.f-api-model').value.trim(),
      webUrl: card.querySelector('.f-web-url').value.trim(),
      systemPrompt: card.querySelector('.f-sys-prompt')?.value?.trim() || '',
    };
  }

  async function loadStorageStats() {
    const box = $('storageStatsText');
    if (!box) return;
    try {
      const st = await api('/v1/storage/stats');
      const vaultLabel = st.vault?.mode === 'dpapi' ? 'Windows DPAPI 加密' : 'AES-256-GCM 加密';
      const bkCount = Array.isArray(st.backups) ? st.backups.length : 0;
      box.textContent = `引擎：SQLite WAL · 密钥：${vaultLabel} · 版本 rev #${st.rev || 0} · 消息 ${st.messages || 0} 条 · 备份 ${bkCount} 份`;
    } catch {
      box.textContent = 'SQLite WAL 引擎运行中';
    }
  }

  async function bootstrap() {
    consumeHashToken();
    applyTheme(localStorage.getItem(STORAGE.theme) || 'light');
    applyPalette(localStorage.getItem(STORAGE.palette) || 'starlight');
    applyFont(localStorage.getItem(STORAGE.font) || 'sans');
    applyFontSize(localStorage.getItem(STORAGE.fontSize) || 'md');

    if (!state.token) {
      window.__xingyuDismissSplash?.();
      $('authDialog').showModal();
      return;
    }
    try {
      const [ver, status, chatsPayload] = await Promise.all([
        fetch('/v1/version').then(r => r.ok ? r.json() : null).catch(() => null),
        api('/v1/status'),
        api('/v1/chats'),
      ]);
      if (ver?.buildId) {
        if (state.buildId && state.buildId !== ver.buildId) showUpdateBanner(ver);
        state.build = ver;
        state.buildId = ver.buildId;
      }
      state.status = status;
      updateStatusUI();
      state.chats = chatsPayload?.chats || [];
      if (window.xingyuIdbCache) void window.xingyuIdbCache.saveChats(state.chats);
      renderChatList();
      // Load CLI environment detection, Global MCP & Storage stats asynchronously so they never block first chat render
      void api('/v1/backends/detect').then(det => {
        state.detected = det;
        renderDetect();
        if (state.roles.length) renderRoleCards();
      }).catch(() => {});
      void loadGlobalMcp();
      void loadStorageStats();
      if (state.chats.length) {
        const chosen = state.chats.find(c => c.id === state.chatId) || state.chats[0];
        await selectChat(chosen.id);
      }
    } catch (err) {
      if (err.status === 401) {
        $('authDialog').showModal();
      } else {
        // v3 Offline Fallback: hydrate cached chats & messages from IndexedDB!
        const cachedChats = await window.xingyuIdbCache?.loadChats?.().catch(() => null);
        if (cachedChats?.length) {
          state.chats = cachedChats;
          renderChatList();
          const cid = cachedChats.find(c => c.id === state.chatId)?.id || cachedChats[0].id;
          const cachedChat = await window.xingyuIdbCache?.loadChatMessages?.(cid).catch(() => null);
          if (cachedChat) {
            state.chatId = cid;
            state.roles = cachedChat.roles || [];
            state.messages = cachedChat.messages || [];
            renderRoles();
            renderMessages(true);
            showToast('主机离线，已载入本地 IndexedDB 离线历史记录', 4000);
          }
        } else {
          showToast(`连接网关失败：${err.message}`, 3500);
        }
      }
    } finally {
      window.__xingyuDismissSplash?.();
    }
  }

  // Event bindings
  $('btnTheme').addEventListener('click', () => applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'));
  $('btnToggleInspector').addEventListener('click', () => document.querySelector('.desktop-shell').classList.toggle('inspector-closed'));
  $('btnCloseInspector').addEventListener('click', () => document.querySelector('.desktop-shell').classList.add('inspector-closed'));
  $('btnRefresh').addEventListener('click', () => bootstrap());
  $('btnRelayMode').addEventListener('click', () => {
    state.sequential = !state.sequential;
    localStorage.setItem(STORAGE.sequential, state.sequential ? '1' : '0');
    renderRoles();
    showToast(state.sequential ? '已切换为接力模式（后一位能看到前一位回复）' : '已切换为并行模式（同时回复）');
  });
  $('btnClearChat').addEventListener('click', async () => {
    if (!state.chatId || !confirm('确定清空当前群聊记录？')) return;
    await api(`/v1/chats/${encodeURIComponent(state.chatId)}/clear`, { method: 'POST', body: '{}' });
    state.messages = [];
    state.anchorUserMsgId = null;
    resetTurnSpacer();
    renderMessages();
    showToast('已清空记录');
  });
  $('chatSearch').addEventListener('input', renderChatList);
  $('desktopChatTagBar')?.addEventListener('click', e => {
    const btn = e.target.closest('[data-tag-filter]');
    if (!btn) return;
    activeChatTagFilter = btn.dataset.tagFilter || '';
    document.querySelectorAll('#desktopChatTagBar [data-tag-filter]').forEach(b => {
      b.classList.toggle('active', (b.dataset.tagFilter || '') === activeChatTagFilter);
    });
    renderChatList();
  });
  $('desktopChatTagSetter')?.addEventListener('click', async e => {
    const btn = e.target.closest('[data-set-chat-tag]');
    if (!btn || !state.chatId) return;
    const tag = btn.dataset.setChatTag || '';
    try {
      const updated = await api(`/v1/chats/${encodeURIComponent(state.chatId)}`, {
        method: 'PATCH',
        body: JSON.stringify({ tag }),
      });
      const target = state.chats.find(c => c.id === state.chatId);
      if (target) target.tag = updated?.tag ?? tag;
      if (state.chat) state.chat.tag = updated?.tag ?? tag;
      renderChatList();
      const label = tag && CHAT_TAG_META[tag] ? `${CHAT_TAG_META[tag].icon} ${CHAT_TAG_META[tag].label}` : '无标签';
      showToast(`已设为分类：${label}`, 1800);
    } catch (err) {
      showToast(`分类更新失败：${err.message}`);
    }
  });
  $('chatList').addEventListener('click', async e => {
    const pinBtn = e.target.closest('[data-pin-chat]');
    if (pinBtn) {
      e.stopPropagation();
      const cid = pinBtn.dataset.pinChat;
      const target = state.chats.find(c => c.id === cid);
      if (!target) return;
      try {
        const res = await api(`/v1/chats/${encodeURIComponent(cid)}`, {
          method: 'PATCH', body: JSON.stringify({ pinned: !target.pinned }),
        });
        target.pinned = Boolean(res.pinned);
        renderChatList();
        showToast(target.pinned ? `已置顶「${target.name}」` : `已取消置顶「${target.name}」`);
      } catch (err) {
        showToast(`操作失败：${err.message}`);
      }
      return;
    }
    const delBtn = e.target.closest('[data-del-chat]');
    if (delBtn) {
      e.stopPropagation();
      const cid = delBtn.dataset.delChat;
      const target = state.chats.find(c => c.id === cid);
      if (!target || !confirm(`确定删除对话「${target.name}」及其所有记录吗？`)) return;
      try {
        const res = await api(`/v1/chats/${encodeURIComponent(cid)}`, { method: 'DELETE' });
        state.chats = state.chats.filter(c => c.id !== cid);
        renderChatList();
        showToast(`已删除「${target.name}」`);
        if (state.chatId === cid && state.chats.length) {
          await selectChat(res.nextChatId || state.chats[0].id);
        }
      } catch (err) {
        showToast(`删除失败：${err.message}`);
      }
      return;
    }
    const btn = e.target.closest('[data-chat-id]');
    if (btn) void selectChat(btn.dataset.chatId);
  });
  $('partnerStrip').addEventListener('click', e => {
    const btn = e.target.closest('[data-quick-chat]');
    if (!btn) return;
    const targetId = btn.dataset.quickChat;
    if (state.chats.some(c => c.id === targetId)) void selectChat(targetId);
    else showToast('请先在群聊列表选择或新建私聊');
  });
  $('roleChipBar').addEventListener('click', e => {
    const chip = e.target.closest('[data-focus-role]');
    if (!chip) return;
    document.querySelector('.desktop-shell').classList.remove('inspector-closed');
    const card = document.querySelector(`[data-role-card="${CSS.escape(chip.dataset.focusRole)}"]`);
    card?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  });
  $('targetPills').addEventListener('click', e => {
    const btn = e.target.closest('[data-pick-target]');
    if (!btn) return;
    const val = btn.dataset.pickTarget;
    if (val === 'all') {
      state.selectedRoleIds = null;
    } else if (val === 'memo') {
      state.selectedRoleIds = [];
    } else {
      const current = getActiveTargetIds();
      if (state.selectedRoleIds === null) state.selectedRoleIds = [val];
      else if (current.includes(val)) state.selectedRoleIds = current.filter(id => id !== val);
      else state.selectedRoleIds = [...current, val];
      if (state.selectedRoleIds.length === state.roles.length) state.selectedRoleIds = null;
    }
    renderRoles();
  });
  $('emptyState').addEventListener('click', e => {
    const btn = e.target.closest('[data-prompt]');
    if (!btn) return;
    $('msgInput').value = btn.dataset.prompt;
    updateSendEnabled();
    void sendMessage();
  });
  // v3.22 Smart @Role Mention Autocomplete Popup (Desktop)
  const mentionState = { open: false, startIdx: -1, query: '', items: [], activeIdx: 0 };

  function closeMentionPopup() {
    mentionState.open = false;
    mentionState.items = [];
    mentionState.activeIdx = 0;
    const pop = $('mentionPopup');
    if (pop) { pop.classList.add('hidden'); pop.innerHTML = ''; }
  }

  function renderMentionPopup() {
    const pop = $('mentionPopup');
    if (!pop) return;
    if (!mentionState.open || !mentionState.items.length) {
      closeMentionPopup();
      return;
    }
    pop.classList.remove('hidden');
    pop.innerHTML = mentionState.items.map((item, idx) => `
      <button type="button" class="mention-item${idx === mentionState.activeIdx ? ' active' : ''}" role="option" aria-selected="${idx === mentionState.activeIdx}" data-mention-idx="${idx}">
        <span class="mention-avatar">${item.avatarHtml}</span>
        <span class="mention-name">${escapeHtml(item.label)}</span>
        <span class="mention-meta">${escapeHtml(item.meta)}</span>
      </button>
    `).join('');
  }

  function updateMentionSuggestions() {
    const input = $('msgInput');
    if (!input) return;
    const caret = typeof input.selectionStart === 'number' ? input.selectionStart : input.value.length;
    const before = input.value.slice(0, caret);
    const m = before.match(/(?:^|\s)@([^\s@]{0,24})$/);
    if (!m) { closeMentionPopup(); return; }
    const q = (m[1] || '').toLowerCase();
    const atPos = before.lastIndexOf('@');
    const allItem = {
      id: '__all__',
      label: '全体 AI',
      insertText: '@全体 ',
      meta: `全部 ${(state.roles || []).length} 位同时回复`,
      avatarHtml: '✦',
    };
    const roleItems = (state.roles || []).map(r => {
      const av = avatarFor(r);
      const modeTag = r.backendMode === 'api' ? 'API' : (r.backendMode === 'web' ? 'Web' : 'CLI');
      return {
        id: r.id,
        label: r.name,
        insertText: `@${r.name} `,
        meta: `${modeTag}${r.cliModel || r.apiModel ? ' · ' + (r.cliModel || r.apiModel) : ''}`,
        avatarHtml: av ? `<img src="${av}" alt="" />` : '🤖',
        searchKey: `${r.name} ${r.site || ''} ${r.cliCommand || ''}`.toLowerCase(),
      };
    });
    const matched = [];
    if (!q || '全体all'.includes(q)) matched.push(allItem);
    for (const ri of roleItems) {
      if (!q || ri.searchKey.includes(q)) matched.push(ri);
    }
    if (!matched.length) { closeMentionPopup(); return; }
    mentionState.open = true;
    mentionState.startIdx = atPos;
    mentionState.query = q;
    mentionState.items = matched;
    mentionState.activeIdx = Math.min(mentionState.activeIdx, matched.length - 1);
    renderMentionPopup();
  }

  function applyMentionSelection(idx) {
    const item = mentionState.items[idx];
    const input = $('msgInput');
    if (!item || !input) { closeMentionPopup(); return; }
    const caret = typeof input.selectionStart === 'number' ? input.selectionStart : input.value.length;
    const before = input.value.slice(0, mentionState.startIdx);
    const after = input.value.slice(caret);
    input.value = `${before}${item.insertText}${after}`;
    const nextPos = before.length + item.insertText.length;
    input.focus();
    try { input.setSelectionRange(nextPos, nextPos); } catch {}
    if (item.id === '__all__') {
      state.selectedRoleIds = null;
    } else if (Array.isArray(state.selectedRoleIds) && state.selectedRoleIds.length > 0) {
      if (!state.selectedRoleIds.includes(item.id)) state.selectedRoleIds = [...state.selectedRoleIds, item.id];
    } else {
      state.selectedRoleIds = [item.id];
    }
    renderRoles();
    if (state.chatId) localStorage.setItem(`xingyu_draft_${state.chatId}`, input.value);
    updateSendEnabled();
    closeMentionPopup();
  }

  $('mentionPopup')?.addEventListener('mousedown', e => {
    const btn = e.target.closest('[data-mention-idx]');
    if (!btn) return;
    e.preventDefault();
    applyMentionSelection(Number(btn.dataset.mentionIdx));
  });

  $('msgInput').addEventListener('input', () => {
    const el = $('msgInput');
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 160) + 'px';
    if (state.chatId) localStorage.setItem(`xingyu_draft_${state.chatId}`, el.value);
    updateSendEnabled();
    updateMentionSuggestions();
  });
  $('msgInput').addEventListener('keydown', e => {
    if (mentionState.open && mentionState.items.length) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        mentionState.activeIdx = (mentionState.activeIdx + 1) % mentionState.items.length;
        renderMentionPopup();
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        mentionState.activeIdx = (mentionState.activeIdx - 1 + mentionState.items.length) % mentionState.items.length;
        renderMentionPopup();
        return;
      }
      if ((e.key === 'Enter' || e.key === 'Tab') && !e.isComposing) {
        e.preventDefault();
        applyMentionSelection(mentionState.activeIdx);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        closeMentionPopup();
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      void sendMessage();
    }
  });
  document.addEventListener('click', e => {
    if (mentionState.open && !e.target.closest?.('#mentionPopup') && e.target !== $('msgInput')) {
      closeMentionPopup();
    }
  });
  $('msgInput').addEventListener('paste', e => {
    const files = Array.from(e.clipboardData?.files || []);
    if (files.length) {
      e.preventDefault();
      addUploadedFiles(files);
    }
  });
  const chatStage = document.querySelector('.chat-stage');
  const composerEl = document.querySelector('.composer');
  let dragDepth = 0;
  const setDragActive = (active) => {
    chatStage?.classList.toggle('drag-over', active);
    composerEl?.classList.toggle('drag-over', active);
  };
  const clearDragState = () => {
    dragDepth = 0;
    setDragActive(false);
  };
  window.addEventListener('dragenter', e => {
    if (!hasDraggedFiles(e)) return;
    e.preventDefault();
    dragDepth++;
    setDragActive(true);
  }, true);
  window.addEventListener('dragover', e => {
    if (!hasDraggedFiles(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    setDragActive(true);
  }, true);
  window.addEventListener('dragleave', e => {
    if (!dragDepth) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0 || (e.clientX <= 0 && e.clientY <= 0)) clearDragState();
  }, true);
  window.addEventListener('drop', async e => {
    if (!hasDraggedFiles(e) && !e.dataTransfer?.files?.length) return;
    e.preventDefault();
    e.stopPropagation();
    clearDragState();
    const files = await extractDroppedFilesAsync(e.dataTransfer);
    if (files.length) void addUploadedFiles(files);
  }, true);
  window.addEventListener('dragend', clearDragState, true);
  window.addEventListener('blur', clearDragState);
  $('btnSend').addEventListener('click', () => void sendMessage());
  const releaseTurnAnchorOnUserScroll = () => {
    if (state.anchorUserMsgId) {
      state.anchorUserMsgId = null;
    }
    if (scrollRaf) {
      cancelAnimationFrame(scrollRaf);
      scrollRaf = 0;
    }
  };
  $('timeline')?.addEventListener('wheel', releaseTurnAnchorOnUserScroll, { passive: true });
  $('timeline')?.addEventListener('touchstart', releaseTurnAnchorOnUserScroll, { passive: true });
  $('timeline')?.addEventListener('pointerdown', e => {
    if (e.target === $('timeline')) releaseTurnAnchorOnUserScroll();
  }, { passive: true });
  function updateLoadOlderUI() {
    const bar = $('loadOlderBar');
    const btn = $('btnLoadOlder');
    if (!bar || !btn) return;
    bar.classList.toggle('hidden', !state.hasMoreOlder);
    if (state.loadingOlder) {
      btn.textContent = '正在加载更早消息…';
      btn.disabled = true;
    } else {
      const remaining = Math.max(0, (state.totalMessageCount || 0) - state.messages.length);
      btn.textContent = remaining > 0 ? `↑ 加载更早消息（还有 ${remaining} 条）` : '↑ 加载更早消息';
      btn.disabled = false;
    }
  }

  async function loadOlderMessages() {
    if (!state.chatId || !state.hasMoreOlder || state.loadingOlder || state.oldestSeq <= 1) return;
    const targetChatId = state.chatId;
    state.loadingOlder = true;
    updateLoadOlderUI();
    const tl = $('timeline');
    const prevHeight = tl ? tl.scrollHeight : 0;
    const prevTop = tl ? tl.scrollTop : 0;
    try {
      const res = await api(`/v1/chats/${encodeURIComponent(targetChatId)}/messages?beforeSeq=${state.oldestSeq}&limit=80`);
      if (targetChatId !== state.chatId) return;
      const older = Array.isArray(res?.messages) ? res.messages : [];
      state.hasMoreOlder = Boolean(res?.hasMoreOlder);
      if (typeof res?.totalCount === 'number') state.totalMessageCount = res.totalCount;
      if (older.length) {
        const seen = new Set(state.messages.map(m => m.id));
        const fresh = older.filter(m => !seen.has(m.id));
        if (fresh.length) {
          state.messages = [...fresh, ...state.messages].sort((a, b) => (a.seq || 0) - (b.seq || 0));
          state.oldestSeq = Number(res?.oldestSeq) || state.messages[0]?.seq || state.oldestSeq;
          renderMessages(false);
          if (tl) {
            const delta = tl.scrollHeight - prevHeight;
            programmaticScrollUntil = Date.now() + 260;
            tl.scrollTop = prevTop + delta;
          }
        }
      } else {
        state.hasMoreOlder = false;
      }
    } catch (err) {
      showToast(`加载历史失败：${err.message}`);
    } finally {
      state.loadingOlder = false;
      updateLoadOlderUI();
    }
  }

  $('btnLoadOlder')?.addEventListener('click', () => void loadOlderMessages());

  $('timeline')?.addEventListener('scroll', () => {
    const tl = $('timeline');
    if (Date.now() > programmaticScrollUntil) {
      state.stickToBottom = !state.anchorUserMsgId && isNearBottom(tl);
      if (tl && tl.scrollTop < 120 && state.hasMoreOlder && !state.loadingOlder) {
        void loadOlderMessages();
      }
    }
    updateJumpBottomBtn();
  }, { passive: true });
  $('btnJumpBottom')?.addEventListener('click', () => {
    const jbtn = $('btnJumpBottom');
    const targetMsgId = jbtn?.dataset?.jumpMsgId;
    if (targetMsgId) {
      delete jbtn.dataset.jumpMsgId;
      jbtn.textContent = '↓ 回到底部';
      const node = $('messageList')?.querySelector(`[data-msg-id="${cssEscape(targetMsgId)}"]`);
      if (node) {
        node.scrollIntoView({ behavior: 'smooth', block: 'start' });
        jbtn.classList.add('hidden');
        return;
      }
    }
    scrollToBottom(true, true);
  });
  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(() => {
      if (state.anchorUserMsgId) applyTurnAnchor({ smooth: false });
      else if (state.stickToBottom) scrollToBottom(false);
      else updateJumpBottomBtn();
    });
    for (const node of [$('messageList'), $('typingRow'), document.querySelector('.composer'), $('timeline')]) {
      if (node) ro.observe(node);
    }
  }
  $('btnAttach').addEventListener('click', () => $('fileInput').click());
  $('btnVoiceInput')?.addEventListener('click', () => {
    if (voiceRec.recording) void stopVoiceRecording();
    else void startVoiceRecording();
  });
  $('btnVoiceStop')?.addEventListener('click', () => void stopVoiceRecording());
  $('btnVoiceCancel')?.addEventListener('click', () => cancelVoiceRecording());
  $('btnVoiceAutoSend')?.addEventListener('click', () => {
    state.voiceAutoSend = !state.voiceAutoSend;
    localStorage.setItem(STORAGE.voiceAutoSend, state.voiceAutoSend ? '1' : '0');
    updateVoiceToggleUI();
    showToast(state.voiceAutoSend ? '已开启：语音识别后自动发送' : '已切换：语音识别后先填入输入框');
  });
  $('btnTtsSpeed')?.addEventListener('click', () => {
    const idx = TTS_SPEEDS.indexOf(Number(state.ttsRate || 1));
    state.ttsRate = TTS_SPEEDS[(idx + 1) % TTS_SPEEDS.length];
    localStorage.setItem(STORAGE.ttsRate, String(state.ttsRate));
    if (activeAudio) {
      try { activeAudio.playbackRate = state.ttsRate; } catch {}
    }
    updateVoiceToggleUI();
    showToast(`🔊 语音朗读倍速已切换为 ${state.ttsRate}×`, 1800);
  });
  $('btnAutoSpeak')?.addEventListener('click', () => {
    state.autoSpeak = !state.autoSpeak;
    localStorage.setItem(STORAGE.autoSpeak, state.autoSpeak ? '1' : '0');
    if (!state.autoSpeak) stopSpeaking();
    updateVoiceToggleUI();
    showToast(state.autoSpeak ? '已开启 AI 回复自动语音播报' : '已关闭自动语音播报');
  });
  const searchFilters = { currentChat: false, starredOnly: false, hasAttachment: false, roleName: '' };

  function syncSearchFilterUI() {
    $('searchFilterCurrentChat')?.classList.toggle('active', searchFilters.currentChat);
    $('searchFilterStarred')?.classList.toggle('active', searchFilters.starredOnly);
    $('searchFilterAttachment')?.classList.toggle('active', searchFilters.hasAttachment);
    const sel = $('searchFilterRole');
    if (sel) sel.value = searchFilters.roleName;
  }

  function populateSearchRoleOptions() {
    const sel = $('searchFilterRole');
    if (!sel) return;
    const names = new Set();
    for (const r of (state.chat?.roles || [])) {
      if (r?.name) names.add(r.name);
    }
    for (const c of (state.chats || [])) {
      for (const r of (c?.roles || [])) {
        if (r?.name) names.add(r.name);
      }
    }
    const prev = searchFilters.roleName;
    sel.innerHTML = '<option value="">全部角色</option><option value="我">我（用户）</option>'
      + [...names].map(n => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`).join('');
    sel.value = (prev === '我' || names.has(prev)) ? prev : '';
    searchFilters.roleName = sel.value;
  }

  async function runGlobalSearch() {
    const q = $('globalSearchInput')?.value.trim() || '';
    const listEl = $('globalSearchResults');
    const statusEl = $('globalSearchStatus');
    const hasFilter = searchFilters.starredOnly || searchFilters.hasAttachment || Boolean(searchFilters.roleName);
    if (!q && !hasFilter) {
      statusEl?.classList.add('hidden');
      listEl.innerHTML = '<div class="search-empty-hint">输入关键词或启用上方筛选胶囊即可检索消息，点击结果直接跳转定位。</div>';
      return;
    }
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    if (searchFilters.currentChat && state.chatId) params.set('chatId', state.chatId);
    if (searchFilters.roleName) params.set('roleName', searchFilters.roleName);
    if (searchFilters.starredOnly) params.set('starredOnly', '1');
    if (searchFilters.hasAttachment) params.set('hasAttachment', '1');
    params.set('limit', '50');
    try {
      const res = await api(`/v1/search?${params.toString()}`);
      const items = res.results || [];
      if (statusEl) {
        statusEl.textContent = `找到 ${items.length} 条匹配消息`;
        statusEl.classList.remove('hidden');
      }
      if (!items.length) {
        const label = q ? `包含「${escapeHtml(q)}」` : '符合当前筛选条件';
        listEl.innerHTML = `<div class="search-empty-hint">未找到${label}的历史消息</div>`;
        return;
      }
      const hiSnippet = (snip) => {
        const esc = escapeHtml(snip || '');
        const escQ = escapeHtml(q).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return escQ ? esc.replace(new RegExp(escQ, 'gi'), m => `<mark class="xy-search-hit">${m}</mark>`) : esc;
      };
      listEl.innerHTML = items.map(it => {
        const dt = it.createdAt ? new Date(it.createdAt).toLocaleString([], { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
        const badges = [
          it.starred ? '<span class="search-badge star">★ 收藏</span>' : '',
          it.hasAttachment ? `<span class="search-badge attach">📎 ${it.attachmentCount || 1}</span>` : '',
        ].filter(Boolean).join('');
        return `
          <button type="button" class="search-result-item" data-jump-chat="${escapeHtml(it.chatId)}" data-jump-msg="${escapeHtml(it.messageId)}">
            <div class="search-result-meta">
              <span class="search-result-who">${escapeHtml(it.chatName)} · ${escapeHtml(it.roleName)} ${badges}</span>
              <span>${dt}</span>
            </div>
            <div class="search-result-snippet">${hiSnippet(it.snippet)}</div>
          </button>
        `;
      }).join('');
    } catch (err) {
      statusEl?.classList.add('hidden');
      listEl.innerHTML = `<div class="search-empty-hint">搜索失败：${escapeHtml(err.message)}</div>`;
    }
  }

  async function openGlobalSearch() {
    const dlg = $('searchDialog');
    if (!dlg) return;
    populateSearchRoleOptions();
    syncSearchFilterUI();
    if (!dlg.open) dlg.showModal();
    const input = $('globalSearchInput');
    if (input) {
      input.focus();
      input.select();
    }
    void runGlobalSearch();
  }

  let searchDebounce = null;
  $('btnGlobalSearch')?.addEventListener('click', () => void openGlobalSearch());
  $('btnCloseSearch')?.addEventListener('click', () => $('searchDialog')?.close());
  $('searchFilterBar')?.addEventListener('click', e => {
    const pill = e.target.closest('[data-sfilter]');
    if (!pill) return;
    const key = pill.dataset.sfilter;
    searchFilters[key] = !searchFilters[key];
    syncSearchFilterUI();
    void runGlobalSearch();
  });
  $('searchFilterRole')?.addEventListener('change', e => {
    searchFilters.roleName = e.target.value || '';
    void runGlobalSearch();
  });
  $('btnResetSearchFilters')?.addEventListener('click', () => {
    searchFilters.currentChat = false;
    searchFilters.starredOnly = false;
    searchFilters.hasAttachment = false;
    searchFilters.roleName = '';
    if ($('globalSearchInput')) $('globalSearchInput').value = '';
    syncSearchFilterUI();
    void runGlobalSearch();
  });
  $('globalSearchInput')?.addEventListener('input', () => {
    clearTimeout(searchDebounce);
    searchDebounce = setTimeout(() => void runGlobalSearch(), 160);
  });
  $('globalSearchResults')?.addEventListener('click', async e => {
    const item = e.target.closest('[data-jump-msg]');
    if (!item) return;
    const chatId = item.dataset.jumpChat;
    const msgId = item.dataset.jumpMsg;
    $('searchDialog')?.close();
    if (chatId && chatId !== state.chatId) await selectChat(chatId);
    let target = $('messageList')?.querySelector(`[data-msg-id="${cssEscape(msgId)}"]`);
    if (!target && state.hasMoreOlder) {
      let guard = 0;
      while (!target && state.hasMoreOlder && guard < 25) {
        guard += 1;
        await loadOlderMessages();
        target = $('messageList')?.querySelector(`[data-msg-id="${cssEscape(msgId)}"]`);
      }
    }
    if (target) {
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      target.classList.add('search-flash');
      setTimeout(() => target.classList.remove('search-flash'), 2000);
    }
  });
  // v3.19 Pinned Chat Context Note (Shared AI Knowledge Banner)
  function renderContextNoteBanner(openEditor = false) {
    const banner = $('contextNoteBanner');
    const summaryRow = $('contextNoteSummaryRow');
    const editor = $('contextNoteEditor');
    const preview = $('contextNotePreview');
    const input = $('contextNoteInput');
    const countEl = $('contextNoteCount');
    const topBtn = $('btnContextNote');
    if (!banner) return;
    const note = String(state.chat?.contextNote || '').trim();
    topBtn?.classList.toggle('active', Boolean(note));
    if (openEditor) {
      banner.classList.remove('hidden');
      summaryRow?.classList.add('hidden');
      editor?.classList.remove('hidden');
      if (input) {
        input.value = note;
        if (countEl) countEl.textContent = `${input.value.length} / 4000`;
        input.focus();
      }
      return;
    }
    editor?.classList.add('hidden');
    if (note) {
      banner.classList.remove('hidden');
      summaryRow?.classList.remove('hidden');
      if (preview) preview.textContent = note.replace(/\s+/g, ' ');
    } else {
      banner.classList.add('hidden');
    }
  }

  async function saveContextNoteValue(nextVal) {
    if (!state.chatId) return;
    const clean = String(nextVal ?? '').trim().slice(0, 4000);
    try {
      const updated = await api(`/v1/chats/${encodeURIComponent(state.chatId)}`, {
        method: 'PATCH',
        body: JSON.stringify({ contextNote: clean }),
      });
      const finalNote = updated?.contextNote ?? clean;
      if (state.chat) state.chat.contextNote = finalNote;
      const inList = state.chats.find(c => c.id === state.chatId);
      if (inList) inList.contextNote = finalNote;
      renderContextNoteBanner(false);
      showToast(finalNote ? '📌 已保存置顶项目背景，所有 AI 回答将自动遵循' : '已清空当前群聊项目背景', 2400);
    } catch (err) {
      showToast(`保存项目背景失败：${err.message}`);
    }
  }

  $('btnContextNote')?.addEventListener('click', () => {
    const isEditing = !$('contextNoteEditor')?.classList.contains('hidden');
    renderContextNoteBanner(!isEditing);
  });
  $('btnEditContextNote')?.addEventListener('click', () => renderContextNoteBanner(true));
  $('btnCancelContextNote')?.addEventListener('click', () => renderContextNoteBanner(false));
  $('contextNoteInput')?.addEventListener('input', () => {
    const len = ($('contextNoteInput')?.value || '').length;
    if ($('contextNoteCount')) $('contextNoteCount').textContent = `${len} / 4000`;
  });
  $('btnSaveContextNote')?.addEventListener('click', () => void saveContextNoteValue($('contextNoteInput')?.value || ''));
  $('btnClearContextNote')?.addEventListener('click', () => void saveContextNoteValue(''));

  $('btnTopicDivider')?.addEventListener('click', async () => {
    if (!state.chatId) return;
    try {
      const res = await api(`/v1/chats/${encodeURIComponent(state.chatId)}/topic`, { method: 'POST', body: JSON.stringify({ label: '新话题' }) });
      if (res?.message) upsertMessage(res.message);
      showToast('✂ 已开启新话题（AI 将从此分隔线之后开始读取上下文）', 2800);
    } catch (err) {
      showToast(`插入失败：${err.message}`);
    }
  });
  async function exportCurrentChat(format = 'md') {
    if (!state.chatId) return;
    const fmt = format === 'json' ? 'json' : (format === 'html' ? 'html' : 'md');
    try {
      const res = await fetch(`/v1/chats/${encodeURIComponent(state.chatId)}/export?format=${fmt}`, {
        headers: { Authorization: `Bearer ${state.token}` },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${(state.chat?.name || '星语对话').replace(/[\\/:*?"<>|]+/g, '_')}.${fmt}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      const label = fmt === 'json' ? 'JSON' : (fmt === 'html' ? '排版 HTML 归档' : 'Markdown');
      showToast(`📥 已导出当前对话为 ${label}`);
    } catch (err) {
      showToast(`导出失败：${err.message}`);
    }
  }

  $('btnExportChat')?.addEventListener('click', (e) => {
    void exportCurrentChat(e.shiftKey ? 'json' : 'md');
  });

  // v3.5 Incremental rev delta sync on reconnect / tab visibility restore
  let deltaSyncInFlight = false;
  async function syncDeltaSinceLastRev() {
    if (!state.token || !state.chatId || deltaSyncInFlight) return;
    deltaSyncInFlight = true;
    try {
      const delta = await api(`/v1/sync?sinceRev=${Number(state.lastRev) || 0}`);
      if (typeof delta?.rev === 'number' && delta.rev > state.lastRev) {
        state.lastRev = delta.rev;
        if (window.xingyuIdbCache) void window.xingyuIdbCache.saveRev(delta.rev);
      }
      if (Array.isArray(delta?.chats) && delta.chats.length) {
        let chatsDirty = false;
        for (const ch of delta.chats) {
          const existing = state.chats.find(c => c.id === ch.id);
          if (existing) {
            if (existing.name !== ch.name || Boolean(existing.pinned) !== Boolean(ch.pinned)) {
              existing.name = ch.name;
              existing.pinned = Boolean(ch.pinned);
              chatsDirty = true;
            }
          }
        }
        if (chatsDirty) renderChatList();
      }
      let msgChanged = false;
      if (Array.isArray(delta?.deletedMessageIds) && delta.deletedMessageIds.length) {
        for (const d of delta.deletedMessageIds) {
          if (d.chatId !== state.chatId) continue;
          const before = state.messages.length;
          state.messages = state.messages.filter(m => m.id !== d.id);
          if (state.messages.length !== before) msgChanged = true;
        }
      }
      if (Array.isArray(delta?.messages) && delta.messages.length) {
        for (const row of delta.messages) {
          if (row.chatId !== state.chatId) continue;
          if (row.gone) {
            const before = state.messages.length;
            state.messages = state.messages.filter(m => m.id !== row.id);
            if (state.messages.length !== before) msgChanged = true;
          } else {
            const idx = state.messages.findIndex(m => m.id === row.id);
            if (idx >= 0) {
              if (JSON.stringify(state.messages[idx]) !== JSON.stringify(row)) {
                state.messages[idx] = { ...state.messages[idx], ...row };
                msgChanged = true;
              }
            } else {
              state.messages.push(row);
              msgChanged = true;
            }
          }
        }
      }
      if (msgChanged) {
        state.messages.sort((a, b) => (a.seq || 0) - (b.seq || 0));
        renderMessages(false);
        if (window.xingyuIdbCache) void window.xingyuIdbCache.saveChatMessages(state.chatId, state.messages, state.roles);
      }
    } catch {
      // Quietly ignore transient offline resume errors
    } finally {
      deltaSyncInFlight = false;
    }
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.lastRev > 0) void syncDeltaSinceLastRev();
  });
  window.addEventListener('online', () => {
    if (state.lastRev > 0) void syncDeltaSinceLastRev();
  });

  async function forkCurrentChat(upToMessageId = '', name = '') {
    if (!state.chatId) return;
    try {
      const res = await api(`/v1/chats/${encodeURIComponent(state.chatId)}/fork`, {
        method: 'POST',
        body: JSON.stringify({ ...(upToMessageId ? { upToMessageId } : {}), ...(name ? { name } : {}) }),
      });
      const { chats } = await api('/v1/chats');
      state.chats = chats || state.chats;
      renderChatList();
      if (res?.id) await selectChat(res.id);
      showToast(`🔀 已分叉新会话「${res?.name || '分支'}」（保留 ${res?.copiedMessageCount ?? 0} 条上下文）`, 3200);
    } catch (err) {
      showToast(`分叉失败：${err.message}`);
    }
  }

  // v3.12 Multi-Model Side-by-Side Comparison Modal
  let activeCompareSourceId = '';
  function getTurnReplies(sourceId) {
    if (!sourceId) return [];
    return (state.messages || []).filter(m =>
      m.type === 'assistant' && m.status === 'received' &&
      (m.sourceMessageId === sourceId || (Array.isArray(m.sourceMessageIds) && m.sourceMessageIds.includes(sourceId)))
    );
  }
  function renderCompareModal(sourceId) {
    const dlg = $('compareDialog');
    const promptBox = $('comparePromptBox');
    const colsEl = $('compareColumns');
    if (!dlg || !promptBox || !colsEl) return;
    const replies = getTurnReplies(sourceId);
    if (replies.length < 2) {
      showToast('当前轮次少于 2 位 AI 回复，无法横向对比');
      return;
    }
    activeCompareSourceId = sourceId;
    const promptMsg = state.messages.find(m => m.id === sourceId);
    const titleEl = $('compareTitle');
    if (titleEl) titleEl.textContent = `⚖️ 多模型同题并排对比（${replies.length} 位 AI）`;
    promptBox.innerHTML = `<span class="compare-prompt-label">提问：</span><span>${escapeHtml((promptMsg?.content || '（附件提问）').slice(0, 260))}</span>`;

    const validElapsed = replies.map(r => r.elapsedMs).filter(v => typeof v === 'number' && v > 0);
    const minElapsed = validElapsed.length >= 2 ? Math.min(...validElapsed) : null;

    colsEl.innerHTML = replies.map(r => {
      const role = state.roles.find(x => x.id === r.roleId);
      const kind = siteKind(role?.site || r.roleName);
      const isFastest = minElapsed !== null && r.elapsedMs === minElapsed;
      const msLabel = typeof r.elapsedMs === 'number' && r.elapsedMs > 0
        ? (r.elapsedMs >= 1000 ? `${(r.elapsedMs / 1000).toFixed(1)}s` : `${r.elapsedMs}ms`)
        : '';
      const chars = typeof r.charCount === 'number' ? r.charCount : String(r.content || '').length;
      const metric = [msLabel, chars ? `${chars} 字` : ''].filter(Boolean).join(' · ');
      return `
        <article class="compare-card ${kind}">
          <header class="compare-card-head">
            <div class="compare-card-who">
              <img class="compare-avatar" src="${avatarFor(role || r.roleName)}" alt="" />
              <div class="compare-who-meta">
                <div class="compare-name-line">
                  <strong>${escapeHtml(r.roleName || 'AI')}</strong>
                  ${isFastest ? '<span class="compare-fast-badge">⚡ 最快</span>' : ''}
                </div>
                <div class="compare-sub-line">
                  ${r.provider ? `<span>${escapeHtml(r.provider)}</span>` : ''}
                  ${metric ? `<span class="msg-metric-tag">${escapeHtml(metric)}</span>` : ''}
                </div>
              </div>
            </div>
          </header>
          <div class="compare-card-body bubble">${renderMarkdown(r.content || '')}</div>
          <footer class="compare-card-foot">
            <button type="button" class="pill-btn subtle small ${r.starred ? 'starred' : ''}" data-cmp-star="${escapeHtml(r.id)}">${r.starred ? '★ 已收藏' : '☆ 收藏'}</button>
            <button type="button" class="pill-btn subtle small" data-cmp-copy="${escapeHtml(r.id)}">复制</button>
            <button type="button" class="pill-btn active small" data-cmp-fork="${escapeHtml(r.id)}">🔀 从此回答分叉</button>
          </footer>
        </article>
      `;
    }).join('');
    if (!dlg.open) dlg.showModal();
  }
  function openLatestCompareModal() {
    const msgs = state.messages || [];
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i];
      if (m.type === 'user' && getTurnReplies(m.id).length >= 2) {
        renderCompareModal(m.id);
        return;
      }
    }
    showToast('当前会话暂无同一提问下 >=2 位 AI 回复的轮次');
  }
  $('btnCloseCompare')?.addEventListener('click', () => $('compareDialog')?.close());
  $('compareColumns')?.addEventListener('click', async e => {
    const starBtn = e.target.closest('[data-cmp-star]');
    if (starBtn && state.chatId) {
      const mid = starBtn.dataset.cmpStar;
      try {
        const res = await api(`/v1/chats/${encodeURIComponent(state.chatId)}/messages/${encodeURIComponent(mid)}/star`, {
          method: 'POST', body: '{}',
        });
        if (res?.message) upsertMessage(res.message);
        if (activeCompareSourceId) renderCompareModal(activeCompareSourceId);
        showToast(res?.starred ? '⭐ 已加入收藏夹' : '已取消收藏', 1800);
      } catch (err) { showToast(`收藏失败：${err.message}`); }
      return;
    }
    const copyBtn = e.target.closest('[data-cmp-copy]');
    if (copyBtn) {
      const m = state.messages.find(x => x.id === copyBtn.dataset.cmpCopy);
      if (m) { await navigator.clipboard?.writeText(m.content || ''); showToast('已复制该模型回答'); }
      return;
    }
    const forkBtn = e.target.closest('[data-cmp-fork]');
    if (forkBtn) {
      const mid = forkBtn.dataset.cmpFork;
      $('compareDialog')?.close();
      await forkCurrentChat(mid);
    }
  });

  // v3.10 / v3.18 Shortcuts, Multi-AI Efficiency Analytics & Session Telemetry Dashboard
  async function renderSessionAndStorageStats() {
    const sessGrid = $('sessionStatsGrid');
    const roleBox = $('roleAnalyticsBox');
    const storGrid = $('storageStatsGrid');
    if (sessGrid) {
      const msgs = state.messages || [];
      const userCount = msgs.filter(m => m.type === 'user').length;
      const aiMsgs = msgs.filter(m => m.type === 'assistant' && m.status === 'received');
      const latencies = aiMsgs.map(m => m.elapsedMs).filter(v => typeof v === 'number' && v > 0);
      const avgMs = latencies.length ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length) : 0;
      const avgLabel = avgMs >= 1000 ? `${(avgMs / 1000).toFixed(1)}s` : (avgMs > 0 ? `${avgMs}ms` : '—');
      const totalChars = aiMsgs.reduce((acc, m) => acc + (typeof m.charCount === 'number' ? m.charCount : String(m.content || '').length), 0);
      const starredCount = msgs.filter(m => m.starred).length;
      const totalInRoom = Math.max(msgs.length, state.totalMessageCount || 0);
      sessGrid.innerHTML = [
        ['当前会话消息', `${totalInRoom} 条`],
        ['提问 / AI 回复', `${userCount} / ${aiMsgs.length}`],
        ['AI 平均响应耗时', avgLabel],
        ['AI 累计输出字数', `${totalChars.toLocaleString()} 字`],
        ['已收藏消息', `${starredCount} 条`],
        ['在线角色数', `${(state.roles || []).length} 位`],
      ].map(([k, v]) => `<div class="stat-card"><div class="stat-value">${escapeHtml(v)}</div><div class="stat-label">${escapeHtml(k)}</div></div>`).join('');
    }
    if (roleBox && state.chatId) {
      roleBox.innerHTML = '<div class="search-empty-hint" style="padding:8px;">正在汇总各模型响应效率…</div>';
      try {
        const an = await api(`/v1/chats/${encodeURIComponent(state.chatId)}/analytics`);
        const list = Array.isArray(an?.roles) ? an.roles : [];
        if (!list.length) {
          roleBox.innerHTML = '<div class="search-empty-hint" style="padding:8px;">暂无模型发言数据</div>';
        } else {
          const fastestId = an.fastestRole?.roleId || '';
          roleBox.innerHTML = list.map(r => {
            const lat = r.avgElapsedMs >= 1000 ? `${(r.avgElapsedMs / 1000).toFixed(1)}s` : (r.avgElapsedMs > 0 ? `${r.avgElapsedMs}ms` : '—');
            const pct = Math.max(r.replies > 0 ? 8 : 0, Math.min(100, Number(r.sharePct || 0)));
            return `
              <div class="analytics-role-row">
                <div class="analytics-role-top">
                  <span class="analytics-role-name">
                    <strong>${escapeHtml(r.roleName)}</strong>
                    ${r.roleId === fastestId ? '<span class="compare-fast-badge">⚡ 最快</span>' : ''}
                    ${r.starredReplies > 0 ? `<span class="search-badge star">★ ${r.starredReplies}</span>` : ''}
                  </span>
                  <span class="analytics-role-metrics">${r.replies} 回复 · 均耗 ${lat} · ${Number(r.totalChars || 0).toLocaleString()} 字</span>
                </div>
                <div class="analytics-bar-track"><div class="analytics-bar-fill" style="width:${pct}%"></div></div>
              </div>
            `;
          }).join('');
        }
      } catch {
        roleBox.innerHTML = '<div class="search-empty-hint" style="padding:8px;">无法获取角色统计</div>';
      }
    }
    if (storGrid) {
      const fmtSize = (n) => {
        const b = Number(n || 0);
        if (b >= 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(2)} MB`;
        if (b >= 1024) return `${(b / 1024).toFixed(1)} KB`;
        return `${b} B`;
      };
      storGrid.innerHTML = '<div class="stat-card"><div class="stat-value">读取中…</div><div class="stat-label">SQLite WAL</div></div>';
      const auditBox = $('storageAuditBanner');
      if (auditBox) auditBox.innerHTML = '<span class="audit-badge ok">🩺 检测中…</span><span class="audit-meta">正在运行 PRAGMA quick_check 与孤儿附件扫描…</span>';
      try {
        const [st, au] = await Promise.all([
          api('/v1/storage/stats'),
          api('/v1/storage/audit').catch(() => null),
        ]);
        const vaultLabel = st.vault?.mode === 'dpapi' ? 'DPAPI 加密' : 'AES-256-GCM';
        const bkCount = Array.isArray(st.backups) ? st.backups.length : 0;
        storGrid.innerHTML = [
          ['存储引擎', st.fts5 ? 'SQLite WAL + FTS5' : 'SQLite WAL'],
          ['密钥保护', vaultLabel],
          ['全库群聊 / 消息', `${st.chats || 0} / ${st.messages || 0}`],
          ['同步版本号', `rev #${st.rev || 0}`],
          ['30分撤销池', `${st.tombstones || 0} 条`],
          ['热备快照', `${bkCount} 份 (${st.lastBackupDate || '今日'})`],
        ].map(([k, v]) => `<div class="stat-card"><div class="stat-value">${escapeHtml(v)}</div><div class="stat-label">${escapeHtml(k)}</div></div>`).join('');
        if (auditBox && au) {
          const badge = au.integrityOk
            ? '<span class="audit-badge ok">✅ 数据库完整正常</span>'
            : '<span class="audit-badge warn">⚠️ 完整性告警</span>';
          const details = `库文件 ${fmtSize(au.totalDbBytes)}（WAL ${fmtSize(au.walBytes)} · 碎片 ${fmtSize(au.reclaimableDbBytes)}） · 附件 ${au.totalAttachmentCount || 0} 份（孤儿 ${au.orphanAttachmentCount || 0} 份 / ${fmtSize(au.orphanAttachmentBytes)}） · 过期墓碑 ${au.expiredTombstones || 0} 条`;
          auditBox.innerHTML = `${badge}<span class="audit-meta">${escapeHtml(details)}</span>`;
        }
      } catch {
        storGrid.innerHTML = '<div class="stat-card"><div class="stat-value">离线</div><div class="stat-label">无法读取存储状态</div></div>';
      }
    }
  }
  function setHelpStatsTab(tab = 'shortcuts') {
    const isStats = tab === 'stats';
    document.querySelectorAll('#helpStatsTabs [data-hs-tab]').forEach(b => {
      b.classList.toggle('active', b.dataset.hsTab === (isStats ? 'stats' : 'shortcuts'));
    });
    $('helpShortcutsPane')?.classList.toggle('hidden', isStats);
    $('helpStatsPane')?.classList.toggle('hidden', !isStats);
    if (isStats) void renderSessionAndStorageStats();
  }
  async function openHelpStats(tab = 'shortcuts') {
    const dlg = $('helpStatsDialog');
    if (dlg && !dlg.open) dlg.showModal();
    setHelpStatsTab(tab);
  }
  $('btnHelpStats')?.addEventListener('click', () => void openHelpStats('shortcuts'));
  $('btnCloseHelpStats')?.addEventListener('click', () => $('helpStatsDialog')?.close());
  $('helpStatsTabs')?.addEventListener('click', e => {
    const b = e.target.closest('[data-hs-tab]');
    if (b) setHelpStatsTab(b.dataset.hsTab);
  });
  $('btnCopyDiagnostics')?.addEventListener('click', async () => {
    try {
      const diag = await api('/v1/system/diagnostics');
      const md = diag?.markdown || JSON.stringify(diag, null, 2);
      try { await navigator.clipboard?.writeText(md); } catch {}
      showToast('📋 已复制系统脱敏诊断报告（零密钥泄露）', 2800);
    } catch (err) {
      showToast(`诊断报告获取失败：${err.message || '请稍后重试'}`);
    }
  });
  $('btnExportHtmlArchive')?.addEventListener('click', () => void exportCurrentChat('html'));
  $('btnImportChatJson')?.addEventListener('click', () => $('importChatInput')?.click());
  $('importChatInput')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const res = await api('/v1/chats/import', {
        method: 'POST',
        body: JSON.stringify(parsed),
      });
      const { chats } = await api('/v1/chats');
      state.chats = chats || state.chats;
      renderChatList();
      $('helpStatsDialog')?.close();
      if (res?.id) await selectChat(res.id);
      showToast(`📂 已导入会话「${res?.name || '导入对话'}」（${res?.importedMessageCount ?? 0} 条消息）`, 3200);
    } catch (err) {
      showToast(`导入失败：${err.message || '请确认是星语 v3 导出的 JSON 文件'}`, 4000);
    }
  });
  $('btnCleanupStorage')?.addEventListener('click', async () => {
    const btn = $('btnCleanupStorage');
    if (btn) btn.disabled = true;
    try {
      const res = await api('/v1/storage/cleanup', { method: 'POST', body: JSON.stringify({ vacuum: true, purgeTombstones: true, purgeOrphanAttachments: true }) });
      const freed = Number(res?.totalFreedBytes || 0);
      const freedLabel = freed >= 1024 * 1024 ? `${(freed / (1024 * 1024)).toFixed(2)} MB` : (freed >= 1024 ? `${(freed / 1024).toFixed(1)} KB` : `${freed} B`);
      showToast(`🧹 体检与 VACUUM 压缩完成：清理 ${res?.removedOrphanFiles || 0} 个孤儿附件、${res?.purgedTombstones || 0} 条过期墓碑，释放 ${freedLabel}`, 3800);
      await renderSessionAndStorageStats();
      void loadStorageStats();
    } catch (err) {
      showToast(`存储清理失败：${err.message || '请稍后重试'}`);
    } finally {
      if (btn) btn.disabled = false;
    }
  });
  $('btnQuickHotBackup')?.addEventListener('click', async () => {
    try {
      await api('/v1/storage/backup', { method: 'POST', body: '{}' });
      showToast('💾 SQLite 热备快照已生成');
      await renderSessionAndStorageStats();
      void loadStorageStats();
    } catch (err) {
      showToast(`备份失败：${err.message}`);
    }
  });

  // v3.6 Bookmarks Drawer
  let bookmarkScope = 'all';
  async function loadBookmarksList(scope = bookmarkScope) {
    bookmarkScope = scope;
    document.querySelectorAll('#bookmarkTabs [data-bm-scope]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.bmScope === scope);
    });
    const listEl = $('bookmarksResults');
    if (!listEl) return;
    listEl.innerHTML = '<div class="search-empty-hint">正在加载收藏消息…</div>';
    try {
      const qs = scope === 'current' && state.chatId ? `?chatId=${encodeURIComponent(state.chatId)}&limit=100` : '?limit=100';
      const res = await api(`/v1/bookmarks${qs}`);
      const items = res?.bookmarks || [];
      if (!items.length) {
        listEl.innerHTML = `<div class="search-empty-hint">${scope === 'current' ? '当前群聊暂无收藏消息。' : '暂无收藏消息，点击任意消息下方的「☆ 收藏」即可收入此处。'}</div>`;
        return;
      }
      listEl.innerHTML = items.map(it => {
        const dt = it.starredAt ? new Date(it.starredAt).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
        return `
          <div class="bookmark-row">
            <button type="button" class="search-result-item bookmark-jump-btn" data-bm-chat="${escapeHtml(it.chatId)}" data-bm-msg="${escapeHtml(it.messageId)}">
              <div class="search-result-meta">
                <span>★ ${escapeHtml(it.chatName)} · ${escapeHtml(it.roleName)}</span>
                <span>${escapeHtml(dt)}</span>
              </div>
              <div class="search-result-snippet">${escapeHtml(it.snippet || '（附件消息）')}</div>
            </button>
            <button type="button" class="bookmark-unstar-btn" data-unstar-chat="${escapeHtml(it.chatId)}" data-unstar-msg="${escapeHtml(it.messageId)}" title="取消收藏">×</button>
          </div>
        `;
      }).join('');
    } catch (err) {
      listEl.innerHTML = `<div class="search-empty-hint">加载收藏失败：${escapeHtml(err.message)}</div>`;
    }
  }
  async function openBookmarks(scope = 'all') {
    const dlg = $('bookmarksDialog');
    if (dlg && !dlg.open) dlg.showModal();
    await loadBookmarksList(scope);
  }
  $('btnBookmarks')?.addEventListener('click', () => void openBookmarks('all'));
  $('btnCloseBookmarks')?.addEventListener('click', () => $('bookmarksDialog')?.close());
  $('bookmarkTabs')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-bm-scope]');
    if (btn) void loadBookmarksList(btn.dataset.bmScope);
  });
  $('bookmarksResults')?.addEventListener('click', async (e) => {
    const unstar = e.target.closest('[data-unstar-msg]');
    if (unstar) {
      const cid = unstar.dataset.unstarChat;
      const mid = unstar.dataset.unstarMsg;
      try {
        const res = await api(`/v1/chats/${encodeURIComponent(cid)}/messages/${encodeURIComponent(mid)}/star`, {
          method: 'POST', body: JSON.stringify({ starred: false }),
        });
        if (cid === state.chatId && res?.message) upsertMessage(res.message);
        await loadBookmarksList(bookmarkScope);
        showToast('已取消收藏');
      } catch (err) {
        showToast(`操作失败：${err.message}`);
      }
      return;
    }
    const jump = e.target.closest('[data-bm-msg]');
    if (!jump) return;
    const chatId = jump.dataset.bmChat;
    const msgId = jump.dataset.bmMsg;
    $('bookmarksDialog')?.close();
    if (chatId && chatId !== state.chatId) await selectChat(chatId);
    let target = $('messageList')?.querySelector(`[data-msg-id="${cssEscape(msgId)}"]`);
    if (!target && state.hasMoreOlder) {
      let guard = 0;
      while (!target && state.hasMoreOlder && guard < 25) {
        guard += 1;
        await loadOlderMessages();
        target = $('messageList')?.querySelector(`[data-msg-id="${cssEscape(msgId)}"]`);
      }
    }
    if (target) {
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      target.classList.add('search-flash');
      setTimeout(() => target.classList.remove('search-flash'), 2000);
    }
  });

  // v3.14 SQLite-Persisted Prompt Templates Quick-Picker & Manager
  const DEFAULT_PROMPT_TEMPLATES = [
    { id: 'tpl-default-compare', icon: '🔍', title: '深度对比分析', text: '请从优缺点、适用场景和落地成本三个维度对比分析以下方案：\n', pinned: true },
    { id: 'tpl-default-review', icon: '🛠️', title: '代码审查清单', text: '请审查以下代码，指出潜在 Bug、边界条件、性能瓶颈与改进建议：\n', pinned: false },
    { id: 'tpl-default-summary', icon: '📝', title: '文档精炼总结', text: '请将以下内容提炼为核心结论、关键行动项和潜在风险：\n', pinned: false },
    { id: 'tpl-default-polish', icon: '🌐', title: '中英专业润色', text: '请将以下内容润色为更自然、专业、简洁的表达，并简述关键改动：\n', pinned: false },
    { id: 'tpl-default-debate', icon: '🧠', title: '多模型圆桌辩论', text: '请各位先独立给出不同视角的判断，再互相指出对方方案最容易忽略的风险：\n', pinned: false },
  ];
  let promptTemplates = [...DEFAULT_PROMPT_TEMPLATES];
  let editingTplId = null;

  function insertPromptTemplate(tpl) {
    if (!tpl) return;
    const input = $('msgInput');
    if (input) {
      input.value = input.value ? `${tpl.text}${input.value}` : tpl.text;
      input.style.height = 'auto';
      input.style.height = Math.min(input.scrollHeight, 160) + 'px';
      input.focus();
      updateSendEnabled();
    }
    showToast(`⚡ 已填入「${tpl.title}」模板`, 1800);
  }

  function renderPromptTemplatesMenu() {
    const tplMenu = $('promptTemplatesMenu');
    if (!tplMenu) return;
    const rows = promptTemplates.length
      ? promptTemplates.map(t => `
          <button type="button" class="prompt-tpl-item" data-tpl-id="${escapeHtml(t.id)}">
            <span class="prompt-tpl-icon">${escapeHtml(t.icon || '⚡')}</span>
            <span class="prompt-tpl-title">${t.pinned ? '📌 ' : ''}${escapeHtml(t.title)}</span>
          </button>
        `).join('')
      : '<div class="prompt-tpl-empty">暂无模板，点击下方新建</div>';
    tplMenu.innerHTML = `${rows}<div class="prompt-tpl-divider"></div><button type="button" class="prompt-tpl-item prompt-tpl-manage" id="btnOpenTemplatesMgr">⚙️ 管理 / 新建自定义模板…</button>`;
  }

  function renderTemplatesManagerList() {
    const list = $('templatesManagerList');
    if (!list) return;
    if (!promptTemplates.length) {
      list.innerHTML = '<div class="search-empty-hint">暂无提示词模板，请在上方表单新建一条常用提示词。</div>';
      return;
    }
    list.innerHTML = promptTemplates.map(t => `
      <div class="tpl-mgr-card" data-mgr-tpl="${escapeHtml(t.id)}">
        <div class="tpl-mgr-head">
          <div class="tpl-mgr-title">
            <span>${escapeHtml(t.icon || '⚡')}</span>
            <strong>${escapeHtml(t.title)}</strong>
            ${t.pinned ? '<span class="search-badge star">📌 置顶</span>' : ''}
          </div>
          <div class="tpl-mgr-btns">
            <button type="button" class="pill-btn subtle small" data-tpl-act="use">填入</button>
            <button type="button" class="pill-btn subtle small" data-tpl-act="pin">${t.pinned ? '取消置顶' : '📌 置顶'}</button>
            <button type="button" class="pill-btn subtle small" data-tpl-act="edit">编辑</button>
            <button type="button" class="pill-btn subtle small" data-tpl-act="del">删除</button>
          </div>
        </div>
        <div class="tpl-mgr-preview">${escapeHtml(t.text)}</div>
      </div>
    `).join('');
  }

  async function refreshPromptTemplates() {
    try {
      const res = await api('/v1/templates');
      if (Array.isArray(res?.templates)) {
        promptTemplates = res.templates;
      }
    } catch {}
    renderPromptTemplatesMenu();
    renderTemplatesManagerList();
  }

  function resetTplForm() {
    editingTplId = null;
    if ($('tplIconInput')) $('tplIconInput').value = '⚡';
    if ($('tplTitleInput')) $('tplTitleInput').value = '';
    if ($('tplTextInput')) $('tplTextInput').value = '';
    if ($('tplPinInput')) $('tplPinInput').checked = false;
    if ($('btnSaveTpl')) $('btnSaveTpl').textContent = '＋ 保存模板';
    $('btnCancelTplEdit')?.classList.add('hidden');
  }

  async function openTemplatesDialog() {
    const dlg = $('templatesDialog');
    if (!dlg) return;
    $('promptTemplatesMenu')?.classList.add('hidden');
    resetTplForm();
    await refreshPromptTemplates();
    if (!dlg.open) dlg.showModal();
    $('tplTitleInput')?.focus();
  }

  const tplMenu = $('promptTemplatesMenu');
  if (tplMenu) {
    renderPromptTemplatesMenu();
    $('btnPromptTemplates')?.addEventListener('click', async (e) => {
      e.stopPropagation();
      const willOpen = tplMenu.classList.contains('hidden');
      tplMenu.classList.toggle('hidden');
      if (willOpen) await refreshPromptTemplates();
    });
    tplMenu.addEventListener('click', (e) => {
      if (e.target.closest('#btnOpenTemplatesMgr')) {
        void openTemplatesDialog();
        return;
      }
      const btn = e.target.closest('[data-tpl-id]');
      if (!btn) return;
      const tpl = promptTemplates.find(t => t.id === btn.dataset.tplId);
      insertPromptTemplate(tpl);
      tplMenu.classList.add('hidden');
    });
    document.addEventListener('click', (e) => {
      if (!tplMenu.classList.contains('hidden') && !e.target.closest('.prompt-tpl-wrap')) {
        tplMenu.classList.add('hidden');
      }
    });
  }
  $('btnCloseTemplates')?.addEventListener('click', () => $('templatesDialog')?.close());
  $('btnCancelTplEdit')?.addEventListener('click', () => resetTplForm());
  $('templateEditForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const icon = ($('tplIconInput')?.value || '⚡').trim() || '⚡';
    const title = ($('tplTitleInput')?.value || '').trim();
    const text = ($('tplTextInput')?.value || '').trim();
    const pinned = Boolean($('tplPinInput')?.checked);
    if (!title || !text) { showToast('请填写模板名称与内容'); return; }
    try {
      const res = editingTplId
        ? await api(`/v1/templates/${encodeURIComponent(editingTplId)}`, { method: 'PATCH', body: JSON.stringify({ icon, title, text, pinned }) })
        : await api('/v1/templates', { method: 'POST', body: JSON.stringify({ icon, title, text, pinned }) });
      if (Array.isArray(res?.templates)) promptTemplates = res.templates;
      renderPromptTemplatesMenu();
      renderTemplatesManagerList();
      showToast(editingTplId ? `已更新模板「${title}」` : `已保存新模板「${title}」`);
      resetTplForm();
    } catch (err) {
      showToast(`保存失败：${err.message}`);
    }
  });
  $('templatesManagerList')?.addEventListener('click', async (e) => {
    const actBtn = e.target.closest('[data-tpl-act]');
    if (!actBtn) return;
    const card = actBtn.closest('[data-mgr-tpl]');
    const tid = card?.dataset?.mgrTpl;
    const tpl = promptTemplates.find(t => t.id === tid);
    if (!tpl) return;
    const act = actBtn.dataset.tplAct;
    if (act === 'use') {
      insertPromptTemplate(tpl);
      $('templatesDialog')?.close();
    } else if (act === 'pin') {
      try {
        const res = await api(`/v1/templates/${encodeURIComponent(tpl.id)}`, { method: 'PATCH', body: JSON.stringify({ pinned: !tpl.pinned }) });
        if (Array.isArray(res?.templates)) promptTemplates = res.templates;
        renderPromptTemplatesMenu();
        renderTemplatesManagerList();
      } catch (err) { showToast(`操作失败：${err.message}`); }
    } else if (act === 'edit') {
      editingTplId = tpl.id;
      if ($('tplIconInput')) $('tplIconInput').value = tpl.icon || '⚡';
      if ($('tplTitleInput')) $('tplTitleInput').value = tpl.title || '';
      if ($('tplTextInput')) $('tplTextInput').value = tpl.text || '';
      if ($('tplPinInput')) $('tplPinInput').checked = Boolean(tpl.pinned);
      if ($('btnSaveTpl')) $('btnSaveTpl').textContent = '💾 更新模板';
      $('btnCancelTplEdit')?.classList.remove('hidden');
      $('tplTitleInput')?.focus();
    } else if (act === 'del') {
      try {
        const res = await api(`/v1/templates/${encodeURIComponent(tpl.id)}`, { method: 'DELETE' });
        if (Array.isArray(res?.templates)) promptTemplates = res.templates;
        if (editingTplId === tpl.id) resetTplForm();
        renderPromptTemplatesMenu();
        renderTemplatesManagerList();
        showToast(`已删除模板「${tpl.title}」`);
      } catch (err) { showToast(`删除失败：${err.message}`); }
    }
  });

  let editingMsgId = null;
  async function submitEditedMessage(rerun = false) {
    if (!editingMsgId || !state.chatId) return;
    const content = $('editMsgTextarea')?.value?.trim() || '';
    if (!content) { showToast('消息内容不能为空'); return; }
    try {
      const res = await api(`/v1/chats/${encodeURIComponent(state.chatId)}/messages/${encodeURIComponent(editingMsgId)}`, {
        method: 'PATCH',
        body: JSON.stringify({ content, rerun }),
      });
      if (res?.message) upsertMessage(res.message);
      $('editMsgDialog')?.close();
      editingMsgId = null;
      showToast(rerun ? '已保存并重新提问 AI' : '已保存修改');
    } catch (err) {
      showToast(`编辑失败：${err.message}`);
    }
  }
  $('btnCloseEditMsg')?.addEventListener('click', () => $('editMsgDialog')?.close());
  $('btnCancelEditMsg')?.addEventListener('click', () => $('editMsgDialog')?.close());
  $('editMsgForm')?.addEventListener('submit', e => { e.preventDefault(); void submitEditedMessage(false); });
  $('btnSaveEditRerun')?.addEventListener('click', () => void submitEditedMessage(true));

  $('btnStopGen')?.addEventListener('click', async () => {
    if (!state.chatId) return;
    try {
      await api(`/v1/chats/${encodeURIComponent(state.chatId)}/stop`, { method: 'POST', body: '{}' });
      for (const r of state.roles) { if (r.state === 'thinking' || r.state === 'busy') r.state = 'ready'; }
      renderRoles();
      showToast('⏹ 已停止本轮 AI 生成');
    } catch (err) {
      showToast(`停止失败：${err.message}`);
    }
  });
  $('btnAddRoleOpen')?.addEventListener('click', () => {
    const sel = $('addRolePersonaPreset');
    if (sel) sel.innerHTML = personaOptionsHtml;
    $('addRoleDialog')?.showModal();
  });
  $('addRolePersonaPreset')?.addEventListener('change', e => {
    const preset = PERSONA_PRESETS.find(p => p.id === e.target.value);
    if (preset && $('addRolePrompt')) {
      $('addRolePrompt').value = preset.systemPrompt;
      if ($('addRoleName') && !$('addRoleName').value.trim()) $('addRoleName').value = preset.name;
    }
  });
  $('roleCards')?.addEventListener('change', e => {
    const sel = e.target.closest('.f-persona-preset');
    if (!sel) return;
    const preset = PERSONA_PRESETS.find(p => p.id === sel.value);
    const card = sel.closest('[data-role-card]');
    if (preset && card) {
      const ta = card.querySelector('.f-sys-prompt');
      if (ta) ta.value = preset.systemPrompt;
      showToast(`已填入「${preset.icon} ${preset.name}」人设，点「保存切换」生效`, 2400);
    }
  });
  $('desktopTeamPresetBar')?.addEventListener('click', async e => {
    const btn = e.target.closest('[data-team-preset]');
    if (!btn || !state.chatId) return;
    const teamId = btn.dataset.teamPreset;
    btn.disabled = true;
    try {
      const res = await api(`/v1/chats/${encodeURIComponent(state.chatId)}/roles/batch-personas`, {
        method: 'POST',
        body: JSON.stringify({ teamId }),
      });
      if (Array.isArray(res?.roles)) {
        state.roles = res.roles;
        renderRoles();
        renderRoleCards();
      }
      showToast(`🎭 已一键应用「${btn.textContent.trim()}」（更新 ${res?.updatedCount ?? 0} 位角色）`, 2600);
    } catch (err) {
      showToast(`编队应用失败：${err.message}`);
    } finally {
      btn.disabled = false;
    }
  });
  $('btnCloseAddRole')?.addEventListener('click', () => $('addRoleDialog')?.close());
  $('btnCancelAddRole')?.addEventListener('click', () => $('addRoleDialog')?.close());
  $('addRoleForm')?.addEventListener('submit', async e => {
    e.preventDefault();
    if (!state.chatId) return;
    const name = $('addRoleName')?.value?.trim();
    if (!name) return;
    try {
      const created = await api(`/v1/chats/${encodeURIComponent(state.chatId)}/roles`, {
        method: 'POST',
        body: JSON.stringify({
          name,
          site: $('addRoleSite')?.value || 'chatgpt',
          backendMode: $('addRoleMode')?.value || 'cli',
          systemPrompt: $('addRolePrompt')?.value?.trim() || '',
        }),
      });
      if (created?.id) {
        state.roles.push(created);
        renderRoles();
        renderRoleCards();
      }
      $('addRoleForm').reset();
      $('addRoleDialog')?.close();
      showToast(`🤖 已添加角色「${name}」`);
    } catch (err) {
      showToast(`添加角色失败：${err.message}`);
    }
  });

  $('btnHotBackup')?.addEventListener('click', async () => {
    try {
      const res = await api('/v1/storage/backup', { method: 'POST', body: '{}' });
      await loadStorageStats();
      showToast(res.ok ? `💾 热备成功 (${res.date || '今日'})` : '内存模式无需备份', 3000);
    } catch (err) {
      showToast(`热备失败：${err.message}`);
    }
  });
  $('palettePills')?.addEventListener('click', e => {
    const b = e.target.closest('[data-palette]');
    if (b) applyPalette(b.dataset.palette);
  });

  document.addEventListener('keydown', e => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key === '/') {
      e.preventDefault();
      void openHelpStats('shortcuts');
      return;
    }
    if (!mod && !e.altKey && e.key === '?') {
      const tag = (document.activeElement?.tagName || '').toLowerCase();
      if (tag !== 'input' && tag !== 'textarea' && !document.activeElement?.isContentEditable) {
        e.preventDefault();
        void openHelpStats('shortcuts');
        return;
      }
    }
    if (mod && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      void openGlobalSearch();
      return;
    }
    if (mod && e.key.toLowerCase() === 'b') {
      e.preventDefault();
      document.querySelector('.desktop-shell')?.classList.toggle('sidebar-collapsed');
      return;
    }
    if (mod && e.key === ',') {
      e.preventDefault();
      document.querySelector('.desktop-shell')?.classList.toggle('inspector-closed');
      return;
    }
    if (mod && e.key.toLowerCase() === 'n') {
      e.preventDefault();
      $('newGroupDialog')?.showModal();
      return;
    }
    if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyV') {
      e.preventDefault();
      if (voiceRec.recording) void stopVoiceRecording();
      else void startVoiceRecording();
      return;
    }
    if (voiceRec.recording) {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        void stopVoiceRecording();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        cancelVoiceRecording();
      }
    }
  });
  updateVoiceToggleUI();
  $('fileInput').addEventListener('change', e => { addUploadedFiles(e.target.files); e.target.value = ''; });
  $('draftImages').addEventListener('click', e => {
    const imgBtn = e.target.closest('[data-rm-img]');
    if (imgBtn) {
      state.draftImages.splice(Number(imgBtn.dataset.rmImg), 1);
      renderDraftImages();
      updateSendEnabled();
      return;
    }
    const fileBtn = e.target.closest('[data-rm-file]');
    if (fileBtn) {
      state.draftFiles.splice(Number(fileBtn.dataset.rmFile), 1);
      renderDraftImages();
      updateSendEnabled();
    }
  });
  $('btnCancelReply').addEventListener('click', () => { state.replyTo = null; $('replyBar').classList.add('hidden'); });
  // v3.20 Multi-Select Batch Operations (Merge Copy / Batch Star / Batch Soft-Delete + Undo)
  let batchMode = false;
  const batchSelectedIds = new Set();

  function syncBatchUI() {
    $('btnBatchSelect')?.classList.toggle('active', batchMode);
    $('messageList')?.classList.toggle('batch-mode', batchMode);
    $('batchActionBar')?.classList.toggle('hidden', !batchMode);
    if ($('batchSelectCount')) $('batchSelectCount').textContent = `已选 ${batchSelectedIds.size} 条`;
    document.querySelectorAll('#messageList .msg-row[data-msg-id]').forEach(row => {
      row.classList.toggle('batch-selected', batchMode && batchSelectedIds.has(row.dataset.msgId));
    });
  }

  function setBatchMode(next) {
    batchMode = Boolean(next);
    if (!batchMode) batchSelectedIds.clear();
    syncBatchUI();
  }

  $('btnBatchSelect')?.addEventListener('click', () => setBatchMode(!batchMode));
  $('btnBatchDone')?.addEventListener('click', () => setBatchMode(false));
  $('btnBatchClear')?.addEventListener('click', () => { batchSelectedIds.clear(); syncBatchUI(); });
  $('btnBatchSelectAll')?.addEventListener('click', () => {
    for (const m of state.messages) {
      if (m && m.type !== 'topic' && !(m.type === 'assistant' && m.status === 'pending')) {
        batchSelectedIds.add(m.id);
      }
    }
    syncBatchUI();
  });
  $('btnBatchCopy')?.addEventListener('click', async () => {
    const picked = state.messages.filter(m => batchSelectedIds.has(m.id));
    if (!picked.length) { showToast('请先勾选至少 1 条消息'); return; }
    const text = picked.map(m => {
      const who = m.type === 'user' ? '我' : (m.roleName || 'AI');
      return `**${who}**\n${String(m.content || '').trim()}`;
    }).join('\n\n---\n\n');
    try {
      await navigator.clipboard?.writeText(text);
      showToast(`📋 已合并复制 ${picked.length} 条消息为 Markdown`, 2200);
      setBatchMode(false);
    } catch {
      showToast('剪贴板写入失败');
    }
  });
  $('btnBatchStar')?.addEventListener('click', async () => {
    const ids = [...batchSelectedIds];
    if (!ids.length || !state.chatId) { showToast('请先勾选至少 1 条消息'); return; }
    try {
      const res = await api(`/v1/chats/${encodeURIComponent(state.chatId)}/messages/batch`, {
        method: 'POST',
        body: JSON.stringify({ action: 'star', messageIds: ids }),
      });
      for (const m of (res?.updatedMessages || [])) upsertMessage(m);
      showToast(`⭐ 已批量收藏 ${res?.affectedIds?.length || 0} 条消息`, 2200);
      setBatchMode(false);
    } catch (err) {
      showToast(`批量收藏失败：${err.message}`);
    }
  });
  $('btnBatchDelete')?.addEventListener('click', async () => {
    const ids = [...batchSelectedIds];
    if (!ids.length || !state.chatId) { showToast('请先勾选至少 1 条消息'); return; }
    const targetChatId = state.chatId;
    try {
      const res = await api(`/v1/chats/${encodeURIComponent(targetChatId)}/messages/batch`, {
        method: 'POST',
        body: JSON.stringify({ action: 'delete', messageIds: ids }),
      });
      const removed = new Set(res?.removedIds || ids);
      state.messages = state.messages.filter(m => !removed.has(m.id));
      setBatchMode(false);
      renderMessages(false);
      showToast(`🗑️ 已批量删除 ${removed.size} 条消息（30 分钟内可撤销）`, 6500, {
        label: '撤销全部',
        onClick: async () => {
          try {
            const restored = await api(`/v1/chats/${encodeURIComponent(targetChatId)}/messages/batch`, {
              method: 'POST',
              body: JSON.stringify({ action: 'restore', messageIds: [...removed] }),
            });
            if (state.chatId === targetChatId) {
              for (const m of (restored?.restoredMessages || [])) upsertMessage(m);
            }
            showToast(`已恢复 ${restored?.affectedIds?.length || 0} 条消息`);
          } catch (err) {
            showToast(`撤销失败：${err.message}`);
          }
        },
      });
    } catch (err) {
      showToast(`批量删除失败：${err.message}`);
    }
  });

  $('messageList').addEventListener('click', async e => {
    if (batchMode) {
      const row = e.target.closest('.msg-row[data-msg-id]');
      if (row && !row.classList.contains('topic-divider')) {
        e.preventDefault();
        e.stopPropagation();
        const mid = row.dataset.msgId;
        if (batchSelectedIds.has(mid)) batchSelectedIds.delete(mid);
        else batchSelectedIds.add(mid);
        syncBatchUI();
        return;
      }
    }
    const codeToggleBtn = e.target.closest('[data-toggle-code]');
    if (codeToggleBtn) {
      const wrap = codeToggleBtn.closest('.xy-code-wrap');
      if (wrap) {
        const collapsed = wrap.classList.toggle('xy-code-collapsed');
        const lines = Number(wrap.dataset.codeLines || 0);
        const topBtn = wrap.querySelector('.xy-code-toggle');
        if (topBtn) {
          topBtn.textContent = collapsed ? `展开 (${lines} 行)` : '折叠';
          topBtn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
        }
      }
      return;
    }
    const jumpQuoteBtn = e.target.closest('[data-jump-quote]');
    if (jumpQuoteBtn) {
      const targetId = jumpQuoteBtn.dataset.jumpQuote;
      if (targetId) {
        let target = $('messageList')?.querySelector(`[data-msg-id="${cssEscape(targetId)}"]`);
        if (!target && state.hasMoreOlder) {
          let guard = 0;
          while (!target && state.hasMoreOlder && guard < 25) {
            guard += 1;
            await loadOlderMessages();
            target = $('messageList')?.querySelector(`[data-msg-id="${cssEscape(targetId)}"]`);
          }
        }
        if (target) {
          target.scrollIntoView({ behavior: 'smooth', block: 'center' });
          target.classList.add('search-flash');
          setTimeout(() => target.classList.remove('search-flash'), 2000);
        } else {
          showToast('原被引用消息已被清空或删除');
        }
      }
      return;
    }
    const codeCopyBtn = e.target.closest('.xy-code-copy');
    if (codeCopyBtn) {
      const pre = codeCopyBtn.closest('.xy-code-wrap')?.querySelector('pre code');
      if (pre) {
        await navigator.clipboard?.writeText(pre.textContent || '');
        codeCopyBtn.textContent = '已复制';
        setTimeout(() => { codeCopyBtn.textContent = '复制'; }, 1400);
      }
      return;
    }
    const tsBtn = e.target.closest('.xy-ts-pill');
    if (tsBtn) {
      await navigator.clipboard?.writeText(tsBtn.textContent || '');
      showToast(`已复制时间戳 ${tsBtn.textContent}`);
      return;
    }
    const dlBtn = e.target.closest('[data-download-att]');
    if (dlBtn) {
      void downloadAttachmentFile(dlBtn.dataset.downloadAtt, dlBtn.dataset.fileName);
      return;
    }
    const speakId = e.target.closest('[data-speak]')?.dataset.speak;
    if (speakId) {
      void speakMessage(speakId, false);
      return;
    }
    const compareId = e.target.closest('[data-compare]')?.dataset.compare;
    if (compareId) {
      renderCompareModal(compareId);
      return;
    }
    const starId = e.target.closest('[data-star]')?.dataset.star;
    if (starId && state.chatId) {
      try {
        const res = await api(`/v1/chats/${encodeURIComponent(state.chatId)}/messages/${encodeURIComponent(starId)}/star`, {
          method: 'POST', body: '{}',
        });
        if (res?.message) upsertMessage(res.message);
        if (typeof res?.rev === 'number' && res.rev > state.lastRev) state.lastRev = res.rev;
        showToast(res?.starred ? '⭐ 已加入收藏夹' : '已取消收藏', 2000);
      } catch (err) {
        showToast(`收藏失败：${err.message}`);
      }
      return;
    }
    const forkId = e.target.closest('[data-fork]')?.dataset.fork;
    if (forkId && state.chatId) {
      void forkCurrentChat(forkId);
      return;
    }
    const copyId = e.target.closest('[data-copy]')?.dataset.copy;
    if (copyId) {
      const m = state.messages.find(x => x.id === copyId);
      if (m) { await navigator.clipboard?.writeText(m.content || ''); showToast('已复制'); }
      return;
    }
    const quoteId = e.target.closest('[data-quote]')?.dataset.quote;
    if (quoteId) {
      const m = state.messages.find(x => x.id === quoteId);
      if (m) {
        state.replyTo = m;
        $('replyPreview').textContent = `引用 ${m.type === 'user' ? '我' : (m.roleName || '伙伴')}：${(m.content || '').slice(0, 60)}`;
        $('replyBar').classList.remove('hidden');
        $('msgInput').focus();
      }
      return;
    }
    const editId = e.target.closest('[data-edit]')?.dataset.edit;
    if (editId) {
      const m = state.messages.find(x => x.id === editId);
      if (m) {
        editingMsgId = editId;
        const ta = $('editMsgTextarea');
        if (ta) ta.value = m.content || '';
        $('editMsgDialog')?.showModal();
        ta?.focus();
      }
      return;
    }
    const retryId = e.target.closest('[data-retry]')?.dataset.retry;
    if (retryId) {
      const m = state.messages.find(x => x.id === retryId);
      if (m?.roleId) {
        await api(`/v1/chats/${encodeURIComponent(state.chatId)}/roles/${encodeURIComponent(m.roleId)}/retry`, {
          method: 'POST', body: JSON.stringify({ messageId: m.id }),
        });
        showToast('已重新发起生成');
      }
      return;
    }
    const delId = e.target.closest('[data-delete]')?.dataset.delete;
    if (delId) {
      const m = state.messages.find(x => x.id === delId);
      const label = m?.type === 'user' ? '撤回' : '删除';
      try {
        const res = await api(`/v1/chats/${encodeURIComponent(state.chatId)}/messages/${encodeURIComponent(delId)}`, {
          method: 'DELETE',
        });
        const removed = new Set(Array.isArray(res?.removedIds) && res.removedIds.length ? res.removedIds : [delId]);
        if (state.speakingMsgId && removed.has(state.speakingMsgId)) stopSpeaking();
        if (state.replyTo && removed.has(state.replyTo.id)) { state.replyTo = null; $('replyBar').classList.add('hidden'); }
        state.messages = state.messages.filter(x => !removed.has(x.id));
        renderMessages(false);
        const restoreChatId = state.chatId;
        showToast(`已${label}（30 分钟内可撤销）`, 6500, {
          label: '撤销',
          onClick: async () => {
            try {
              const restored = await api(`/v1/chats/${encodeURIComponent(restoreChatId)}/messages/${encodeURIComponent(delId)}/restore`, {
                method: 'POST', body: '{}',
              });
              if (restored?.message) upsertMessage(restored.message);
              showToast('已恢复消息');
            } catch (rErr) {
              showToast(`撤销失败：${rErr.message}`);
            }
          },
        });
      } catch (err) {
        showToast(`${label}失败：${err.message || '请稍后重试'}`);
      }
    }
  });

  // Inspector events
  $('btnRedetect').addEventListener('click', async () => {
    state.detected = await api('/v1/backends/detect?force=1');
    renderDetect();
    showToast('已刷新本机 CLI 检测');
  });
  $('renameChatForm').addEventListener('submit', async e => {
    e.preventDefault();
    const name = $('renameInput').value.trim();
    if (!name || !state.chatId) return;
    await api(`/v1/chats/${encodeURIComponent(state.chatId)}`, { method: 'PATCH', body: JSON.stringify({ name }) });
    showToast('已保存群聊名称');
  });
  $('fontPills').addEventListener('click', e => { const b = e.target.closest('[data-font]'); if (b) applyFont(b.dataset.font); });
  $('sizePills').addEventListener('click', e => { const b = e.target.closest('[data-size]'); if (b) applyFontSize(b.dataset.size); });
  document.addEventListener('keydown', e => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
    const order = ['sm', 'md', 'lg', 'xl'];
    const cur = document.documentElement.dataset.fontSize || 'md';
    const idx = Math.max(0, order.indexOf(cur));
    if (e.key === '=' || e.key === '+') {
      e.preventDefault();
      const next = order[Math.min(order.length - 1, idx + 1)];
      applyFontSize(next);
      showToast(`字号已调整：${next.toUpperCase()}`, 1200);
    } else if (e.key === '-') {
      e.preventDefault();
      const next = order[Math.max(0, idx - 1)];
      applyFontSize(next);
      showToast(`字号已调整：${next.toUpperCase()}`, 1200);
    } else if (e.key === '0') {
      e.preventDefault();
      applyFontSize('md');
      showToast('字号已重置为标准', 1200);
    }
  });

  $('roleCards').addEventListener('click', async e => {
    const card = e.target.closest('[data-role-card]');
    if (!card) return;
    const roleId = card.dataset.roleCard;
    const modeBtn = e.target.closest('[data-mode]');
    if (modeBtn) {
      const mode = modeBtn.dataset.mode;
      card.querySelector('.f-mode').value = mode;
      card.querySelectorAll('[data-mode]').forEach(b => b.classList.toggle('active', b === modeBtn));
      card.querySelectorAll('[data-panel]').forEach(p => p.classList.toggle('hidden', p.dataset.panel !== mode));
      return;
    }
    const presetBtn = e.target.closest('[data-preset]');
    if (presetBtn) {
      const map = {
        openai: ['https://api.openai.com/v1', 'gpt-4.1-mini'],
        gemini: ['https://generativelanguage.googleapis.com', 'gemini-2.5-flash'],
        deepseek: ['https://api.deepseek.com/v1', 'deepseek-chat'],
        ollama: ['http://127.0.0.1:11434/v1', 'deepseek-r1:latest'],
        lms: ['http://127.0.0.1:1234/v1', 'deepseek-r1'],
      };
      const pair = map[presetBtn.dataset.preset];
      if (pair) {
        card.querySelector('.f-api-url').value = pair[0];
        card.querySelector('.f-api-model').value = pair[1];
      }
      return;
    }
    if (e.target.closest('.btn-test-role')) {
      const f = collectRoleForm(card);
      const out = card.querySelector('[data-test-msg]');
      out.className = 'test-msg';
      out.textContent = '检测中…';
      try {
        const res = await api('/v1/backends/test', {
          method: 'POST',
          body: JSON.stringify({
            provider: f.site, backendMode: f.backendMode, cliCommand: f.cliCommand, cliModel: f.cliModel,
            apiBaseUrl: f.apiBaseUrl, apiKey: f.apiKey, apiModel: f.apiModel,
          }),
        });
        out.className = `test-msg ${res.ok ? 'ok' : 'err'}`;
        out.textContent = res.message;
      } catch (err) {
        out.className = 'test-msg err';
        out.textContent = err.message;
      }
      return;
    }
    if (e.target.closest('.btn-del-role')) {
      const targetRole = state.roles.find(r => r.id === roleId);
      if (!targetRole || !confirm(`确定从当前群聊移除「${targetRole.name}」？`)) return;
      try {
        await api(`/v1/chats/${encodeURIComponent(state.chatId)}/roles/${encodeURIComponent(roleId)}`, { method: 'DELETE' });
        state.roles = state.roles.filter(r => r.id !== roleId);
        if (Array.isArray(state.selectedRoleIds)) {
          state.selectedRoleIds = state.selectedRoleIds.filter(id => id !== roleId);
        }
        renderRoles();
        renderRoleCards();
        showToast(`已移除角色「${targetRole.name}」`);
      } catch (err) {
        showToast(`移除失败：${err.message}`);
      }
      return;
    }
    if (e.target.closest('.btn-save-role')) {
      const f = collectRoleForm(card);
      const siteBinding = f.webUrl ? { url: f.webUrl, mode: /\/c\/|\/app\//.test(f.webUrl) ? 'conversation' : 'entry' } : null;
      const updated = await api(`/v1/chats/${encodeURIComponent(state.chatId)}/roles/${encodeURIComponent(roleId)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: f.name, site: f.site, backendMode: f.backendMode, cliCommand: f.cliCommand, cliModel: f.cliModel,
          cliArgs: f.cliArgs, apiBaseUrl: f.apiBaseUrl, apiKey: f.apiKey || '__UNCHANGED__', apiModel: f.apiModel,
          systemPrompt: f.systemPrompt, promptMode: 'relay', siteBinding,
        }),
      });
      const idx = state.roles.findIndex(r => r.id === roleId);
      if (idx >= 0) state.roles[idx] = { ...state.roles[idx], ...updated };
      renderRoles();
      renderRoleCards();
      showToast(`已切换 ${updated.name} → ${modeLabel(updated)}`);
    }
  });

  $('roleCards').addEventListener('change', e => {
    const card = e.target.closest('[data-role-card]');
    if (!card) return;
    if (e.target.classList.contains('f-cli-sel')) {
      card.querySelector('[data-custom-wrap]')?.classList.toggle('hidden', e.target.value !== 'custom');
    }
    if (e.target.classList.contains('f-site')) {
      const r = state.roles.find(x => x.id === card.dataset.roleCard);
      if (r) { r.site = e.target.value; renderRoleCards(); }
    }
  });

  // Modals
  $('btnMobilePair').addEventListener('click', async () => {
    try {
      const info = await api('/v1/connection-info');
      const mobileLinks = [...(info.lanUrls || []), info.localUrl].filter(Boolean);
      const desktopLinks = [...(info.desktopLanUrls || [])].filter(Boolean);
      const renderRows = links => links.map(url => `
        <div class="pair-row">
          <code>${escapeHtml(url)}</code>
          <button type="button" class="pill-btn small active" data-copy-link="${escapeHtml(url)}">复制</button>
        </div>
      `).join('');
      $('pairLinks').innerHTML =
        `<div class="pair-section-label">📱 手机端（iPhone / Android / Safari）</div>` +
        renderRows(mobileLinks) +
        (desktopLinks.length
          ? `<div class="pair-section-label">💻 Mac 客户端远程连接地址（填入「主机切换」）</div>` + renderRows(desktopLinks)
          : '');
      $('pairDialog').showModal();
    } catch (err) {
      showToast('获取配对链接失败：' + err.message);
    }
  });
  $('pairLinks').addEventListener('click', async e => {
    const btn = e.target.closest('[data-copy-link]');
    if (!btn) return;
    await navigator.clipboard?.writeText(btn.dataset.copyLink);
    showToast('已复制连接链接');
  });
  $('btnClosePair').addEventListener('click', () => $('pairDialog').close());

  // Push update & sync controls
  $('btnSyncReload')?.addEventListener('click', () => void syncAndReloadUI());
  $('btnDismissUpdate')?.addEventListener('click', () => $('updateBanner')?.classList.add('hidden'));
  async function triggerShellSync() {
    if (!window.xingyuDesktop?.syncClientUpdate) return;
    showToast('正在同步本机客户端壳与图标…', 4000);
    const res = await window.xingyuDesktop.syncClientUpdate();
    if (res?.ok) showToast(res.message || '客户端已同步更新', 3500);
    else showToast(res?.error || '客户端同步未完成，请稍后重试', 4000);
  }
  $('btnSyncShell')?.addEventListener('click', () => void triggerShellSync());
  $('btnModalSyncShell')?.addEventListener('click', () => void triggerShellSync());
  $('btnHostSettings')?.addEventListener('click', () => {
    void window.xingyuDesktop?.openHostSettings?.();
  });
  $('btnUpdateSync')?.addEventListener('click', () => {
    renderUpdateStatusBox();
    $('updateDialog').showModal();
  });
  $('btnCloseUpdate')?.addEventListener('click', () => $('updateDialog').close());
  $('btnCheckUpdates')?.addEventListener('click', async () => {
    renderUpdateStatusBox('正在检查 GitHub 远端更新…');
    try {
      const res = await api('/v1/updates/check', { method: 'POST', body: '{}' });
      if (!res.ok) {
        renderUpdateStatusBox(`检查失败：${res.error || '请检查网络连接'}`);
        return;
      }
      if (res.hasUpdate) {
        renderUpdateStatusBox(`发现 ${res.behindCount} 个新提交！\n远端：${res.remoteCommit} — ${res.latestMessage}\n点击「主机拉取并推送全部设备」即可同步更新。`);
      } else {
        renderUpdateStatusBox(`主机代码已是最新 (${res.currentCommit})。\n如需让在线的 Mac/手机重新加载最新资源，可点击「仅推送刷新到 Mac / 手机」。`);
      }
    } catch (err) {
      renderUpdateStatusBox(`检查失败：${err.message}`);
    }
  });
  $('btnApplyHostUpdate')?.addEventListener('click', async () => {
    renderUpdateStatusBox('主机正在拉取最新代码并广播通知 Mac / 手机…');
    try {
      const res = await api('/v1/updates/apply', { method: 'POST', body: '{}' });
      state.build = res.build || state.build;
      if (res.build?.buildId) state.buildId = res.build.buildId;
      updateStatusUI();
      renderUpdateStatusBox(
        `已完成同步！\n主机当前版本：v${res.build?.version} (${res.build?.commit})\n已实时推送给 ${res.notifiedPeers ?? 0} 台在线设备（Mac / 手机）。`
      );
      showToast(`已推送更新给 ${res.notifiedPeers ?? 0} 台在线设备`, 3500);
    } catch (err) {
      renderUpdateStatusBox(`拉取失败：${err.message}`);
    }
  });
  $('btnNotifyClients')?.addEventListener('click', async () => {
    try {
      const res = await api('/v1/updates/notify', { method: 'POST', body: JSON.stringify({ message: '主机已推送最新同步通知' }) });
      renderUpdateStatusBox(`已向 ${res.notifiedPeers ?? 0} 台在线客户端（Mac / iPhone / Android）推送更新横幅！`);
      showToast(`已推送更新通知给 ${res.notifiedPeers ?? 0} 台设备`);
    } catch (err) {
      renderUpdateStatusBox(`推送失败：${err.message}`);
    }
  });

  $('btnNewGroup').addEventListener('click', () => $('newGroupDialog').showModal());
  $('btnCloseNewGroup').addEventListener('click', () => $('newGroupDialog').close());
  $('btnCancelNewGroup').addEventListener('click', () => $('newGroupDialog').close());
  $('newGroupForm').addEventListener('submit', async e => {
    e.preventDefault();
    const name = $('newGroupName').value.trim();
    if (!name) return;
    const created = await api('/v1/chats', { method: 'POST', body: JSON.stringify({ name }) });
    $('newGroupName').value = '';
    $('newGroupDialog').close();
    const { chats } = await api('/v1/chats');
    state.chats = chats || [];
    await selectChat(created.id);
    showToast(`已创建群聊「${name}」`);
  });

  $('authForm').addEventListener('submit', e => {
    e.preventDefault();
    state.token = $('authTokenInput').value.trim();
    localStorage.setItem(STORAGE.token, state.token);
    $('authDialog').close();
    void bootstrap();
  });

  // Global MCP management (shared across Gemini / GPT / DeepSeek / DSH / HTTP API)
  state.globalMcp = null;
  state.hostPrivilege = null;
  state.mcpTestState = {};

  function renderGlobalMcp() {
    const cfg = state.globalMcp;
    const listEl = $('mcpServerList');
    if (!cfg || !listEl) return;
    if ($('chkGlobalMcp')) $('chkGlobalMcp').checked = cfg.enabled !== false;
    if ($('chkMcpDesktop')) $('chkMcpDesktop').checked = cfg.allowDesktopControl !== false;
    const privText = $('mcpPrivText');
    const privBtn = $('btnMcpElevate');
    if (privText && state.hostPrivilege) {
      if (state.hostPrivilege.isElevated) {
        privText.textContent = '🛡️ 主机权限：管理员（可操控管理员窗口）';
        privText.className = 'mcp-priv-text ok';
        privBtn?.classList.add('hidden');
      } else if (state.hostPrivilege.platform === 'win32') {
        privText.textContent = '⚠️ 标准权限（管理员窗口会被系统拦截）';
        privText.className = 'mcp-priv-text warn';
        privBtn?.classList.remove('hidden');
      } else {
        privText.textContent = `主机平台：${state.hostPrivilege.platform}`;
        privText.className = 'mcp-priv-text';
        privBtn?.classList.add('hidden');
      }
    }
    const servers = Array.isArray(cfg.servers) ? cfg.servers : [];
    if (!servers.length) {
      listEl.innerHTML = '<div class="mcp-empty">暂未配置全局 MCP。点下方「扫描本机 MCP」可自动发现 cua-driver 等已安装工具。</div>';
      return;
    }
    listEl.innerHTML = servers.map(s => {
      const test = state.mcpTestState[s.id];
      const msgClass = test ? (test.ok ? 'ok' : 'err') : '';
      const msgText = test ? test.text : (s.enabled ? '已对所有 AI 启用' : '已停用');
      return `
        <div class="mcp-server-item" data-mcp-id="${escapeHtml(s.id)}">
          <div class="mcp-server-top">
            <div class="mcp-server-title">
              <span class="dot ${s.enabled && cfg.enabled ? 'ok' : ''}"></span>
              <strong title="${escapeHtml(s.name)}">${escapeHtml(s.name)}</strong>
              <span class="mcp-tag">${escapeHtml(s.transport)}</span>
            </div>
            <label class="mcp-switch">
              <input type="checkbox" class="chk-mcp-item" data-mcp-toggle="${escapeHtml(s.id)}"${s.enabled ? ' checked' : ''} />
            </label>
          </div>
          <div class="mcp-server-desc">${escapeHtml(s.description || (s.transport === 'http' ? s.url : [s.command, ...(s.args || [])].join(' ')))}</div>
          <div class="mcp-server-foot">
            <span class="mcp-test-msg ${msgClass}" title="${escapeHtml(msgText)}">${escapeHtml(msgText)}</span>
            <div class="mcp-server-btns">
              <button type="button" class="msg-action-btn" data-mcp-test="${escapeHtml(s.id)}">测试</button>
              <button type="button" class="msg-action-btn danger" data-mcp-del="${escapeHtml(s.id)}">删除</button>
            </div>
          </div>
        </div>
      `;
    }).join('');
  }

  async function loadGlobalMcp() {
    try {
      const res = await api('/v1/mcp');
      if (res?.config) {
        state.globalMcp = res.config;
        state.hostPrivilege = res.hostPrivilege || null;
        renderGlobalMcp();
      }
    } catch {}
  }

  $('btnMcpElevate')?.addEventListener('click', async () => {
    try {
      const res = await api('/v1/mcp/elevate-host', { method: 'POST', body: '{}' });
      showToast(res.message || '已触发 Windows 管理员重启', 6000);
      if (res.triggered) {
        let tries = 0;
        const poll = setInterval(async () => {
          tries++;
          await loadGlobalMcp();
          if (state.hostPrivilege?.isElevated) {
            clearInterval(poll);
            showToast('🛡️ Windows 主机与 cua-driver 已成功切换为管理员权限！', 4000);
          } else if (tries >= 15) {
            clearInterval(poll);
          }
        }, 2000);
      }
    } catch (err) {
      showToast(`请求失败：${err.message}`, 4000);
    }
  });

  $('chkGlobalMcp')?.addEventListener('change', async e => {
    try {
      const res = await api('/v1/mcp', { method: 'PUT', body: JSON.stringify({ enabled: e.target.checked }) });
      state.globalMcp = res.config;
      renderGlobalMcp();
      showToast(e.target.checked ? '已开启全局 MCP（所有 AI 可用）' : '已关闭全局 MCP');
    } catch (err) {
      showToast(`更新失败：${err.message}`);
    }
  });
  $('chkMcpDesktop')?.addEventListener('change', async e => {
    try {
      const res = await api('/v1/mcp', { method: 'PUT', body: JSON.stringify({ allowDesktopControl: e.target.checked }) });
      state.globalMcp = res.config;
      renderGlobalMcp();
      showToast(e.target.checked ? '已允许 AI 免确认调用桌面/游戏操控 MCP' : '已切换为受限沙箱模式');
    } catch (err) {
      showToast(`更新失败：${err.message}`);
    }
  });
  $('btnMcpDiscover')?.addEventListener('click', async () => {
    try {
      const res = await api('/v1/mcp/discover', { method: 'POST', body: '{}' });
      state.globalMcp = res.config;
      renderGlobalMcp();
      showToast(`扫描完成：发现 ${res.discoveredCount} 个本机 MCP（新增 ${res.added} 个）并已同步`);
    } catch (err) {
      showToast(`扫描失败：${err.message}`);
    }
  });
  $('mcpServerList')?.addEventListener('change', async e => {
    const toggle = e.target.closest('[data-mcp-toggle]');
    if (!toggle) return;
    const id = toggle.dataset.mcpToggle;
    try {
      const res = await api(`/v1/mcp/servers/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ enabled: toggle.checked }) });
      state.globalMcp = res.config;
      renderGlobalMcp();
      showToast(`${id} 已${toggle.checked ? '启用并同步给所有 AI' : '停用'}`);
    } catch (err) {
      showToast(`切换失败：${err.message}`);
    }
  });
  $('mcpServerList')?.addEventListener('click', async e => {
    const testBtn = e.target.closest('[data-mcp-test]');
    if (testBtn) {
      const id = testBtn.dataset.mcpTest;
      state.mcpTestState[id] = { ok: false, text: '正在连接检测…' };
      renderGlobalMcp();
      try {
        const res = await api(`/v1/mcp/servers/${encodeURIComponent(id)}/test`, { method: 'POST', body: '{}' });
        state.mcpTestState[id] = res.ok
          ? { ok: true, text: `✓ 已连接 · ${res.toolCount} 个工具 (${res.elapsedMs}ms)` }
          : { ok: false, text: `✗ ${res.error || '连接失败'}` };
      } catch (err) {
        state.mcpTestState[id] = { ok: false, text: `✗ ${err.message}` };
      }
      renderGlobalMcp();
      return;
    }
    const delBtn = e.target.closest('[data-mcp-del]');
    if (delBtn) {
      const id = delBtn.dataset.mcpDel;
      try {
        const res = await api(`/v1/mcp/servers/${encodeURIComponent(id)}`, { method: 'DELETE' });
        state.globalMcp = res.config;
        delete state.mcpTestState[id];
        renderGlobalMcp();
        showToast(`已移除全局 MCP「${id}」`);
      } catch (err) {
        showToast(`移除失败：${err.message}`);
      }
    }
  });
  $('mcpInTransport')?.addEventListener('change', e => {
    const isHttp = e.target.value === 'http';
    $('mcpFieldCmd')?.classList.toggle('hidden', isHttp);
    $('mcpFieldArgs')?.classList.toggle('hidden', isHttp);
    $('mcpFieldUrl')?.classList.toggle('hidden', !isHttp);
  });
  $('btnMcpAddOpen')?.addEventListener('click', () => $('mcpAddDialog')?.showModal());
  $('btnCloseMcpAdd')?.addEventListener('click', () => $('mcpAddDialog')?.close());
  $('btnCancelMcpAdd')?.addEventListener('click', () => $('mcpAddDialog')?.close());
  $('mcpAddForm')?.addEventListener('submit', async e => {
    e.preventDefault();
    const rawJson = $('mcpInJson').value.trim();
    try {
      if (rawJson) {
        const res = await api('/v1/mcp/import-json', { method: 'POST', body: JSON.stringify({ json: rawJson }) });
        state.globalMcp = res.config;
        renderGlobalMcp();
        $('mcpInJson').value = '';
        $('mcpAddDialog').close();
        showToast(`已导入 ${res.imported} 个全局 MCP 并同步所有 AI`);
        return;
      }
      const name = $('mcpInName').value.trim();
      const transport = $('mcpInTransport').value;
      const command = $('mcpInCommand').value.trim();
      const args = $('mcpInArgs').value.trim();
      const url = $('mcpInUrl').value.trim();
      const description = $('mcpInDesc').value.trim();
      if (!name) return showToast('请填写 MCP 名称');
      const res = await api('/v1/mcp/servers', {
        method: 'POST',
        body: JSON.stringify({ name, transport, command, args, url, description, enabled: true }),
      });
      state.globalMcp = res.config;
      renderGlobalMcp();
      $('mcpAddForm').reset();
      $('mcpFieldCmd')?.classList.remove('hidden');
      $('mcpFieldArgs')?.classList.remove('hidden');
      $('mcpFieldUrl')?.classList.add('hidden');
      $('mcpAddDialog').close();
      showToast(`已添加全局 MCP「${name}」并同步给所有 AI`);
    } catch (err) {
      showToast(`保存失败：${err.message}`, 3500);
    }
  });

  if (window.xingyuDesktop?.getPlatform) {
    window.xingyuDesktop.getPlatform().then(info => {
      state.platformInfo = info;
      if (info?.platform === 'darwin') document.body.classList.add('platform-darwin');
      $('btnHostSettings')?.classList.remove('hidden');
      if (window.xingyuDesktop?.syncClientUpdate) {
        $('btnModalSyncShell')?.classList.remove('hidden');
      }
    }).catch(() => {});
  }

  window.addEventListener('xingyu:rich-ready', () => {
    if (state.messages.length) renderMessages(false);
  });

  void bootstrap();
})();

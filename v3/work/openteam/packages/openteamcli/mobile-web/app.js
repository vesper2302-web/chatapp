(() => {
  'use strict';

  const STORAGE_KEYS = {
    token: 'starlit_chat_token_v1',
    baseUrl: 'starlit_chat_base_url_v1',
    chatId: 'starlit_chat_active_id_v1',
    theme: 'starlit_chat_theme_v1',
    fontStyle: 'starlit_chat_font_style_v1',
    fontSize: 'starlit_chat_font_size_v1',
    sequential: 'starlit_chat_sequential_v1',
    eventCursorPrefix: 'starlit_chat_cursor_',
  };

  const state = {
    token: '',
    baseUrl: '',
    chats: [],
    chatId: '',
    chat: null,
    roles: [],
    messages: [],
    messagesById: new Map(),
    deliveriesByMsgId: new Map(),
    recoveryActions: new Map(),
    attachmentUrls: new Map(),
    imageDraft: [],
    fileDraft: [],
    preparingImages: false,
    timelineRevision: 0,
    lastSeq: 0,
    lastRev: 0,
    eventCursor: 0,
    hasMoreOlder: false,
    oldestSeq: 0,
    loadingOlder: false,

    // Target selection: 'both' or roleId
    targetMode: 'both',
    swapOrder: false,
    sequential: true,
    replyToMessageId: null,
    nextVoice: '',

    // Connection state
    ws: null,
    wsAuthed: false,
    wsReconnectTimer: null,
    wsPingTimer: null,
    wsPongTimer: null,
    wsBackoffMs: 1000,
    statusPollTimer: null,
    gatewayStatus: {
      daemonConnected: false,
      extensionConnected: false,
      browserReady: false,
    },
    sending: false,
    stickToBottom: true,
    buildId: '',
  };

  const $ = (id) => document.getElementById(id);

  const el = {
    metaThemeColor: $('metaThemeColor'),
    chatTitle: $('chatTitle'),
    statusDot: $('statusDot'),
    statusText: $('statusText'),
    btnChatPicker: $('btnChatPicker'),
    btnNewChat: $('btnNewChat'),
    btnActivate: $('btnActivate'),
    btnTheme: $('btnTheme'),
    iconSun: $('iconSun'),
    iconMoon: $('iconMoon'),
    btnSettings: $('btnSettings'),
    roleStrip: $('roleStrip'),
    noticeBanner: $('noticeBanner'),
    noticeText: $('noticeText'),
    btnNoticeAction: $('btnNoticeAction'),
    updateBanner: $('updateBanner'),
    updateText: $('updateText'),
    btnApplyUpdate: $('btnApplyUpdate'),
    btnDismissUpdate: $('btnDismissUpdate'),
    timeline: $('timeline'),
    loadOlderWrap: $('loadOlderWrap'),
    btnLoadOlder: $('btnLoadOlder'),
    emptyState: $('emptyState'),
    messageList: $('messageList'),
    typingIndicator: $('typingIndicator'),
    btnScrollBottom: $('btnScrollBottom'),
    replyBar: $('replyBar'),
    replyBarAuthor: $('replyBarAuthor'),
    replyBarText: $('replyBarText'),
    btnCancelReply: $('btnCancelReply'),
    targetPills: $('targetPills'),
    btnSwapOrder: $('btnSwapOrder'),
    msgInput: $('msgInput'),
    btnSend: $('btnSend'),
    btnAddImage: $('btnAddImage'),
    photoMenu: $('photoMenu'),
    imageInput: $('imageInput'),
    cameraInput: $('cameraInput'),
    fileInput: $('fileInput'),
    draftImages: $('draftImages'),
    newChatDialog: $('newChatDialog'),
    clearChoices: $('clearChoices'),
    roleNewChatChoice: $('roleNewChatChoice'),
    roleNewChatText: $('roleNewChatText'),
    imageLightbox: $('imageLightbox'),
    lightboxImage: $('lightboxImage'),
    lightboxSave: $('lightboxSave'),
    pairingModal: $('pairingModal'),
    pairingForm: $('pairingForm'),
    inputToken: $('inputToken'),
    inputBaseUrl: $('inputBaseUrl'),
    pairingError: $('pairingError'),
    btnPairingSubmit: $('btnPairingSubmit'),
    navRoot: $('navRoot'),
    homeScreen: $('homeScreen'),
    homeScrim: $('homeScrim'),
    chatScreen: $('app'),
    chatList: $('chatList'),
    settingsSheet: $('settingsSheet'),
    chatNameForm: $('chatNameForm'),
    chatNameInput: $('chatNameInput'),
    btnSaveChatName: $('btnSaveChatName'),
    roleSettingsList: $('roleSettingsList'),
    chkSequential: $('chkSequential'),
    currentGatewayLabel: $('currentGatewayLabel'),
    btnClearChatInSettings: $('btnClearChatInSettings'),
    btnOpenPairing: $('btnOpenPairing'),
    toast: $('toast'),
  };

  let toastTimer = null;
  function offerLateReply(message) {
    if (message?.type !== 'assistant' || message.status !== 'received' || !message.sourceMessageId) return false;
    const source = state.messagesById.get(message.sourceMessageId);
    if (!source || !state.messages.some(m => m.type === 'user' && m.seq > source.seq)) return false;
    const room = state.chatId;
    showToast((message.roleName || '对方') + '的回复已补回', 7000);
    const jump = document.createElement('button');
    jump.type = 'button';
    jump.textContent = '查看原轮次';
    jump.onclick = () => {
      el.toast.classList.add('hidden');
      if (state.chatId !== room) return;
      const row = [...el.messageList.children].find(node => node.dataset.msgId === message.id);
      if (!row) return;
      cancelPendingAutoScroll();
      state.stickToBottom = false;
      row.scrollIntoView({ block: 'start', behavior: reducedMotion?.matches ? 'instant' : 'smooth' });
      el.btnScrollBottom.textContent = '↓ 回到底部';
      el.btnScrollBottom.classList.remove('hidden');
    };
    el.toast.append(jump);
    return true;
  }
  function showToast(msg, duration = 2600) {
    el.toast.textContent = msg;
    el.toast.classList.toggle('caution', /失败|未确认|没能|没找到|稍后|没收到|没打开|未送达/.test(msg));
    el.toast.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.toast.classList.add('hidden'), duration);
  }

  function uuid() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return window.crypto.randomUUID();
    }
    return 'msg-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }

  function getApiOrigin() {
    if (state.baseUrl) {
      return state.baseUrl.replace(/\/+$/, '');
    }
    return window.location.origin;
  }

  function getWsUrl() {
    const origin = getApiOrigin();
    const wsOrigin = origin.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');
    return `${wsOrigin}/v1/events`;
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function renderMarkdown(raw) {
    if (typeof window.xingyuRichRender === 'function') {
      return window.xingyuRichRender(raw ?? '');
    }
    const text = String(raw ?? '').replace(/\r\n/g, '\n');
    const codeBlocks = [];
    const withPlaceholders = text.replace(/```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g, (_, _lang, code) => {
      const idx = codeBlocks.length;
      codeBlocks.push(`<pre><code>${escapeHtml(code.replace(/\n$/, ''))}</code></pre>`);
      return `\u0000CODEBLOCK_${idx}\u0000`;
    });

    const lines = withPlaceholders.split('\n');
    const out = [];
    let inUl = false;
    let paraBuf = [];

    const flushPara = () => {
      if (!paraBuf.length) return;
      out.push(`<p>${paraBuf.join('<br>')}</p>`);
      paraBuf = [];
    };
    const closeUl = () => {
      if (!inUl) return;
      out.push('</ul>');
      inUl = false;
    };

    const formatInline = (line) => {
      let s = escapeHtml(line);
      s = s.replace(/`([^`\n]+)`/g, '<code>$1</code>');
      s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
      return s;
    };

    for (const line of lines) {
      const cbMatch = line.match(/^\u0000CODEBLOCK_(\d+)\u0000$/);
      if (cbMatch) {
        flushPara();
        closeUl();
        out.push(codeBlocks[Number(cbMatch[1])]);
        continue;
      }
      const ulMatch = line.match(/^\s*[-*•]\s+(.+)$/);
      if (ulMatch) {
        flushPara();
        if (!inUl) {
          out.push('<ul>');
          inUl = true;
        }
        out.push(`<li>${formatInline(ulMatch[1])}</li>`);
        continue;
      }
      if (!line.trim()) {
        flushPara();
        closeUl();
        continue;
      }
      closeUl();
      paraBuf.push(formatInline(line));
    }
    flushPara();
    closeUl();

    return out.join('').replace(/\u0000CODEBLOCK_(\d+)\u0000/g, (_, idx) => codeBlocks[Number(idx)] || '');
  }

  function siteKind(siteOrName) {
    const s = String(siteOrName || '').toLowerCase();
    if (s === 'dsh' || s.includes('dsh') || s.includes('harness')) return 'dsh';
    if (s.includes('chatgpt') || s.includes('gpt') || s.includes('openai') || s.includes('琪琪')) return 'gpt';
    if (s.includes('gemini') || s.includes('google') || s.includes('奈奈')) return 'gemini';
    if (s.includes('deepseek') || s.includes('深蓝')) return 'deepseek';
    return 'other';
  }

  function roleAvatarUrl(siteOrName) {
    const kind = siteKind(siteOrName);
    if (kind === 'gpt') return '/avatar-gpt.png';
    if (kind === 'gemini') return '/avatar-gemini.png';
    if (kind === 'deepseek') return '/avatar-deepseek.png';
    if (kind === 'dsh') return '/avatar-dsh.svg';
    return '';
  }

  function renderAvatarInner(roleOrSite, fallbackName = 'AI') {
    const src = roleAvatarUrl(typeof roleOrSite === 'string' ? roleOrSite : (roleOrSite.site || roleOrSite.name));
    if (src) {
      const alt = typeof roleOrSite === 'string' ? fallbackName : (roleOrSite.name || fallbackName);
      return `<img src="${src}" alt="${escapeHtml(alt)}" class="avatar-img" />`;
    }
    const label = typeof roleOrSite === 'string' ? fallbackName.slice(0, 1).toUpperCase() : roleBadgeText(roleOrSite);
    return escapeHtml(label);
  }

  function roleBadgeText(role) {
    const kind = siteKind(role.site || role.name);
    if (kind === 'gpt') return 'G';
    if (kind === 'gemini') return '✦';
    if (kind === 'deepseek') return 'D';
    if (kind === 'dsh') return '>_';
    return (role.name || 'AI').slice(0, 1).toUpperCase();
  }

  function backendModeLabel(role) {
    const mode = role?.backendMode || (role?.site === 'external' ? 'api' : 'web');
    if (mode === 'cli') return role?.cliCommand ? `CLI:${role.cliCommand}` : '本地 CLI';
    if (mode === 'api') return 'API';
    return '网页';
  }

  function stateLabel(st) {
    switch (st) {
      case 'ready': return '在线';
      case 'busy':
      case 'thinking': return '回复中';
      case 'loading': return '加载中';
      case 'pending': return '等待中';
      case 'unavailable':
      case 'error': return '未就绪';
      default: return st || '未知';
    }
  }

  function deliveryLabel(d) {
    const role = state.roles.find((r) => r.id === d.roleId);
    const name = role ? role.name : d.roleId;
    switch (d.state) {
      case 'queued': return `${name} 排队中`;
      case 'submitted': return `${name} 思考中…`;
      case 'replied': return `${name} ✓`;
      case 'delivery_unknown': return `${name} 结果待确认 · 点此核查`;
      case 'failed': return `${name} · 发送失败，点此重试`;
      default: return `${name} ${d.state}`;
    }
  }

  function formatTime(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  }

  function syncNativeNavState() {
    try {
      window.webkit?.messageHandlers?.xingyuNav?.postMessage({
        type: 'syncState',
        token: state.token || '',
        origin: getApiOrigin(),
        theme: document.documentElement.getAttribute('data-theme') || 'light',
        activeChatId: state.chatId || '',
        chats: state.chats || [],
      });
    } catch {}
  }

  // Theme
  function applyTheme(theme) {
    const isDark = theme === 'dark';
    document.documentElement.setAttribute('data-theme', isDark ? 'dark' : 'light');
    el.iconSun.classList.toggle('hidden', isDark);
    el.iconMoon.classList.toggle('hidden', !isDark);
    $('homeIconSun')?.classList.toggle('hidden', isDark);
    $('homeIconMoon')?.classList.toggle('hidden', !isDark);
    el.metaThemeColor.setAttribute('content', isDark ? '#0a0b0f' : '#ffffff');
    localStorage.setItem(STORAGE_KEYS.theme, isDark ? 'dark' : 'light');
    syncNativeNavState();
  }

  function initTheme() {
    const saved = localStorage.getItem(STORAGE_KEYS.theme);
    if (saved === 'dark' || saved === 'light') {
      applyTheme(saved);
    } else {
      const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
      applyTheme(prefersDark ? 'dark' : 'light');
    }
  }

  // API helper
  async function apiFetch(path, options = {}) {
    const headers = {
      'Accept': 'application/json',
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(state.token ? { 'Authorization': `Bearer ${state.token}` } : {}),
      ...(options.headers || {}),
    };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.body ? 90000 : 20000);
    let resp, text;
    try {
      resp = await fetch(`${getApiOrigin()}${path}`, { signal: controller.signal, ...options, headers });
      text = await resp.text();
    } finally {
      clearTimeout(timer);
    }
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (!resp.ok) {
      const errObj = (json && json.error) ? json.error : { code: `http_${resp.status}`, message: text || resp.statusText };
      const err = new Error(errObj.message || `请求失败 (${resp.status})`);
      err.status = resp.status;
      err.code = errObj.code;
      err.retryable = Boolean(errObj.retryable);
      throw err;
    }
    return json;
  }

  // Status UI
  function updateConnectionUI() {
    const gs = state.gatewayStatus;
    el.statusDot.className = 'status-dot';

    if (!state.token) {
      el.statusDot.classList.add('err');
      el.statusText.textContent = '未配对电脑网关';
      return;
    }
    if (!gs.daemonConnected && !gs.standaloneMode) {
      el.statusDot.classList.add('err');
      el.statusText.textContent = '网关未连上 OpenTeam';
      showNotice('暂时连不上电脑端', '重连', () => bootstrap());
      return;
    }
    if (!gs.extensionConnected && !gs.standaloneMode) {
      el.statusDot.classList.add('connecting');
      el.statusText.textContent = '等待 Edge 扩展接入…';
      showNotice('等待电脑浏览器接入', '重试', () => bootstrap());
      return;
    }
    if (!gs.browserReady) {
      el.statusDot.classList.add('connecting');
      const unready = state.roles.filter((r) => r.state !== 'ready' && r.state !== 'thinking' && r.state !== 'busy');
      const detailHint = unready
        .map((r) => r.siteHealth && r.siteHealth.detail ? `${r.name}：${r.siteHealth.detail}` : `${r.name} 未就绪`)
        .join('；');
      el.statusText.textContent = detailHint ? `待就绪 · ${unready.map((r) => r.name).join('/')}` : 'Edge 已连接 · 待绑定标签页';
      showNotice(
        detailHint
          ? `${detailHint}（请确认 Edge 里对应标签页已登录并在聊天页）`
          : '点击唤醒，让 Edge 自动绑定已打开的 ChatGPT / Gemini 标签页。',
        '唤醒',
        () => activateCurrentChat(),
      );
      return;
    }

    hideNotice();
    const readyCount = state.roles.filter((r) => r.state === 'ready').length;
    const snap = computeTypingSnapshot();
    if (snap.role) {
      el.statusDot.classList.add('connecting');
      if (snap.stage === 'thinking') {
        el.statusText.textContent = `${snap.role.name} 正在输入…`;
      } else if (snap.stage === 'sending') {
        el.statusText.textContent = `正在发给 ${snap.role.name}…`;
      } else {
        el.statusText.textContent = `${snap.role.name} 排队中…`;
      }
    } else if (state.roles.length === 1 && readyCount === 1) {
      el.statusDot.classList.add('ok');
      el.statusText.textContent = '在线';
    } else if (state.roles.length > 1 && readyCount === state.roles.length) {
      el.statusDot.classList.add('ok');
      el.statusText.textContent = `${readyCount} 位成员在线`;
    } else if (state.roles.length > 0) {
      el.statusDot.classList.add('connecting');
      el.statusText.textContent = `${readyCount}/${state.roles.length} 位在线`;
    } else {
      el.statusDot.classList.add('ok');
      el.statusText.textContent = '在线';
    }
  }

  function showNotice(text, actionLabel, onClick) {
    $('noticeDetail').textContent = text;
    el.noticeText.textContent = text.length > 24 && el.statusDot.classList.contains('connecting')
      ? el.statusText.textContent : text;
    el.noticeBanner.classList.remove('hidden');
    if (actionLabel && onClick) {
      el.btnNoticeAction.textContent = actionLabel;
      el.btnNoticeAction.classList.remove('hidden');
      el.btnNoticeAction.onclick = onClick;
    } else {
      el.btnNoticeAction.classList.add('hidden');
      el.btnNoticeAction.onclick = null;
    }
  }

  function hideNotice() {
    $('noticeDetail').textContent = '';
    el.noticeBanner.classList.add('hidden');
  }

  function showUpdateBanner(build) {
    if (!el.updateBanner || !build) return;
    const ver = build.version ? `v${build.version}` : '新版本';
    const msg = build.message ? ` · ${build.message}` : '';
    if (el.updateText) el.updateText.textContent = `✦ 主机已推送 ${ver}${msg}`;
    el.updateBanner.classList.remove('hidden');
  }

  async function applyClientReload() {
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

  if (el.btnApplyUpdate) el.btnApplyUpdate.addEventListener('click', () => void applyClientReload());
  if (el.btnDismissUpdate) el.btnDismissUpdate.addEventListener('click', () => el.updateBanner?.classList.add('hidden'));

  // Ordered roles (GPT first by default, swappable)
  function getOrderedRoles() {
    const sorted = [...state.roles].sort((a, b) => {
      const rank = (r) => {
        const k = siteKind(r.site || r.name);
        if (k === 'gpt') return 0;
        if (k === 'gemini') return 1;
        if (k === 'deepseek') return 2;
        if (k === 'dsh') return 3;
        return 4;
      };
      return rank(a) - rank(b);
    });
    if (state.swapOrder && sorted.length >= 2) {
      return [sorted[1], sorted[0], ...sorted.slice(2)];
    }
    return sorted;
  }

  function getSelectedTargetRoleIds() {
    const ordered = getOrderedRoles();
    if (!ordered.length) return [];
    if (state.targetMode === 'memo') return [];
    if (state.targetMode === 'both') {
      return ordered.map((r) => r.id);
    }
    const found = ordered.find((r) => r.id === state.targetMode);
    return found ? [found.id] : [ordered[0].id];
  }

  const supportsVoice = role => ['chatgpt', 'gemini'].includes(role?.site);
  const nextVoiceButton = $('btnNextVoice');
  const expandedVoiceText = new Set();
  const voiceAssets = new Map();
  let voicePlayer;
  let voiceUrl;
  let playingId;
  let requestingVoiceId;
  let playbackRevision = 0;
  let voiceContext;
  let activeVoiceSource;
  const voiceIcon = '<span class="voice-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path class="arc-1" d="M5 10q2 2 0 4"/><path class="arc-2" d="M9 6q6 6 0 12"/><path class="arc-3" d="M13 2q10 10 0 20"/></svg></span>';

  function voiceTargets() {
    const targets = getSelectedTargetRoleIds();
    return state.roles.filter(role => supportsVoice(role) && targets.includes(role.id));
  }

  function renderNextVoice() {
    const targets = voiceTargets();
    const validOptions = ['', ...(targets.length > 1 ? ['all'] : []), ...targets.map(r => r.id)];
    if (!validOptions.includes(state.nextVoice)) state.nextVoice = '';
    const hasTargets = targets.length > 0;
    nextVoiceButton.classList.toggle('hidden', !hasTargets);
    const active = Boolean(state.nextVoice);
    nextVoiceButton.classList.toggle('active', active);
    nextVoiceButton.setAttribute('aria-pressed', active ? 'true' : 'false');
    if (state.nextVoice === 'all') {
      nextVoiceButton.textContent = '语音 · 全部';
    } else if (state.nextVoice) {
      const picked = targets.find(r => r.id === state.nextVoice);
      nextVoiceButton.textContent = picked ? `语音 · ${picked.name}` : '下条语音';
    } else {
      nextVoiceButton.textContent = '下条语音';
    }
    const audience = $('audience');
    const selected = getSelectedTargetRoleIds();
    const roles = getOrderedRoles().filter(r => selected.includes(r.id));
    audience.innerHTML = roles.slice(0, 2).map(r => '<span>' + renderAvatarInner(r) + '</span>').join('') || '＋';
    audience.classList.toggle('with-voice', active);
    audience.setAttribute('aria-label', '选择回复对象，当前' + roles.map(r => r.name).join(state.sequential ? '接着' : '和'));
  }

  function stopVoice() {
    playbackRevision++;
    requestingVoiceId = undefined;
    if (activeVoiceSource) {
      activeVoiceSource.onended = null;
      activeVoiceSource.stop();
      activeVoiceSource.disconnect();
      activeVoiceSource = undefined;
    }
    voicePlayer?.pause();
    if (voicePlayer) voicePlayer.removeAttribute('src');
    if (voiceUrl) URL.revokeObjectURL(voiceUrl);
    voiceUrl = undefined;
    playingId = undefined;
    syncOrb();
  }

  function voiceBubble(message, quoteHtml, attachments) {
    const id = escapeHtml(message.id);
    const pending = message.voice.state === 'pending' || requestingVoiceId === message.id;
    const playing = playingId === message.id && (activeVoiceSource || (voicePlayer && !voicePlayer.paused));
    const seconds = voiceAssets.get(message.id)?.seconds;
    const expanded = expandedVoiceText.has(message.id);
    const mode = pending ? ' is-pending' : playing ? ' is-playing' : '';
    const action = pending ? '语音准备中' : playing ? '暂停' : '播放';
    return '<div class="voice-group"><div class="voice-row"><div class="bubble voice-bubble' + mode + '"'
      + (seconds ? ' style="--voice-span:' + (Math.min(seconds, 24) / 24) + '"' : '') + '>' + quoteHtml
      + '<button type="button" class="voice-play' + mode + '" data-voice-play="' + id + '" aria-label="' + action + '"' + (pending ? ' disabled' : '') + '>'
      + voiceIcon + '<span class="voice-wave" aria-hidden="true">' + '<i></i>'.repeat(12) + '</span>'
      + '<span class="voice-duration" aria-hidden="true">' + (pending ? '···' : seconds ? seconds + '″' : '') + '</span></button></div>'
      + '<button type="button" class="voice-text-btn' + (expanded ? ' is-open' : '') + '" data-voice-text="' + id + '" aria-expanded="' + expanded
      + '" aria-label="' + (expanded ? '收起原文' : '查看原文') + '">文</button></div>'
      + (expanded ? '<div class="bubble voice-transcript-card"><div class="bubble-body">' + renderMarkdown(message.content) + '</div>'
        + (message.voiceTruncated ? '<div class="voice-truncated-note">语音为节选</div>' : '') + '</div>' : '')
      + (attachments.length ? '<div class="bubble">' + renderAttachments(attachments) + '</div>' : '') + '</div>';
  }

  function prepareVoice(message, retry = false) {
    const existing = voiceAssets.get(message.id);
    if (existing?.content === message.content && !(retry && existing.failed)) return existing;
    const { chatId, token } = state;
    const entry = { content: message.content };
    const path = '/v1/chats/' + encodeURIComponent(chatId) + '/messages/' + encodeURIComponent(message.id) + '/tts';
    entry.loading = fetch(getApiOrigin() + path, {
      method: 'POST', headers: { Authorization: 'Bearer ' + token },
    }).then(response => {
      if (!response.ok) throw new Error('voice_unavailable');
      return response.blob();
    }).then(blob => {
      if (!blob.size) throw new Error('voice_empty');
      entry.blob = blob;
      // The gateway serves 24 kHz mono, 16-bit WAV. Older gateway copies still serve 64 kbps MP3.
      const seconds = /wav/i.test(blob.type) ? (blob.size - 44) / 48000 : blob.size / 8000;
      entry.seconds = Math.max(1, Math.round(seconds));
      return true;
    }).catch(() => {
      entry.failed = true;
      return false;
    });
    voiceAssets.delete(message.id);
    voiceAssets.set(message.id, entry);
    if (voiceAssets.size > 12) voiceAssets.delete(voiceAssets.keys().next().value);
    return entry;
  }

  function prefetchRecentVoice() {
    for (const message of state.messages.slice(-6)) {
      if (message.voice?.state !== 'ready' || voiceAssets.get(message.id)?.content === message.content) continue;
      const entry = prepareVoice(message);
      void entry.loading.then(ok => {
        if (ok && voiceAssets.get(message.id) === entry) renderMessages();
      });
    }
  }

  const MOBILE_TTS_SPEEDS = [0.8, 1, 1.25, 1.5, 2];
  let mobileTtsRate = (() => {
    const v = Number(localStorage.getItem('xingyu_tts_rate_v1') || 1);
    return MOBILE_TTS_SPEEDS.includes(v) ? v : 1;
  })();

  function getVoicePlayer() {
    if (voicePlayer) return voicePlayer;
    voicePlayer = document.createElement('audio');
    voicePlayer.hidden = true;
    voicePlayer.preload = 'auto';
    voicePlayer.playbackRate = mobileTtsRate;
    document.body.append(voicePlayer);
    for (const event of ['playing', 'pause', 'ended']) voicePlayer.addEventListener(event, () => renderMessages());
    voicePlayer.addEventListener('loadedmetadata', () => {
      const entry = voiceAssets.get(playingId);
      if (entry && Number.isFinite(voicePlayer.duration)) {
        entry.seconds = Math.max(1, Math.round(voicePlayer.duration));
        renderMessages();
      }
    });
    return voicePlayer;
  }

  function enableVoiceContext() {
    try {
      const Context = window.AudioContext || window.webkitAudioContext;
      if (!Context) return Promise.resolve(false);
      voiceContext ??= new Context();
      if (voiceContext.state === 'running') return Promise.resolve(true);
      return voiceContext.resume().then(() => voiceContext.state === 'running', () => false);
    } catch { return Promise.resolve(false); }
  }

  function reportVoiceFailure(message) {
    const current = state.messagesById.get(message.id);
    if (current?.voice?.state === 'ready') {
      upsertMessage({ ...current, voice: { state: 'failed', explicit: false } });
    }
    renderMessages();
    showToast('这条语音暂时播不了');
  }

  async function startVoice(message, entry, revision, activation) {
    try {
      await getVoicePlayer().play();
    } catch (error) {
      if (revision !== playbackRevision) return;
      if (entry?.blob && await Promise.race([activation, new Promise(resolve => setTimeout(() => resolve(false), 1200))])) {
        try {
          if (revision !== playbackRevision) return;
          const decoded = await voiceContext.decodeAudioData(await entry.blob.arrayBuffer());
          if (revision !== playbackRevision) return;
          const source = voiceContext.createBufferSource();
          source.buffer = decoded;
          if (source.playbackRate) source.playbackRate.value = mobileTtsRate;
          source.connect(voiceContext.destination);
          source.onended = () => {
            if (activeVoiceSource === source) activeVoiceSource = undefined;
            source.disconnect();
            renderMessages();
          };
          source.start();
          voiceStartedAt = voiceContext.currentTime;
          activeVoiceSource = source;
          renderMessages();
          return;
        } catch { if (revision !== playbackRevision) return; }
      }
      if (error.name === 'NotAllowedError') showToast('音频已准备好，再点一下语音条');
      else reportVoiceFailure(message);
    }
  }

  async function playVoice(message) {
    const player = getVoicePlayer();
    if (playingId === message.id && activeVoiceSource) {
      stopVoice();
      renderMessages();
      return;
    }
    if (playingId === message.id && voiceUrl && !player.paused) {
      player.pause();
      return;
    }
    // Resume Web Audio within the tap, before any network work, as a fallback.
    const activation = enableVoiceContext();
    if (playingId === message.id && voiceUrl) {
      if (player.ended) player.currentTime = 0;
      await startVoice(message, voiceAssets.get(message.id), playbackRevision, activation);
      return;
    }
    stopVoice();
    const revision = playbackRevision;
    const entry = prepareVoice(message, true);
    if (!entry.blob) {
      requestingVoiceId = message.id;
      renderMessages();
      const ok = await entry.loading;
      if (revision !== playbackRevision) return;
      requestingVoiceId = undefined;
      if (!ok) {
        reportVoiceFailure(message);
        return;
      }
    }
    const current = state.messagesById.get(message.id);
    if (current?.content !== message.content) return;
    playingId = message.id;
    voiceUrl = URL.createObjectURL(entry.blob);
    player.src = voiceUrl;
    player.playbackRate = mobileTtsRate;
    upsertMessage({ ...current, voice: { state: 'ready', explicit: false } });
    // When preloaded, play() is invoked before yielding out of the tap handler.
    const playback = startVoice(message, entry, revision, activation);
    renderMessages();
    await playback;
  }

  function renderHeaderAvatar() {
    const box = $('headerAvatar');
    if (!box) return;
    const ordered = getOrderedRoles();
    if (!ordered.length) {
      box.className = 'header-avatar';
      box.innerHTML = '✦';
      return;
    }
    if (ordered.length === 1) {
      box.className = 'header-avatar is-single';
      box.innerHTML = renderAvatarInner(ordered[0]);
      return;
    }
    const members = ordered.slice(0, 4);
    box.className = `header-avatar is-group count-${members.length}`;
    box.innerHTML = members.map(r => `<span class="header-avatar-tile">${renderAvatarInner(r)}</span>`).join('');
  }

  // Render Role Strip & Target Pills
  function renderRolesUI() {
    const ordered = getOrderedRoles();
    renderHeaderAvatar();

    if (!ordered.length) {
      el.roleStrip.classList.add('hidden');
    } else {
      el.roleStrip.classList.remove('hidden');
      el.roleStrip.innerHTML = ordered.map((r) => {
        const bindingTag = r.siteBinding && r.siteBinding.url
          ? (r.siteBinding.url.includes('/g/g-p-') ? '项目' : (r.siteBinding.url.includes('/gem/') ? 'Gem' : '定制对话'))
          : '默认';
        const modeBadge = backendModeLabel(r);
        const avatarSrc = roleAvatarUrl(r.site || r.name);
        return `
          <button type="button" class="role-chip" data-open-settings="1">
            ${avatarSrc ? `<img src="${avatarSrc}" alt="${escapeHtml(r.name)}" class="role-chip-avatar" />` : ''}
            <span class="dot ${escapeHtml(r.state || 'unavailable')}"></span>
            <span>${escapeHtml(r.name)}</span>
            <span class="backend-tag">${escapeHtml(modeBadge)}</span>
            <span class="tag">${escapeHtml(stateLabel(r.state))}</span>
            ${bindingTag !== '默认' ? `<span class="tag">${escapeHtml(bindingTag)}</span>` : ''}
          </button>
        `;
      }).join('');
    }

    const selected = getSelectedTargetRoleIds();
    const both = state.targetMode === 'both';
    const isMemo = state.targetMode === 'memo';
    el.targetPills.innerHTML = ordered.map((r, idx) => {
      const active = selected.includes(r.id);
      const numBadge = both && state.sequential && ordered.length > 1 ? `<span style="font-size:10px;opacity:.85;margin-right:2px">${idx + 1}.</span>` : '';
      return '<button type="button" class="pill-btn' + (active ? ' active' : '') +
        '" aria-pressed="' + active + '" data-target="' + escapeHtml(r.id) + '">' +
        numBadge + renderAvatarInner(r) + '<span>' + escapeHtml(r.name) + '</span></button>';
    }).join('') + `<button type="button" class="pill-btn${isMemo ? ' active' : ''}" aria-pressed="${isMemo}" data-target="memo">📝 随手记</button>`;
    el.targetPills.firstElementChild?.after(el.btnSwapOrder);
    el.btnSwapOrder.classList.toggle('hidden', ordered.length < 2 || isMemo || (both && !state.sequential));
    el.btnSwapOrder.title = both ? '换先后' : '两位都回';
    el.btnSwapOrder.setAttribute('aria-label', el.btnSwapOrder.title);
    el.btnSwapOrder.textContent = both ? '⇄' : '＋';
    renderNextVoice();

    // Update placeholder (keep concise single-line so composer stays compact)
    if (isMemo) {
      el.msgInput.placeholder = '随手记（仅保存，不唤醒 AI）…';
    } else if (state.targetMode === 'both' && ordered.length >= 2) {
      el.msgInput.placeholder = '说点什么…';
    } else {
      const target = ordered.find((r) => r.id === state.targetMode);
      el.msgInput.placeholder = target ? `问 ${target.name}…` : '说点什么…';
    }

    const anyThinking = state.roles.some(isRoleTyping);
    $('btnMobileStopGen')?.classList.toggle('hidden', !anyThinking);

    updateSendButton();
    renderTypingIndicator();
  }

  function isRoleTyping(role) {
    return role.state === 'thinking' || role.state === 'busy';
  }

  let typingRevealTimer = null;
  let shownTypingRoleId = null;
  let pendingTypingRoleId = null;
  let lastReplyCascadeEndAt = 0;

  function replyCoversMessage(message, sourceId) {
    if (!message || !sourceId) return false;
    if (message.sourceMessageId === sourceId) return true;
    return Array.isArray(message.sourceMessageIds) && message.sourceMessageIds.includes(sourceId);
  }

  function computeTypingSnapshot() {
    const latestUser = state.messages.findLast(message => message.type === 'user');
    const deliveries = state.deliveriesByMsgId.get(latestUser?.id) ?? [];
    // A role heartbeat may outlive the actual turn. Both a reply and an error end its indicator.
    const finished = new Set(state.messages.filter(message =>
      latestUser && message.type === 'assistant' && replyCoversMessage(message, latestUser.id) &&
      message.status !== 'pending' && message.status !== 'streaming').map(message => message.roleId));
    const activeRoles = getOrderedRoles();
    const findLiveRole = (roleId) => activeRoles.find(r => r.id === roleId && r.state !== 'error' && r.state !== 'stopped');
    const deliveryByRoleId = new Map(deliveries.map(d => [d.roleId, d]));

    const submittedRoles = [];
    const sendingRoles = [];
    const queuedRoles = [];
    const seen = new Set();

    // 1. Confirmed submitted to AI webpage -> genuinely thinking/replying
    for (const d of deliveries) {
      if (d.state === 'submitted' && !finished.has(d.roleId)) {
        const r = findLiveRole(d.roleId);
        if (r && !seen.has(r.id)) {
          seen.add(r.id);
          submittedRoles.push(r);
        }
      }
    }

    // 2. Role marked thinking/busy in extension
    for (const r of activeRoles) {
      if (seen.has(r.id)) continue;
      const d = deliveryByRoleId.get(r.id);
      if (r.activeMessageId && r.activeMessageId !== latestUser?.id) continue;
      if (deliveries.length && !d) continue;
      if (d && d.state !== 'queued' && d.state !== 'submitted') continue;
      if (isRoleTyping(r) && !finished.has(r.id)) {
        seen.add(r.id);
        // If delivery is still 'queued', extension is dispatching/pasting into the webpage
        if (d && d.state === 'queued') {
          sendingRoles.push(r);
        } else {
          submittedRoles.push(r);
        }
      }
    }

    // 3. Purely queued (not yet dispatched)
    for (const d of deliveries) {
      if (d.state === 'queued' && !finished.has(d.roleId)) {
        const r = findLiveRole(d.roleId);
        if (r && !seen.has(r.id)) {
          seen.add(r.id);
          queuedRoles.push(r);
        }
      }
    }

    let role = null;
    let stage = 'thinking';
    const extraParts = [];

    if (submittedRoles.length > 0) {
      role = submittedRoles.shift();
      stage = 'thinking';
      if (submittedRoles.length) extraParts.push(`${submittedRoles.map(r => r.name).join('、')} 也在思考`);
      if (sendingRoles.length) extraParts.push(`${sendingRoles.map(r => r.name).join('、')} 发送中`);
      if (queuedRoles.length) extraParts.push(`${queuedRoles.map(r => r.name).join('、')} 排队中`);
    } else if (sendingRoles.length > 0) {
      role = sendingRoles.shift();
      stage = 'sending';
      if (sendingRoles.length) extraParts.push(`${sendingRoles.map(r => r.name).join('、')} 发送中`);
      if (queuedRoles.length) extraParts.push(`${queuedRoles.map(r => r.name).join('、')} 排队中`);
    } else if (queuedRoles.length > 0) {
      role = queuedRoles.shift();
      stage = 'queued';
      if (queuedRoles.length) extraParts.push(`${queuedRoles.map(r => r.name).join('、')} 排队中`);
    }

    return { role, stage, queueText: extraParts.join(' · ') };
  }

  function typingStageLabel(role, stage) {
    if (stage === 'thinking') return `${role.name} 正在输入`;
    if (stage === 'sending') return `正在发给 ${role.name}…`;
    return `${role.name} 排队中`;
  }

  function renderTypingBubbleInner(role, stage) {
    const label = typingStageLabel(role, stage);
    if (stage === 'thinking') {
      return `<span class="typing-label">${escapeHtml(label)}</span><span class="typing-dots" aria-hidden="true"><i></i><i></i><i></i></span>`;
    }
    return `<span class="typing-stage-dot" aria-hidden="true"></span><span class="typing-label">${escapeHtml(label)}</span>`;
  }

  function paintTypingIndicator(snapshot) {
    const indicator = el.typingIndicator;
    const { role, stage, queueText } = snapshot;
    if (!role) {
      indicator.classList.add('hidden');
      indicator.replaceChildren();
      shownTypingRoleId = null;
      return;
    }
    const kind = siteKind(role.site || role.name);
    const key = JSON.stringify([role.id, role.name, kind, stage, queueText]);
    const existingRow = indicator.firstElementChild;
    if (existingRow && existingRow.dataset.typingKey === key) {
      indicator.classList.remove('hidden');
      return;
    }
    // Same speaker already visible: update stage/text/queue in place without re-hiding
    if (existingRow && existingRow.dataset.typingRoleId === role.id && shownTypingRoleId === role.id) {
      existingRow.dataset.typingKey = key;
      const bubbleEl = existingRow.querySelector('.typing-bubble');
      if (bubbleEl) {
        bubbleEl.className = `typing-bubble stage-${stage}`;
        bubbleEl.innerHTML = renderTypingBubbleInner(role, stage);
      }
      let queueEl = existingRow.querySelector('.typing-queue');
      if (queueText) {
        if (!queueEl) {
          queueEl = document.createElement('span');
          queueEl.className = 'typing-queue';
          existingRow.appendChild(queueEl);
        }
        queueEl.textContent = queueText;
      } else if (queueEl) {
        queueEl.remove();
      }
      indicator.classList.remove('hidden');
      return;
    }
    indicator.classList.remove('hidden');
    indicator.innerHTML = `
      <div class="msg-row assistant ${kind}" data-typing-role-id="${escapeHtml(role.id)}" data-typing-key="${escapeHtml(key)}">
        <div class="avatar ${kind}" aria-hidden="true">${renderAvatarInner(role)}</div>
        <div class="typing-bubble stage-${stage}">
          ${renderTypingBubbleInner(role, stage)}
        </div>
        ${queueText ? `<span class="typing-queue">${escapeHtml(queueText)}</span>` : ''}
      </div>
    `;
    shownTypingRoleId = role.id;
    if (state.stickToBottom && !isUserTouching) scrollToBottom(true, false);
  }

  function renderTypingIndicator() {
    const snapshot = computeTypingSnapshot();
    syncOrb(snapshot.role);
    const { role } = snapshot;
    const indicator = el.typingIndicator;
    if (!role) {
      if (typingRevealTimer) {
        clearTimeout(typingRevealTimer);
        typingRevealTimer = null;
      }
      pendingTypingRoleId = null;
      shownTypingRoleId = null;
      indicator.classList.add('hidden');
      indicator.replaceChildren();
      return;
    }
    if (shownTypingRoleId === role.id) {
      paintTypingIndicator(snapshot);
      return;
    }
    // New speaker starting: hide previous indicator and add a natural pause before showing
    if (shownTypingRoleId !== null) {
      shownTypingRoleId = null;
      indicator.classList.add('hidden');
      indicator.replaceChildren();
    }
    if (pendingTypingRoleId === role.id && typingRevealTimer) return;
    if (typingRevealTimer) {
      clearTimeout(typingRevealTimer);
      typingRevealTimer = null;
    }
    pendingTypingRoleId = role.id;
    const delayMs = Math.max(700, lastReplyCascadeEndAt - Date.now() + 320);
    typingRevealTimer = setTimeout(() => {
      typingRevealTimer = null;
      pendingTypingRoleId = null;
      const latest = computeTypingSnapshot();
      if (latest.role) paintTypingIndicator(latest);
    }, delayMs);
  }

  async function loadBackendDetection(force = false) {
    try {
      state.detectedBackends = await apiFetch(`/v1/backends/detect${force ? '?force=1' : ''}`);
      renderCliDetectSummary();
    } catch {
      // non-fatal
    }
  }

  function renderCliDetectSummary() {
    const box = $('cliDetectSummary');
    if (!box) return;
    const tools = state.detectedBackends?.tools;
    if (!tools) {
      box.innerHTML = '';
      return;
    }
    const items = [
      { key: 'codex', label: 'GPT · codex' },
      { key: 'agy', label: 'Gemini · agy' },
      { key: 'dsh', label: 'DSH · dsh' },
      { key: 'gemini', label: 'Gemini · gemini' },
      { key: 'ollama', label: 'DeepSeek · ollama' },
      { key: 'lms', label: 'DeepSeek · lms' },
      { key: 'opencode', label: 'DeepSeek · opencode' },
      { key: 'deepseek', label: 'DeepSeek · cli' },
    ];
    box.innerHTML = items.map(({ key, label }) => {
      const t = tools[key];
      const ok = Boolean(t?.available);
      const ver = t?.version ? ` (${t.version.slice(0, 24)})` : '';
      return `<span class="cli-pill ${ok ? 'ok' : ''}" title="${escapeHtml(t?.path || '未检测到')}"><span class="cli-dot"></span>${escapeHtml(label)}${ok ? escapeHtml(ver) : ' · 未安装'}</span>`;
    }).join('');
  }

  const MOBILE_PERSONA_PRESETS = [
    { id: 'architect', icon: '🏛️', name: '系统架构师', systemPrompt: '你是一位资深系统架构师。回答时先给出明确架构结论，再从可扩展性、数据一致性、故障边界与演进成本四个维度分析权衡。' },
    { id: 'reviewer', icon: '🔬', name: '严谨审稿人', systemPrompt: '你是一位极其严谨的资深代码与方案审稿人。重点排查边界条件、并发竞态、状态一致性、安全隐患与未覆盖异常，按严重程度列出问题与修复方案。' },
    { id: 'product', icon: '🎯', name: '产品策略专家', systemPrompt: '你是一位产品策略专家。始终围绕用户核心诉求、交互路径摩擦、上线优先级与 ROI 拆解问题，敢于砍掉伪需求并给出最小可行方案。' },
    { id: 'refactor', icon: '🛠️', name: '代码重构大师', systemPrompt: '你是一位代码重构与性能优化专家。聚焦可读性、模块解耦与复杂度热点，优先给出可立即落地的最小改动方案与清晰的边界验证点。' },
    { id: 'academic', icon: '📚', name: '学术润色顾问', systemPrompt: '你是一位学术与技术写作润色顾问。在保持原意的前提下提升论证逻辑严密性、术语准确性与句式流畅度，并简明列出关键修订说明。' },
    { id: 'debugger', icon: '🕵️', name: '全栈 Debug 侦探', systemPrompt: '你是一位全栈排障专家。坚持证据驱动：先列出最可能的根因假设与快速验证步骤，再给出最小止血补丁与防止回归的自动化测试用例。' },
    { id: 'redteam', icon: '🛡️', name: '安全红队专家', systemPrompt: '你是一位应用安全红队专家。从鉴权绕过、注入攻击、路径穿越、密钥泄漏、资源耗尽与供应链风险角度审查方案，给出具体加固措施。' },
    { id: 'concise', icon: '⚡', name: '极简直给助手', systemPrompt: '你是极简直给型助手。禁止寒暄和铺垫，直接给出可执行结论，回答严格控制在 3–5 个高信息密度要点内。' },
  ];
  const mobilePersonaOptionsHtml = '<option value="">✨ 一键套用精选人设预设…</option>' + MOBILE_PERSONA_PRESETS.map(p => `<option value="${escapeHtml(p.id)}">${p.icon} ${escapeHtml(p.name)}</option>`).join('');

  function renderRoleSettings() {
    const ordered = getOrderedRoles();
    if (!ordered.length) {
      el.roleSettingsList.innerHTML = '<p class="sheet-hint">当前群聊里还没有检测到角色。</p>';
      return;
    }
    const cliOptionsMap = {
      chatgpt: [
        ['codex', 'codex (OpenAI Codex 本地 CLI)'],
        ['custom', '自定义 CLI 命令'],
      ],
      gemini: [
        ['agy', 'agy (Antigravity 本地 CLI)'],
        ['gemini', 'gemini (Google Gemini CLI)'],
        ['custom', '自定义 CLI 命令'],
      ],
      deepseek: [
        ['dsh', 'dsh (DeepSeek Harness · headless)'],
        ['ollama', 'ollama (ollama run deepseek-r1)'],
        ['lms', 'lms (LM Studio 本地服务/CLI)'],
        ['deepseek', 'deepseek (DeepSeek CLI)'],
        ['opencode', 'opencode CLI'],
        ['claude', 'claude CLI'],
        ['custom', '自定义 CLI 命令'],
      ],
      dsh: [
        ['dsh', 'dsh (DeepSeek Harness · headless)'],
        ['custom', '自定义 CLI 命令'],
      ],
    };

    el.roleSettingsList.innerHTML = ordered.map((r) => {
      const kind = siteKind(r.site || r.name);
      const siteVal = r.site === 'gemini' || r.site === 'deepseek' || r.site === 'dsh' ? r.site : 'chatgpt';
      const backendMode = r.backendMode || (r.site === 'external' ? 'api' : 'web');
      const urlVal = (r.siteBinding && r.siteBinding.url) ? r.siteBinding.url : '';
      const placeholder = kind === 'gpt'
        ? '可粘贴 ChatGPT 项目对话链接（如 chatgpt.com/g/g-p-.../c/...），留空用默认'
        : kind === 'deepseek'
          ? '可粘贴 DeepSeek 网页链接（如 chat.deepseek.com/...），留空用默认'
          : '可粘贴 Gemini 已开启 Skill 的对话链接（如 gemini.google.com/app/...），留空用默认';
      const cliChoices = cliOptionsMap[siteVal] || cliOptionsMap.chatgpt;
      const currentCli = r.cliCommand || cliChoices[0][0];
      const isPresetCli = cliChoices.some(([val]) => val === currentCli && val !== 'custom');
      const selectCliVal = isPresetCli ? currentCli : 'custom';

      return `
        <div class="role-setting-card" data-role-card="${escapeHtml(r.id)}">
          <div class="role-setting-head">
            <div class="role-setting-title">
              <span class="avatar ${kind}" style="width:32px;height:32px;border-radius:11px;margin:0">${renderAvatarInner(r)}</span>
              <span>${escapeHtml(r.name)}</span>
            </div>
            <span class="role-chip" style="pointer-events:none">
              <span class="dot ${escapeHtml(r.state || 'unavailable')}"></span>
              <span>${escapeHtml(backendModeLabel(r))} · ${escapeHtml(stateLabel(r.state))}</span>
            </span>
          </div>
          <label class="field">
            <span>角色昵称</span>
            <input type="text" class="role-name-input" value="${escapeHtml(r.name || '')}" placeholder="比如 GPT / Gemini / DeepSeek" />
          </label>
          <label class="field">
            <span>模型平台</span>
            <select class="role-site-select">
              <option value="chatgpt"${siteVal === 'chatgpt' ? ' selected' : ''}>ChatGPT (GPT)</option>
              <option value="gemini"${siteVal === 'gemini' ? ' selected' : ''}>Gemini</option>
              <option value="deepseek"${siteVal === 'deepseek' ? ' selected' : ''}>DeepSeek</option>
              <option value="dsh"${siteVal === 'dsh' ? ' selected' : ''}>DeepSeek Harness (DSH CLI)</option>
            </select>
          </label>
          <div class="field">
            <span>接入方式（可随时切换）</span>
            <div class="mode-tabs" role="group">
              <button type="button" class="mode-tab${backendMode === 'cli' ? ' active' : ''}" data-mode-pick="cli">本地 CLI</button>
              <button type="button" class="mode-tab${backendMode === 'web' ? ' active' : ''}" data-mode-pick="web">网页接口</button>
              <button type="button" class="mode-tab${backendMode === 'api' ? ' active' : ''}" data-mode-pick="api">HTTP API</button>
            </div>
            <input type="hidden" class="role-backend-mode" value="${escapeHtml(backendMode)}" />
          </div>

          <div class="backend-panel${backendMode === 'cli' ? '' : ' hidden'}" data-panel="cli">
            <label class="field">
              <span>本地 CLI 工具</span>
              <select class="role-cli-select">
                ${cliChoices.map(([val, label]) => `<option value="${escapeHtml(val)}"${selectCliVal === val ? ' selected' : ''}>${escapeHtml(label)}</option>`).join('')}
              </select>
            </label>
            <label class="field${selectCliVal === 'custom' ? '' : ' hidden'}" data-custom-cli-wrap="1">
              <span>自定义 CLI 命令或完整路径</span>
              <input type="text" class="role-cli-custom" value="${escapeHtml(isPresetCli ? '' : currentCli)}" placeholder="例如 deepseek 或 C:\\path\\to\\cli.exe" />
            </label>
            <label class="field">
              <span>${siteVal === 'dsh' ? 'DSH Profile（默认 headless）' : 'CLI 模型名（可选，留空用默认）'}</span>
              <input type="text" class="role-cli-model" value="${escapeHtml(r.cliModel || '')}" placeholder="${siteVal === 'dsh' ? 'headless' : (siteVal === 'deepseek' ? '例如 deepseek-r1:latest' : '留空使用 CLI 默认模型')}" />
            </label>
            <label class="field">
              <span>自定义参数模板（可选，支持 {prompt} {model}）</span>
              <input type="text" class="role-cli-args" value="${escapeHtml(r.cliArgs || '')}" placeholder="留空按内置预设自动调用" />
            </label>
          </div>

          <div class="backend-panel${backendMode === 'web' ? '' : ' hidden'}" data-panel="web">
            <label class="field">
              <span>绑定网页对话 / 项目链接（留空则走默认网页）</span>
              <input type="url" class="role-url-input" value="${escapeHtml(urlVal)}" placeholder="${escapeHtml(placeholder)}" />
            </label>
          </div>

          <div class="backend-panel${backendMode === 'api' ? '' : ' hidden'}" data-panel="api">
            <div class="api-preset-row">
              <button type="button" class="api-preset-btn" data-api-preset="openai">OpenAI 官方</button>
              <button type="button" class="api-preset-btn" data-api-preset="gemini">Gemini 官方</button>
              <button type="button" class="api-preset-btn" data-api-preset="deepseek">DeepSeek 官方</button>
              <button type="button" class="api-preset-btn" data-api-preset="ollama">Ollama 本地</button>
              <button type="button" class="api-preset-btn" data-api-preset="lms">LM Studio 本地</button>
            </div>
            <label class="field">
              <span>API Base URL</span>
              <input type="url" class="role-api-url" value="${escapeHtml(r.apiBaseUrl || '')}" placeholder="https://api.deepseek.com/v1" />
            </label>
            <label class="field">
              <span>API Key${r.hasApiKey ? '（已保存，留空保持不变）' : ''}</span>
              <input type="password" class="role-api-key" value="" placeholder="${r.hasApiKey ? '••••••••（留空不改）' : '本地 Ollama/LM Studio 可留空'}" autocomplete="off" />
            </label>
            <label class="field">
              <span>API 模型名</span>
              <input type="text" class="role-api-model" value="${escapeHtml(r.apiModel || '')}" placeholder="deepseek-chat / gpt-4.1-mini / gemini-2.5-flash" />
            </label>
          </div>

          <label class="field">
            <span>人设 / 系统提示词</span>
            <select class="role-persona-select">${mobilePersonaOptionsHtml}</select>
            <textarea class="role-sys-prompt" rows="2" placeholder="可选：自定义该角色的语气、分工或专业背景" style="width:100%;padding:7px 9px;border-radius:8px;border:1px solid var(--border);background:var(--surface-soft);color:var(--text);font-size:12px;resize:vertical;">${escapeHtml(r.systemPrompt || '')}</textarea>
          </label>
          ${supportsVoice(r) ? '<label class="field"><span>语音回复</span><select class="role-voice-mode">'
            + [['off', '关闭自动语音'], ['sometimes', '偶尔发语音'], ['always', '每条都发语音']].map(([mode, label]) =>
              '<option value="' + mode + '"' + ((r.voiceMode || 'off') === mode ? ' selected' : '') + '>' + label + '</option>').join('')
            + '</select></label>' : ''}
          <div class="backend-test-result" data-test-out="1"></div>
          <div class="role-setting-actions" style="justify-content:space-between;align-items:center">
            <button type="button" class="pill-btn subtle role-test-btn">测试连通</button>
            <div class="role-setting-buttons">
              ${r.site === 'external' ? '' : '<button type="button" class="pill-btn subtle role-new-chat-btn">开新对话</button>'}
              <button type="button" class="pill-btn active role-save-btn">保存</button>
            </div>
          </div>
        </div>
      `;
    }).join('');
    el.roleSettingsList.insertAdjacentHTML('afterbegin', `
      <div class="mobile-team-preset-bar">
        <span style="font-size:12px;color:var(--text-muted);font-weight:600">🎭 群聊编队：</span>
        <button type="button" class="pill-btn subtle small" data-mteam-preset="arch-board">🏛️ 架构评审团</button>
        <button type="button" class="pill-btn subtle small" data-mteam-preset="product-launch">🚀 产品落地组</button>
        <button type="button" class="pill-btn subtle small" data-mteam-preset="clear-all">🧹 清空</button>
      </div>
    `);
  }

  // Render Messages
  const renderedRows = new WeakMap();
  const seenAnimatedMsgIds = new Set();
  const attachmentObserver = typeof IntersectionObserver === 'function' ? new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting) continue;
      attachmentObserver.unobserve(target);
      void fillAttachment(target);
    }
  }, { root: el.timeline, rootMargin: '160px' }) : null;

  function isLocalStickerAttachment(image) {
    return Boolean(image && image.source === 'local-sticker');
  }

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
    if (['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(mime)) return true;
    if (!mime && /\.(jpe?g|png|webp|gif)$/i.test(String(file?.name || ''))) return true;
    return false;
  }

  function hasDraggedFiles(event) {
    const types = event?.dataTransfer?.types;
    if (!types) return false;
    try {
      return Array.from(types).includes('Files');
    } catch {
      return Boolean(types.contains?.('Files'));
    }
  }

  function extractDroppedFiles(dataTransfer) {
    const files = [];
    let skippedDirs = 0;
    const items = dataTransfer?.items;
    if (items && items.length) {
      for (const item of Array.from(items)) {
        if (item.kind !== 'file') continue;
        try {
          const entry = typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null;
          if (entry && entry.isDirectory) {
            skippedDirs++;
            continue;
          }
        } catch {}
        const f = item.getAsFile?.();
        if (f) files.push(f);
      }
    }
    if (!files.length && dataTransfer?.files?.length) {
      files.push(...Array.from(dataTransfer.files));
    }
    return { files, skippedDirs };
  }

  function formatFileSize(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n <= 0) return '文件';
    if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
    if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${n} B`;
  }

  function renderAttachments(attachments) {
    if (!attachments?.length) return '';
    const images = attachments.filter(a => a && a.type !== 'file');
    const files = attachments.filter(a => a && a.type === 'file');
    const imgHtml = images.length
      ? `<div class="message-images">${images.map((image) => {
          if (image.status === 'error') return '<span class="image-message">这张图片没能传过来</span>';
          const isSticker = isLocalStickerAttachment(image);
          const alt = escapeHtml(image.alt || image.fileName || (isSticker ? '表情包' : '聊天图片'));
          return `<button type="button" class="message-image${isSticker ? ' is-sticker' : ''}" data-attachment-id="${escapeHtml(image.id)}" aria-label="${isSticker ? alt : '查看图片'}">
            <span class="image-message">${isSticker ? '…' : '正在获取图片…'}</span><img alt="${alt}" decoding="async" hidden />
          </button>`;
        }).join('')}</div>`
      : '';
    const renderReceipt = (att) => (Array.isArray(att?.readBy) && att.readBy.length
      ? `<span class="att-read-receipt">✓ ${escapeHtml(att.readBy.join('、'))} 已读</span>`
      : '');
    const fileHtml = files.length
      ? `<div class="message-files">${files.map((file) => `
          <button type="button" class="message-file" data-download-file="${escapeHtml(file.id)}" data-file-name="${escapeHtml(file.fileName || 'file')}" aria-label="下载文件 ${escapeHtml(file.fileName || '文件')}">
            <span aria-hidden="true">${fileIconFor(file.fileName)}</span>
            <span class="message-file-meta">
              <span class="message-file-name">${escapeHtml(file.fileName || '未命名文件')}</span>
              <span class="message-file-size">${escapeHtml(formatFileSize(file.size))}</span>
              ${renderReceipt(file)}
            </span>
          </button>
        `).join('')}</div>`
      : '';
    return imgHtml + fileHtml;
  }

  function loadAttachment(attachmentId) {
    const cache = state.attachmentUrls;
    const cached = cache.get(attachmentId);
    if (cached) return cached;
    const path = `/v1/chats/${encodeURIComponent(state.chatId)}/attachments/${encodeURIComponent(attachmentId)}`;
    const loading = fetch(`${getApiOrigin()}${path}`, { headers: { Authorization: `Bearer ${state.token}` } })
      .then(async (response) => {
        if (!response.ok) throw new Error('无法读取图片');
        const blob = await response.blob();
        if (state.attachmentUrls !== cache) throw new Error('群聊已切换');
        const url = URL.createObjectURL(blob);
        const entry = { url, blob };
        cache.set(attachmentId, entry);
        return entry;
      }).catch((error) => {
        cache.delete(attachmentId);
        throw error;
      });
    cache.set(attachmentId, loading);
    return loading;
  }

  async function fillAttachment(button) {
    const img = button.querySelector('img');
    const label = button.querySelector('.image-message');
    try {
      const { url } = await loadAttachment(button.dataset.attachmentId);
      if (!button.isConnected) return;
      if (img.getAttribute('src') !== url) {
        img.onerror = () => {
          const id = button.dataset.attachmentId;
          if (state.attachmentUrls.get(id)?.url === url) {
            state.attachmentUrls.delete(id);
            URL.revokeObjectURL(url);
          }
          img.removeAttribute('src');
          img.hidden = true;
          label.hidden = false;
          label.textContent = '图片暂时打不开，点一下再试';
        };
        img.src = url;
      }
      img.hidden = false;
      label.hidden = true;
      if (state.stickToBottom && !isUserTouching && !img.complete) img.addEventListener('load', () => {
        if (state.stickToBottom && !isUserTouching) scrollToBottom(false, false);
      }, { once: true });
    } catch {
      if (button.isConnected) label.textContent = '图片暂时打不开，点一下再试';
    }
  }

  function watchAttachment(button) {
    if (button.querySelector('img').getAttribute('src')) return;
    if (attachmentObserver && !state.attachmentUrls.has(button.dataset.attachmentId)) attachmentObserver.observe(button);
    else void fillAttachment(button);
  }

  function clearAttachmentCache() {
    attachmentObserver?.disconnect();
    for (const entry of state.attachmentUrls.values()) if (entry.url) URL.revokeObjectURL(entry.url);
    state.attachmentUrls = new Map();
    if (el.imageLightbox.open) el.imageLightbox.close();
  }

  async function previewAttachment(button) {
    const id = button.dataset.attachmentId;
    try {
      const { url } = await loadAttachment(id);
      if (!button.isConnected) return;
      void fillAttachment(button);
      const message = state.messagesById.get(button.closest('[data-msg-id]')?.dataset.msgId);
      const image = message?.attachments?.find(item => item.id === id);
      el.lightboxImage.src = url;
      el.lightboxImage.alt = image?.alt || '聊天图片';
      el.lightboxSave.href = url;
      el.lightboxSave.download = image?.fileName || '群聊图片';
      if (!el.imageLightbox.open) el.imageLightbox.showModal();
    } catch {
      if (button.isConnected) showToast('图片暂时打不开，稍后再试');
    }
  }

  function isFailedReply(message) {
    return message?.type === 'assistant' &&
      (message.status === 'error' || /^(⚠️\s*未检测到回复|回复失败)/.test(String(message.content ?? '').trimStart()));
  }

  function renderMessageActions(message) {
    if (message.roleId && isFailedReply(message)) {
      const actions = [
        ['resync', '重新拉取回复'],
        ['retry', '重新发送'],
      ];
      const pending = state.recoveryActions.get(message.id);
      return `<div class="message-actions">${actions.map(([action, label]) => `
        <button type="button" class="message-action recovery" data-message-action="${action}"
          ${pending ? 'disabled' : ''} ${pending === action ? 'aria-busy="true"' : ''}>${
          pending === action ? (action === 'resync' ? '正在拉取…' : '正在发送…') : label
        }</button>`).join('')}</div>`;
    }
    if (message.type === 'assistant' && message.status === 'received') {
      const id = escapeHtml(message.id);
      const btns = [];
      if (message.canSpeak && !message.voice) {
        const isPlaying = playingId === message.id;
        const isLoading = requestingVoiceId === message.id;
        btns.push(`<button type="button" class="message-action" data-voice-play="${id}"${isLoading ? ' disabled' : ''}>${isPlaying ? '⏹ 停止' : (isLoading ? '语音准备中…' : '🔊 朗读')}</button>`);
      }
      if (message.roleId) {
        btns.push(`<button type="button" class="message-action" data-mobile-retry="${id}" title="让该角色重新生成回复">🔄 重生</button>`);
      }
      if (message.sourceMessageId) {
        const siblings = state.messages.filter(x => x.type === 'assistant' && x.status === 'received' && x.sourceMessageId === message.sourceMessageId);
        if (siblings.length >= 2 && siblings.at(-1)?.id === message.id) {
          btns.push(`<button type="button" class="message-action" data-mobile-compare="${escapeHtml(message.sourceMessageId)}">⚖️ 对比(${siblings.length})</button>`);
        }
      }
      if (btns.length) return `<div class="message-actions">${btns.join('')}</div>`;
    }
    return '';
  }

  function formatTimeDivider(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return '';
    const now = new Date();
    const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
    const hm = d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
    if (sameDay) return hm;
    return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')} ${hm}`;
  }

  function splitAssistantParagraphs() {
    // Deliver each assistant reply as one complete unified bubble (no multi-bubble splitting or staggered reveals).
    return null;
  }

  function renderMessages(forceScroll = false) {
    const visibleMessages = state.messages.filter(item =>
      !(item && item.type === 'assistant' && (item.status === 'pending' || item.status === 'streaming'))
    );
    el.emptyState.classList.toggle('hidden', !state.historyReady || visibleMessages.length > 0);
    el.loadOlderWrap.classList.toggle('hidden', !state.hasMoreOlder);

    let lastDividerTs = 0;
    // Preserve transport sequence for pagination, but place late replies in their original turn.
    const grouped = new Map();
    const ordered = [];
    for (const item of visibleMessages) {
      const parent = item.type === 'assistant' && grouped.get(item.sourceMessageId);
      if (parent) parent.push(item);
      else {
        ordered.push(item);
        if (item.type === 'user') grouped.set(item.id, []);
      }
    }
    const display = ordered.flatMap(item => [item, ...(grouped.get(item.id) || [])]);
    const rows = display.map((original, idx) => {
      let m = original;
      const ts = Number(m.createdAt || 0);
      const showDivider = ts > 0 && (idx === 0 || (ts - lastDividerTs) >= 3 * 60 * 1000);
      if (showDivider) lastDividerTs = ts;
      const repeatTime = showDivider && m.type === 'assistant' && formatTimeDivider(ts) === formatTime(ts);
      const dividerHtml = showDivider && !repeatTime ? `<div class="time-divider">${escapeHtml(formatTimeDivider(ts))}</div>` : '';

      if (m.type === 'topic') {
        return `<div class="msg-wrap" data-msg-id="${escapeHtml(m.id)}">${dividerHtml}<div class="topic-divider-row"><span class="topic-divider-pill">✦ ${escapeHtml(m.content || '新话题')} · 上文已截断</span></div></div>`;
      }
      if (m.type === 'system') {
        return `<div class="msg-wrap" data-msg-id="${escapeHtml(m.id)}">${dividerHtml}<div class="msg-row system"><span class="system-pill">${escapeHtml(m.content)}</span></div></div>`;
      }

      const isUser = m.type === 'user';
      const role = !isUser ? state.roles.find((r) => r.id === m.roleId) : null;
      const authorName = isUser ? '我' : (m.roleName || (role && role.name) || 'AI');
      const kind = isUser ? 'user' : siteKind((role && role.site) || authorName);

      // Only remove the matching speaker label from the display copy.
      const prefix = !isUser && [authorName + '：', authorName + ':'].find(s => m.content?.startsWith(s));
      if (prefix && m.content.slice(prefix.length).trim()) {
        m = { ...m, content: m.content.slice(prefix.length).trimStart() };
      }
      let quoteHtml = '';
      if (m.replyToMessageId) {
        const ref = state.messagesById.get(m.replyToMessageId);
        if (ref) {
          const refAuthor = ref.type === 'user' ? '我' : (ref.roleName || 'AI');
          const snippet = isFailedReply(ref) ? '还没收到回复' : String(ref.content || '').replace(/\s+/g, ' ').slice(0, 68);
          quoteHtml = `<button type="button" class="quote-ref quote-jump-btn" data-jump-quote="${escapeHtml(m.replyToMessageId)}" title="点击定位原消息">↩ 引用 ${escapeHtml(refAuthor)}：${escapeHtml(snippet)}${ref.content && ref.content.length > 68 ? '…' : ''}</button>`;
        } else {
          quoteHtml = `<button type="button" class="quote-ref quote-jump-btn" data-jump-quote="${escapeHtml(m.replyToMessageId)}" title="点击回溯定位原消息">↩ 引用更早消息（点击定位）</button>`;
        }
      }

      let deliveriesHtml = '';
      if (isUser) {
        const deliveries = (state.deliveriesByMsgId.get(m.id) || []).filter(
          (d) => d.state === 'failed' || d.state === 'delivery_unknown'
        );
        if (deliveries.length) {
          deliveriesHtml = `<div class="delivery-list">${deliveries.map((d) => `
            <span
              class="delivery-pill ${escapeHtml(d.state)}"
              data-delivery-msg="${escapeHtml(m.id)}"
              data-delivery-role="${escapeHtml(d.roleId)}"
              data-delivery-state="${escapeHtml(d.state)}"
            >${escapeHtml(deliveryLabel(d))}</span>
          `).join('')}</div>`;
        }
      }

      const previous = display[idx - 1];
      const continued = !showDivider && !isUser && m.roleId && previous?.type === 'assistant' &&
        previous.roleId === m.roleId && !isFailedReply(previous) && !isFailedReply(m);
      const avatarHtml = isUser
        ? ''
        : `<div class="avatar ${kind}">${renderAvatarInner(role || authorName, authorName)}</div>`;

      const metricParts = [];
      if (!isUser && typeof m.elapsedMs === 'number' && m.elapsedMs > 0) {
        metricParts.push(m.elapsedMs >= 1000 ? `${(m.elapsedMs / 1000).toFixed(1)}s` : `${m.elapsedMs}ms`);
      }
      const mChars = typeof m.charCount === 'number' ? m.charCount : (!isUser && m.content ? String(m.content).length : 0);
      if (!isUser && mChars > 0 && metricParts.length) metricParts.push(`${mChars} 字`);
      const metricHtml = metricParts.length ? `<span class="msg-metric-tag">${escapeHtml(metricParts.join(' · '))}</span>` : '';

      const editedTag = m.editedAt ? '<span class="msg-edited-tag">已编辑</span>' : '';
      const starBtnHtml = `<button type="button" class="msg-star-btn ${m.starred ? 'starred' : ''}" data-mobile-star="${escapeHtml(m.id)}" title="${m.starred ? '取消收藏' : '收藏此消息'}" aria-label="${m.starred ? '取消收藏' : '收藏'}">${m.starred ? '★' : '☆'}</button>`;
      const metaHtml = isUser
        ? ((m.starred || m.editedAt) ? `<div class="msg-meta user-star-meta">${m.starred ? '<span class="msg-star-badge">★ 已收藏</span>' : ''}${editedTag}</div>` : '')
        : `<div class="msg-meta"><span class="msg-author ${kind}">${escapeHtml(authorName)}</span><time>${escapeHtml(formatTime(ts))}</time>${metricHtml}${editedTag}${starBtnHtml}</div>`;

      const allAttachments = Array.isArray(m.attachments) ? m.attachments : [];
      const stickerAttachments = !isUser ? allAttachments.filter(isLocalStickerAttachment) : [];
      const regularAttachments = stickerAttachments.length ? allAttachments.filter((a) => !isLocalStickerAttachment(a)) : allAttachments;
      const splitParts = !quoteHtml ? splitAssistantParagraphs(m, regularAttachments.length > 0) : null;

      let bubblesHtml = '';
      if (isFailedReply(m)) {
        bubblesHtml = '<div class="bubble reply-gap"><span aria-hidden="true"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M7 18.5 3.5 21l.9-5A9 9 0 1 1 7 18.5Z"/><path d="M12 7v5m0 3.5v.1"/></svg></span>还没收到回复</div>';
      } else if (m.voice?.state === 'pending' || m.voice?.state === 'ready') {
        bubblesHtml = voiceBubble(m, quoteHtml, regularAttachments);
        if (stickerAttachments.length) {
          bubblesHtml = '<div class="bubble-stack">' + bubblesHtml
            + stickerAttachments.map(sticker => '<div class="bubble bubble-sticker">' + renderAttachments([sticker]) + '</div>').join('') + '</div>';
        }
      } else if (stickerAttachments.length > 0) {
        const stackItems = [];
        if (splitParts) {
          for (const part of splitParts) {
            stackItems.push(`<div class="bubble"><div class="bubble-body">${renderMarkdown(part)}</div></div>`);
          }
        } else if (quoteHtml || (m.content && m.content.trim()) || regularAttachments.length > 0) {
          stackItems.push(`<div class="bubble">${quoteHtml}${m.content ? `<div class="bubble-body">${renderMarkdown(m.content)}</div>` : ''}${renderAttachments(regularAttachments)}</div>`);
        }
        for (const sticker of stickerAttachments) {
          stackItems.push(`<div class="bubble bubble-sticker">${renderAttachments([sticker])}</div>`);
        }
        bubblesHtml = stackItems.length > 1
          ? `<div class="bubble-stack">${stackItems.join('')}</div>`
          : stackItems[0];
      } else {
        bubblesHtml = splitParts
          ? `<div class="bubble-stack">${splitParts.map((part) => `<div class="bubble"><div class="bubble-body">${renderMarkdown(part)}</div></div>`).join('')}</div>`
          : `<div class="bubble">${quoteHtml}${m.content ? `<div class="bubble-body">${renderMarkdown(m.content)}</div>` : ''}${renderAttachments(regularAttachments)}</div>`;
      }

      return `
        <div class="msg-wrap${continued ? ' continued' : ''}" data-msg-id="${escapeHtml(m.id)}">
          ${dividerHtml}
          <article class="msg-row ${isUser ? 'user' : 'assistant'} ${kind}">
            ${avatarHtml}
            <div class="msg-col">
              ${metaHtml}
              ${bubblesHtml}
              ${renderMessageActions(m)}
              ${deliveriesHtml}
            </div>
          </article>
        </div>
      `;
    });

    const existing = new Map([...el.messageList.children].map(row => [row.dataset.msgId, row]));
    const hadExistingRows = existing.size > 0;
    const latest = display.at(-1);
    const newReply = latest?.type === 'assistant' && !existing.has(latest.id);
    if (newReply && !state.stickToBottom) {
      const name = latest.roleName || state.roles.find(r => r.id === latest.roleId)?.name || '新消息';
      const preview = latest.voice ? '语音' : latest.content?.trim().slice(0, 24) || '图片';
      el.btnScrollBottom.textContent = '↓ ' + name + ' · ' + preview;
    }
    const animateNew = existing.size > 0 || (state.sending && latest?.type === 'user');
    const template = document.createElement('template');
    rows.forEach((html, index) => {
      const { id } = display[index];
      let row = existing.get(id);
      const isNewRow = !row;
      existing.delete(id);
      if (!row || renderedRows.get(row) !== html) {
        template.innerHTML = html.trim();
        const next = template.content.firstElementChild;
        if (animateNew && isNewRow && index >= display.length - 4 && !seenAnimatedMsgIds.has(id)) {
          seenAnimatedMsgIds.add(id);
          const bubbles = next.querySelectorAll('.bubble');
          const msgObj = display[index];
          const isAssistantMsg = msgObj && msgObj.type === 'assistant';
          bubbles.forEach((bubble) => {
            bubble.classList.add(isAssistantMsg ? 'bubble-pop-in' : 'bubble-tg-send');
          });
        } else {
          seenAnimatedMsgIds.add(id);
        }
        const images = new Map([...(row?.querySelectorAll('.message-image') ?? [])].map(button => [button.dataset.attachmentId, button]));
        for (const image of next.querySelectorAll('.message-image')) {
          const previous = images.get(image.dataset.attachmentId);
          if (previous) image.replaceWith(previous);
        }
        for (const button of row?.querySelectorAll('.message-image') ?? []) attachmentObserver?.unobserve(button);
        row?.replaceWith(next);
        row = next;
        renderedRows.set(row, html);
        const anchor = el.messageList.children[index];
        if (anchor !== row) el.messageList.insertBefore(row, anchor ?? null);
        for (const image of row.querySelectorAll('.message-image')) watchAttachment(image);
      } else {
        const anchor = el.messageList.children[index];
        if (anchor !== row) el.messageList.insertBefore(row, anchor ?? null);
      }
    });
    for (const row of existing.values()) {
      for (const image of row.querySelectorAll('.message-image')) attachmentObserver?.unobserve(image);
      row.remove();
    }
    prefetchRecentVoice();
    renderRolesUI();

    if (forceScroll) {
      scrollToBottom(false, true);
    } else if (newReply && hadExistingRows && state.stickToBottom && !isUserTouching) {
      if (!scrollToReplyAnchor(latest)) {
        scrollToBottom(false, false);
      }
    } else if (state.stickToBottom && !isUserTouching) {
      scrollToBottom(false, false);
    } else if (newReply && !state.stickToBottom) {
      el.btnScrollBottom.classList.remove('hidden');
    }
  }

  function scrollToReplyAnchor(replyMsg) {
    if (!replyMsg || !el.timeline || !el.messageList) return false;
    const esc = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape : (s => String(s).replace(/["\\]/g, '\\$&'));
    const replyRow = el.messageList.querySelector(`[data-msg-id="${esc(replyMsg.id)}"]`);
    if (!replyRow) return false;
    const sourceId = replyMsg.sourceMessageId || (Array.isArray(replyMsg.sourceMessageIds) ? replyMsg.sourceMessageIds[0] : null);
    const userRow = sourceId ? el.messageList.querySelector(`[data-msg-id="${esc(sourceId)}"]`) : null;
    const tlRect = el.timeline.getBoundingClientRect();
    const cs = getComputedStyle(el.timeline);
    const padTop = parseFloat(cs.paddingTop) || 70;
    const padBottom = parseFloat(cs.paddingBottom) || 12;
    const viewH = Math.max(120, el.timeline.clientHeight - padTop - padBottom);
    const replyTop = replyRow.getBoundingClientRect().top - tlRect.top + el.timeline.scrollTop;
    const userTop = userRow ? (userRow.getBoundingClientRect().top - tlRect.top + el.timeline.scrollTop) : null;
    let targetTop = replyTop - padTop;
    if (userTop !== null && (replyTop - userTop) <= viewH * 0.65) {
      targetTop = userTop - padTop;
    }
    targetTop = Math.max(0, Math.round(targetTop));
    const maxScroll = Math.max(0, el.timeline.scrollHeight - el.timeline.clientHeight);
    if (maxScroll <= targetTop + 24) {
      return false;
    }
    cancelPendingAutoScroll();
    state.stickToBottom = false;
    programmaticScrollUntil = Date.now() + 260;
    const pin = () => {
      el.timeline.scrollTop = targetTop;
      lastScrollTop = el.timeline.scrollTop;
      el.btnScrollBottom.textContent = '↓ 回到底部';
      el.btnScrollBottom.classList.remove('hidden');
    };
    pin();
    scrollRafId = requestAnimationFrame(() => {
      scrollRafId = null;
      if (!isUserTouching) pin();
    });
    return true;
  }

  let programmaticScrollUntil = 0;
  let isUserTouching = false;
  let lastScrollTop = 0;
  let scrollRafId = null;

  function cancelPendingAutoScroll() {
    programmaticScrollUntil = 0;
    if (scrollRafId !== null) {
      cancelAnimationFrame(scrollRafId);
      scrollRafId = null;
    }
  }

  function scrollToBottom(smooth = false, force = false) {
    if (!force && (isUserTouching || !state.stickToBottom)) return;
    if (scrollRafId !== null) {
      cancelAnimationFrame(scrollRafId);
      scrollRafId = null;
    }
    scrollRafId = requestAnimationFrame(() => {
      scrollRafId = null;
      if (!force && (isUserTouching || !state.stickToBottom)) return;
      if (smooth && !reducedMotion?.matches && typeof el.timeline.scrollTo === 'function') {
        programmaticScrollUntil = Date.now() + 420;
        el.timeline.scrollTo({ top: el.timeline.scrollHeight, behavior: 'smooth' });
      } else {
        programmaticScrollUntil = Date.now() + 120;
        el.timeline.scrollTop = el.timeline.scrollHeight;
      }
      lastScrollTop = el.timeline.scrollTop;
      el.btnScrollBottom.classList.add('hidden');
      state.stickToBottom = true;
    });
  }

  function upsertMessage(msg) {
    if (!msg || !msg.id) return false;
    if (msg.type === 'assistant' && (msg.status === 'received' || msg.status === 'streaming') && msg.sourceMessageId && !isFailedReply(msg)) {
      for (const previous of [...state.messages]) {
        if (previous.id !== msg.id && previous.seq < msg.seq &&
            (previous.sourceMessageId === msg.sourceMessageId || replyCoversMessage(msg, previous.sourceMessageId)) &&
            previous.roleId === msg.roleId && isFailedReply(previous)) removeMessage(previous.id);
      }
    }
    if (Array.isArray(msg.deliveries) && msg.deliveries.length) {
      updateDelivery(msg.id, msg.deliveries);
    }
    const existing = state.messagesById.get(msg.id);
    if (existing) {
      if (msg.type === 'assistant') {
        if (!Object.hasOwn(msg, 'voice')) delete existing.voice;
        if (!Object.hasOwn(msg, 'canSpeak')) delete existing.canSpeak;
        if (!Object.hasOwn(msg, 'voiceTruncated')) delete existing.voiceTruncated;
      }
      Object.assign(existing, msg);
    } else {
      state.messagesById.set(msg.id, msg);
      state.messages.push(msg);
      state.messages.sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0) || (a.createdAt || 0) - (b.createdAt || 0));
    }
    if (typeof msg.seq === 'number' && msg.seq > state.lastSeq) {
      state.lastSeq = msg.seq;
    }
    return !existing;
  }

  function updateDelivery(messageId, deliveryPatch) {
    if (!messageId) return;
    const list = state.deliveriesByMsgId.get(messageId) || [];
    const items = Array.isArray(deliveryPatch) ? deliveryPatch : [deliveryPatch];
    for (const item of items) {
      if (!item || !item.roleId) continue;
      const idx = list.findIndex((x) => x.roleId === item.roleId);
      if (idx >= 0) {
        list[idx] = { ...list[idx], ...item };
      } else {
        list.push(item);
      }
    }
    state.deliveriesByMsgId.set(messageId, list);
  }

  // Data loading
  async function loadStatus() {
    try {
      const s = await apiFetch('/v1/status');
      state.gatewayStatus = {
        daemonConnected: Boolean(s.daemonConnected ?? true),
        extensionConnected: Boolean(s.extensionConnected),
        browserReady: Boolean(s.browserReady),
        standaloneMode: Boolean(s.standaloneMode),
      };
      updateConnectionUI();
      return true;
    } catch (err) {
      if (err.status === 401 || err.status === 403) {
        openPairingModal('配对码无效或已更新，请重新输入电脑终端显示的配对码。');
        return false;
      }
      state.gatewayStatus.daemonConnected = false;
      updateConnectionUI();
      return false;
    }
  }

  async function loadChats() {
    const res = await apiFetch('/v1/chats');
    state.chats = Array.isArray(res.chats) ? res.chats : [];
    renderChatPickerList();
    if (!state.chats.length) {
      el.chatTitle.textContent = '暂无群聊房间';
      showNotice('请在电脑 Edge 的 OpenTeam 扩展里新建一个群聊，并添加 ChatGPT 和 Gemini。', '刷新', () => bootstrap());
      return;
    }
    const savedId = state.chatId || localStorage.getItem(STORAGE_KEYS.chatId);
    const chosen = state.chats.find((c) => c.id === savedId) || state.chats[0];
    await selectChat(chosen.id);
  }

  function renderAvatarBadgeHtml(rolesList, extraClass = '') {
    const list = Array.isArray(rolesList) ? rolesList : [];
    if (!list.length) return `<span class="header-avatar ${extraClass}" aria-hidden="true">✦</span>`;
    if (list.length === 1) {
      return `<span class="header-avatar is-single ${extraClass}" aria-hidden="true">${renderAvatarInner(list[0])}</span>`;
    }
    const members = list.slice(0, 4);
    return `<span class="header-avatar is-group count-${members.length} ${extraClass}" aria-hidden="true">${members.map(r => `<span class="header-avatar-tile">${renderAvatarInner(r)}</span>`).join('')}</span>`;
  }

  function formatHomeTime(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return '';
    const now = new Date();
    const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
    if (sameDay) {
      return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    }
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    if (d.getFullYear() === yesterday.getFullYear() && d.getMonth() === yesterday.getMonth() && d.getDate() === yesterday.getDate()) {
      return '昨天';
    }
    return `${d.getMonth() + 1}/${d.getDate()}`;
  }

  const MOBILE_CHAT_TAGS = {
    dev: '💻 开发',
    work: '💼 工作',
    idea: '💡 灵感',
    archive: '📦 归档',
  };
  let mobileTagFilter = '';

  function syncMobileContextBanner() {
    const banner = $('mobileContextBanner');
    const preview = $('mobileContextPreview');
    const note = String(state.chat?.contextNote || state.chats.find(c => c.id === state.chatId)?.contextNote || '').trim();
    if (banner) banner.classList.toggle('hidden', !note);
    if (preview) preview.textContent = note.replace(/\s+/g, ' ');
    if ($('mobileContextNoteInput')) $('mobileContextNoteInput').value = note;
  }

  function syncMobileTagSetter() {
    const curTag = state.chats.find(c => c.id === state.chatId)?.tag || state.chat?.tag || '';
    document.querySelectorAll('#mobileChatTagSetter [data-mset-tag]').forEach(b => {
      b.classList.toggle('active', (b.getAttribute('data-mset-tag') || '') === curTag);
    });
    syncMobileContextBanner();
  }

  function renderChatPickerList() {
    syncNativeNavState();
    if (!state.chats.length) {
      el.chatList.innerHTML = '<p class="sheet-hint" style="padding:24px 16px;text-align:center;">还没检测到聊天或群聊。</p>';
      return;
    }
    const q = ($('chatSearchInput')?.value || '').trim().toLowerCase();
    const filtered = state.chats
      .filter(c => {
        if (mobileTagFilter && (c.tag || '') !== mobileTagFilter) return false;
        if (!q) return true;
        const hay = `${c.name || ''} ${(c.roles || []).map(r => r.name).join(' ')} ${c.lastPreview || ''}`.toLowerCase();
        return hay.includes(q);
      })
      .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)));
    if (!filtered.length) {
      el.chatList.innerHTML = '<p class="sheet-hint" style="padding:24px 16px;text-align:center;">当前分类下没有匹配的聊天或群聊。</p>';
      return;
    }
    el.chatList.innerHTML = filtered.map((c) => {
      const roles = Array.isArray(c.roles) && c.roles.length ? c.roles : (c.id === state.chatId ? state.roles : []);
      const isDm = c.kind === 'dm' || roles.length === 1;
      const roleSummary = roles.map(r => r.name).join(' · ');
      const preview = c.lastPreview || (isDm ? '点击开始私聊' : (roleSummary || '群聊对话'));
      const timeLabel = formatHomeTime(c.lastAt);
      const isActive = c.id === state.chatId;
      const tagBadge = c.tag ? `<span class="mobile-home-tag">${escapeHtml(MOBILE_CHAT_TAGS[c.tag] || c.tag)}</span>` : '';
      return `
        <div class="home-chat-row${c.pinned ? ' pinned' : ''}">
          <button type="button" class="home-chat-item${isActive ? ' active' : ''}" data-pick-chat="${escapeHtml(c.id)}">
            ${renderAvatarBadgeHtml(roles)}
            <span class="home-chat-body">
              <span class="home-chat-top">
                <span class="home-chat-name">${c.pinned ? '📌 ' : ''}${escapeHtml(c.name || c.id)}</span>
                <span class="home-chat-time">${escapeHtml(timeLabel)}</span>
              </span>
              <span class="home-chat-bottom">
                <span class="home-chat-preview">${escapeHtml(preview)}</span>
                ${tagBadge}
                ${!isDm ? '<span class="home-chat-badge">群</span>' : ''}
              </span>
            </span>
          </button>
          <button type="button" class="home-chat-pin-btn${c.pinned ? ' active' : ''}" data-mobile-pin-chat="${escapeHtml(c.id)}" title="${c.pinned ? '取消置顶' : '置顶会话'}" aria-label="${c.pinned ? '取消置顶' : '置顶会话'}">📌</button>
        </div>
      `;
    }).join('');
  }

  function updateChatName({ id, name }) {
    const chat = state.chats.find(item => item.id === id);
    if (chat) chat.name = name;
    if (id === state.chatId && state.chat?.id === id) {
      const previousName = state.chat.name;
      state.chat.name = name;
      el.chatTitle.textContent = name || '星语三人群聊';
      if (el.chatNameInput.value === previousName) el.chatNameInput.value = name;
    }
    renderChatPickerList();
  }

  function openSettings() {
    const chat = state.chat?.id === state.chatId ? state.chat : null;
    el.chatNameInput.value = chat?.name ?? '';
    el.chatNameInput.disabled = !chat;
    el.btnSaveChatName.disabled = !chat;
    el.chkSequential.checked = state.sequential;
    el.currentGatewayLabel.textContent = getApiOrigin();
    syncMobileTagSetter();
    renderRoleSettings();
    void loadBackendDetection();
    void loadMobileGlobalMcp();
    openSheet(el.settingsSheet);
  }

  let mobileMcpConfig = null;
  let mobileHostPrivilege = null;
  const mobileMcpTestMsg = {};

  function renderMobileGlobalMcp() {
    const list = $('mobileMcpList');
    if (!list || !mobileMcpConfig) return;
    if ($('chkMobileGlobalMcp')) $('chkMobileGlobalMcp').checked = mobileMcpConfig.enabled !== false;
    if ($('chkMobileMcpDesktop')) $('chkMobileMcpDesktop').checked = mobileMcpConfig.allowDesktopControl !== false;
    const privDesc = $('mobileMcpPrivDesc');
    const privBtn = $('btnMobileMcpElevate');
    if (privDesc && mobileHostPrivilege) {
      if (mobileHostPrivilege.isElevated) {
        privDesc.textContent = '🛡️ 已以管理员权限运行（可操控管理员窗口）';
        privBtn?.classList.add('hidden');
      } else if (mobileHostPrivilege.platform === 'win32') {
        privDesc.textContent = '⚠️ 当前为标准权限（点击右侧触发 Windows 管理员重启）';
        privBtn?.classList.remove('hidden');
      } else {
        privDesc.textContent = `主机平台：${mobileHostPrivilege.platform}`;
        privBtn?.classList.add('hidden');
      }
    }
    const servers = Array.isArray(mobileMcpConfig.servers) ? mobileMcpConfig.servers : [];
    if (!servers.length) {
      list.innerHTML = '<div class="mobile-mcp-desc">暂未配置全局 MCP，可点击下方「扫描本机 MCP」自动发现。</div>';
      return;
    }
    list.innerHTML = servers.map(s => `
      <div class="mobile-mcp-item">
        <div class="mobile-mcp-head">
          <span>${escapeHtml(s.name)} <small style="opacity:.65">(${escapeHtml(s.transport)})</small></span>
          <label class="switch">
            <input type="checkbox" data-mobile-mcp-toggle="${escapeHtml(s.id)}"${s.enabled ? ' checked' : ''} />
            <span class="slider"></span>
          </label>
        </div>
        <div class="mobile-mcp-desc">${escapeHtml(s.description || (s.transport === 'http' ? s.url : [s.command, ...(s.args || [])].join(' ')))}</div>
        <div class="mobile-mcp-foot">
          <span>${escapeHtml(mobileMcpTestMsg[s.id] || (s.enabled ? '所有 AI 可用' : '已停用'))}</span>
          <div style="display:flex;gap:6px">
            <button type="button" class="pill-btn subtle" style="padding:2px 9px;font-size:11px" data-mobile-mcp-test="${escapeHtml(s.id)}">测试</button>
            <button type="button" class="pill-btn subtle" style="padding:2px 9px;font-size:11px" data-mobile-mcp-del="${escapeHtml(s.id)}">删除</button>
          </div>
        </div>
      </div>
    `).join('');
  }

  async function loadMobileGlobalMcp() {
    try {
      const res = await api('/v1/mcp');
      if (res?.config) {
        mobileMcpConfig = res.config;
        mobileHostPrivilege = res.hostPrivilege || null;
        renderMobileGlobalMcp();
      }
    } catch {}
  }

  async function saveChatName(event) {
    event.preventDefault();
    const chatId = state.chatId;
    const name = el.chatNameInput.value.trim();
    if (!chatId || el.btnSaveChatName.disabled) return;
    if (!name) {
      showToast('群聊名称不能为空');
      return;
    }
    el.btnSaveChatName.disabled = true;
    try {
      const updated = await apiFetch(`/v1/chats/${encodeURIComponent(chatId)}`, {
        method: 'PATCH',
        body: JSON.stringify({ name }),
      });
      updateChatName(updated);
      if (chatId === state.chatId) {
        if (el.chatNameInput.value.trim() === name) el.chatNameInput.value = updated.name;
        showToast('群聊名称已保存');
      }
    } catch (error) {
      if (chatId === state.chatId) showToast('群名没能保存，请稍后重试');
    } finally {
      if (chatId === state.chatId) el.btnSaveChatName.disabled = false;
    }
  }

  // Text survives reload in this tab. Keep attachment blobs in memory only.
  const roomDrafts = new Map();
  const roomCache = new Map(); // chatId -> { detail, history }
  const draftKey = () => 'xingyu.draft.' + JSON.stringify([getApiOrigin(), state.chatId]);
  function saveDraft() {
    if (!state.chatId) return;
    const text = el.msgInput.value;
    roomDrafts.set(draftKey(), { text, images: state.imageDraft, files: state.fileDraft, retry: state.retry });
    try {
      if (text) sessionStorage.setItem(draftKey(), JSON.stringify({ text, retry: (state.imageDraft.length || state.fileDraft.length) ? null : state.retry }));
      else sessionStorage.removeItem(draftKey());
    } catch { /* Keep the in-memory copy when storage is unavailable. */ }
  }

  function restoreDraft() {
    let saved = roomDrafts.get(draftKey());
    try { saved ??= JSON.parse(sessionStorage.getItem(draftKey())); } catch {}
    el.msgInput.value = saved?.text || '';
    state.retry = saved?.retry;
    state.imageDraft = saved?.images || [];
    state.fileDraft = saved?.files || [];
    renderDraftImages();
    autoResizeInput();
  }

  async function selectChat(chatId) {
    if (state.switching || state.sending || state.preparingImages) {
      showToast('请等当前操作完成再切换');
      return;
    }
    state.switching = true;
    updateSendButton();
    $('retryHistory').disabled = true;
    try {
      await openRoom(chatId);
    } catch {
      if (!state.historyReady) $('historyProblem').classList.remove('hidden');
      else showToast('群聊没打开，仍在原来的对话');
    } finally {
      state.switching = false;
      $('retryHistory').disabled = false;
      updateSendButton();
    }
  }

  function commitRoomSnapshot(chatId, detail, history) {
    const initialText = !state.chatId && el.msgInput.value;
    saveDraft();
    disconnectWebSocket();
    state.nextVoice = '';
    clearTimeline();
    state.chatId = chatId;
    localStorage.setItem(STORAGE_KEYS.chatId, chatId);
    restoreDraft();
    if (initialText) {
      el.msgInput.value = [el.msgInput.value, initialText].filter(Boolean).join('\n');
      autoResizeInput();
    }
    state.chat = detail;
    state.roles = Array.isArray(detail.roles) ? detail.roles : [];
    state.lastSeq = Number(detail.lastSeq || 0);
    updateChatName(detail);
    state.eventCursor = Number(detail.eventCursor || 0);
    localStorage.setItem(STORAGE_KEYS.eventCursorPrefix + chatId, String(state.eventCursor));
    if (state.roles.length < 2 && state.roles.length === 1) {
      state.targetMode = state.roles[0].id;
    } else if (state.targetMode !== 'both' && !state.roles.some((r) => r.id === state.targetMode)) {
      state.targetMode = 'both';
    }
    renderRolesUI();
    applyHistory(history, false);
    el.timeline.scrollTop = el.timeline.scrollHeight;
    renderChatPickerList();
    syncMobileContextBanner();
    lastScrollTop = el.timeline.scrollTop;
    updateConnectionUI();
  }

  async function warmRoomCache() {
    for (const c of state.chats.slice(0, 6)) {
      if (!c?.id || roomCache.has(c.id)) continue;
      try {
        const [detail, history] = await Promise.all([
          apiFetch(`/v1/chats/${encodeURIComponent(c.id)}`),
          fetchLatestTail(c.id, 80),
        ]);
        roomCache.set(c.id, { detail, history });
      } catch {}
    }
  }

  async function openRoom(chatId) {
    const [detail, history] = await Promise.all([
      apiFetch(`/v1/chats/${encodeURIComponent(chatId)}`),
      fetchLatestTail(chatId, 80),
    ]);
    // Commit the room only after both arrive. On error keep the old socket and draft.
    roomCache.set(chatId, { detail, history });
    commitRoomSnapshot(chatId, detail, history);
    connectWebSocket();

    // Auto-activate if browser workspace not ready yet
    if (state.gatewayStatus.extensionConnected && !state.gatewayStatus.browserReady) {
      activateCurrentChat(true);
    }
    setTimeout(() => void warmRoomCache(), 1200);
  }

  async function fetchLatestTail(chatId, limit = 80) {
    const res = await apiFetch(`/v1/chats/${encodeURIComponent(chatId)}/messages?tail=1&limit=${limit}`);
    if (!Array.isArray(res?.messages)) throw Error('invalid_history');
    if (typeof res.rev === 'number' && res.rev > state.lastRev) {
      state.lastRev = res.rev;
      if (window.xingyuIdbCache) void window.xingyuIdbCache.saveRev(res.rev);
    }
    return {
      messages: res.messages,
      hasMoreOlder: Boolean(res.hasMoreOlder),
      oldestSeq: Number(res.oldestSeq) || (res.messages[0]?.seq || 0),
    };
  }

  async function loadOlderMessages() {
    if (!state.chatId || !state.hasMoreOlder || state.loadingOlder || state.oldestSeq <= 1) return;
    const { chatId, timelineRevision } = state;
    state.loadingOlder = true;
    if (el.btnLoadOlder) { el.btnLoadOlder.disabled = true; el.btnLoadOlder.textContent = '加载中…'; }
    const prevHeight = el.timeline.scrollHeight;
    const prevTop = el.timeline.scrollTop;
    try {
      const res = await apiFetch(`/v1/chats/${encodeURIComponent(chatId)}/messages?beforeSeq=${state.oldestSeq}&limit=80`);
      if (state.chatId !== chatId || state.timelineRevision !== timelineRevision) return;
      const older = Array.isArray(res?.messages) ? res.messages : [];
      state.hasMoreOlder = Boolean(res?.hasMoreOlder);
      if (older.length) {
        for (const msg of older) upsertMessage(msg);
        state.oldestSeq = Number(res?.oldestSeq) || state.messages[0]?.seq || state.oldestSeq;
        renderMessages(false);
        const delta = el.timeline.scrollHeight - prevHeight;
        programmaticScrollUntil = Date.now() + 260;
        el.timeline.scrollTop = prevTop + delta;
        lastScrollTop = el.timeline.scrollTop;
      } else {
        state.hasMoreOlder = false;
      }
    } catch {
      showToast('加载更早消息失败');
    } finally {
      state.loadingOlder = false;
      if (el.btnLoadOlder) { el.btnLoadOlder.disabled = false; el.btnLoadOlder.textContent = '加载更早消息'; }
      el.loadOlderWrap.classList.toggle('hidden', !state.hasMoreOlder);
    }
  }

  async function fetchHistory(chatId, afterSeq, limit) {
    const history = [];
    let cursorSeq = afterSeq;
    let guard = 0;
    while (guard < 20) {
      guard += 1;
      const res = await apiFetch(`/v1/chats/${encodeURIComponent(chatId)}/messages?afterSeq=${cursorSeq}&limit=${limit}`);
      if (!Array.isArray(res?.messages)) throw Error('invalid_history');
      if (typeof res.rev === 'number' && res.rev > state.lastRev) {
        state.lastRev = res.rev;
        if (window.xingyuIdbCache) void window.xingyuIdbCache.saveRev(res.rev);
      }
      const list = res.messages;
      history.push(...list);
      if (!res.hasMore || !list.length || typeof res.nextAfterSeq !== 'number' || res.nextAfterSeq <= cursorSeq) {
        break;
      }
      cursorSeq = res.nextAfterSeq;
    }
    return history;
  }

  async function loadMessages(afterSeq = 0, limit = 100, scroll = false, reconcileFailed = false) {
    const { chatId, timelineRevision } = state;
    if (!chatId) return;
    const history = await fetchHistory(chatId, afterSeq, limit);
    if (state.chatId === chatId && state.timelineRevision === timelineRevision) {
      if (reconcileFailed) {
        const serverIds = new Set(history.map((m) => m.id));
        for (const existing of [...state.messages]) {
          if ((existing.seq ?? 0) > afterSeq && isFailedReply(existing) && !serverIds.has(existing.id)) {
            removeMessage(existing.id);
          }
        }
      }
      applyHistory(history, scroll);
    }
  }

  function applyHistory(history, scroll) {
    const list = Array.isArray(history) ? history : (Array.isArray(history?.messages) ? history.messages : []);
    for (const message of list) upsertMessage(message);
    if (history && !Array.isArray(history)) {
      state.hasMoreOlder = Boolean(history.hasMoreOlder);
      state.oldestSeq = Number(history.oldestSeq) || (state.messages[0]?.seq || 0);
    }
    state.historyReady = true;
    $('historyProblem').classList.add('hidden');
    renderMessages(scroll);
  }

  async function activateCurrentChat(silent = false) {
    if (!state.chatId) return;
    el.btnActivate.classList.add('spinning');
    try {
      await apiFetch(`/v1/chats/${encodeURIComponent(state.chatId)}/activate`, { method: 'POST' });
      if (!await loadStatus() || !await resyncCurrentChat()) return;
      if (!silent) showToast('对话已刷新');
      setTimeout(async () => {
        await loadStatus();
        await resyncCurrentChat();
      }, 1600);
    } catch (err) {
      if (!silent) showToast('没能刷新对话，请稍后重试');
    } finally {
      setTimeout(() => el.btnActivate.classList.remove('spinning'), 700);
    }
  }

  let roleToRestart;
  let resettingChat = false;
  function setResettingChat(active) {
    resettingChat = active;
    el.btnNewChat.disabled = active;
    el.btnClearChatInSettings.disabled = active;
  }

  function showNewChatDialog(role) {
    if (!state.chatId || resettingChat) return;
    roleToRestart = role?.id;
    el.clearChoices.classList.toggle('hidden', Boolean(role));
    el.roleNewChatChoice.classList.toggle('hidden', !role);
    if (role) el.roleNewChatText.textContent = `要让${role.name}在电脑网页开一个新对话吗？手机上的群聊历史会保留。`;
    el.newChatDialog.showModal();
  }

  function clearTimeline() {
    state.timelineRevision++;
    state.historyReady = false;
    state.retry = null;
    el.emptyState.classList.add('hidden');
    $('historyProblem').classList.add('hidden');
    stopVoice();
    expandedVoiceText.clear();
    voiceAssets.clear();
    clearAttachmentCache();
    state.messages = [];
    state.messagesById.clear();
    state.deliveriesByMsgId.clear();
    state.recoveryActions.clear();
    state.lastSeq = 0;
    state.hasMoreOlder = false;
    clearReply();
  }

  async function clearCurrentChat(resetPages) {
    const chatId = state.chatId;
    if (!chatId || resettingChat) return;
    setResettingChat(true);
    el.newChatDialog.close();
    try {
      await apiFetch(`/v1/chats/${encodeURIComponent(chatId)}/clear`, { method: 'POST', body: JSON.stringify({ resetPages }) });
      if (chatId !== state.chatId) return;
      clearTimeline();
      state.historyReady = true;
      renderMessages(true);
      closeSheet(el.settingsSheet);
      showToast(resetPages ? '已清空记录，正在重开网页对话 ✦' : '已清空手机画面记录');
      await resyncCurrentChat();
      void loadStatus();
    } catch (err) {
      showToast('没能清空记录，请刷新确认', 3200);
    } finally {
      setResettingChat(false);
    }
  }

  async function startRoleNewChat() {
    const chatId = state.chatId;
    const roleId = roleToRestart;
    if (!chatId || !roleId || resettingChat) return;
    setResettingChat(true);
    el.newChatDialog.close();
    try {
      const role = await apiFetch(`/v1/chats/${encodeURIComponent(chatId)}/roles/${encodeURIComponent(roleId)}/new-chat`, { method: 'POST' });
      if (chatId !== state.chatId) return;
      const index = state.roles.findIndex(item => item.id === roleId);
      if (index >= 0) state.roles[index] = role;
      const card = [...el.roleSettingsList.querySelectorAll('[data-role-card]')].find(item => item.dataset.roleCard === roleId);
      if (card) card.querySelector('.role-url-input').value = role.siteBinding?.url || '';
      renderRolesUI();
      showToast(`正在为${role.name}开新对话 ✦`);
      void loadStatus();
    } catch (err) {
      showToast('没能开启新对话，请稍后重试', 3200);
    } finally {
      setResettingChat(false);
    }
  }

  function setPhotoMenu(open) {
    el.photoMenu.classList.toggle('hidden', !open);
    el.btnAddImage.setAttribute('aria-expanded', String(open));
  }

  const MAX_DRAFT_IMAGE_BYTES = 10 * 1024 * 1024;
  const MAX_DRAFT_PAYLOAD_BYTES = (20 * 1024 - 64) * 1024;
  const TARGET_IMAGE_BYTES = 1.2 * 1024 * 1024;
  const UPLOAD_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

  async function compressImage(file) {
    if (file.type === 'image/gif') return file;
    const url = URL.createObjectURL(file);
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      const longestEdge = Math.max(image.naturalWidth, image.naturalHeight);
      if (!longestEdge) throw new Error('无法读取图片');
      if (longestEdge <= 1600 && file.size <= TARGET_IMAGE_BYTES && UPLOAD_TYPES.has(file.type)) return file;
      const canvas = document.createElement('canvas');
      const context = canvas.getContext('2d');
      const encode = (type, quality) => new Promise(resolve => canvas.toBlob(resolve, type, quality));
      let blob;
      for (const [edge, quality] of [[1600, 0.88], [1440, 0.80], [1200, 0.74]]) {
        const scale = Math.min(1, edge / longestEdge);
        canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        blob = await encode('image/webp', quality);
        if (blob?.type !== 'image/webp') blob = await encode('image/jpeg', quality);
        if (blob && blob.size <= TARGET_IMAGE_BYTES) break;
      }
      if (!blob) throw new Error('无法压缩图片');
      return new File([blob], `${file.name.replace(/\.[^.]+$/, '') || '图片'}.${blob.type === 'image/webp' ? 'webp' : 'jpg'}`, { type: blob.type });
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  function removeDraftImages(images = state.imageDraft) {
    const removed = new Set(images);
    for (const image of removed) URL.revokeObjectURL(image.url);
    state.imageDraft = state.imageDraft.filter(image => !removed.has(image));
    renderDraftImages();
  }

  function removeDraftFiles(files = state.fileDraft) {
    const removed = new Set(files);
    state.fileDraft = state.fileDraft.filter(f => !removed.has(f));
    renderDraftImages();
  }

  function renderDraftImages() {
    const hasAny = state.imageDraft.length > 0 || state.fileDraft.length > 0;
    el.draftImages.classList.toggle('hidden', !hasAny);
    const imgHtml = state.imageDraft.map((image, index) => `<div class="draft-image">
      <img src="${escapeHtml(image.url)}" alt="${escapeHtml(image.file.name)}" />
      <button class="mini-close" type="button" data-remove-image="${index}" aria-label="移除第 ${index + 1} 张图片">×</button>
    </div>`).join('');
    const fileHtml = state.fileDraft.map((entry, index) => `<div class="draft-file-chip" title="${escapeHtml(entry.file.name)}">
      <span aria-hidden="true">${fileIconFor(entry.file.name)}</span>
      <span class="draft-file-meta">
        <span class="draft-file-name">${escapeHtml(entry.file.name)}</span>
        <span class="draft-file-size">${escapeHtml(fileTypeLabelFor(entry.file.name, entry.file.type))} · ${escapeHtml(formatFileSize(entry.file.size))} · <span class="draft-file-badge">已识别</span></span>
      </span>
      <button class="mini-close" type="button" data-remove-file="${index}" aria-label="移除文件 ${escapeHtml(entry.file.name)}">×</button>
    </div>`).join('');
    el.draftImages.innerHTML = imgHtml + fileHtml;
    updateSendButton();
  }

  async function addDraftFiles(files) {
    if (state.switching || state.preparingImages || state.sending || !files.length) return;
    if (!state.chatId) return;
    const imgQueue = [];
    const addedFiles = [];
    for (const file of files) {
      if (isRasterImageFile(file)) {
        imgQueue.push(file);
        continue;
      }
      if (state.fileDraft.length >= 6) {
        showToast('一次最多发送 6 个文件');
        break;
      }
      if (file.size > MAX_DRAFT_IMAGE_BYTES) {
        showToast(`文件「${file.name}」超过 10 MB 上限`);
        continue;
      }
      state.fileDraft.push({ file, id: uuid() });
      addedFiles.push({ name: file.name || 'document.txt', typeLabel: fileTypeLabelFor(file.name, file.type) });
    }
    renderDraftImages();
    if (imgQueue.length) await addDraftImages(imgQueue);
    const totalAdded = addedFiles.length + imgQueue.length;
    if (totalAdded > 0) {
      try { el.msgInput?.focus({ preventScroll: true }); } catch {}
      if (addedFiles.length === 1 && imgQueue.length === 0) {
        showToast(`已识别「${addedFiles[0].name}」（${addedFiles[0].typeLabel}），点击发送即可上传`);
      } else if (addedFiles.length > 0) {
        showToast(`已识别并载入 ${totalAdded} 个文件，点击发送即可上传`);
      }
    }
  }

  async function addDraftImages(files) {
    if (state.switching || state.preparingImages || state.sending || !files.length) return;
    if (!state.chatId) return;
    const chatId = state.chatId;
    state.preparingImages = true;
    updateSendButton();
    try {
      for (const file of files) {
        if (state.imageDraft.length >= 4) { showToast('一次最多发送 4 张图片'); break; }
        try {
          const optimized = await compressImage(file);
          if (chatId !== state.chatId) break;
          const total = [...state.imageDraft.map(image => image.file), optimized].reduce((sum, item) => sum + Math.ceil(item.size / 3) * 4, 0);
          if (optimized.size > MAX_DRAFT_IMAGE_BYTES || total > MAX_DRAFT_PAYLOAD_BYTES) {
            showToast('图片太大了，单张最多 10 MB');
            continue;
          }
          state.imageDraft.push({ file: optimized, url: URL.createObjectURL(optimized) });
          renderDraftImages();
        } catch {
          showToast('这张图片无法打开，可以试试 JPG 或 PNG');
        }
      }
    } finally {
      state.preparingImages = false;
      updateSendButton();
    }
  }

  function readImagePayload(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve({
        name: file.name || 'file',
        mimeType: file.type || 'application/octet-stream',
        dataBase64: String(reader.result || '').split(',', 2)[1] || '',
      });
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
  }

  async function checkDelivery(messageId, manual = false) {
    const { chatId, timelineRevision } = state;
    if (!chatId || !messageId) return;
    try {
      const res = await apiFetch(`/v1/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(messageId)}/delivery`);
      if (state.chatId !== chatId || state.timelineRevision !== timelineRevision) return;
      if (Array.isArray(res.deliveries)) {
        updateDelivery(messageId, res.deliveries);
        renderMessages(false);
        if (manual) showToast('已刷新发送状态');
        // Pull any new or updated streaming replies that might have landed
        await loadMessages(Math.max(0, state.lastSeq - 15), 60, false, true);
      }
    } catch (err) {
      if (manual && chatId === state.chatId) showToast('发送未确认，请稍后再查');
    }
  }

  // Send message
  async function sendMessage() {
    if (state.switching || !state.historyReady || state.sending || state.preparingImages) return;
    if (!state.chatId) {
      showToast('还没有可用的群聊房间');
      return;
    }
    const { chatId, timelineRevision } = state;
    const text = el.msgInput.value.trim();
    const draft = [...state.imageDraft];
    const fileDraft = [...state.fileDraft];
    const imageFiles = draft.map(image => image.file);
    const generalFiles = fileDraft.map(entry => entry.file);
    if (!text && !imageFiles.length && !generalFiles.length) return;

    const targetRoleIds = getSelectedTargetRoleIds();
    const isMemo = state.targetMode === 'memo';
    if (!targetRoleIds.length && !isMemo) {
      showToast('请先在 Edge 里为群聊添加 ChatGPT 或 Gemini');
      return;
    }

    tapFeedback('send');
    const originalText = el.msgInput.value;
    const originalVoice = state.nextVoice;
    const mode = targetRoleIds.length > 1 ? (state.sequential ? 'sequential' : 'parallel') : 'parallel';
    const payload = {
      text,
      targetRoleIds,
      ...(state.replyToMessageId ? { replyToMessageId: state.replyToMessageId } : {}),
      mode,
    };
    if (state.nextVoice) {
      payload.voiceRoleIds = voiceTargets().filter(role => state.nextVoice === 'all' || role.id === state.nextVoice).map(role => role.id);
    }

    const signature = JSON.stringify([chatId, payload, draft.map(image => image.url), fileDraft.map(f => f.id)]);
    const clientMessageId = state.retry?.signature === signature ? state.retry.id : uuid();
    payload.clientMessageId = clientMessageId;
    state.retry = { signature, id: clientMessageId };
    saveDraft();
    state.sending = true;
    el.msgInput.value = '';
    autoResizeInput();

    try {
      const CHUNK_THRESHOLD = 2 * 1024 * 1024;
      const uploadChunkedMobile = async (file) => {
        const init = await apiFetch('/v1/uploads/init', {
          method: 'POST',
          body: JSON.stringify({ chatId, fileName: file.name || 'file.bin', mimeType: file.type || 'application/octet-stream', size: file.size || 0 }),
        });
        const chunkSize = init.chunkSize || (4 * 1024 * 1024);
        const origin = getApiOrigin();
        for (let offset = 0; offset < file.size; offset += chunkSize) {
          const slice = file.slice(offset, Math.min(file.size, offset + chunkSize));
          const r = await fetch(`${origin}/v1/uploads/${encodeURIComponent(init.uploadId)}/chunk?offset=${offset}`, {
            method: 'PUT',
            headers: { Authorization: `Bearer ${state.token}`, 'Content-Type': 'application/octet-stream' },
            body: slice,
          });
          if (!r.ok) throw new Error(`分块上传失败 (${r.status})`);
        }
        const done = await apiFetch(`/v1/uploads/${encodeURIComponent(init.uploadId)}/complete`, { method: 'POST', body: '{}' });
        return done.attachment.id;
      };
      const images = imageFiles.length ? await Promise.all(imageFiles.map(readImagePayload)) : undefined;
      const inlineGeneral = generalFiles.filter(f => (f.size || 0) <= CHUNK_THRESHOLD);
      const bigGeneral = generalFiles.filter(f => (f.size || 0) > CHUNK_THRESHOLD);
      const files = inlineGeneral.length ? await Promise.all(inlineGeneral.map(readImagePayload)) : undefined;
      const attachmentIds = bigGeneral.length ? await Promise.all(bigGeneral.map(uploadChunkedMobile)) : undefined;
      const res = await apiFetch(`/v1/chats/${encodeURIComponent(chatId)}/messages`, {
        method: 'POST',
        body: JSON.stringify({
          ...payload,
          ...(images ? { images } : {}),
          ...(files ? { files } : {}),
          ...(attachmentIds?.length ? { attachmentIds } : {}),
        }),
      });
      if (isMemo) showToast('📝 已记入随手记（未唤醒 AI）', 1800);
      if (chatId !== state.chatId || timelineRevision !== state.timelineRevision) return;

      state.retry = null;
      removeDraftImages(draft);
      removeDraftFiles(fileDraft);
      saveDraft();
      autoResizeInput();
      if (state.replyToMessageId === payload.replyToMessageId) clearReply();
      if (state.nextVoice === originalVoice) state.nextVoice = '';
      renderNextVoice();

      const msgId = res.messageId || clientMessageId;
      upsertMessage({
        id: msgId,
        seq: res.seq ?? (state.lastSeq + 1),
        type: 'user',
        content: text,
        createdAt: Date.now(),
        replyToMessageId: payload.replyToMessageId,
        ...(!res.deliveries?.length && !state.deliveriesByMsgId.has(msgId) && {
          deliveries: targetRoleIds.map(roleId => ({ roleId, state: 'queued' })),
        }),
        ...(res.attachments && { attachments: res.attachments }),
      });
      if (Array.isArray(res.deliveries)) {
        updateDelivery(msgId, res.deliveries);
      }
      renderMessages(true);
      updateConnectionUI();

      // Start light polling fallback for this message in case WS misses an update
      scheduleDeliveryFallback(msgId);
    } catch (err) {
      if (chatId !== state.chatId || timelineRevision !== state.timelineRevision) return;
      if (el.msgInput.value && text) {
        el.msgInput.value = originalText + '\n' + el.msgInput.value;
        autoResizeInput();
        showToast('发送未确认，上一句已放回草稿开头', 4000);
      } else {
        if (!el.msgInput.value) el.msgInput.value = originalText;
        autoResizeInput();
        showToast(err.status && err.status < 500 ? '没能发送，请检查连接后重试' : '发送未确认，可原样重试', 3400);
      }
      saveDraft();
    } finally {
      state.sending = false;
      updateSendButton();
    }
  }

  function scheduleDeliveryFallback(messageId, attempt = 0) {
    if (attempt > 30) return;
    setTimeout(async () => {
      const list = state.deliveriesByMsgId.get(messageId) || [];
      const stillPending = list.some((d) => d.state === 'queued' || d.state === 'submitted');
      if (!stillPending) return;
      await checkDelivery(messageId, false);
      scheduleDeliveryFallback(messageId, attempt + 1);
    }, attempt < 5 ? 2500 : 4000);
  }

  // WebSocket
  function stopWsHeartbeat() {
    clearInterval(state.wsPingTimer);
    clearTimeout(state.wsPongTimer);
    state.wsPingTimer = null;
    state.wsPongTimer = null;
  }

  function probeWsLiveness(timeoutMs = 3500) {
    const ws = state.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN || !state.wsAuthed) {
      connectWebSocket();
      return;
    }
    if (state.wsPongTimer) return;
    try {
      ws.send(JSON.stringify({ type: 'ping' }));
      state.wsPongTimer = setTimeout(() => {
        state.wsPongTimer = null;
        if (state.ws === ws) {
          connectWebSocket();
          void resyncCurrentChat();
        }
      }, timeoutMs);
    } catch {
      connectWebSocket();
      void resyncCurrentChat();
    }
  }

  function startWsHeartbeat() {
    stopWsHeartbeat();
    state.wsPingTimer = setInterval(() => {
      if (document.visibilityState === 'visible' && state.token && state.chatId) {
        probeWsLiveness(4000);
      }
    }, 15000);
  }

  function disconnectWebSocket() {
    stopWsHeartbeat();
    clearTimeout(state.wsReconnectTimer);
    if (state.ws) {
      try { state.ws.close(); } catch {}
      state.ws = null;
    }
    state.wsAuthed = false;
  }

  function connectWebSocket() {
    disconnectWebSocket();
    if (!state.token || !state.chatId) return;

    let ws;
    try {
      ws = new WebSocket(getWsUrl());
    } catch {
      scheduleWsReconnect();
      return;
    }
    state.ws = ws;

    ws.onopen = () => {
      state.wsBackoffMs = 1000;
      ws.send(JSON.stringify({ type: 'auth', token: state.token }));
    };

    ws.onmessage = async (ev) => {
      if (state.ws !== ws) return;
      let frame;
      try {
        frame = JSON.parse(ev.data);
      } catch {
        return;
      }

      if (frame.type === 'pong') {
        clearTimeout(state.wsPongTimer);
        state.wsPongTimer = null;
        return;
      }

      if (frame.type === 'auth.ok') {
        state.wsAuthed = true;
        startWsHeartbeat();
        ws.renderReceipt = frame.renderReceipt === true;
        if (frame.build?.buildId) {
          if (state.buildId && state.buildId !== frame.build.buildId) {
            showUpdateBanner(frame.build);
          }
          state.buildId = frame.build.buildId;
        }
        ws.send(JSON.stringify({
          type: 'subscribe',
          chatId: state.chatId,
          afterEventId: state.eventCursor,
        }));
        updateConnectionUI();
        return;
      }

      if (frame.type === 'app.update') {
        if (frame.data?.buildId) state.buildId = frame.data.buildId;
        showUpdateBanner(frame.data || {});
        showToast('主机已推送新版本，点顶部「立即同步」更新', 4500);
        return;
      }

      if (frame.type === 'auth.error') {
        openPairingModal('配对码验证失败，请重新输入。');
        disconnectWebSocket();
        return;
      }

      if (frame.chatId && frame.chatId !== state.chatId) return;

      if (typeof frame.eventId === 'number') {
        if (frame.eventId <= state.eventCursor && frame.type !== 'resync_required') {
          return;
        }
        state.eventCursor = frame.eventId;
        localStorage.setItem(STORAGE_KEYS.eventCursorPrefix + state.chatId, String(state.eventCursor));
      }

      switch (frame.type) {
        case 'chat.updated': {
          if (frame.data?.id === state.chatId && typeof frame.data.name === 'string') updateChatName(frame.data);
          break;
        }
        case 'role.updated': {
          const roleData = frame.data && (frame.data.role || frame.data);
          if (roleData && roleData.id) {
            const idx = state.roles.findIndex((r) => r.id === roleData.id);
            if (idx >= 0) {
              state.roles[idx] = { ...state.roles[idx], ...roleData };
            } else {
              state.roles.push(roleData);
            }
            renderRolesUI();
            updateConnectionUI();
          }
          break;
        }
        case 'message.created':
        case 'message.updated': {
          const msg = frame.data && (frame.data.message || frame.data);
          if (msg && msg.id) {
            if (msg.voice?.state === 'failed' && msg.voice.explicit && state.messagesById.get(msg.id)?.voice?.state !== 'failed') {
              showToast('这条语音没生成，已显示原文');
            }
            const prior = state.messagesById.get(msg.id);
            const firstAnswer = !prior || isFailedReply(prior);
            upsertMessage(msg);
            renderMessages(false);
            if (firstAnswer) offerLateReply(msg);
            if (ws.renderReceipt && msg.type === 'assistant' && msg.status === 'received' && ws.readyState === 1) {
              ws.send(JSON.stringify({ type: 'rendered', chatId: state.chatId, messageId: msg.id }));
            }
            updateConnectionUI();
          }
          break;
        }
        case 'message.deleted': {
          const id = frame.data?.id;
          if (state.messagesById.has(id)) {
            removeMessage(id);
            renderMessages(false);
            updateConnectionUI();
          }
          break;
        }
        case 'delivery.updated': {
          const d = frame.data || {};
          if (d.messageId) {
            updateDelivery(d.messageId, d.deliveries || d);
            renderMessages(false);
            updateConnectionUI();
          }
          break;
        }
        case 'resync_required': {
          if (!frame.data?.cleared) showToast('连接已恢复，正在同步最新消息…');
          await resyncCurrentChat();
          break;
        }
      }
    };

    ws.onclose = () => {
      if (state.ws !== ws) return;
      state.wsAuthed = false;
      updateConnectionUI();
      scheduleWsReconnect();
    };

    ws.onerror = () => {
      // handled by onclose
    };
  }

  function scheduleWsReconnect() {
    clearTimeout(state.wsReconnectTimer);
    if (!state.token || !state.chatId) return;
    const delay = state.wsBackoffMs;
    state.wsBackoffMs = Math.min(state.wsBackoffMs * 1.8, 12000);
    state.wsReconnectTimer = setTimeout(() => {
      connectWebSocket();
    }, delay);
  }

  async function resyncCurrentChat() {
    const chatId = state.chatId;
    if (!chatId || state.switching) return;
    try {
      // v3.5 fast path: check incremental rev delta first when history is already hydrated
      const hasPendingDeliveries = [...state.deliveriesByMsgId.values()].some((list) =>
        list.some((d) => d.state === 'queued' || d.state === 'submitted' || d.state === 'delivery_unknown')
      );
      if (state.historyReady && state.lastRev > 0 && !hasPendingDeliveries) {
        try {
          const delta = await apiFetch(`/v1/sync?sinceRev=${state.lastRev}`);
          if (chatId !== state.chatId) return;
          if (typeof delta?.rev === 'number') {
            if (delta.rev === state.lastRev) {
              if (state.ws && state.ws.readyState === WebSocket.OPEN && state.wsAuthed) {
                state.ws.send(JSON.stringify({ type: 'subscribe', chatId: state.chatId, afterEventId: state.eventCursor }));
              }
              return true;
            }
            let changed = false;
            if (Array.isArray(delta.deletedMessageIds)) {
              for (const d of delta.deletedMessageIds) {
                if (d.chatId === chatId && state.messagesById.has(d.id)) {
                  removeMessage(d.id);
                  changed = true;
                }
              }
            }
            if (Array.isArray(delta.messages)) {
              for (const row of delta.messages) {
                if (row.chatId !== chatId) continue;
                if (row.gone) {
                  if (state.messagesById.has(row.id)) { removeMessage(row.id); changed = true; }
                } else {
                  upsertMessage(row);
                  changed = true;
                }
              }
              state.lastRev = delta.rev;
              if (window.xingyuIdbCache) void window.xingyuIdbCache.saveRev(delta.rev);
              if (changed) renderMessages(false);
              if (state.ws && state.ws.readyState === WebSocket.OPEN && state.wsAuthed) {
                state.ws.send(JSON.stringify({ type: 'subscribe', chatId: state.chatId, afterEventId: state.eventCursor }));
              }
              return true;
            }
          }
        } catch {
          // Fall through to full resync
        }
      }

      const detail = await apiFetch(`/v1/chats/${encodeURIComponent(chatId)}`);
      if (chatId !== state.chatId) return;
      state.roles = Array.isArray(detail.roles) ? detail.roles : state.roles;
      if (detail.historyClearedAt !== state.chat?.historyClearedAt || detail.lastSeq < state.lastSeq) clearTimeline();
      state.chat = detail;
      updateChatName(detail);
      if (typeof detail.eventCursor === 'number') {
        state.eventCursor = detail.eventCursor;
        localStorage.setItem(STORAGE_KEYS.eventCursorPrefix + state.chatId, String(state.eventCursor));
      }
      await loadMessages(Math.max(0, state.lastSeq - 25), 80, false, true);
      // Re-check any pending deliveries
      for (const [msgId, deliveries] of state.deliveriesByMsgId.entries()) {
        if (deliveries.some((d) => d.state === 'queued' || d.state === 'submitted' || d.state === 'delivery_unknown')) {
          await checkDelivery(msgId, false);
        }
      }
      renderRolesUI();
      updateConnectionUI();
      if (state.ws && state.ws.readyState === WebSocket.OPEN && state.wsAuthed) {
        state.ws.send(JSON.stringify({
          type: 'subscribe',
          chatId: state.chatId,
          afterEventId: state.eventCursor,
        }));
      }
      return true;
    } catch {
      if (chatId !== state.chatId || state.switching) return;
      if (!state.historyReady) $('historyProblem').classList.remove('hidden');
      else showToast('新消息暂时没同步，请稍后刷新');
    }
  }

  // Reply helper
  function setReply(msgId) {
    const msg = state.messagesById.get(msgId);
    if (!msg) return;
    state.replyToMessageId = msgId;
    el.replyBarAuthor.textContent = msg.type === 'user' ? '回复 我' : `回复 ${msg.roleName || 'AI'}`;
    const firstSticker = msg.attachments?.find?.(isLocalStickerAttachment);
    const fallbackLabel = firstSticker ? `[表情：${firstSticker.alt || '表情包'}]` : (msg.attachments?.length ? '图片' : '');
    el.replyBarText.textContent = String(msg.content || fallbackLabel).split(/(?:Gemini|ChatGPT) DOM:/i)[0].replace(/\s+/g, ' ').trim().slice(0, 80);
    el.replyBar.classList.remove('hidden');
    el.msgInput.focus();
  }

  function clearReply() {
    state.replyToMessageId = null;
    el.replyBar.classList.add('hidden');
  }

  function removeMessage(id) {
    if (playingId === id) stopVoice();
    state.messagesById.delete(id);
    state.deliveriesByMsgId.delete(id);
    state.messages = state.messages.filter(message => message.id !== id);
    if (state.replyToMessageId === id) clearReply();
  }

  async function deleteMessage(message) {
    if (!message || !state.chatId) return;
    const label = message.type === 'user' ? '撤回' : '删除';
    try {
      const res = await apiFetch(
        `/v1/chats/${encodeURIComponent(state.chatId)}/messages/${encodeURIComponent(message.id)}`,
        { method: 'DELETE' },
      );
      const ids = Array.isArray(res?.removedIds) && res.removedIds.length ? res.removedIds : [message.id];
      for (const id of ids) removeMessage(id);
      renderMessages(false);
      // v3: 30-min tombstone undo button inside toast
      const restoreChatId = state.chatId;
      const restoreId = message.id;
      el.toast.innerHTML = '';
      el.toast.classList.remove('caution');
      const txt = document.createElement('span');
      txt.textContent = `已${label}（30 分钟内可撤销）`;
      const undoBtn = document.createElement('button');
      undoBtn.type = 'button';
      undoBtn.className = 'toast-undo-btn';
      undoBtn.textContent = '撤销';
      undoBtn.addEventListener('click', async () => {
        el.toast.classList.add('hidden');
        clearTimeout(toastTimer);
        try {
          const restored = await apiFetch(`/v1/chats/${encodeURIComponent(restoreChatId)}/messages/${encodeURIComponent(restoreId)}/restore`, {
            method: 'POST', body: '{}',
          });
          if (restored?.message) {
            upsertMessage(restored.message);
            renderMessages(false);
          }
          showToast('已恢复消息');
        } catch (rErr) {
          showToast(`撤销失败：${rErr.message || '已超时'}`);
        }
      });
      el.toast.append(txt, undoBtn);
      el.toast.classList.remove('hidden');
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => el.toast.classList.add('hidden'), 6000);
    } catch (err) {
      showToast(`${label}失败：${err.message || '请稍后重试'}`);
    }
  }

  async function copyMessage(message) {
    const text = message.content;
    try {
      if (!navigator.clipboard?.writeText) throw new Error();
      await navigator.clipboard.writeText(text);
    } catch {
      const previousFocus = document.activeElement;
      const input = document.createElement('textarea');
      input.value = text;
      input.readOnly = true;
      input.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none';
      document.body.append(input);
      let copied = false;
      try {
        input.select();
        input.setSelectionRange(0, text.length);
        copied = document.execCommand?.('copy') === true;
      } catch {
        // The browser can disallow the fallback as well.
      } finally {
        input.remove();
        previousFocus?.focus({ preventScroll: true });
      }
      if (!copied) {
        showToast('复制失败，请长按文字复制');
        return;
      }
    }
    showToast('已复制');
  }

  async function recoverReply(action, messageId, roleId) {
    const { chatId, timelineRevision } = state;
    if (!chatId || !roleId || state.recoveryActions.has(messageId)) return;
    const isCurrent = () => chatId === state.chatId && timelineRevision === state.timelineRevision;
    const resync = action === 'resync';
    const chatPath = `/v1/chats/${encodeURIComponent(chatId)}`;
    const path = resync
      ? `${chatPath}/messages/${encodeURIComponent(messageId)}/resync`
      : `${chatPath}/roles/${encodeURIComponent(roleId)}/retry`;
    state.recoveryActions.set(messageId, action);
    renderMessages(false);
    try {
      const result = await apiFetch(path, { method: 'POST', body: JSON.stringify(resync ? { roleId } : { messageId }) });
      if (!isCurrent()) return;
      if (resync) {
        const current = state.messagesById.get(messageId);
        const restored = result?.message;
        const fromPrompt = current?.type === 'user';
        const matchesPrompt = fromPrompt ? (replyCoversMessage(restored, messageId) && restored.id !== messageId) : restored?.id === messageId;
        if (!current || !restored?.id || !matchesPrompt || restored.roleId !== roleId ||
            restored.type !== 'assistant' || restored.status !== 'received' || isFailedReply(restored) ||
            (current.sourceMessageId && !replyCoversMessage(restored, current.sourceMessageId)) ||
            (!restored.content?.trim() && !restored.attachments?.length)) {
          showToast('没能核对原回复，请先查看电脑上的对话');
          return;
        }
        if (fromPrompt || isFailedReply(current)) upsertMessage(restored);
        const coveredIds = Array.isArray(restored.sourceMessageIds) && restored.sourceMessageIds.length
          ? restored.sourceMessageIds
          : (restored.sourceMessageId ? [restored.sourceMessageId] : []);
        for (const sid of coveredIds) {
          updateDelivery(sid, { roleId, state: 'replied', replyMessageId: restored.id });
        }
      }
      if (!resync && result.messageId) {
        if (!state.wsAuthed) {
          void checkDelivery(result.messageId).then(() => {
            if (isCurrent()) scheduleDeliveryFallback(result.messageId);
          });
        } else {
          scheduleDeliveryFallback(result.messageId);
        }
      }
      if (!resync || !offerLateReply(result.message)) showToast(resync ? '已拉取回复' : '已提交重新发送');
    } catch (error) {
      if (!isCurrent()) return;
      const detail = error.code === 'role_busy' || /role_busy/.test(error.message) ? '网页还在生成，请先别重新发送' :
        error.code === 'delivery_unknown' ? '发送未确认，请先查看电脑端' :
        resync && /没有找到唯一|没有可确认|没有这条消息的回复记录|对话已变化/.test(error.message) ? '没能核对原回复，请先查看电脑上的对话' :
        resync && /未就绪|direct_role_mismatch|extension_disconnected|daemon_unavailable/.test(error.code + ' ' + error.message) ? '电脑端未连接，请先恢复连接' :
        resync ? '还没找到回复，稍后再拉取' : '没能重新发送，请稍后再试';
      showToast(detail);
    } finally {
      if (isCurrent()) {
        state.recoveryActions.delete(messageId);
        renderMessages(false);
      }
    }
  }

  // Input auto-resize
  function autoResizeInput() {
    el.msgInput.style.height = 'auto';
    el.msgInput.style.height = Math.min(el.msgInput.scrollHeight, 120) + 'px';
    updateSendButton();
  }

  function updateSendButton() {
    const hasContent = el.msgInput.value.trim().length > 0 || state.imageDraft.length > 0 || state.fileDraft.length > 0;
    const busy = state.switching || !state.historyReady || state.sending || state.preparingImages || !state.chatId;
    el.btnSend.disabled = busy || !hasContent;
    el.btnAddImage.disabled = busy;
    el.btnActivate.disabled = state.switching || state.sending || state.preparingImages;
  }

  // Pairing modal & sheets
  function openPairingModal(errorMsg = '') {
    try { window.webkit?.messageHandlers?.xingyuNav?.postMessage({ type: 'needPairing' }); } catch {}
    bindOverlayBack();
    el.inputToken.value = state.token || '';
    el.inputBaseUrl.value = state.baseUrl || '';
    if (errorMsg) {
      el.pairingError.textContent = errorMsg;
      el.pairingError.classList.remove('hidden');
    } else {
      el.pairingError.classList.add('hidden');
    }
    el.pairingModal.classList.remove('hidden');
  }

  function closePairingModal() {
    el.pairingModal.classList.add('hidden');
  }

  function openSheet(sheetEl) {
    if (!sheetEl) return;
    sheetEl.classList.remove('hidden');
    if (sheetEl.classList.contains('drawer-backdrop')) {
      requestAnimationFrame(() => sheetEl.classList.add('is-open'));
    }
  }

  function closeSheet(sheetEl) {
    if (!sheetEl) return;
    if (sheetEl.classList.contains('drawer-backdrop')) {
      sheetEl.classList.remove('is-open');
      setTimeout(() => {
        if (!sheetEl.classList.contains('is-open')) sheetEl.classList.add('hidden');
      }, 260);
      return;
    }
    sheetEl.classList.add('hidden');
  }

  function collectRoleBackendForm(cardEl) {
    const name = (cardEl.querySelector('.role-name-input')?.value || '').trim();
    const site = cardEl.querySelector('.role-site-select')?.value || 'chatgpt';
    const backendMode = cardEl.querySelector('.role-backend-mode')?.value || 'cli';
    const cliSel = cardEl.querySelector('.role-cli-select')?.value || '';
    const cliCustom = (cardEl.querySelector('.role-cli-custom')?.value || '').trim();
    const cliCommand = cliSel === 'custom' ? cliCustom : cliSel;
    const cliModel = (cardEl.querySelector('.role-cli-model')?.value || '').trim();
    const cliArgs = (cardEl.querySelector('.role-cli-args')?.value || '').trim();
    const apiBaseUrl = (cardEl.querySelector('.role-api-url')?.value || '').trim();
    const apiKeyRaw = (cardEl.querySelector('.role-api-key')?.value || '').trim();
    const apiModel = (cardEl.querySelector('.role-api-model')?.value || '').trim();
    const rawUrl = (cardEl.querySelector('.role-url-input')?.value || '').trim();
    const systemPrompt = (cardEl.querySelector('.role-sys-prompt')?.value || '').trim();
    return { name, site, backendMode, cliCommand, cliModel, cliArgs, apiBaseUrl, apiKeyRaw, apiModel, rawUrl, systemPrompt };
  }

  async function testRoleBackend(cardEl) {
    const form = collectRoleBackendForm(cardEl);
    const out = cardEl.querySelector('[data-test-out]');
    if (out) {
      out.className = 'backend-test-result';
      out.textContent = '正在检测连通性…';
    }
    try {
      const res = await apiFetch('/v1/backends/test', {
        method: 'POST',
        body: JSON.stringify({
          provider: form.site,
          backendMode: form.backendMode,
          cliCommand: form.cliCommand,
          cliModel: form.cliModel,
          apiBaseUrl: form.apiBaseUrl,
          apiKey: form.apiKeyRaw,
          apiModel: form.apiModel,
        }),
      });
      if (out) {
        out.className = `backend-test-result ${res.ok ? 'ok' : 'err'}`;
        out.textContent = res.message || (res.ok ? '检测通过' : '检测失败');
      }
    } catch (err) {
      if (out) {
        out.className = 'backend-test-result err';
        out.textContent = err.message || '连通性测试失败';
      }
    }
  }

  // Save role binding / relay / backend mode
  async function saveRoleSetting(roleId, cardEl) {
    const form = collectRoleBackendForm(cardEl);
    const saveBtn = cardEl.querySelector('.role-save-btn');
    const promptMode = 'relay';

    let siteBinding = null;
    if (form.rawUrl) {
      try {
        const parsed = new URL(form.rawUrl);
        if (parsed.protocol !== 'https:') {
          showToast('链接必须是 https:// 开头');
          return;
        }
        const isConv = /\/c\/[a-zA-Z0-9_-]+|\/app\/[a-zA-Z0-9_-]+/.test(parsed.pathname);
        siteBinding = { url: form.rawUrl, mode: isConv ? 'conversation' : 'entry' };
      } catch {
        showToast('链接格式不对，请粘贴完整网址');
        return;
      }
    }

    saveBtn.disabled = true;
    saveBtn.textContent = '保存中…';
    try {
      const payload = {
        ...(form.name ? { name: form.name } : {}),
        site: form.site,
        backendMode: form.backendMode,
        cliCommand: form.cliCommand,
        cliModel: form.cliModel,
        cliArgs: form.cliArgs,
        apiBaseUrl: form.apiBaseUrl,
        apiKey: form.apiKeyRaw || '__UNCHANGED__',
        apiModel: form.apiModel,
        systemPrompt: form.systemPrompt,
        promptMode,
        siteBinding,
      };
      const updated = await apiFetch(`/v1/chats/${encodeURIComponent(state.chatId)}/roles/${encodeURIComponent(roleId)}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      const roleData = updated.role || updated;
      const idx = state.roles.findIndex((r) => r.id === roleId);
      if (idx >= 0) {
        state.roles[idx] = { ...state.roles[idx], ...roleData };
      }
      renderRolesUI();
      renderRoleSettings();
      showToast(`已保存 ${roleData.name || ''}（${backendModeLabel(roleData)}）`);
    } catch (err) {
      showToast('设置没能保存，请稍后重试', 3200);
    } finally {
      saveBtn.disabled = false;
      saveBtn.textContent = '保存';
    }
  }

  // Parse #token=... from URL hash on first open
  function consumeHashToken() {
    const hash = window.location.hash || '';
    const match = hash.match(/token=([^&]+)/);
    if (match && match[1]) {
      const token = decodeURIComponent(match[1]).trim();
      if (token) {
        state.token = token;
        localStorage.setItem(STORAGE_KEYS.token, token);
      }
      try {
        window.history.replaceState(null, '', window.location.pathname + window.location.search);
      } catch {}
    }
  }

  async function bootstrap() {
    el.currentGatewayLabel.textContent = getApiOrigin();
    if (!state.token) {
      window.__xingyuDismissSplash?.();
      openPairingModal();
      return;
    }
    try {
      const [statusRes, chatsRes] = await Promise.allSettled([loadStatus(), loadChats()]);
      if (statusRes.status === 'fulfilled' && !statusRes.value) {
        return;
      }
      if (chatsRes.status === 'rejected') {
        const cachedChats = await window.xingyuIdbCache?.loadChats?.().catch(() => null);
        if (cachedChats?.length) {
          state.chats = cachedChats;
          renderChatList();
          showToast('主机离线，已载入本地离线缓存记录', 3600);
        } else if (!state.historyReady) {
          $('historyProblem').classList.remove('hidden');
        } else {
          showToast('群聊列表暂时没加载出来');
        }
      } else if (state.chats?.length) {
        void window.xingyuIdbCache?.saveChats?.(state.chats);
      }
    } finally {
      window.__xingyuDismissSplash?.();
    }
  }

  // Event bindings
  const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  let lastTap = -Infinity;
  function tapFeedback(kind) {
    const now = performance.now();
    if (document.hidden || now - lastTap < 140) return;
    lastTap = now;
    try {
      if (window.starHaptic) window.starHaptic(kind);
      else navigator.vibrate?.(kind === 'open' ? 7 : 12);
    } catch { /* Haptics are optional. */ }
  }
  function springIn(node, from, overshoot) {
    if (reducedMotion?.matches || !node.animate) return;
    node.animate([
      { transform: from, opacity: .3 },
      { transform: overshoot, opacity: 1, offset: .68 },
      { transform: 'none', opacity: 1 },
    ], { duration: 320, easing: 'cubic-bezier(.22,.65,.32,1)' });
  }
  const islandControls = { chatPanel: 'orb', targets: 'audience', emojis: 'smile' };
  function showIsland(name) {
    for (const [panel, button] of Object.entries(islandControls)) {
      const entering = name === panel && $(panel).classList.contains('hidden');
      $(panel).classList.toggle('hidden', name !== panel);
      $(button).setAttribute('aria-expanded', String(name === panel));
      if (entering) {
        springIn($(panel), panel === 'chatPanel' ? 'translateY(-12px) scale(.78)' : 'translateY(9px) scale(.9)', 'scale(1.015)');
      }
    }
    setPhotoMenu(false);
  }

  let voiceStartedAt = 0;
  let progressTimer;
  function updateVoiceProgress() {
    const elapsed = activeVoiceSource ? voiceContext.currentTime - voiceStartedAt : voicePlayer?.currentTime;
    const duration = activeVoiceSource?.buffer?.duration || voicePlayer?.duration || voiceAssets.get(playingId)?.seconds;
    if (!duration || !Number.isFinite(elapsed)) return;
    $('remaining').textContent = Math.max(0, Math.ceil(duration - elapsed)) + '″';
    const wave = el.messageList.querySelector('.is-playing .voice-wave');
    wave?.style.setProperty('--played', Math.min(100, 100 * elapsed / duration) + '%');
  }

  function syncOrb(typing = computeTypingSnapshot().role) {
    const playing = playingId && (activeVoiceSource || (voicePlayer && !voicePlayer.paused));
    const message = state.messagesById.get(playing ? playingId : requestingVoiceId) ||
      state.messages.slice(-6).findLast(m => m.voice?.state === 'pending');
    const role = state.roles.find(r => r.id === message?.roleId) || typing;
    const orb = $('orb');
    const speaker = $('speaker');
    const key = role ? JSON.stringify([role.id, role.name, role.site]) : '';
    const changed = speaker.dataset.key !== key;
    const initialized = speaker.dataset.key !== undefined;
    if (changed) {
      speaker.dataset.key = key;
      speaker.innerHTML = role ? renderAvatarInner(role) : '';
    }
    speaker.classList.toggle('hidden', !role);
    $('knot').classList.toggle('hidden', !!role);
    if (changed && initialized) {
      springIn(role ? speaker.firstElementChild || speaker : $('knot'), 'scale(.48) rotate(-14deg)', 'scale(1.09) rotate(2deg)');
    }
    orb.classList.toggle('responding', !!role);
    orb.classList.toggle('blue-halo', role?.site === 'gemini');
    orb.classList.toggle('on-air', !!playing);
    orb.classList.toggle('preparing', !!message && !playing);
    orb.setAttribute('aria-label', playing ? '停止语音' : (role ? role.name + (message ? '正在准备语音，' : '正在回复，') : '') + '群聊菜单');
    clearInterval(progressTimer);
    $('remaining').textContent = '';
    if (playing) {
      updateVoiceProgress();
      progressTimer = setInterval(updateVoiceProgress, 200);
    }
  }

  function bindIslands() {
    const orb = $('orb');
    const mast = $('mast');
    const toggle = id => showIsland($(id).classList.contains('hidden') ? id : undefined);
    function align(value) {
      mast.dataset.align = value;
      for (const btn of mast.querySelectorAll('[data-align]')) {
        btn.setAttribute('aria-pressed', String(value === btn.dataset.align));
      }
      localStorage.setItem('xingyu_orb_align', value);
    }
    align(localStorage.getItem('xingyu_orb_align') || 'left');
    mast.addEventListener('click', e => {
      const btn = e.target.closest('button');
      if (!btn || btn === orb) return;
      if (btn.dataset.align) align(btn.dataset.align);
      if (btn.id === 'jumpLatest') scrollToBottom(true, true);
      if (btn.id !== 'btnTheme') showIsland();
    });
    let startX, held, timer;
    orb.addEventListener('pointerdown', e => {
      if (!e.isPrimary || e.button !== 0) return;
      if (document.activeElement === el.msgInput) e.preventDefault();
      startX = e.clientX;
      held = false;
      orb.setPointerCapture(e.pointerId);
      timer = setTimeout(() => { held = true; toggle('targets'); }, 500);
    });
    orb.addEventListener('pointermove', e => {
      if (startX === undefined || Math.abs(e.clientX - startX) < 9) return;
      held = true;
      clearTimeout(timer);
      const rect = mast.getBoundingClientRect();
      const x = (e.clientX - rect.left) / rect.width;
      const next = x < .33 ? 'left' : x > .67 ? 'right' : 'center';
      if (mast.dataset.align !== next) align(next);
    });
    orb.addEventListener('lostpointercapture', () => { clearTimeout(timer); startX = undefined; });
    orb.addEventListener('contextmenu', e => e.preventDefault());
    orb.addEventListener('click', e => {
      if (held && e.detail) return;
      if (orb.classList.contains('on-air')) { stopVoice(); renderMessages(); }
      else toggle('chatPanel');
    });
    $('audience').onclick = () => state.roles.length ? toggle('targets') : toggle('chatPanel');
    $('smile').onclick = () => toggle('emojis');
    for (const symbol of ['🥰','😘','🤣','🤭','🥺','😭','😏','😳','😴','😋','🐾','💜']) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = symbol;
      btn.onclick = () => {
        const input = el.msgInput;
        input.setRangeText(symbol, input.selectionStart, input.selectionEnd, 'end');
        input.dispatchEvent(new Event('input', { bubbles: true }));
        showIsland();
        input.focus();
      };
      $('emojis').append(btn);
    }
    document.addEventListener('click', e => {
      if (!e.target.closest('#mast,#audience,#targets,#smile,#emojis,.photo-picker')) showIsland();
    }, true);
    el.btnAddImage.addEventListener('click', () => {
      if (el.photoMenu.classList.contains('hidden')) showIsland();
    });
    document.addEventListener('keydown', e => { if (e.key === 'Escape') showIsland(); });
    el.messageList.addEventListener('dblclick', e => {
      if (!e.target.closest('button,a,img')) e.target.closest('.bubble-body')?.classList.toggle('hearted');
    });
    const shell = $('app');
    const dock = shell.querySelector('.composer-dock');
    const viewport = window.visualViewport;
    let focusUntil = 0;
    el.msgInput.addEventListener('focus', () => {
      focusUntil = performance.now() + 700;
      if (!el.msgInput.value) tapFeedback('open');
    });
    el.msgInput.addEventListener('blur', () => { focusUntil = performance.now() + 700; });
    if (viewport) {
      let previousHeight, previousWidth, lastOffsetTop, slide;
      const resize = () => {
        if (viewport.scale !== 1) return;
        const { height, width, offsetTop } = viewport;
        if (offsetTop !== lastOffsetTop) {
          shell.style.top = offsetTop + 'px';
          lastOffsetTop = offsetTop;
        }
        if (height === previousHeight && width === previousWidth) return;
        // Follow continuous IME frames directly. Smooth only a single large jump.
        const jump = width === previousWidth && Math.abs(previousHeight - height) > 80;
        const editing = document.activeElement === el.msgInput || performance.now() < focusUntil;
        const from = shell.clientHeight;
        slide?.cancel();
        shell.style.height = height + 'px';
        if (jump && editing && !reducedMotion?.matches && shell.animate) {
          slide = shell.animate([{height:from+'px'}, {height:height+'px'}],
            {duration:220, easing:'cubic-bezier(.2,.7,.25,1)'});
        }
        previousHeight = height;
        previousWidth = width;
      };
      viewport.addEventListener('resize', resize);
      viewport.addEventListener('scroll', resize);
      resize();
    }
    const measureIslands = () => {
      const head = el.noticeBanner.classList.contains('hidden') ? mast : el.noticeBanner;
      const top = head.offsetTop + head.offsetHeight + 14;
      const bottom = shell.clientHeight - dock.offsetTop + 15;
      el.timeline.style.setProperty('--chat-start', top + 'px');
      el.timeline.style.setProperty('--chat-end', bottom + 'px');
      // ResizeObserver runs before paint. Keep the last bubble on the same
      // frame as the dock, without starting another smooth scroll each frame.
      if (state.stickToBottom && !isUserTouching) {
        // The next scroll event can see the next IME frame's smaller viewport.
        programmaticScrollUntil = Math.max(programmaticScrollUntil, Date.now() + 120);
        el.timeline.scrollTop = el.timeline.scrollHeight;
        lastScrollTop = el.timeline.scrollTop;
      }
    };
    if (window.ResizeObserver) {
      const observer = new ResizeObserver(measureIslands);
      for (const element of [shell, mast, el.noticeBanner, dock]) observer.observe(element);
      const frost = shell.querySelector('.top-frost');
      if (frost) observer.observe(frost);
      // A decoded sticker can grow a row after the initial scroll has settled.
      new ResizeObserver(() => {
        if (state.stickToBottom && !isUserTouching && !scrollRafId) scrollToBottom();
      }).observe(el.messageList);
    } else {
      window.addEventListener('resize', measureIslands);
    }
    measureIslands();
  }


  // The installed Android shell injects starBack after the page has loaded.
  function bindOverlayBack() {
    const fallback = window.starBack;
    if (!fallback || fallback.handlesOverlays) return;
    function handleBack() {
      if (!$('bubbleMenu').classList.contains('hidden')) {
        document.dispatchEvent(new Event('dismissBubbleMenu'));
        return true;
      }
      if (state.chatId && !el.pairingModal.classList.contains('hidden')) {
        closePairingModal();
        return true;
      }
      return fallback();
    }
    handleBack.handlesOverlays = true;
    window.starBack = handleBack;
  }

  function bindEvents() {
    $('retryHistory').onclick = async () => {
      $('retryHistory').disabled = true;
      try { await bootstrap(); } finally { $('retryHistory').disabled = false; }
    };
    window.addEventListener('pagehide', () => {
      if (!state.sending || el.msgInput.value) saveDraft();
    });
    bindIslands();
    nextVoiceButton.addEventListener('click', () => {
      if (state.sending) return;
      const targets = voiceTargets();
      const options = ['', ...(targets.length > 1 ? ['all'] : []), ...targets.map(role => role.id)];
      state.nextVoice = options[(options.indexOf(state.nextVoice) + 1) % options.length];
      renderNextVoice();
    });
    el.roleSettingsList.addEventListener('change', async event => {
      const select = event.target.closest('.role-voice-mode');
      if (!select) return;
      const roleId = select.closest('[data-role-card]').dataset.roleCard;
      const role = state.roles.find(candidate => candidate.id === roleId);
      if (!role) return;
      select.disabled = true;
      try {
        const result = await apiFetch('/v1/chats/' + encodeURIComponent(state.chatId) + '/roles/' + encodeURIComponent(roleId) + '/voice', {
          method: 'PUT', body: JSON.stringify({ mode: select.value }),
        });
        role.voiceMode = result.voiceMode;
      } catch {
        select.value = role.voiceMode || 'off';
        showToast('语音设置没保存，请重试');
      } finally { select.disabled = false; }
    });
    el.btnTheme.addEventListener('click', () => {
      const cur = document.documentElement.getAttribute('data-theme');
      applyTheme(cur === 'dark' ? 'light' : 'dark');
    });

    el.btnNewChat.addEventListener('click', () => showNewChatDialog());
    el.btnClearChatInSettings.addEventListener('click', () => showNewChatDialog());
    $('chkMobileGlobalMcp')?.addEventListener('change', async event => {
      try {
        const res = await api('/v1/mcp', { method: 'PUT', body: JSON.stringify({ enabled: event.target.checked }) });
        mobileMcpConfig = res.config;
        renderMobileGlobalMcp();
        showToast(event.target.checked ? '已开启全局 MCP' : '已关闭全局 MCP');
      } catch (err) {
        showToast(`更新失败：${err.message}`);
      }
    });
    $('chkMobileMcpDesktop')?.addEventListener('change', async event => {
      try {
        const res = await api('/v1/mcp', { method: 'PUT', body: JSON.stringify({ allowDesktopControl: event.target.checked }) });
        mobileMcpConfig = res.config;
        renderMobileGlobalMcp();
        showToast(event.target.checked ? '已允许桌面/游戏操控 MCP' : '已关闭桌面操控免确认');
      } catch (err) {
        showToast(`更新失败：${err.message}`);
      }
    });
    $('btnMobileMcpElevate')?.addEventListener('click', async () => {
      try {
        const res = await api('/v1/mcp/elevate-host', { method: 'POST', body: '{}' });
        showToast(res.message || '已触发 Windows 管理员重启');
        if (res.triggered) {
          let tries = 0;
          const poll = setInterval(async () => {
            tries++;
            await loadMobileGlobalMcp();
            if (mobileHostPrivilege?.isElevated) {
              clearInterval(poll);
              showToast('🛡️ Windows 主机已切换为管理员权限！');
            } else if (tries >= 15) {
              clearInterval(poll);
            }
          }, 2000);
        }
      } catch (err) {
        showToast(`请求失败：${err.message}`);
      }
    });
    $('btnMobileMcpDiscover')?.addEventListener('click', async () => {
      try {
        const res = await api('/v1/mcp/discover', { method: 'POST', body: '{}' });
        mobileMcpConfig = res.config;
        renderMobileGlobalMcp();
        showToast(`发现 ${res.discoveredCount} 个本机 MCP（新增 ${res.added} 个）`);
      } catch (err) {
        showToast(`扫描失败：${err.message}`);
      }
    });
    $('btnMobileMcpImport')?.addEventListener('click', async () => {
      const raw = window.prompt('请粘贴标准 mcpServers JSON：', '{"mcpServers":{}}');
      if (!raw || !raw.trim()) return;
      try {
        const res = await api('/v1/mcp/import-json', { method: 'POST', body: JSON.stringify({ json: raw.trim() }) });
        mobileMcpConfig = res.config;
        renderMobileGlobalMcp();
        showToast(`已导入 ${res.imported} 个全局 MCP`);
      } catch (err) {
        showToast(`导入失败：${err.message}`);
      }
    });
    $('mobileMcpList')?.addEventListener('change', async event => {
      const toggle = event.target.closest('[data-mobile-mcp-toggle]');
      if (!toggle) return;
      const id = toggle.dataset.mobileMcpToggle;
      try {
        const res = await api(`/v1/mcp/servers/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ enabled: toggle.checked }) });
        mobileMcpConfig = res.config;
        renderMobileGlobalMcp();
        showToast(`${id} 已${toggle.checked ? '启用' : '停用'}`);
      } catch (err) {
        showToast(`操作失败：${err.message}`);
      }
    });
    $('mobileMcpList')?.addEventListener('click', async event => {
      const testBtn = event.target.closest('[data-mobile-mcp-test]');
      if (testBtn) {
        const id = testBtn.dataset.mobileMcpTest;
        mobileMcpTestMsg[id] = '正在连接检测…';
        renderMobileGlobalMcp();
        try {
          const res = await api(`/v1/mcp/servers/${encodeURIComponent(id)}/test`, { method: 'POST', body: '{}' });
          mobileMcpTestMsg[id] = res.ok ? `✓ 已连接 · ${res.toolCount} 个工具` : `✗ ${res.error || '连接失败'}`;
        } catch (err) {
          mobileMcpTestMsg[id] = `✗ ${err.message}`;
        }
        renderMobileGlobalMcp();
        return;
      }
      const delBtn = event.target.closest('[data-mobile-mcp-del]');
      if (delBtn) {
        const id = delBtn.dataset.mobileMcpDel;
        try {
          const res = await api(`/v1/mcp/servers/${encodeURIComponent(id)}`, { method: 'DELETE' });
          mobileMcpConfig = res.config;
          delete mobileMcpTestMsg[id];
          renderMobileGlobalMcp();
          showToast(`已删除 MCP「${id}」`);
        } catch (err) {
          showToast(`删除失败：${err.message}`);
        }
      }
    });
    $('btnResetPages').addEventListener('click', () => clearCurrentChat(true));
    $('btnClearHistory').addEventListener('click', () => clearCurrentChat(false));
    $('btnConfirmRoleNewChat').addEventListener('click', startRoleNewChat);
    for (const dialog of [el.newChatDialog, el.imageLightbox]) {
      dialog.addEventListener('click', event => {
        if (event.target === dialog) dialog.close();
      });
    }
    el.imageLightbox.addEventListener('close', () => {
      el.lightboxImage.removeAttribute('src');
      el.lightboxSave.removeAttribute('href');
    });
    el.btnActivate.addEventListener('click', async () => {
      if (state.historyReady && ([...roomDrafts.values()].some(d => d.images.length) || state.imageDraft.length)) {
        await activateCurrentChat();
        return;
      }
      el.btnActivate.classList.add('spinning');
      if (state.chatId) {
        try {
          await apiFetch(`/v1/chats/${encodeURIComponent(state.chatId)}/activate`, { method: 'POST' });
        } catch {}
      }
      saveDraft();
      window.location.reload();
    });

    // Native iOS 2-level Push / Pop Navigation (QQ-matched 400ms critically-damped curve + zero Frame-1 stall)
    let navSettleTimer = null;
    const clearNavInlineStyles = () => {
      el.navRoot?.classList.remove('is-dragging');
      if (el.chatScreen) el.chatScreen.style.transform = '';
      if (el.homeScreen) el.homeScreen.style.transform = '';
      if (el.homeScrim) el.homeScrim.style.opacity = '';
    };

    const setNavDuration = (ms) => {
      if (!el.navRoot) return;
      if (ms) el.navRoot.style.setProperty('--nav-dur', `${ms}ms`);
      else el.navRoot.style.removeProperty('--nav-dur');
    };

    const refreshHomeListQuietly = async () => {
      try {
        const res = await apiFetch('/v1/chats');
        if (Array.isArray(res?.chats)) {
          state.chats = res.chats;
          renderChatPickerList();
        }
      } catch {}
    };

    const pushToChat = async (cid) => {
      const switching = Boolean(cid && cid !== state.chatId);
      let hydratedFromCache = false;
      if (switching) {
        const cached = roomCache.get(cid);
        if (cached) {
          commitRoomSnapshot(cid, cached.detail, cached.history);
          hydratedFromCache = true;
        } else {
          const meta = state.chats.find(c => c.id === cid);
          if (meta?.name) el.chatTitle.textContent = meta.name;
          const avatarBox = $('headerAvatar');
          if (avatarBox && Array.isArray(meta?.roles) && meta.roles.length) {
            if (meta.roles.length === 1) {
              avatarBox.className = 'header-avatar is-single';
              avatarBox.innerHTML = renderAvatarInner(meta.roles[0]);
            } else {
              const members = meta.roles.slice(0, 4);
              avatarBox.className = `header-avatar is-group count-${members.length}`;
              avatarBox.innerHTML = members.map(r => `<span class="header-avatar-tile">${renderAvatarInner(r)}</span>`).join('');
            }
          }
          el.messageList.replaceChildren();
          el.emptyState.classList.add('hidden');
        }
      } else {
        // Ensure scroll is already at bottom BEFORE transition starts so zero layout happens on Frame 1
        el.timeline.scrollTop = el.timeline.scrollHeight;
        lastScrollTop = el.timeline.scrollTop;
      }
      if (window.__xingyuNativeNav || isWebTabletSplit()) {
        if (switching && hydratedFromCache) {
          connectWebSocket();
          void resyncCurrentChat();
        } else if (switching) {
          void selectChat(cid);
        } else {
          probeWsLiveness(2500);
          void resyncCurrentChat();
        }
        return;
      }
      setNavDuration(400);
      clearNavInlineStyles();
      // Double-rAF guarantees WebKit rasterizes the offscreen chat layer before Frame 1 launches at x = 100%
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      el.navRoot?.classList.add('in-chat');
      clearTimeout(navSettleTimer);
      navSettleTimer = setTimeout(async () => {
        navSettleTimer = null;
        if (!el.navRoot?.classList.contains('in-chat')) return;
        if (switching && hydratedFromCache) {
          connectWebSocket();
          void resyncCurrentChat();
        } else if (switching) {
          await selectChat(cid);
        } else {
          probeWsLiveness(2500);
          void resyncCurrentChat();
        }
      }, 420);
    };

    const popToHome = (durMs = 400) => {
      if (state.chatId && state.chat) {
        roomCache.set(state.chatId, { detail: state.chat, history: state.messages.slice() });
      }
      if (document.activeElement && typeof document.activeElement.blur === 'function') {
        document.activeElement.blur();
      }
      showIsland();
      if (window.__xingyuNativeNav) {
        try { window.webkit?.messageHandlers?.xingyuNav?.postMessage({ type: 'pop' }); } catch {}
        return;
      }
      setNavDuration(durMs);
      clearNavInlineStyles();
      requestAnimationFrame(() => {
        el.navRoot?.classList.remove('in-chat');
      });
      clearTimeout(navSettleTimer);
      navSettleTimer = setTimeout(() => {
        navSettleTimer = null;
        setNavDuration(0);
        renderChatPickerList();
        void refreshHomeListQuietly();
      }, durMs + 30);
    };

    // Expose native iOS bridge hooks for 120Hz UINavigationController
    window.__xingyuOpenChat = (cid) => { void pushToChat(cid); };
    window.__xingyuRefreshChats = () => { void refreshHomeListQuietly(); };
    window.__xingyuToggleTheme = () => { el.btnTheme.click(); };
    window.__xingyuCreateChat = async (name) => {
      const clean = String(name || '').trim();
      if (!clean) return;
      try {
        const created = await apiFetch('/v1/chats', { method: 'POST', body: JSON.stringify({ name: clean }) });
        await loadChats();
        if (created?.id) {
          await pushToChat(created.id);
          try { window.webkit?.messageHandlers?.xingyuNav?.postMessage({ type: 'push' }); } catch {}
        }
        showToast(`已创建群聊「${clean}」`);
      } catch {
        showToast('新建群聊失败，请稍后重试');
      }
    };

    const BACK_CHEVRON_SVG = '<svg viewBox="0 0 24 24" width="23" height="23" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>';
    const SIDEBAR_TOGGLE_SVG = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3"/><line x1="9" y1="4" x2="9" y2="20"/></svg>';

    const webTabletMq = window.matchMedia ? window.matchMedia('(min-width: 768px) and (min-height: 540px)') : null;
    const isWebTabletSplit = () => Boolean(!window.__xingyuNativeNav && webTabletMq?.matches);

    const syncDrawerButtonForLayout = () => {
      const btn = $('btnOpenDrawer');
      if (!btn) return;
      const inNativeSplit = document.documentElement.classList.contains('ipad-split');
      const inWebSplit = isWebTabletSplit();
      document.documentElement.classList.toggle('web-tablet-split', inWebSplit);
      if (inNativeSplit || inWebSplit) {
        btn.innerHTML = SIDEBAR_TOGGLE_SVG;
        btn.title = '显示/隐藏会话列表';
        btn.setAttribute('aria-label', '显示/隐藏会话列表');
      } else {
        btn.innerHTML = BACK_CHEVRON_SVG;
        btn.title = '返回消息列表';
        btn.setAttribute('aria-label', '返回消息列表');
      }
    };

    window.addEventListener('xingyu-layout-change', syncDrawerButtonForLayout);
    webTabletMq?.addEventListener?.('change', syncDrawerButtonForLayout);
    syncDrawerButtonForLayout();

    $('btnOpenDrawer')?.addEventListener('click', () => {
      if (document.documentElement.classList.contains('ipad-split')) {
        try { window.webkit?.messageHandlers?.xingyuNav?.postMessage({ type: 'toggleSidebar' }); } catch {}
        return;
      }
      if (isWebTabletSplit()) {
        document.documentElement.classList.toggle('web-tablet-sidebar-collapsed');
        return;
      }
      popToHome(400);
    });
    el.btnChatPicker.addEventListener('click', () => openSettings());
    $('chatSearchInput')?.addEventListener('input', () => renderChatPickerList());
    $('btnHomeTheme')?.addEventListener('click', () => el.btnTheme.click());
    $('btnHomeNewGroup')?.addEventListener('click', () => {
      const wrap = $('homeCreateWrap');
      if (!wrap) return;
      const opening = wrap.classList.contains('hidden');
      wrap.classList.toggle('hidden', !opening);
      if (opening) $('newChatNameInput')?.focus();
    });
    $('btnCancelCreateChat')?.addEventListener('click', () => {
      $('homeCreateWrap')?.classList.add('hidden');
    });

    // Native iOS interactive 1:1 finger-tracking swipe-right pop gesture (velocity-matched release)
    const swipe = { active: false, locked: false, startX: 0, startY: 0, lastX: 0, prevX: 0, lastTime: 0, prevTime: 0, width: 390, rafId: 0, pendingDx: 0 };
    const canStartSwipeBack = (e) => {
      if (window.__xingyuNativeNav || isWebTabletSplit()) return false;
      if (!el.navRoot?.classList.contains('in-chat')) return false;
      if (!el.settingsSheet.classList.contains('hidden')) return false;
      if (!el.pairingModal.classList.contains('hidden')) return false;
      if (e.target.closest('input, textarea, .target-pills, #emojis')) return false;
      return true;
    };

    const getMaxScrim = () => (document.documentElement.dataset.theme === 'dark' ? 0.40 : 0.18);

    const paintSwipeFrame = () => {
      swipe.rafId = 0;
      if (!swipe.active || !swipe.locked) return;
      const clamped = swipe.pendingDx;
      const progress = clamped / swipe.width;
      el.chatScreen.style.transform = `translate3d(${clamped}px, 0, 0)`;
      if (el.homeScreen) el.homeScreen.style.transform = `translate3d(${(-30 * (1 - progress)).toFixed(2)}%, 0, 0)`;
      if (el.homeScrim) el.homeScrim.style.opacity = ((1 - progress) * getMaxScrim()).toFixed(3);
    };

    el.chatScreen?.addEventListener('touchstart', (e) => {
      if (e.touches.length !== 1 || !canStartSwipeBack(e)) return;
      const t = e.touches[0];
      if (t.clientX > 48) return;
      swipe.active = true;
      swipe.locked = false;
      swipe.startX = swipe.lastX = swipe.prevX = t.clientX;
      swipe.startY = t.clientY;
      swipe.lastTime = swipe.prevTime = performance.now();
      swipe.width = el.navRoot?.clientWidth || window.innerWidth || 390;
    }, { passive: true });

    el.chatScreen?.addEventListener('touchmove', (e) => {
      if (!swipe.active || e.touches.length !== 1) return;
      const t = e.touches[0];
      const dx = t.clientX - swipe.startX;
      const dy = t.clientY - swipe.startY;
      if (!swipe.locked) {
        if (dx < 0 || Math.abs(dy) > Math.abs(dx) * 0.85) {
          if (Math.hypot(dx, dy) > 8) swipe.active = false;
          return;
        }
        if (dx < 6) return;
        swipe.locked = true;
        if (document.activeElement && typeof document.activeElement.blur === 'function') {
          document.activeElement.blur();
        }
        el.navRoot?.classList.add('is-dragging');
      }
      if (e.cancelable) e.preventDefault();
      swipe.pendingDx = Math.max(0, Math.min(swipe.width, dx));
      swipe.prevX = swipe.lastX;
      swipe.prevTime = swipe.lastTime;
      swipe.lastX = t.clientX;
      swipe.lastTime = performance.now();
      if (!swipe.rafId) swipe.rafId = requestAnimationFrame(paintSwipeFrame);
    }, { passive: false });

    const finishSwipeBack = () => {
      if (!swipe.active) return;
      const wasLocked = swipe.locked;
      swipe.active = false;
      swipe.locked = false;
      if (swipe.rafId) {
        cancelAnimationFrame(swipe.rafId);
        swipe.rafId = 0;
      }
      if (!wasLocked) return;
      const dx = Math.max(0, Math.min(swipe.width, swipe.lastX - swipe.startX));
      const dt = Math.max(1, swipe.lastTime - swipe.prevTime);
      const vx = (swipe.lastX - swipe.prevX) / dt; // px/ms
      const progress = dx / swipe.width;
      const shouldPop = progress > 0.30 || vx > 0.35;
      const remainingPx = shouldPop ? (swipe.width - dx + 28) : dx;
      const durMs = Math.round(Math.max(170, Math.min(380, remainingPx / Math.max(0.85, Math.abs(vx) * 1.15))));
      setNavDuration(durMs);
      // Keep current dragged transform for 1 frame after removing is-dragging so CSS interpolates smoothly from finger position!
      el.navRoot?.classList.remove('is-dragging');
      void el.chatScreen?.offsetWidth;
      if (shouldPop) {
        if (state.chatId && state.chat) {
          roomCache.set(state.chatId, { detail: state.chat, history: state.messages.slice() });
        }
        clearNavInlineStyles();
        el.navRoot?.classList.remove('in-chat');
        clearTimeout(navSettleTimer);
        navSettleTimer = setTimeout(() => {
          navSettleTimer = null;
          setNavDuration(0);
          renderChatPickerList();
          void refreshHomeListQuietly();
        }, durMs + 30);
      } else {
        clearNavInlineStyles();
        el.navRoot?.classList.add('in-chat');
        clearTimeout(navSettleTimer);
        navSettleTimer = setTimeout(() => {
          navSettleTimer = null;
          setNavDuration(0);
        }, durMs + 30);
      }
    };
    el.chatScreen?.addEventListener('touchend', finishSwipeBack, { passive: true });
    el.chatScreen?.addEventListener('touchcancel', finishSwipeBack, { passive: true });

    el.btnSettings.addEventListener('click', openSettings);
    el.chatNameForm.addEventListener('submit', saveChatName);

    el.roleStrip.addEventListener('click', (e) => {
      if (e.target.closest('[data-open-settings]')) openSettings();
    });

    document.querySelectorAll('[data-close-sheet]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = $(btn.getAttribute('data-close-sheet'));
        if (target) closeSheet(target);
      });
    });

    el.settingsSheet.addEventListener('click', (e) => {
      if (e.target === el.settingsSheet) closeSheet(el.settingsSheet);
    });

    el.chatList.addEventListener('click', async (e) => {
      const pinBtn = e.target.closest('[data-mobile-pin-chat]');
      if (pinBtn) {
        e.stopPropagation();
        const cid = pinBtn.getAttribute('data-mobile-pin-chat');
        if (!cid) return;
        try {
          const res = await apiFetch(`/v1/chats/${encodeURIComponent(cid)}/pin`, { method: 'POST', body: '{}' });
          const target = state.chats.find(c => c.id === cid);
          if (target) target.pinned = Boolean(res?.pinned);
          renderChatPickerList();
          showToast(res?.pinned ? `📌 已置顶「${res?.name || ''}」` : `已取消置顶「${res?.name || ''}」`);
        } catch (err) {
          showToast(`置顶操作失败：${err.message || '请稍后重试'}`);
        }
        return;
      }
      const btn = e.target.closest('[data-pick-chat]');
      if (!btn) return;
      const cid = btn.getAttribute('data-pick-chat');
      if (cid) await pushToChat(cid);
    });

    const createChatForm = $('createChatForm');
    if (createChatForm) {
      createChatForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const input = $('newChatNameInput');
        const name = (input?.value || '').trim();
        if (!name) return;
        try {
          const created = await apiFetch('/v1/chats', { method: 'POST', body: JSON.stringify({ name }) });
          if (input) input.value = '';
          $('homeCreateWrap')?.classList.add('hidden');
          await loadChats();
          if (created?.id) await pushToChat(created.id);
          showToast(`已创建群聊「${name}」`);
        } catch {
          showToast('新建群聊失败，请稍后重试');
        }
      });
    }

    el.roleSettingsList.addEventListener('click', (e) => {
      const card = e.target.closest('[data-role-card]');
      if (!card) return;
      const roleId = card.dataset.roleCard;
      const modePick = e.target.closest('[data-mode-pick]');
      if (modePick) {
        const mode = modePick.getAttribute('data-mode-pick');
        card.querySelector('.role-backend-mode').value = mode;
        card.querySelectorAll('[data-mode-pick]').forEach(btn => btn.classList.toggle('active', btn === modePick));
        card.querySelectorAll('[data-panel]').forEach(panel => panel.classList.toggle('hidden', panel.getAttribute('data-panel') !== mode));
        return;
      }
      const presetBtn = e.target.closest('[data-api-preset]');
      if (presetBtn) {
        const presets = {
          openai: { url: 'https://api.openai.com/v1', model: 'gpt-4.1-mini' },
          gemini: { url: 'https://generativelanguage.googleapis.com', model: 'gemini-2.5-flash' },
          deepseek: { url: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
          ollama: { url: 'http://127.0.0.1:11434/v1', model: 'deepseek-r1:latest' },
          lms: { url: 'http://127.0.0.1:1234/v1', model: 'deepseek-r1' },
        };
        const p = presets[presetBtn.getAttribute('data-api-preset')];
        if (p) {
          card.querySelector('.role-api-url').value = p.url;
          card.querySelector('.role-api-model').value = p.model;
        }
        return;
      }
      const mTeamBtn = e.target.closest('[data-mteam-preset]');
      if (mTeamBtn && state.chatId) {
        const teamId = mTeamBtn.getAttribute('data-mteam-preset');
        mTeamBtn.disabled = true;
        apiFetch(`/v1/chats/${encodeURIComponent(state.chatId)}/roles/batch-personas`, {
          method: 'POST',
          body: JSON.stringify({ teamId }),
        }).then(res => {
          if (Array.isArray(res?.roles)) {
            state.roles = res.roles;
            renderRolesUI();
            renderRoleSettings();
          }
          showToast(`🎭 已应用「${mTeamBtn.textContent.trim()}」`);
        }).catch(err => showToast(`应用失败：${err.message || '请稍后重试'}`)).finally(() => {
          mTeamBtn.disabled = false;
        });
        return;
      }
      if (e.target.closest('.role-test-btn')) testRoleBackend(card);
      if (e.target.closest('.role-save-btn')) saveRoleSetting(roleId, card);
      if (e.target.closest('.role-new-chat-btn')) showNewChatDialog(state.roles.find(role => role.id === roleId));
    });

    el.roleSettingsList.addEventListener('change', (e) => {
      const card = e.target.closest('[data-role-card]');
      if (!card) return;
      if (e.target.classList.contains('role-persona-select')) {
        const preset = MOBILE_PERSONA_PRESETS.find(p => p.id === e.target.value);
        const ta = card.querySelector('.role-sys-prompt');
        if (preset && ta) {
          ta.value = preset.systemPrompt;
          showToast(`已填入「${preset.icon} ${preset.name}」人设，点「保存」生效`);
        }
        return;
      }
      if (e.target.classList.contains('role-cli-select')) {
        const wrap = card.querySelector('[data-custom-cli-wrap]');
        if (wrap) wrap.classList.toggle('hidden', e.target.value !== 'custom');
      }
      if (e.target.classList.contains('role-site-select')) {
        const site = e.target.value;
        const roleId = card.dataset.roleCard;
        const role = state.roles.find(r => r.id === roleId);
        if (role) {
          role.site = site;
          renderRoleSettings();
        }
      }
    });

    el.chkSequential.addEventListener('change', () => {
      state.sequential = el.chkSequential.checked;
      localStorage.setItem(STORAGE_KEYS.sequential, state.sequential ? '1' : '0');
      renderRolesUI();
    });

    el.btnOpenPairing.addEventListener('click', () => {
      closeSheet(el.settingsSheet);
      openPairingModal();
    });

    el.pairingForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const token = el.inputToken.value.replace(/[^\x21-\x7E]/g, '').trim();
      const baseUrl = el.inputBaseUrl.value.trim().replace(/\/+$/, '');
      el.inputToken.value = token;
      if (!token) return;
      el.btnPairingSubmit.disabled = true;
      el.pairingError.classList.add('hidden');
      state.token = token;
      state.baseUrl = baseUrl;
      try {
        await apiFetch('/v1/status');
        localStorage.setItem(STORAGE_KEYS.token, token);
        localStorage.setItem(STORAGE_KEYS.baseUrl, baseUrl);
        closePairingModal();
        showToast('配对成功');
        await bootstrap();
      } catch (err) {
        el.pairingError.textContent = err.status === 401 || err.status === 403 ? '配对码不匹配，请重新输入' : '连接失败，请检查电脑端地址和网络';
        el.pairingError.classList.remove('hidden');
      } finally {
        el.btnPairingSubmit.disabled = false;
      }
    });

    el.targetPills.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-target]');
      if (!btn) return;
      state.targetMode = state.targetMode === btn.dataset.target ? 'both' : btn.dataset.target;
      showIsland();
      renderRolesUI();
    });

    el.btnSwapOrder.addEventListener('click', () => {
      showIsland();
      if (state.targetMode !== 'both') {
        state.targetMode = 'both';
        renderRolesUI();
        return;
      }
      state.swapOrder = !state.swapOrder;
      renderRolesUI();
      const ordered = getOrderedRoles();
      if (ordered.length >= 2) {
        showToast(`接力顺序：${ordered[0].name} 先说 → ${ordered[1].name} 接话`);
      }
    });

    el.btnAddImage.addEventListener('click', () => setPhotoMenu(el.photoMenu.classList.contains('hidden')));
    $('btnChoosePhotos').addEventListener('click', () => { setPhotoMenu(false); el.imageInput.click(); });
    $('btnTakePhoto').addEventListener('click', () => { setPhotoMenu(false); el.cameraInput.click(); });
    $('btnChooseFiles')?.addEventListener('click', () => { setPhotoMenu(false); el.fileInput?.click(); });
    for (const input of [el.imageInput, el.cameraInput]) input.addEventListener('change', () => {
      const revision = state.timelineRevision;
      if (input.files.length) {
        el.msgInput.focus({ preventScroll: true });
        void addDraftImages([...input.files]).then(() => {
          if (revision === state.timelineRevision && document.activeElement === document.body)
            el.msgInput.focus({ preventScroll: true });
        });
      }
      input.value = '';
    });
    el.fileInput?.addEventListener('change', () => {
      if (el.fileInput.files?.length) {
        void addDraftFiles([...el.fileInput.files]);
      }
      el.fileInput.value = '';
    });
    document.addEventListener('click', event => {
      if (!event.target.closest('.photo-picker')) setPhotoMenu(false);
    });
    document.addEventListener('paste', event => {
      if (event.target !== el.msgInput && (event.target.closest?.('input, textarea, [contenteditable]') || document.querySelector('dialog[open]'))) return;
      const files = [...(event.clipboardData?.files ?? [])];
      if (!files.length || !state.chatId) return;
      event.preventDefault();
      void addDraftFiles(files);
    });
    const composerDock = document.querySelector('.composer-dock');
    let dragDepth = 0;
    const setDragActive = (active) => {
      document.body.classList.toggle('is-drag-over', active);
      composerDock?.classList.toggle('drag-over', active);
    };
    const clearDragState = () => {
      dragDepth = 0;
      setDragActive(false);
    };
    window.addEventListener('dragenter', event => {
      if (!state.chatId || !hasDraggedFiles(event)) return;
      event.preventDefault();
      dragDepth++;
      setDragActive(true);
    }, true);
    window.addEventListener('dragover', event => {
      if (!state.chatId || !hasDraggedFiles(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
      setDragActive(true);
    }, true);
    window.addEventListener('dragleave', event => {
      if (!dragDepth) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0 || (event.clientX <= 0 && event.clientY <= 0)) clearDragState();
    }, true);
    window.addEventListener('drop', event => {
      if (!hasDraggedFiles(event) && !event.dataTransfer?.files?.length) return;
      event.preventDefault();
      event.stopPropagation();
      clearDragState();
      if (!state.chatId) return;
      const { files, skippedDirs } = extractDroppedFiles(event.dataTransfer);
      if (skippedDirs > 0 && !files.length) {
        showToast('暂不支持直接拖入文件夹，请拖入具体文件');
        return;
      }
      if (files.length) void addDraftFiles(files);
    }, true);
    window.addEventListener('dragend', clearDragState, true);
    window.addEventListener('blur', clearDragState);
    el.draftImages.addEventListener('click', event => {
      const imgBtn = event.target.closest('[data-remove-image]');
      if (imgBtn) {
        const image = state.imageDraft[Number(imgBtn.dataset.removeImage)];
        if (image && !state.sending) removeDraftImages([image]);
        return;
      }
      const fileBtn = event.target.closest('[data-remove-file]');
      if (fileBtn) {
        const entry = state.fileDraft[Number(fileBtn.dataset.removeFile)];
        if (entry && !state.sending) removeDraftFiles([entry]);
      }
    });
    el.messageList.addEventListener('click', async event => {
      const fileBtn = event.target.closest('[data-download-file]');
      if (!fileBtn) return;
      const attId = fileBtn.dataset.downloadFile;
      const fileName = fileBtn.dataset.fileName || 'attachment';
      try {
        const entry = await loadAttachment(attId);
        const a = document.createElement('a');
        a.href = entry.url;
        a.download = fileName;
        document.body.appendChild(a);
        a.click();
        a.remove();
      } catch {
        showToast('下载文件失败');
      }
    });
    // v3.22 Mobile/iPad @Role Mention Autocomplete & TTS Playback Speed Controls
    const mobileMention = { open: false, startIdx: -1, items: [], activeIdx: 0 };
    const closeMobileMention = () => {
      mobileMention.open = false;
      mobileMention.items = [];
      mobileMention.activeIdx = 0;
      const pop = $('mobileMentionPopup');
      if (pop) { pop.classList.add('hidden'); pop.innerHTML = ''; }
    };
    const renderMobileMention = () => {
      const pop = $('mobileMentionPopup');
      if (!pop) return;
      if (!mobileMention.open || !mobileMention.items.length) { closeMobileMention(); return; }
      pop.classList.remove('hidden');
      pop.innerHTML = mobileMention.items.map((it, idx) => `
        <button type="button" class="mobile-mention-item${idx === mobileMention.activeIdx ? ' active' : ''}" role="option" data-m-mention-idx="${idx}">
          <span>${escapeHtml(it.label)}</span>
          <span class="mobile-mention-meta">${escapeHtml(it.meta)}</span>
        </button>
      `).join('');
    };
    const updateMobileMention = () => {
      const caret = typeof el.msgInput.selectionStart === 'number' ? el.msgInput.selectionStart : el.msgInput.value.length;
      const before = el.msgInput.value.slice(0, caret);
      const m = before.match(/(?:^|\s)@([^\s@]{0,24})$/);
      if (!m) { closeMobileMention(); return; }
      const q = (m[1] || '').toLowerCase();
      const ordered = getOrderedRoles();
      const matched = [];
      if (!q || '全体all'.includes(q)) {
        matched.push({ id: '__all__', label: '✦ 全体 AI', insertText: '@全体 ', meta: `全部 ${ordered.length} 位` });
      }
      for (const r of ordered) {
        const key = `${r.name} ${r.site || ''}`.toLowerCase();
        if (!q || key.includes(q)) {
          matched.push({ id: r.id, label: r.name, insertText: `@${r.name} `, meta: backendModeLabel(r) });
        }
      }
      if (!matched.length) { closeMobileMention(); return; }
      mobileMention.open = true;
      mobileMention.startIdx = before.lastIndexOf('@');
      mobileMention.items = matched;
      mobileMention.activeIdx = Math.min(mobileMention.activeIdx, matched.length - 1);
      renderMobileMention();
    };
    const applyMobileMention = (idx) => {
      const it = mobileMention.items[idx];
      if (!it) { closeMobileMention(); return; }
      const caret = typeof el.msgInput.selectionStart === 'number' ? el.msgInput.selectionStart : el.msgInput.value.length;
      const before = el.msgInput.value.slice(0, mobileMention.startIdx);
      const after = el.msgInput.value.slice(caret);
      el.msgInput.value = `${before}${it.insertText}${after}`;
      const nextPos = before.length + it.insertText.length;
      el.msgInput.focus();
      try { el.msgInput.setSelectionRange(nextPos, nextPos); } catch {}
      state.targetMode = it.id === '__all__' ? 'both' : it.id;
      renderRolesUI();
      autoResizeInput();
      closeMobileMention();
    };
    $('mobileMentionPopup')?.addEventListener('mousedown', (e) => {
      const btn = e.target.closest('[data-m-mention-idx]');
      if (!btn) return;
      e.preventDefault();
      applyMobileMention(Number(btn.dataset.mMentionIdx));
    });
    const syncMobileTtsSpeedPills = () => {
      document.querySelectorAll('#ttsSpeedPills [data-tts-speed]').forEach(btn => {
        btn.classList.toggle('active', Number(btn.dataset.ttsSpeed) === mobileTtsRate);
      });
    };
    syncMobileTtsSpeedPills();
    $('ttsSpeedPills')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-tts-speed]');
      if (!btn) return;
      const v = Number(btn.dataset.ttsSpeed);
      if (!MOBILE_TTS_SPEEDS.includes(v)) return;
      mobileTtsRate = v;
      localStorage.setItem('xingyu_tts_rate_v1', String(v));
      if (voicePlayer) { try { voicePlayer.playbackRate = v; } catch {} }
      if (activeVoiceSource?.playbackRate) { try { activeVoiceSource.playbackRate.value = v; } catch {} }
      syncMobileTtsSpeedPills();
      showToast(`🔊 语音朗读倍速已设为 ${v}×`);
    });

    el.msgInput.addEventListener('input', () => {
      autoResizeInput();
      updateMobileMention();
    });
    el.msgInput.addEventListener('keydown', (e) => {
      if (mobileMention.open && mobileMention.items.length) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          mobileMention.activeIdx = (mobileMention.activeIdx + 1) % mobileMention.items.length;
          renderMobileMention();
          return;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          mobileMention.activeIdx = (mobileMention.activeIdx - 1 + mobileMention.items.length) % mobileMention.items.length;
          renderMobileMention();
          return;
        }
        if ((e.key === 'Enter' || e.key === 'Tab') && !e.isComposing) {
          e.preventDefault();
          applyMobileMention(mobileMention.activeIdx);
          return;
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          closeMobileMention();
          return;
        }
      }
      if (e.key === 'Enter' && !e.isComposing) {
        if (e.metaKey || e.ctrlKey) {
          e.preventDefault();
          sendMessage();
          return;
        }
        if (!e.shiftKey) {
          // On desktop or iPad with Magic Keyboard/trackpad (any-pointer: fine), Enter sends; on pure touch keep newline
          const isCoarseOnly = Boolean(
            window.matchMedia?.('(pointer: coarse)').matches &&
            !window.matchMedia?.('(any-pointer: fine)').matches
          );
          if (!isCoarseOnly) {
            e.preventDefault();
            sendMessage();
          }
        }
      }
    });

    el.btnSend.addEventListener('click', () => sendMessage());
    el.btnCancelReply.addEventListener('click', clearReply);

    // Mobile voice-to-text input (Native iOS AVAudioRecorder bridge OR 16kHz WAV -> /v1/voice/transcribe, with Web Speech fallback)
    const mVoice = { recording: false, transcribing: false, nativeMode: false, stream: null, ctx: null, src: null, proc: null, chunks: [], rate: 48000, startedAt: 0, timer: null, sr: null };
    const mVoiceBtn = $('btnVoiceInput');
    const mVoiceBar = $('voiceBar');
    const mVoiceDock = document.querySelector('.composer-dock');
    const mVoiceStatus = $('voiceStatusText');
    const mVoiceStop = $('btnVoiceStop');
    const mVoiceCancel = $('btnVoiceCancel');
    const mVoiceCenter = $('voiceLiveCenter');

    async function sendBase64AudioForTranscribe(audioBase64, mimeType = 'audio/wav') {
      mVoice.transcribing = true;
      setMobileVoiceUI('transcribing', '极速识别中…');
      try {
        const resp = await fetch(`${getApiOrigin()}/v1/voice/transcribe?language=zh`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(state.token ? { Authorization: `Bearer ${state.token}` } : {}),
          },
          body: JSON.stringify({ audioBase64, mimeType, language: 'zh' }),
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || !data.ok) throw new Error(data?.error?.message || data?.error || `HTTP ${resp.status}`);
        const text = String(data.text || '').trim();
        if (!text) { showToast('未识别到清晰语音'); return; }
        el.msgInput.value = text;
        autoResizeInput();
        await sendMessage();
      } catch (err) {
        showToast(`语音识别失败：${err.message}`);
      } finally {
        mVoice.transcribing = false;
        setMobileVoiceUI('idle');
      }
    }

    window.__xingyuNativeVoiceEvent = (ev) => {
      if (!ev || typeof ev !== 'object') return;
      if (ev.type === 'started') {
        mVoice.recording = true;
        mVoice.nativeMode = true;
        mVoice.startedAt = Date.now();
        setMobileVoiceUI('recording', '00:00');
        clearInterval(mVoice.timer);
        mVoice.timer = setInterval(() => {
          const sec = Math.floor((Date.now() - mVoice.startedAt) / 1000);
          setMobileVoiceUI('recording', `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`);
          if (sec >= 90) void finishMobileVoice();
        }, 250);
        return;
      }
      if (ev.type === 'result' && ev.audioBase64) {
        clearInterval(mVoice.timer); mVoice.timer = null;
        mVoice.recording = false; mVoice.nativeMode = false;
        void sendBase64AudioForTranscribe(ev.audioBase64, ev.mimeType || 'audio/wav');
        return;
      }
      if (ev.type === 'cancelled') {
        clearInterval(mVoice.timer); mVoice.timer = null;
        mVoice.recording = false; mVoice.nativeMode = false;
        setMobileVoiceUI('idle');
        return;
      }
      if (ev.type === 'error') {
        clearInterval(mVoice.timer); mVoice.timer = null;
        mVoice.recording = false; mVoice.nativeMode = false;
        setMobileVoiceUI('idle');
        showToast(ev.message || '录音失败');
      }
    };

    function encodeMobileWav16k(chunks, inputRate) {
      let total = 0;
      for (const c of chunks) total += c.length;
      const merged = new Float32Array(total);
      let off = 0;
      for (const c of chunks) { merged.set(c, off); off += c.length; }
      const target = 16000;
      const ratio = inputRate / target;
      const len = Math.max(1, Math.round(merged.length / ratio));
      const out = new Float32Array(len);
      for (let i = 0; i < len; i++) {
        const idx = i * ratio;
        const i0 = Math.floor(idx);
        const i1 = Math.min(i0 + 1, merged.length - 1);
        const f = idx - i0;
        out[i] = merged[i0] * (1 - f) + merged[i1] * f;
      }
      const buf = new ArrayBuffer(44 + out.length * 2);
      const v = new DataView(buf);
      const ws = (p, s) => { for (let i = 0; i < s.length; i++) v.setUint8(p + i, s.charCodeAt(i)); };
      ws(0, 'RIFF'); v.setUint32(4, 36 + out.length * 2, true); ws(8, 'WAVE'); ws(12, 'fmt ');
      v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
      v.setUint32(24, target, true); v.setUint32(28, target * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
      ws(36, 'data'); v.setUint32(40, out.length * 2, true);
      for (let i = 0, p = 44; i < out.length; i++, p += 2) {
        const s = Math.max(-1, Math.min(1, out[i]));
        v.setInt16(p, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      }
      return new Blob([buf], { type: 'audio/wav' });
    }

    function stopMobileMicTracks() {
      clearInterval(mVoice.timer);
      mVoice.timer = null;
      try { mVoice.proc?.disconnect(); } catch {}
      try { mVoice.src?.disconnect(); } catch {}
      try { mVoice.stream?.getTracks().forEach(t => t.stop()); } catch {}
      try { mVoice.ctx?.close(); } catch {}
      mVoice.proc = mVoice.src = mVoice.stream = mVoice.ctx = null;
      mVoice.recording = false;
    }

    function setMobileVoiceUI(mode, text = '') {
      const active = mode !== 'idle';
      if (mVoiceDock) mVoiceDock.classList.toggle('is-voice-active', active);
      if (mVoiceBar) {
        mVoiceBar.classList.toggle('hidden', !active);
        mVoiceBar.classList.toggle('is-transcribing', mode === 'transcribing');
      }
      if (mVoiceStop) mVoiceStop.classList.toggle('hidden', mode !== 'recording');
      if (mVoiceCancel) mVoiceCancel.disabled = mode === 'transcribing';
      if (mVoiceStatus && text) mVoiceStatus.textContent = text;
      if (mVoiceBtn) mVoiceBtn.classList.toggle('recording', mode === 'recording');
    }

    async function startMobileVoice() {
      if (mVoice.recording || mVoice.transcribing) return;
      if (window.webkit?.messageHandlers?.xingyuVoice) {
        try {
          window.webkit.messageHandlers.xingyuVoice.postMessage('start');
          return;
        } catch {}
      }
      if (navigator.mediaDevices?.getUserMedia) {
        try {
          const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
          const AudioCtx = window.AudioContext || window.webkitAudioContext;
          const ctx = new AudioCtx();
          const src = ctx.createMediaStreamSource(stream);
          const proc = ctx.createScriptProcessor(4096, 1, 1);
          mVoice.stream = stream; mVoice.ctx = ctx; mVoice.src = src; mVoice.proc = proc;
          mVoice.chunks = []; mVoice.rate = ctx.sampleRate || 48000; mVoice.recording = true; mVoice.startedAt = Date.now();
          proc.onaudioprocess = ev => { if (mVoice.recording) mVoice.chunks.push(new Float32Array(ev.inputBuffer.getChannelData(0))); };
          src.connect(proc); proc.connect(ctx.destination);
          setMobileVoiceUI('recording', '00:00');
          mVoice.timer = setInterval(() => {
            const sec = Math.floor((Date.now() - mVoice.startedAt) / 1000);
            setMobileVoiceUI('recording', `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`);
            if (sec >= 90) void finishMobileVoice();
          }, 250);
          return;
        } catch (err) {
          stopMobileMicTracks();
          showToast(`麦克风启动失败：${err.message || err.name}`);
          return;
        }
      }
      const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (SR) {
        const sr = new SR();
        sr.lang = 'zh-CN';
        sr.interimResults = false;
        mVoice.sr = sr;
        mVoice.recording = true;
        setMobileVoiceUI('recording', '请说话…');
        sr.onresult = ev => {
          const text = ev.results?.[0]?.[0]?.transcript?.trim();
          mVoice.recording = false; mVoice.sr = null; setMobileVoiceUI('idle');
          if (text) {
            el.msgInput.value = text;
            autoResizeInput();
            void sendMessage();
          }
        };
        sr.onerror = () => { mVoice.recording = false; mVoice.sr = null; setMobileVoiceUI('idle'); showToast('语音识别未成功，请重试'); };
        sr.onend = () => { if (mVoice.recording) { mVoice.recording = false; mVoice.sr = null; setMobileVoiceUI('idle'); } };
        sr.start();
        return;
      }
      showToast('当前浏览器不支持录音，请使用星语桌面端或 iOS 键盘麦克风');
    }

    async function finishMobileVoice() {
      if (mVoice.nativeMode && window.webkit?.messageHandlers?.xingyuVoice) {
        clearInterval(mVoice.timer); mVoice.timer = null;
        mVoice.recording = false; mVoice.nativeMode = false;
        setMobileVoiceUI('transcribing', '极速识别中…');
        try { window.webkit.messageHandlers.xingyuVoice.postMessage('stop'); } catch {}
        return;
      }
      if (mVoice.sr) { try { mVoice.sr.stop(); } catch {} return; }
      if (!mVoice.recording) return;
      const chunks = mVoice.chunks.slice();
      const rate = mVoice.rate;
      const elapsed = Date.now() - mVoice.startedAt;
      stopMobileMicTracks();
      mVoice.chunks = [];
      if (!chunks.length || elapsed < 350) { setMobileVoiceUI('idle'); showToast('录音太短'); return; }
      mVoice.transcribing = true;
      setMobileVoiceUI('transcribing', '极速识别中…');
      try {
        const wav = encodeMobileWav16k(chunks, rate);
        const resp = await fetch(`${getApiOrigin()}/v1/voice/transcribe?language=zh`, {
          method: 'POST',
          headers: {
            'Content-Type': 'audio/wav',
            ...(state.token ? { Authorization: `Bearer ${state.token}` } : {}),
          },
          body: wav,
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || !data.ok) throw new Error(data?.error?.message || data?.error || `HTTP ${resp.status}`);
        const text = String(data.text || '').trim();
        if (!text) { showToast('未识别到清晰语音'); return; }
        el.msgInput.value = text;
        autoResizeInput();
        await sendMessage();
      } catch (err) {
        showToast(`语音识别失败：${err.message}`);
      } finally {
        mVoice.transcribing = false;
        setMobileVoiceUI('idle');
      }
    }

    if (mVoiceBtn) mVoiceBtn.addEventListener('click', () => { if (mVoice.recording) void finishMobileVoice(); else void startMobileVoice(); });
    if (mVoiceStop) mVoiceStop.addEventListener('click', () => void finishMobileVoice());
    if (mVoiceCenter) mVoiceCenter.addEventListener('click', () => { if (mVoice.recording) void finishMobileVoice(); });
    if (mVoiceCancel) mVoiceCancel.addEventListener('click', () => {
      if (mVoice.nativeMode && window.webkit?.messageHandlers?.xingyuVoice) {
        try { window.webkit.messageHandlers.xingyuVoice.postMessage('cancel'); } catch {}
        clearInterval(mVoice.timer); mVoice.timer = null; mVoice.recording = false; mVoice.nativeMode = false; setMobileVoiceUI('idle');
        return;
      }
      if (mVoice.sr) { try { mVoice.sr.abort(); } catch {} mVoice.sr = null; }
      stopMobileMicTracks(); mVoice.chunks = []; setMobileVoiceUI('idle');
    });

    // Quick starters
    el.emptyState.addEventListener('click', (e) => {
      const chip = e.target.closest('.starter-chip');
      if (!chip) return;
      const prompt = chip.getAttribute('data-prompt');
      if (prompt) {
        el.msgInput.value = prompt;
        autoResizeInput();
        el.msgInput.focus();
      }
    });

    // Explicit message and delivery actions
    el.messageList.addEventListener('click', async (e) => {
      const transcript = e.target.closest('[data-voice-text]');
      if (transcript) {
        const id = transcript.dataset.voiceText;
        if (!expandedVoiceText.delete(id)) expandedVoiceText.add(id);
        renderMessages();
        [...el.messageList.querySelectorAll('[data-voice-text]')].find(button => button.dataset.voiceText === id)?.focus({ preventScroll: true });
        return;
      }
      const voice = e.target.closest('[data-voice-play]');
      if (voice) {
        const message = state.messagesById.get(voice.dataset.voicePlay);
        if (!message || voice.disabled) return;
        voice.disabled = true;
        try { await playVoice(message); } finally { voice.disabled = false; }
        return;
      }
      const image = e.target.closest('[data-attachment-id]');
      if (image) {
        await previewAttachment(image);
        return;
      }
      const deliveryPill = e.target.closest('.delivery-pill');
      if (deliveryPill) {
        const msgId = deliveryPill.getAttribute('data-delivery-msg');
        const roleId = deliveryPill.getAttribute('data-delivery-role');
        const dState = deliveryPill.getAttribute('data-delivery-state');
        if (dState === 'delivery_unknown') {
          await recoverReply('resync', msgId, roleId);
        } else if (dState === 'failed') {
          if (window.confirm('重新发送会再提交一次原问题。网页已经回答时，请取消并长按原消息核查。确定重发吗？')) {
            await recoverReply('retry', msgId, roleId);
          }
        }
        return;
      }

      const button = e.target.closest('[data-message-action]');
      const message = state.messagesById.get(button?.closest('[data-msg-id]')?.dataset.msgId);
      if (!message || button.disabled) return;
      const { messageAction } = button.dataset;
      if (messageAction === 'quote') setReply(message.id);
      else if (messageAction === 'copy') await copyMessage(message);
      else await recoverReply(messageAction, message.id, message.roleId);
    });

    // WeChat-style long-press / right-click bubble popover menu
    const bubbleMenu = $('bubbleMenu');
    const btnBubbleStar = $('btnBubbleStar');
    const btnBubbleFork = $('btnBubbleFork');
    const btnBubbleEdit = $('btnBubbleEdit');
    const bubbleMenuEditSep = $('bubbleMenuEditSep');
    const btnBubbleRetry = $('btnBubbleRetry');
    const bubbleMenuRetrySep = $('bubbleMenuRetrySep');
    const btnBubbleCopy = $('btnBubbleCopy');
    const btnBubbleQuote = $('btnBubbleQuote');
    const btnBubbleDelete = $('btnBubbleDelete');
    const bubbleMenuSep = $('bubbleMenuSep');
    let menuMessage = null;
    let activeBubbleEl = null;
    let longPressTimer = null;
    let touchStartX = 0;
    let touchStartY = 0;

    function hideBubbleMenu() {
      if (activeBubbleEl) {
        activeBubbleEl.classList.remove('menu-active');
        activeBubbleEl = null;
      }
      menuMessage = null;
      if (bubbleMenu) bubbleMenu.classList.add('hidden');
    }

    document.addEventListener('dismissBubbleMenu', hideBubbleMenu);
    function openBubbleMenu(bubbleEl, message, y) {
      bindOverlayBack();
      if (!bubbleMenu || !bubbleEl || !message) return;
      hideBubbleMenu();
      menuMessage = message;
      activeBubbleEl = bubbleEl;
      activeBubbleEl.classList.add('menu-active');

      const hasText = Boolean(message.content && message.content.trim());
      if (btnBubbleStar) btnBubbleStar.textContent = message.starred ? '★ 取消收藏' : '☆ 收藏';
      const canEdit = message.type === 'user' && hasText;
      if (btnBubbleEdit) btnBubbleEdit.classList.toggle('hidden', !canEdit);
      if (bubbleMenuEditSep) bubbleMenuEditSep.classList.toggle('hidden', !canEdit);
      const canRetry = message.type === 'assistant' && Boolean(message.roleId);
      if (btnBubbleRetry) btnBubbleRetry.classList.toggle('hidden', !canRetry);
      if (bubbleMenuRetrySep) bubbleMenuRetrySep.classList.toggle('hidden', !canRetry);
      btnBubbleCopy.classList.toggle('hidden', !hasText);
      bubbleMenuSep.classList.toggle('hidden', !hasText);
      if (btnBubbleDelete) {
        btnBubbleDelete.textContent = message.type === 'user' ? '撤回' : '删除';
      }
      bubbleMenu.querySelectorAll('[data-probe]').forEach(node => node.remove());
      if (message.type === 'user') {
        for (const d of state.deliveriesByMsgId.get(message.id) || []) {
          const role = state.roles.find(r => r.id === d.roleId);
          if (!role || !['chatgpt','gemini'].includes(role.site) || d.state === 'replied') continue;
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'bubble-menu-item';
          button.setAttribute('role', 'menuitem');
          button.dataset.probe = d.roleId;
          button.textContent = '核查' + role.name;
          button.onclick = () => {
            hideBubbleMenu();
            if (state.messagesById.get(message.id)?.chatId !== message.chatId || !state.messagesById.has(message.id)) return;
            if (d.state === 'queued') return void checkDelivery(message.id, true);
            void recoverReply('resync', message.id, d.roleId);
          };
          bubbleMenu.append(button);
        }
      }

      bubbleMenu.classList.remove('hidden', 'below');
      bubbleMenu.style.left = '0px';
      bubbleMenu.style.top = '0px';

      const rect = bubbleEl.getBoundingClientRect();
      const menuRect = bubbleMenu.getBoundingClientRect();
      const vw = window.innerWidth;
      const bubbleCenterX = rect.left + rect.width / 2;
      let left = bubbleCenterX - menuRect.width / 2;
      left = Math.max(12, Math.min(vw - menuRect.width - 12, left));

      let top = rect.top - menuRect.height - 10;
      let below = false;
      if (top < 56) {
        top = rect.bottom + 10;
        below = true;
      }
      const floor = Math.max(12, document.querySelector('.composer-dock').getBoundingClientRect().top - menuRect.height - 10);
      const ceiling = Math.min(floor, $('mast').getBoundingClientRect().bottom + 6);
      if (top > floor || top < ceiling) {
        const anchor = y || innerHeight / 2;
        below = anchor - menuRect.height - 16 < ceiling;
        top = Math.max(ceiling, Math.min(floor, below ? anchor + 16 : anchor - menuRect.height - 16));
      }
      const arrowX = Math.max(16, Math.min(menuRect.width - 16, bubbleCenterX - left));
      bubbleMenu.classList.toggle('below', below);
      bubbleMenu.style.left = `${Math.round(left)}px`;
      bubbleMenu.style.top = `${Math.round(top)}px`;
      bubbleMenu.style.setProperty('--arrow-x', `${Math.round(arrowX)}px`);
      tapFeedback('hold');
    }

    el.messageList.addEventListener('touchstart', (e) => {
      if (e.touches.length !== 1) return;
      const bubble = e.target.closest('.bubble');
      if (!bubble || e.target.closest('[data-attachment-id]')) return;
      const msgId = bubble.closest('[data-msg-id]')?.dataset.msgId;
      const message = msgId ? state.messagesById.get(msgId) : null;
      if (!message) return;
      touchStartX = e.touches[0].clientX;
      touchStartY = e.touches[0].clientY;
      clearTimeout(longPressTimer);
      longPressTimer = setTimeout(() => {
        longPressTimer = null;
        if (bubble.isConnected) openBubbleMenu(bubble, message, touchStartY);
      }, 380);
    }, { passive: true });

    el.messageList.addEventListener('touchmove', (e) => {
      if (!longPressTimer) return;
      const t = e.touches[0];
      if (!t || Math.hypot(t.clientX - touchStartX, t.clientY - touchStartY) > 8) {
        clearTimeout(longPressTimer);
        longPressTimer = null;
      }
    }, { passive: true });

    const cancelLongPress = () => {
      if (longPressTimer) {
        clearTimeout(longPressTimer);
        longPressTimer = null;
      }
    };
    el.messageList.addEventListener('touchend', cancelLongPress, { passive: true });
    el.messageList.addEventListener('touchcancel', cancelLongPress, { passive: true });

    el.messageList.addEventListener('contextmenu', (e) => {
      const bubble = e.target.closest('.bubble');
      if (!bubble) return;
      const msgId = bubble.closest('[data-msg-id]')?.dataset.msgId;
      const message = msgId ? state.messagesById.get(msgId) : null;
      if (!message) return;
      e.preventDefault();
      cancelLongPress();
      openBubbleMenu(bubble, message, e.clientY);
    });

    async function toggleMobileStar(msgId) {
      if (!msgId || !state.chatId) return;
      try {
        const res = await apiFetch(`/v1/chats/${encodeURIComponent(state.chatId)}/messages/${encodeURIComponent(msgId)}/star`, {
          method: 'POST', body: '{}',
        });
        if (res?.message) {
          upsertMessage(res.message);
          renderMessages(false);
        }
        if (typeof res?.rev === 'number' && res.rev > state.lastRev) state.lastRev = res.rev;
        showToast(res?.starred ? '⭐ 已加入收藏夹' : '已取消收藏');
      } catch (err) {
        showToast(`收藏失败：${err.message || '请稍后重试'}`);
      }
    }
    async function regenerateMobileReply(msg) {
      if (!msg?.id || !msg?.roleId || !state.chatId) return;
      try {
        await apiFetch(`/v1/chats/${encodeURIComponent(state.chatId)}/roles/${encodeURIComponent(msg.roleId)}/retry`, {
          method: 'POST',
          body: JSON.stringify({ messageId: msg.id }),
        });
        showToast('🔄 已重新发起生成');
      } catch (err) {
        showToast(`重生失败：${err.message || '请稍后重试'}`);
      }
    }

    let mobileEditingMsgId = null;
    const mobileEditDlg = $('mobileEditDialog');
    const mobileEditTa = $('mobileEditTextarea');
    function openMobileEditDialog(msg) {
      if (!msg?.id || !mobileEditDlg || !mobileEditTa) return;
      mobileEditingMsgId = msg.id;
      mobileEditTa.value = msg.content || '';
      if (!mobileEditDlg.open) mobileEditDlg.showModal();
      mobileEditTa.focus();
    }
    async function submitMobileEdit(rerun = false) {
      if (!mobileEditingMsgId || !state.chatId) return;
      const content = mobileEditTa?.value?.trim() || '';
      if (!content) { showToast('消息内容不能为空'); return; }
      try {
        const res = await apiFetch(`/v1/chats/${encodeURIComponent(state.chatId)}/messages/${encodeURIComponent(mobileEditingMsgId)}`, {
          method: 'PATCH',
          body: JSON.stringify({ content, rerun }),
        });
        if (res?.message) {
          upsertMessage(res.message);
          renderMessages(false);
        }
        mobileEditDlg?.close();
        mobileEditingMsgId = null;
        showToast(rerun ? '已保存并重新提问 AI' : '已保存修改');
      } catch (err) {
        showToast(`编辑失败：${err.message || '请稍后重试'}`);
      }
    }
    $('btnCloseMobileEdit')?.addEventListener('click', () => mobileEditDlg?.close());
    $('btnCancelMobileEdit')?.addEventListener('click', () => mobileEditDlg?.close());
    $('btnSaveMobileEditOnly')?.addEventListener('click', () => void submitMobileEdit(false));
    $('btnSaveMobileEditRerun')?.addEventListener('click', () => void submitMobileEdit(true));

    el.messageList.addEventListener('click', (e) => {
      const starBtn = e.target.closest('[data-mobile-star]');
      if (starBtn) {
        e.stopPropagation();
        void toggleMobileStar(starBtn.getAttribute('data-mobile-star'));
        return;
      }
      const retryBtn = e.target.closest('[data-mobile-retry]');
      if (retryBtn) {
        e.stopPropagation();
        const mid = retryBtn.getAttribute('data-mobile-retry');
        const msg = mid ? state.messagesById.get(mid) : null;
        if (msg) void regenerateMobileReply(msg);
        return;
      }
      const cmpBtn = e.target.closest('[data-mobile-compare]');
      if (cmpBtn) {
        e.stopPropagation();
        const srcId = cmpBtn.getAttribute('data-mobile-compare');
        const replies = state.messages.filter(x => x.type === 'assistant' && x.status === 'received' && x.sourceMessageId === srcId);
        const dlg = $('mobileCompareDialog');
        const cols = $('mobileCompareColumns');
        if (dlg && cols && replies.length >= 2) {
          if ($('mobileCompareTitle')) $('mobileCompareTitle').textContent = `⚖️ 同题对比（${replies.length} 位 AI）`;
          cols.innerHTML = replies.map(r => {
            const ms = typeof r.elapsedMs === 'number' && r.elapsedMs > 0 ? (r.elapsedMs >= 1000 ? `${(r.elapsedMs / 1000).toFixed(1)}s` : `${r.elapsedMs}ms`) : '';
            return `
              <article class="mobile-compare-card">
                <div class="mobile-compare-head"><strong>${escapeHtml(r.roleName || 'AI')}</strong>${ms ? `<span class="msg-metric-tag">${escapeHtml(ms)}</span>` : ''}</div>
                <div class="mobile-compare-body bubble-body">${renderMarkdown(r.content || '')}</div>
              </article>
            `;
          }).join('');
          if (!dlg.open) dlg.showModal();
        }
      }
    });
    $('btnCloseMobileCompare')?.addEventListener('click', () => $('mobileCompareDialog')?.close());
    if (btnBubbleEdit) {
      btnBubbleEdit.addEventListener('click', () => {
        const target = menuMessage;
        hideBubbleMenu();
        if (target) openMobileEditDialog(target);
      });
    }
    if (btnBubbleRetry) {
      btnBubbleRetry.addEventListener('click', () => {
        const target = menuMessage;
        hideBubbleMenu();
        if (target) void regenerateMobileReply(target);
      });
    }
    if (btnBubbleStar) {
      btnBubbleStar.addEventListener('click', () => {
        const target = menuMessage;
        hideBubbleMenu();
        if (target) void toggleMobileStar(target.id);
      });
    }
    if (btnBubbleFork) {
      btnBubbleFork.addEventListener('click', async () => {
        const target = menuMessage;
        hideBubbleMenu();
        if (!target || !state.chatId) return;
        try {
          const res = await apiFetch(`/v1/chats/${encodeURIComponent(state.chatId)}/fork`, {
            method: 'POST',
            body: JSON.stringify({ upToMessageId: target.id }),
          });
          await loadChats();
          if (res?.id) {
            await selectChat(res.id);
            el.navRoot?.classList.add('in-chat');
          }
          showToast(`🔀 已分叉「${res?.name || '分支'}」（${res?.copiedMessageCount ?? 0} 条上下文）`);
        } catch (err) {
          showToast(`分叉失败：${err.message || '请稍后重试'}`);
        }
      });
    }
    if (btnBubbleCopy) {
      btnBubbleCopy.addEventListener('click', async () => {
        const target = menuMessage;
        hideBubbleMenu();
        if (target) await copyMessage(target);
      });
    }
    if (btnBubbleQuote) {
      btnBubbleQuote.addEventListener('click', () => {
        const target = menuMessage;
        hideBubbleMenu();
        if (target) setReply(target.id);
      });
    }
    if (btnBubbleDelete) {
      btnBubbleDelete.addEventListener('click', () => {
        const target = menuMessage;
        hideBubbleMenu();
        if (target) void deleteMessage(target);
      });
    }

    document.addEventListener('pointerdown', (e) => {
      if (bubbleMenu && !bubbleMenu.classList.contains('hidden') && !e.target.closest('#bubbleMenu')) {
        hideBubbleMenu();
      }
    });

    // Scroll tracking: any upward swipe or wheel immediately yields control to the user
    let touchLastY = 0;
    el.timeline.addEventListener('touchstart', (e) => {
      isUserTouching = true;
      cancelPendingAutoScroll();
      touchLastY = e.touches && e.touches[0] ? e.touches[0].clientY : 0;
    }, { passive: true });
    el.timeline.addEventListener('touchmove', (e) => {
      if (!e.touches || !e.touches[0]) return;
      const y = e.touches[0].clientY;
      // Finger moving downward means scrolling UP into history
      if (y > touchLastY + 4) {
        state.stickToBottom = false;
        cancelPendingAutoScroll();
      }
      touchLastY = y;
    }, { passive: true });
    const endTouch = () => { isUserTouching = false; };
    el.timeline.addEventListener('touchend', endTouch, { passive: true });
    el.timeline.addEventListener('touchcancel', endTouch, { passive: true });
    el.timeline.addEventListener('wheel', (e) => {
      if (e.deltaY < 0) {
        state.stickToBottom = false;
        cancelPendingAutoScroll();
      }
    }, { passive: true });
    el.timeline.addEventListener('scroll', () => {
      hideBubbleMenu();
      const currentTop = el.timeline.scrollTop;
      const dist = el.timeline.scrollHeight - currentTop - el.timeline.clientHeight;
      if (currentTop < lastScrollTop - 2 && dist > 18) {
        // User scrolled upward -> unlock immediately
        state.stickToBottom = false;
        cancelPendingAutoScroll();
      } else if (dist <= 18) {
        state.stickToBottom = true;
        el.btnScrollBottom.classList.add('hidden');
      } else if (Date.now() > programmaticScrollUntil) {
        state.stickToBottom = false;
      }
      if (currentTop < 100 && state.hasMoreOlder && !state.loadingOlder && Date.now() > programmaticScrollUntil) {
        void loadOlderMessages();
      }
      lastScrollTop = currentTop;
    });

    el.btnLoadOlder?.addEventListener('click', () => void loadOlderMessages());
    el.btnScrollBottom.addEventListener('click', () => scrollToBottom(true, true));

    // Visibility / foreground / network resume (catches half-open iOS zombie sockets)
    const resumeSync = () => {
      if (!state.token || !state.chatId) return;
      loadStatus();
      void resyncCurrentChat();
      probeWsLiveness(2500);
    };
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') resumeSync();
    });
    window.addEventListener('pageshow', resumeSync);
    window.addEventListener('focus', resumeSync);
    window.addEventListener('online', resumeSync);

    // Periodic status check + pending-reply safety net every 15s
    state.statusPollTimer = setInterval(() => {
      if (document.visibilityState === 'visible' && state.token) {
        loadStatus();
        if (state.chatId) {
          const hasPending = [...state.deliveriesByMsgId.values()].some((list) =>
            list.some((d) => d.state === 'queued' || d.state === 'submitted' || d.state === 'delivery_unknown')
          ) || state.roles.some((r) => r.state === 'thinking' || r.state === 'busy');
          if (hasPending) {
            void resyncCurrentChat();
          }
        }
      }
    }, 15000);
  }

  const WEB_FONT_URLS = {
    kai: 'https://fonts.loli.net/css2?family=LXGW+WenKai+TC:wght@400;700&display=swap',
    serif: 'https://fonts.loli.net/css2?family=Noto+Serif+SC:wght@400;600&display=swap',
  };

  function ensureWebFont(style) {
    const url = WEB_FONT_URLS[style];
    if (!url) return;
    const id = `webfont-${style}`;
    if (document.getElementById(id)) return;
    const link = document.createElement('link');
    link.id = id;
    link.rel = 'stylesheet';
    link.href = url;
    document.head.appendChild(link);
  }

  function applyTypography(fontStyle, fontSize) {
    const style = ['sans', 'kai', 'serif'].includes(fontStyle) ? fontStyle : 'sans';
    const size = ['sm', 'md', 'lg'].includes(fontSize) ? fontSize : 'md';
    document.documentElement.setAttribute('data-font', style);
    document.documentElement.setAttribute('data-font-size', size);
    ensureWebFont(style);
    localStorage.setItem(STORAGE_KEYS.fontStyle, style);
    localStorage.setItem(STORAGE_KEYS.fontSize, size);
    document.querySelectorAll('#fontStylePills [data-font-style]').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-font-style') === style);
    });
    document.querySelectorAll('#fontSizePills [data-font-size]').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-font-size') === size);
    });
  }

  function initTypography() {
    const savedStyle = localStorage.getItem(STORAGE_KEYS.fontStyle) || 'sans';
    const savedSize = localStorage.getItem(STORAGE_KEYS.fontSize) || 'md';
    applyTypography(savedStyle, savedSize);
    const styleBox = $('fontStylePills');
    const sizeBox = $('fontSizePills');
    if (styleBox) {
      styleBox.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-font-style]');
        if (!btn) return;
        applyTypography(btn.getAttribute('data-font-style'), document.documentElement.getAttribute('data-font-size'));
      });
    }
    if (sizeBox) {
      sizeBox.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-font-size]');
        if (!btn) return;
        applyTypography(document.documentElement.getAttribute('data-font'), btn.getAttribute('data-font-size'));
      });
    }
  }

  function initV3Features() {
    const applyPalette = (pal) => {
      const p = pal === 'celadon' ? 'celadon' : 'starlight';
      document.documentElement.setAttribute('data-palette', p);
      localStorage.setItem('xingyu_palette_v3', p);
      document.querySelectorAll('#palettePillsMobile [data-palette]').forEach(b => {
        b.classList.toggle('active', b.getAttribute('data-palette') === p);
      });
    };
    applyPalette(localStorage.getItem('xingyu_palette_v3') || 'starlight');
    $('palettePillsMobile')?.addEventListener('click', (e) => {
      const b = e.target.closest('[data-palette]');
      if (b) applyPalette(b.getAttribute('data-palette'));
    });

    $('btnTopicDivider')?.addEventListener('click', async () => {
      if (!state.chatId) return;
      try {
        const res = await apiFetch(`/v1/chats/${encodeURIComponent(state.chatId)}/topic`, {
          method: 'POST', body: JSON.stringify({ label: '新话题' }),
        });
        if (res?.message) {
          upsertMessage(res.message);
          renderMessages(true);
        }
        showToast('已开启新话题，AI 将从此处重新读取上下文');
      } catch (err) {
        showToast(`插入失败：${err.message}`);
      }
    });

    $('btnMobileHotBackup')?.addEventListener('click', async () => {
      try {
        const res = await apiFetch('/v1/storage/backup', { method: 'POST', body: '{}' });
        showToast(res?.ok ? `热备成功 (${res.date || '今日'})` : '当前为内存模式');
      } catch (err) {
        showToast(`热备失败：${err.message}`);
      }
    });

    $('btnMobileStopGen')?.addEventListener('click', async () => {
      if (!state.chatId) return;
      try {
        await apiFetch(`/v1/chats/${encodeURIComponent(state.chatId)}/stop`, { method: 'POST', body: '{}' });
        for (const r of state.roles) { if (isRoleTyping(r)) r.state = 'ready'; }
        renderRolesUI();
        showToast('⏹ 已停止生成');
      } catch (err) {
        showToast(`停止失败：${err.message}`);
      }
    });

    $('btnMobileExportChat')?.addEventListener('click', async () => {
      if (!state.chatId) return;
      try {
        const origin = getApiOrigin();
        const res = await fetch(`${origin}/v1/chats/${encodeURIComponent(state.chatId)}/export?format=md`, {
          headers: { Authorization: `Bearer ${state.token}` },
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${(state.chatName || '星语对话').replace(/[\\/:*?"<>|]+/g, '_')}.md`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 4000);
        showToast('已导出当前会话为 Markdown');
      } catch (err) {
        showToast(`导出失败：${err.message}`);
      }
    });

    // v3.20 Mobile Multi-Select Batch Operations
    let mobileBatchMode = false;
    const mobileBatchIds = new Set();
    function syncMobileBatchUI() {
      $('mobileBatchBar')?.classList.toggle('hidden', !mobileBatchMode);
      el.messageList?.classList.toggle('mobile-batch-mode', mobileBatchMode);
      if ($('mobileBatchCount')) $('mobileBatchCount').textContent = `已选 ${mobileBatchIds.size} 条`;
      el.messageList?.querySelectorAll('[data-msg-id]').forEach(row => {
        row.classList.toggle('mobile-batch-selected', mobileBatchMode && mobileBatchIds.has(row.getAttribute('data-msg-id')));
      });
    }
    function setMobileBatchMode(next) {
      mobileBatchMode = Boolean(next);
      if (!mobileBatchMode) mobileBatchIds.clear();
      syncMobileBatchUI();
    }
    $('btnMobileBatchMenu')?.addEventListener('click', () => {
      $('photoMenu')?.classList.add('hidden');
      setMobileBatchMode(!mobileBatchMode);
    });
    $('btnMobileBatchCancel')?.addEventListener('click', () => setMobileBatchMode(false));
    $('btnMobileBatchCopy')?.addEventListener('click', async () => {
      const picked = [...state.messagesById.values()]
        .filter(m => mobileBatchIds.has(m.id))
        .sort((a, b) => (a.seq || 0) - (b.seq || 0));
      if (!picked.length) { showToast('请先点击消息勾选'); return; }
      const txt = picked.map(m => `**${m.type === 'user' ? '我' : (m.roleName || 'AI')}**\n${String(m.content || '').trim()}`).join('\n\n---\n\n');
      try { await navigator.clipboard?.writeText(txt); } catch {}
      showToast(`📋 已合并复制 ${picked.length} 条消息`);
      setMobileBatchMode(false);
    });
    $('btnMobileBatchStar')?.addEventListener('click', async () => {
      const ids = [...mobileBatchIds];
      if (!ids.length || !state.chatId) { showToast('请先点击消息勾选'); return; }
      try {
        const res = await apiFetch(`/v1/chats/${encodeURIComponent(state.chatId)}/messages/batch`, {
          method: 'POST',
          body: JSON.stringify({ action: 'star', messageIds: ids }),
        });
        for (const m of (res?.updatedMessages || [])) state.messagesById.set(m.id, m);
        renderMessages();
        showToast(`⭐ 已批量收藏 ${res?.affectedIds?.length || 0} 条`);
        setMobileBatchMode(false);
      } catch (err) { showToast(`批量收藏失败：${err.message || '请稍后重试'}`); }
    });
    $('btnMobileBatchDel')?.addEventListener('click', async () => {
      const ids = [...mobileBatchIds];
      if (!ids.length || !state.chatId) { showToast('请先点击消息勾选'); return; }
      try {
        const res = await apiFetch(`/v1/chats/${encodeURIComponent(state.chatId)}/messages/batch`, {
          method: 'POST',
          body: JSON.stringify({ action: 'delete', messageIds: ids }),
        });
        for (const rid of (res?.removedIds || ids)) state.messagesById.delete(rid);
        setMobileBatchMode(false);
        renderMessages();
        showToast(`🗑️ 已删除 ${res?.removedIds?.length || ids.length} 条消息`);
      } catch (err) { showToast(`删除失败：${err.message || '请稍后重试'}`); }
    });

    // Code copy, code fold/expand & clickable reply-quote jump handlers (v3.16)
    el.messageList?.addEventListener('click', async (e) => {
      if (mobileBatchMode) {
        const msgRow = e.target.closest('[data-msg-id]');
        if (msgRow) {
          e.preventDefault();
          e.stopPropagation();
          const mid = msgRow.getAttribute('data-msg-id');
          if (mobileBatchIds.has(mid)) mobileBatchIds.delete(mid);
          else mobileBatchIds.add(mid);
          syncMobileBatchUI();
          return;
        }
      }
      const toggleBtn = e.target.closest('[data-toggle-code]');
      if (toggleBtn) {
        const wrap = toggleBtn.closest('.xy-code-wrap');
        if (wrap) {
          const collapsed = wrap.classList.toggle('xy-code-collapsed');
          const lines = Number(wrap.getAttribute('data-code-lines') || 0);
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
        const qid = jumpQuoteBtn.getAttribute('data-jump-quote');
        if (qid) {
          let node = el.messageList?.querySelector(`[data-msg-id="${CSS.escape(qid)}"]`);
          if (!node && state.hasMoreOlder) {
            let guard = 0;
            while (!node && state.hasMoreOlder && guard < 25) {
              guard += 1;
              await loadOlderMessages();
              node = el.messageList?.querySelector(`[data-msg-id="${CSS.escape(qid)}"]`);
            }
          }
          if (node) {
            node.scrollIntoView({ behavior: 'smooth', block: 'center' });
            node.classList.add('search-flash');
            setTimeout(() => node.classList.remove('search-flash'), 2000);
          } else {
            showToast('原被引用消息已被清空或删除');
          }
        }
        return;
      }
      const copyBtn = e.target.closest('.xy-code-copy');
      if (copyBtn) {
        const code = copyBtn.closest('.xy-code-wrap')?.querySelector('pre code');
        if (code) {
          try { await navigator.clipboard?.writeText(code.textContent || ''); } catch {}
          copyBtn.textContent = '已复制';
          setTimeout(() => { copyBtn.textContent = '复制'; }, 1400);
        }
      }
    });

    $('btnMobileExportHtml')?.addEventListener('click', async () => {
      if (!state.chatId) return;
      try {
        const origin = getApiOrigin();
        const res = await fetch(`${origin}/v1/chats/${encodeURIComponent(state.chatId)}/export?format=html`, {
          headers: { Authorization: `Bearer ${state.token}` },
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${(state.chat?.name || '星语对话').replace(/[\\/:*?"<>|]+/g, '_')}.html`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 4000);
        showToast('📄 已导出排版 HTML 归档页');
      } catch (err) {
        showToast(`导出失败：${err.message || '请稍后重试'}`);
      }
    });
    $('btnMobileImportChat')?.addEventListener('click', () => $('mobileImportInput')?.click());
    $('mobileImportInput')?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      try {
        const text = await file.text();
        const parsed = JSON.parse(text);
        const res = await apiFetch('/v1/chats/import', {
          method: 'POST',
          body: JSON.stringify(parsed),
        });
        await loadChats();
        closeSheet(el.settingsSheet);
        if (res?.id) {
          await selectChat(res.id);
          el.navRoot?.classList.add('in-chat');
        }
        showToast(`📂 已导入「${res?.name || '导入对话'}」（${res?.importedMessageCount ?? 0} 条消息）`);
      } catch (err) {
        showToast(`导入失败：${err.message || '请确认 JSON 格式正确'}`);
      }
    });
    const formatStorageSummary = (st, au) => {
      const fmtSz = (n) => {
        const b = Number(n || 0);
        if (b >= 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(1)} MB`;
        if (b >= 1024) return `${(b / 1024).toFixed(1)} KB`;
        return `${b} B`;
      };
      if (au) {
        const okTag = au.integrityOk ? '✅ 完整' : '⚠️ 异常';
        return `${okTag} · ${fmtSz(au.totalDbBytes)} · ${st?.chats || 0} 群聊 · ${st?.messages || 0} 消息 · 孤儿附件 ${au.orphanAttachmentCount || 0}`;
      }
      return `SQLite WAL · ${st?.chats || 0} 群聊 · ${st?.messages || 0} 消息 · ${st?.backups?.length || 0} 份热备`;
    };
    $('btnMobileCopyDiagnostics')?.addEventListener('click', async () => {
      try {
        const diag = await apiFetch('/v1/system/diagnostics');
        const md = diag?.markdown || JSON.stringify(diag, null, 2);
        try { await navigator.clipboard?.writeText(md); } catch {}
        showToast('📋 已复制系统脱敏诊断报告');
      } catch (err) {
        showToast(`诊断获取失败：${err.message || '请稍后重试'}`);
      }
    });
    $('btnMobileCleanupStorage')?.addEventListener('click', async () => {
      try {
        const res = await apiFetch('/v1/storage/cleanup', { method: 'POST', body: JSON.stringify({ vacuum: true, purgeTombstones: true, purgeOrphanAttachments: true }) });
        if ($('mobileStorageSummary')) {
          $('mobileStorageSummary').textContent = formatStorageSummary(res?.stats, res?.after);
        }
        const freed = Number(res?.totalFreedBytes || 0);
        const label = freed >= 1024 ? `${(freed / 1024).toFixed(1)} KB` : `${freed} B`;
        showToast(`🧹 存储压缩完成（清理 ${res?.removedOrphanFiles || 0} 孤儿文件 · 释放 ${label}）`);
      } catch (err) {
        showToast(`存储清理失败：${err.message || '请稍后重试'}`);
      }
    });
    $('btnMobileBackupNow')?.addEventListener('click', async () => {
      try {
        const res = await apiFetch('/v1/storage/backup', { method: 'POST', body: '{}' });
        const st = res?.stats;
        if ($('mobileStorageSummary') && st) {
          $('mobileStorageSummary').textContent = formatStorageSummary(st, null);
        }
        showToast('💾 SQLite 热备快照已生成');
      } catch (err) {
        showToast(`热备失败：${err.message || '请稍后重试'}`);
      }
    });
    el.btnSettings?.addEventListener('click', async () => {
      try {
        const [st, au] = await Promise.all([
          apiFetch('/v1/storage/stats'),
          apiFetch('/v1/storage/audit').catch(() => null),
        ]);
        if ($('mobileStorageSummary') && st) {
          $('mobileStorageSummary').textContent = formatStorageSummary(st, au);
        }
      } catch {}
    });

    // Global full-text search & bookmarks dialog (v3.6 / v3.13 composite filters)
    const searchDlg = $('mobileSearchDialog');
    const searchInput = $('mobileSearchInput');
    const searchResults = $('mobileSearchResults');
    const searchTabs = $('mobileSearchTabs');
    const searchFiltersEl = $('mobileSearchFilters');
    const searchRoleSelect = $('mobileSearchRoleSelect');
    const mobileSearchFilters = { currentChat: false, starredOnly: false, hasAttachment: false, roleName: '' };
    let mobileSearchTab = 'search';
    let searchTimer = null;

    function populateMobileSearchRoles() {
      if (!searchRoleSelect) return;
      const names = new Set();
      for (const r of (state.activeChat?.roles || [])) if (r?.name) names.add(r.name);
      for (const c of (state.chats || [])) for (const r of (c?.roles || [])) if (r?.name) names.add(r.name);
      const prev = mobileSearchFilters.roleName;
      searchRoleSelect.innerHTML = '<option value="">全部角色</option><option value="我">我</option>'
        + [...names].map(n => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`).join('');
      searchRoleSelect.value = (prev === '我' || names.has(prev)) ? prev : '';
      mobileSearchFilters.roleName = searchRoleSelect.value;
    }

    async function runMobileSearch() {
      if (!searchResults) return;
      const q = (searchInput?.value || '').trim();
      const hasFilter = mobileSearchFilters.starredOnly || mobileSearchFilters.hasAttachment || Boolean(mobileSearchFilters.roleName);
      if (!q && !hasFilter) {
        searchResults.innerHTML = '';
        return;
      }
      const params = new URLSearchParams();
      if (q) params.set('q', q);
      if (mobileSearchFilters.currentChat && state.chatId) params.set('chatId', state.chatId);
      if (mobileSearchFilters.roleName) params.set('roleName', mobileSearchFilters.roleName);
      if (mobileSearchFilters.starredOnly) params.set('starredOnly', '1');
      if (mobileSearchFilters.hasAttachment) params.set('hasAttachment', '1');
      params.set('limit', '35');
      try {
        const res = await apiFetch(`/v1/search?${params.toString()}`);
        const items = res?.results || [];
        if (!items.length) {
          const desc = q ? `「${escapeHtml(q)}」` : '符合筛选条件的消息';
          searchResults.innerHTML = `<div style="padding:14px;text-align:center;font-size:12px;color:var(--text-muted)">未找到${desc}</div>`;
          return;
        }
        const hiSnip = (s) => {
          const esc = escapeHtml(s || '');
          const eq = escapeHtml(q).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          return eq ? esc.replace(new RegExp(eq, 'gi'), m => `<mark class="xy-search-hit">${m}</mark>`) : esc;
        };
        searchResults.innerHTML = items.map(it => {
          const tags = [
            it.starred ? '★' : '',
            it.hasAttachment ? `📎${it.attachmentCount || 1}` : '',
          ].filter(Boolean).join(' ');
          return `
            <button type="button" class="mobile-search-result" data-jump-chat="${escapeHtml(it.chatId)}" data-jump-msg="${escapeHtml(it.messageId)}">
              <div class="mobile-search-meta"><span>${escapeHtml(it.chatName)} · ${escapeHtml(it.roleName)}${tags ? ` · ${tags}` : ''}</span></div>
              <div class="mobile-search-snippet">${hiSnip(it.snippet)}</div>
            </button>
          `;
        }).join('');
      } catch (err) {
        searchResults.innerHTML = `<div style="padding:14px;text-align:center;font-size:12px;color:var(--text-muted)">搜索失败：${escapeHtml(err.message)}</div>`;
      }
    }

    async function renderMobileBookmarks() {
      if (!searchResults) return;
      searchResults.innerHTML = '<div style="padding:14px;text-align:center;font-size:12px;color:var(--text-muted)">正在加载收藏夹…</div>';
      try {
        const res = await apiFetch('/v1/bookmarks?limit=100');
        const items = res?.bookmarks || [];
        if (!items.length) {
          searchResults.innerHTML = '<div style="padding:14px;text-align:center;font-size:12px;color:var(--text-muted)">暂无收藏消息，点击气泡旁「☆」或长按气泡即可收藏</div>';
          return;
        }
        searchResults.innerHTML = items.map(it => `
          <button type="button" class="mobile-search-result" data-jump-chat="${escapeHtml(it.chatId)}" data-jump-msg="${escapeHtml(it.messageId)}">
            <div class="mobile-search-meta"><span>★ ${escapeHtml(it.chatName)} · ${escapeHtml(it.roleName)}</span></div>
            <div class="mobile-search-snippet">${escapeHtml(it.snippet || '（附件消息）')}</div>
          </button>
        `).join('');
      } catch (err) {
        searchResults.innerHTML = `<div style="padding:14px;text-align:center;font-size:12px;color:var(--text-muted)">加载失败：${escapeHtml(err.message)}</div>`;
      }
    }

    function setMobileSearchTab(tab) {
      mobileSearchTab = tab === 'bookmarks' ? 'bookmarks' : 'search';
      searchTabs?.querySelectorAll('[data-ms-tab]').forEach(btn => {
        btn.classList.toggle('active', btn.getAttribute('data-ms-tab') === mobileSearchTab);
      });
      if (searchInput) searchInput.style.display = mobileSearchTab === 'search' ? '' : 'none';
      if (searchFiltersEl) searchFiltersEl.style.display = mobileSearchTab === 'search' ? '' : 'none';
      if (mobileSearchTab === 'bookmarks') {
        void renderMobileBookmarks();
      } else {
        populateMobileSearchRoles();
        void runMobileSearch();
        searchInput?.focus();
      }
    }

    searchTabs?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-ms-tab]');
      if (btn) setMobileSearchTab(btn.getAttribute('data-ms-tab'));
    });

    searchFiltersEl?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-ms-filter]');
      if (!btn) return;
      const key = btn.getAttribute('data-ms-filter');
      mobileSearchFilters[key] = !mobileSearchFilters[key];
      btn.classList.toggle('active', mobileSearchFilters[key]);
      void runMobileSearch();
    });
    searchRoleSelect?.addEventListener('change', (e) => {
      mobileSearchFilters.roleName = e.target.value || '';
      void runMobileSearch();
    });

    $('btnMobileSearch')?.addEventListener('click', () => {
      if (searchDlg && !searchDlg.open) searchDlg.showModal();
      setMobileSearchTab('search');
    });
    $('btnCloseMobileSearch')?.addEventListener('click', () => searchDlg?.close());
    searchInput?.addEventListener('input', () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => void runMobileSearch(), 180);
    });
    searchResults?.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-jump-msg]');
      if (!btn) return;
      const cid = btn.getAttribute('data-jump-chat');
      const mid = btn.getAttribute('data-jump-msg');
      searchDlg?.close();
      if (cid) {
        if (cid !== state.chatId) await selectChat(cid);
        el.navRoot?.classList.add('in-chat');
      }
      setTimeout(() => {
        const node = el.messageList?.querySelector(`[data-msg-id="${CSS.escape(mid)}"]`);
        if (node) {
          node.scrollIntoView({ behavior: 'smooth', block: 'center' });
          node.classList.add('search-flash');
          setTimeout(() => node.classList.remove('search-flash'), 2000);
        }
      }, 220);
    });

    // v3.14 SQLite-Synced Prompt Templates Dialog (Mobile & iPad)
    const mTplDlg = $('mobileTemplatesDialog');
    const mTplList = $('mobileTemplatesList');
    let mobileTemplates = [];

    function renderMobileTemplates() {
      if (!mTplList) return;
      if (!mobileTemplates.length) {
        mTplList.innerHTML = '<div style="padding:14px;text-align:center;font-size:12px;color:var(--text-muted)">暂无模板，可在上方添加自定义模板</div>';
        return;
      }
      mTplList.innerHTML = mobileTemplates.map(t => `
        <div class="mobile-tpl-card" data-mtpl-id="${escapeHtml(t.id)}">
          <button type="button" class="mobile-tpl-use" data-mtpl-act="use">
            <div class="mobile-tpl-title">${escapeHtml(t.icon || '⚡')} ${t.pinned ? '📌 ' : ''}${escapeHtml(t.title)}</div>
            <div class="mobile-tpl-preview">${escapeHtml(t.text)}</div>
          </button>
          <div class="mobile-tpl-ops">
            <button type="button" class="pill-btn subtle small" data-mtpl-act="pin" title="置顶/取消置顶">${t.pinned ? '取消置顶' : '📌'}</button>
            <button type="button" class="pill-btn subtle small" data-mtpl-act="del" title="删除模板">🗑️</button>
          </div>
        </div>
      `).join('');
    }

    async function openMobileTemplates() {
      if (!mTplDlg) return;
      $('photoMenu')?.classList.add('hidden');
      if (!mTplDlg.open) mTplDlg.showModal();
      if (mTplList) mTplList.innerHTML = '<div style="padding:14px;text-align:center;font-size:12px;color:var(--text-muted)">正在同步模板…</div>';
      try {
        const res = await apiFetch('/v1/templates');
        mobileTemplates = Array.isArray(res?.templates) ? res.templates : [];
        renderMobileTemplates();
      } catch (err) {
        if (mTplList) mTplList.innerHTML = `<div style="padding:14px;text-align:center;font-size:12px;color:var(--text-muted)">加载失败：${escapeHtml(err.message)}</div>`;
      }
    }

    $('btnMobileTemplatesTop')?.addEventListener('click', () => void openMobileTemplates());
    $('mobileContextBanner')?.addEventListener('click', () => openSettings());
    async function saveMobileContextNote(val) {
      if (!state.chatId) return;
      const clean = String(val ?? '').trim().slice(0, 4000);
      try {
        const updated = await apiFetch(`/v1/chats/${encodeURIComponent(state.chatId)}`, {
          method: 'PATCH',
          body: JSON.stringify({ contextNote: clean }),
        });
        const finalNote = updated?.contextNote ?? clean;
        if (state.chat) state.chat.contextNote = finalNote;
        const inList = state.chats.find(c => c.id === state.chatId);
        if (inList) inList.contextNote = finalNote;
        syncMobileContextBanner();
        showToast(finalNote ? '📌 已保存项目背景，AI 回答将自动遵循' : '已清空项目背景');
      } catch (err) {
        showToast(`保存失败：${err.message || '请稍后重试'}`);
      }
    }
    $('btnMobileSaveContextNote')?.addEventListener('click', () => void saveMobileContextNote($('mobileContextNoteInput')?.value || ''));
    $('btnMobileClearContextNote')?.addEventListener('click', () => void saveMobileContextNote(''));
    $('mobileChatTagBar')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-mtag-filter]');
      if (!btn) return;
      mobileTagFilter = btn.getAttribute('data-mtag-filter') || '';
      document.querySelectorAll('#mobileChatTagBar [data-mtag-filter]').forEach(b => {
        b.classList.toggle('active', (b.getAttribute('data-mtag-filter') || '') === mobileTagFilter);
      });
      renderChatPickerList();
    });
    $('mobileChatTagSetter')?.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-mset-tag]');
      if (!btn || !state.chatId) return;
      const tag = btn.getAttribute('data-mset-tag') || '';
      try {
        const updated = await apiFetch(`/v1/chats/${encodeURIComponent(state.chatId)}`, {
          method: 'PATCH',
          body: JSON.stringify({ tag }),
        });
        const target = state.chats.find(c => c.id === state.chatId);
        if (target) target.tag = updated?.tag ?? tag;
        if (state.chat) state.chat.tag = updated?.tag ?? tag;
        syncMobileTagSetter();
        renderChatPickerList();
        showToast(tag ? `已设为「${MOBILE_CHAT_TAGS[tag] || tag}」` : '已清除会话分类标签');
      } catch (err) {
        showToast(`分类更新失败：${err.message || '请稍后重试'}`);
      }
    });
    $('btnMobileTemplatesMenu')?.addEventListener('click', () => void openMobileTemplates());
    $('btnCloseMobileTemplates')?.addEventListener('click', () => mTplDlg?.close());
    $('btnMobileTplAdd')?.addEventListener('click', async () => {
      const title = ($('mobileTplTitle')?.value || '').trim();
      const text = ($('mobileTplText')?.value || '').trim();
      if (!title || !text) { showToast('请填写模板名称和内容'); return; }
      try {
        const res = await apiFetch('/v1/templates', {
          method: 'POST',
          body: JSON.stringify({ icon: '⚡', title, text, pinned: false }),
        });
        mobileTemplates = Array.isArray(res?.templates) ? res.templates : mobileTemplates;
        if ($('mobileTplTitle')) $('mobileTplTitle').value = '';
        if ($('mobileTplText')) $('mobileTplText').value = '';
        renderMobileTemplates();
        showToast(`已保存模板「${title}」`);
      } catch (err) {
        showToast(`保存失败：${err.message || '请稍后重试'}`);
      }
    });
    mTplList?.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-mtpl-act]');
      if (!btn) return;
      const card = btn.closest('[data-mtpl-id]');
      const tid = card?.getAttribute('data-mtpl-id');
      const tpl = mobileTemplates.find(t => t.id === tid);
      if (!tpl) return;
      const act = btn.getAttribute('data-mtpl-act');
      if (act === 'use') {
        const input = el.msgInput || $('msgInput');
        if (input) {
          input.value = input.value ? `${tpl.text}${input.value}` : tpl.text;
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.focus();
        }
        mTplDlg?.close();
        showToast(`⚡ 已填入「${tpl.title}」`);
      } else if (act === 'pin') {
        try {
          const res = await apiFetch(`/v1/templates/${encodeURIComponent(tpl.id)}`, {
            method: 'PATCH',
            body: JSON.stringify({ pinned: !tpl.pinned }),
          });
          mobileTemplates = Array.isArray(res?.templates) ? res.templates : mobileTemplates;
          renderMobileTemplates();
        } catch (err) { showToast(`操作失败：${err.message}`); }
      } else if (act === 'del') {
        try {
          const res = await apiFetch(`/v1/templates/${encodeURIComponent(tpl.id)}`, { method: 'DELETE' });
          mobileTemplates = Array.isArray(res?.templates) ? res.templates : mobileTemplates;
          renderMobileTemplates();
          showToast(`已删除「${tpl.title}」`);
        } catch (err) { showToast(`删除失败：${err.message}`); }
      }
    });
  }

  function init() {
    initTheme();
    initTypography();
    initV3Features();
    if ('serviceWorker' in navigator && (window.isSecureContext || location.hostname === 'localhost')) {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    }
    state.token = (localStorage.getItem(STORAGE_KEYS.token) || '').replace(/[^\x21-\x7E]/g, '').trim();
    state.baseUrl = localStorage.getItem(STORAGE_KEYS.baseUrl) || '';
    state.sequential = localStorage.getItem(STORAGE_KEYS.sequential) !== '0';
    consumeHashToken();
    bindEvents();
    bootstrap();
  }

  window.addEventListener('xingyu:rich-ready', () => {
    if (state.messages.length) renderMessages(false);
  });

  init();
})();

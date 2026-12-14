(function () {
  const { renderMarkdown, escapeHtml } = window.XingyuMarkdown;

  const state = {
    token: localStorage.getItem('xingyu_token') || '',
    user: null,
    sessionId: '',
    deviceName: '',
    hubHost: null,
    loadedUiVersion: document.querySelector('meta[name="xingyu-ui-version"]')?.content || '',
    pendingUiVersion: '',
    urls: [],
    bridgeZipReady: false,
    rooms: [],
    currentRoomId: localStorage.getItem('xingyu_room') || 'room-lobby',
    messages: [],
    bots: [],
    nodes: [],
    presence: [],
    typingUsers: new Map(),
    targetMode: 'auto', // 'auto' | 'gemini' | 'chatgpt' | 'both'
    replyTo: null,
    ws: null,
    wsConnectTimer: null,
    wsReconnectTimer: null,
    wsPingTimer: null,
    wsLastPongAt: 0,
    wsHasConnectedOnce: false,
    deferredInstallPrompt: null,
    activeModal: null,
  };

  const $ = (id) => document.getElementById(id);

  function detectClientDevice() {
    const ua = navigator.userAgent || '';
    const platform = navigator.platform || '';
    const touchPoints = navigator.maxTouchPoints || 0;
    const isIPad = /iPad/i.test(ua) || (/Macintosh/i.test(ua) && touchPoints > 1);
    const isIPhone = /iPhone|iPod/i.test(ua);
    const isStandalone =
      window.matchMedia?.('(display-mode: standalone)').matches || window.navigator.standalone === true;

    if (isIPhone) return { name: isStandalone ? 'iPhone App' : 'iPhone', type: 'iphone', isIOS: true, isStandalone };
    if (isIPad) return { name: isStandalone ? 'iPad App' : 'iPad', type: 'ipad', isIOS: true, isStandalone };
    if (/Android/i.test(ua)) {
      const mobile = /Mobile/i.test(ua);
      return { name: mobile ? 'Android 手机' : 'Android 平板', type: mobile ? 'android' : 'tablet', isIOS: false, isStandalone };
    }
    if (/Win/i.test(platform) || /Windows/i.test(ua)) {
      return { name: 'Windows PC', type: 'windows', isIOS: false, isStandalone };
    }
    if (/Mac/i.test(platform) || /Macintosh|Mac OS X/i.test(ua)) {
      return { name: 'Mac', type: 'mac', isIOS: false, isStandalone };
    }
    if (/Linux/i.test(platform) || /Linux/i.test(ua)) {
      return { name: 'Linux 桌面', type: 'desktop', isIOS: false, isStandalone };
    }
    return { name: 'Web 浏览器', type: 'desktop', isIOS: false, isStandalone };
  }

  const clientDevice = detectClientDevice();

  function deviceBadgeIcon(deviceType = '', deviceName = '') {
    const t = `${deviceType} ${deviceName}`.toLowerCase();
    if (t.includes('iphone')) return '📱';
    if (t.includes('ipad')) return '📱';
    if (t.includes('mac') || t.includes('darwin')) return '🍎';
    if (t.includes('win')) return '🪟';
    if (t.includes('android')) return '🤖';
    return '💻';
  }

  async function copyText(text) {
    const value = String(text ?? '');
    if (!value) return false;
    if (window.isSecureContext && navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(value);
        return true;
      } catch {
        // fall through to execCommand fallback (needed on iPhone/Mac/Win over LAN HTTP)
      }
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = value;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-9999px';
      ta.style.left = '-9999px';
      ta.style.fontSize = '16px';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      try { ta.setSelectionRange(0, value.length); } catch {}
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return Boolean(ok);
    } catch {
      return false;
    }
  }

  function initViewportSync() {
    const applyHeight = () => {
      const vv = window.visualViewport;
      const h = vv ? Math.round(vv.height) : window.innerHeight;
      if (h > 200) {
        document.documentElement.style.setProperty('--app-height', `${h}px`);
      }
      if (vv && vv.offsetTop > 0) {
        window.scrollTo(0, 0);
      }
    };
    applyHeight();
    window.addEventListener('resize', applyHeight);
    window.addEventListener('orientationchange', () => setTimeout(applyHeight, 120));
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', applyHeight);
      window.visualViewport.addEventListener('scroll', applyHeight);
    }
  }

  function initPwaInstall() {
    const btn = $('btn-install-pwa');
    if (!btn) return;
    if (clientDevice.isIOS && !clientDevice.isStandalone) {
      btn.title = '添加到 iPhone 主屏幕，像原生 App 一样全屏运行';
      btn.classList.remove('hidden');
    }
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      state.deferredInstallPrompt = e;
      btn.title = '安装星语聊为桌面应用';
      btn.classList.remove('hidden');
    });
    window.addEventListener('appinstalled', () => {
      state.deferredInstallPrompt = null;
      btn.classList.add('hidden');
      showToast('已安装星语聊应用');
    });
    btn.onclick = async () => {
      if (state.deferredInstallPrompt) {
        state.deferredInstallPrompt.prompt();
        await state.deferredInstallPrompt.userChoice.catch(() => {});
        state.deferredInstallPrompt = null;
        btn.classList.add('hidden');
        return;
      }
      openModal('📲 安装到 iPhone / Mac / Windows', `
        <div class="platform-grid">
          <div class="platform-box">
            <strong>📱 iPhone / iPad (Safari)</strong>
            1. 用 <b>Safari</b> 打开当前网址<br>
            2. 点击底部中间的 <b>分享按钮 (↑)</b><br>
            3. 向下滑动点击 <b>「添加到主屏幕」</b><br>
            4. 点右上角「添加」，即可全屏启动（支持灵动岛与离线外壳）
          </div>
          <div class="platform-box">
            <strong>🍎 Mac (macOS)</strong>
            • Safari：菜单栏「文件 → <b>添加到程序坞</b>」<br>
            • Chrome / Edge：点击地址栏右侧「安装」图标<br>
            • 本地启动 Hub：双击 <code>Start-Hub.command</code>
          </div>
          <div class="platform-box">
            <strong>🪟 Windows</strong>
            • Edge / Chrome：点击地址栏右侧「安装应用」图标<br>
            • 本地启动 Hub：双击 <code>Start-Hub.cmd</code>
          </div>
        </div>
      `, 'install-guide');
    };
  }

  function showUpdateBanner(nextVersion) {
    if (!nextVersion) return;
    if (!state.loadedUiVersion) {
      state.loadedUiVersion = nextVersion;
      return;
    }
    if (nextVersion === state.loadedUiVersion) return;
    state.pendingUiVersion = nextVersion;

    let bar = $('update-banner');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'update-banner';
      bar.className = 'update-banner';
      bar.innerHTML = `
        <span class="update-banner-text">发现新版本界面，一键同步更新</span>
        <button id="btn-apply-update" type="button" class="btn btn-primary btn-sm">立即更新</button>
        <button id="btn-dismiss-update" type="button" class="msg-action-btn" aria-label="稍后">✕</button>
      `;
      document.body.appendChild(bar);
      $('btn-apply-update').onclick = () => applyOtaUpdate(state.pendingUiVersion);
      $('btn-dismiss-update').onclick = () => bar.classList.add('hidden');
    }
    bar.classList.remove('hidden');
  }

  async function applyOtaUpdate(nextVersion) {
    const btn = $('btn-apply-update');
    if (btn) {
      btn.disabled = true;
      btn.textContent = '更新中…';
    }
    try {
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.update().catch(() => {})));
      }
    } catch {
      // continue reload even if cache API is unavailable on HTTP LAN
    }
    const u = new URL(window.location.href);
    u.searchParams.set('_u', nextVersion || String(Date.now()));
    window.location.replace(u.toString());
  }

  async function checkForUiUpdateQuietly() {
    try {
      const res = await fetch('/api/health', { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      if (data?.uiVersion) showUpdateBanner(data.uiVersion);
    } catch {
      // ignore offline
    }
  }

  function showToast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => el.classList.add('hidden'), 2600);
  }

  async function api(path, options = {}) {
    const headers = { ...(options.headers || {}) };
    if (state.token) headers.Authorization = `Bearer ${state.token}`;
    if (options.body && typeof options.body === 'object') {
      headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(options.body);
    }
    const res = await fetch(path, { ...options, headers });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 401 && state.token) {
        clearAuth();
      }
      throw new Error(data.error || `请求失败 (${res.status})`);
    }
    return data;
  }

  function clearAuth() {
    state.token = '';
    state.user = null;
    state.wsHasConnectedOnce = false;
    clearTimeout(state.wsConnectTimer);
    clearTimeout(state.wsReconnectTimer);
    clearInterval(state.wsPingTimer);
    localStorage.removeItem('xingyu_token');
    if (state.ws) {
      try { state.ws.close(); } catch {}
      state.ws = null;
    }
    $('app-shell').classList.add('hidden');
    $('auth-screen').classList.remove('hidden');
  }

  function formatTime(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  function formatDividerTime(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    const now = new Date();
    const hm = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    if (
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate()
    ) {
      return hm;
    }
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${mm}-${dd} ${hm}`;
  }

  function setWsUiState(online, label) {
    const pill = $('ws-pill');
    if (pill) {
      pill.textContent = label;
      pill.classList.toggle('offline', !online);
      pill.title = online ? 'WebSocket 已连接（点击可手动重连）' : '点击立即重新连接';
    }
    const dot = $('me-online-dot');
    if (dot) dot.classList.toggle('offline', !online);
    const rdot = $('room-status-dot');
    if (rdot) {
      rdot.style.background = online ? 'var(--online)' : 'var(--warn)';
      rdot.title = label;
    }
  }

  function hubHostLabel() {
    return state.hubHost?.label || '宿主机';
  }

  function getBotAvatarUrl(botId) {
    if (botId !== 'gemini' && botId !== 'chatgpt') return '';
    const v = state.loadedUiVersion ? `?v=${encodeURIComponent(state.loadedUiVersion)}` : '';
    return `/avatars/${botId}.png${v}`;
  }

  function getAppIconUrl() {
    const v = state.loadedUiVersion ? `?v=${encodeURIComponent(state.loadedUiVersion)}` : '';
    return `/icon.svg${v}`;
  }

  function getUserAvatarUrl(avatarVal) {
    const val = String(avatarVal || '').trim();
    if (!val) return '';
    if (/^(?:\/|https?:\/\/|data:image\/)/i.test(val)) {
      if (val.startsWith('/') && !val.includes('?') && state.loadedUiVersion) {
        return `${val}?v=${encodeURIComponent(state.loadedUiVersion)}`;
      }
      return val;
    }
    return '';
  }

  function shouldShowQuote(msg, replied) {
    if (!replied) return false;
    // Always show explicit quotes created by human users
    if (msg.senderType !== 'bot') return true;
    // For bot replies, hide redundant quote bars when replying directly to the immediately preceding user turn
    const msgIdx = state.messages.findIndex((m) => m.id === msg.id);
    const repIdx = state.messages.findIndex((m) => m.id === replied.id);
    if (msgIdx < 0 || repIdx < 0 || repIdx >= msgIdx) return false;
    for (let i = repIdx + 1; i < msgIdx; i += 1) {
      if (state.messages[i]?.senderType === 'user') return true;
    }
    return false;
  }

  function backendLabel(backend) {
    switch (backend) {
      case 'bridge': return '远程节点';
      case 'api': return '云端 API';
      case 'local-cli': return `${hubHostLabel()} CLI`;
      default: return '待配置';
    }
  }

  function initTheme() {
    const MOON_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3 7 7 0 0 0 21 12.8Z"/></svg>';
    const SUN_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>';

    const applyTheme = (theme, announce = false) => {
      const normalized = theme === 'light' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', normalized);
      const meta = $('meta-theme-color');
      if (meta) {
        meta.setAttribute('content', normalized === 'dark' ? '#130c22' : '#f6f4fc');
      }
      const btn = $('theme-toggle');
      if (btn) {
        const isDark = normalized === 'dark';
        btn.innerHTML = isDark ? SUN_SVG : MOON_SVG;
        btn.title = isDark ? '当前：暗紫深夜模式（点击切至浅色）' : '当前：浅色模式（点击切至暗紫深夜）';
        btn.classList.toggle('theme-dark-active', isDark);
      }
      if (announce) {
        showToast(normalized === 'dark' ? '已切换为暗紫深夜模式' : '已切换为浅色模式');
      }
    };

    const saved = localStorage.getItem('xingyu_theme') || 'dark';
    applyTheme(saved, false);
    $('theme-toggle').addEventListener('click', () => {
      const cur = document.documentElement.getAttribute('data-theme');
      const next = cur === 'dark' ? 'light' : 'dark';
      localStorage.setItem('xingyu_theme', next);
      applyTheme(next, true);
      window.starHaptic?.('typing');
    });
  }

  // --- Auth UI ---
  function initAuth() {
    const tabs = document.querySelectorAll('.auth-tab');
    const forms = {
      register: $('auth-form-register'),
      login: $('auth-form-login'),
      pair: $('auth-form-pair'),
    };
    function switchTab(name) {
      tabs.forEach((t) => t.classList.toggle('active', t.dataset.authTab === name));
      Object.entries(forms).forEach(([k, f]) => f.classList.toggle('hidden', k !== name));
      $('auth-error').classList.add('hidden');
    }
    tabs.forEach((t) => t.addEventListener('click', () => switchTab(t.dataset.authTab)));

    const showErr = (err) => {
      const el = $('auth-error');
      el.textContent = err.message || String(err);
      el.classList.remove('hidden');
    };

    const completeAuth = async (res) => {
      state.token = res.token;
      localStorage.setItem('xingyu_token', res.token);
      if (window.location.search.includes('pair=')) {
        window.history.replaceState({}, '', '/');
      }
      await bootstrapApp();
    };

    forms.register.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const res = await api('/api/auth/register', {
          method: 'POST',
          body: {
            username: $('reg-username').value,
            displayName: $('reg-display').value,
            password: $('reg-password').value,
            deviceName: $('reg-device').value.trim() || clientDevice.name,
            deviceType: clientDevice.type,
          },
        });
        await completeAuth(res);
      } catch (err) { showErr(err); }
    });

    forms.login.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const res = await api('/api/auth/login', {
          method: 'POST',
          body: {
            username: $('login-username').value,
            password: $('login-password').value,
            deviceName: $('login-device').value.trim() || clientDevice.name,
            deviceType: clientDevice.type,
          },
        });
        await completeAuth(res);
      } catch (err) { showErr(err); }
    });

    forms.pair.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const res = await api('/api/auth/pair-redeem', {
          method: 'POST',
          body: {
            code: $('pair-code').value.trim().toUpperCase(),
            deviceName: $('pair-device').value.trim() || clientDevice.name,
            deviceType: clientDevice.type,
          },
        });
        await completeAuth(res);
      } catch (err) { showErr(err); }
    });

    // Auto-fill pairing code from QR link
    const params = new URLSearchParams(window.location.search);
    const pairParam = params.get('pair');
    if (pairParam && !state.token) {
      switchTab('pair');
      $('pair-code').value = pairParam.toUpperCase();
    }
  }

  // --- Bootstrap & WS ---
  async function bootstrapApp() {
    try {
      const me = await api('/api/auth/me');
      state.user = me.user;
      state.sessionId = me.sessionId;
      state.deviceName = me.deviceName;
      state.hubHost = me.hubHost || null;
      if (me.uiVersion) showUpdateBanner(me.uiVersion);
      state.urls = me.urls || [];
      state.bots = me.bots || [];
      state.nodes = me.nodes || [];
      state.presence = me.presence || [];
      state.bridgeZipReady = Boolean(me.bridgeZipReady);

      const { rooms } = await api('/api/rooms');
      state.rooms = rooms;
      if (!state.rooms.some((r) => r.id === state.currentRoomId)) {
        state.currentRoomId = state.rooms[0]?.id || 'room-lobby';
      }

      $('auth-screen').classList.add('hidden');
      $('app-shell').classList.remove('hidden');

      renderUserBar();
      renderRooms();
      renderBotsBadges();
      renderPresence();
      await selectRoom(state.currentRoomId);
      connectWs();
    } catch {
      clearAuth();
    }
  }

  async function syncActiveRoomQuietly() {
    if (!state.token || !state.currentRoomId) return;
    try {
      const [{ rooms }, { messages }] = await Promise.all([
        api('/api/rooms'),
        api(`/api/rooms/${encodeURIComponent(state.currentRoomId)}/messages`),
      ]);
      state.rooms = rooms;
      state.messages = messages;
      renderRooms();
      renderMessages(true);
    } catch {
      // ignore transient network errors during iOS wake
    }
  }

  function connectWs() {
    if (!state.token) return;
    clearTimeout(state.wsConnectTimer);
    clearTimeout(state.wsReconnectTimer);
    clearInterval(state.wsPingTimer);
    if (state.ws) {
      const prev = state.ws;
      state.ws = null;
      try { prev.close(); } catch {}
    }

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${window.location.host}/ws?token=${encodeURIComponent(state.token)}`);
    state.ws = ws;

    setWsUiState(false, '连接中');

    // 6s handshake timeout: prevents macOS/iOS WebKit from stalling ~75s on a dropped TCP SYN
    state.wsConnectTimer = setTimeout(() => {
      if (state.ws !== ws || ws.readyState !== WebSocket.CONNECTING) return;
      state.ws = null;
      try { ws.close(); } catch {}
      setWsUiState(false, '重连中');
      if (state.token) {
        state.wsReconnectTimer = setTimeout(connectWs, 1000);
      }
    }, 6_000);

    ws.addEventListener('open', () => {
      if (state.ws !== ws) return;
      clearTimeout(state.wsConnectTimer);
      state.wsLastPongAt = Date.now();
      setWsUiState(true, '实时同步');

      // Re-sync messages on reconnect (critical after iPhone lock-screen or Wi-Fi switch)
      if (state.wsHasConnectedOnce) {
        syncActiveRoomQuietly();
      }
      state.wsHasConnectedOnce = true;

      clearInterval(state.wsPingTimer);
      state.wsPingTimer = setInterval(() => {
        if (state.ws !== ws || ws.readyState !== WebSocket.OPEN) return;
        if (Date.now() - state.wsLastPongAt > 35_000) {
          try { ws.close(); } catch {}
          return;
        }
        try { ws.send(JSON.stringify({ type: 'ping', ts: Date.now() })); } catch {}
      }, 15_000);
    });

    ws.addEventListener('message', (ev) => {
      if (state.ws !== ws) return;
      state.wsLastPongAt = Date.now();
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.type === 'pong') return;
      handleWsEvent(msg);
    });

    ws.addEventListener('close', (ev) => {
      if (state.ws !== ws) return;
      clearTimeout(state.wsConnectTimer);
      clearInterval(state.wsPingTimer);
      setWsUiState(false, '重连中');
      if (ev.code === 4001) {
        clearAuth();
        showToast('当前设备会话已被移除，请重新登录');
        return;
      }
      if (state.token) {
        state.wsReconnectTimer = setTimeout(connectWs, 2000);
      }
    });
  }

  function handleForegroundResume() {
    if (!state.token || !state.user) return;
    const ws = state.ws;
    const stale = !ws || ws.readyState !== WebSocket.OPEN || Date.now() - state.wsLastPongAt > 18_000;
    if (stale) {
      connectWs();
    } else {
      try { ws.send(JSON.stringify({ type: 'ping', ts: Date.now() })); } catch {}
      syncActiveRoomQuietly();
    }
    checkForUiUpdateQuietly();
  }

  function handleWsEvent(ev) {
    if (ev.type === 'app:update') {
      if (ev.uiVersion) showUpdateBanner(ev.uiVersion);
      return;
    }

    if (ev.type === 'hello' || ev.type === 'state:update') {
      if (ev.uiVersion) showUpdateBanner(ev.uiVersion);
      if (ev.hubHost) state.hubHost = ev.hubHost;
      if (ev.bots) state.bots = ev.bots;
      if (ev.nodes) state.nodes = ev.nodes;
      if (ev.presence) state.presence = ev.presence;
      renderRooms();
      renderBotsBadges();
      renderPresence();
      if (state.activeModal === 'nodes') openNodesModal();
      return;
    }

    if (ev.type === 'presence:update') {
      state.presence = ev.presence || [];
      renderPresence();
      return;
    }

    if (ev.type === 'room:created') {
      refreshRooms();
      return;
    }

    if (ev.type === 'room:cleared' && ev.roomId === state.currentRoomId) {
      state.messages = [];
      renderMessages();
      return;
    }

    if (ev.type === 'typing' && ev.roomId === state.currentRoomId) {
      if (ev.active) {
        state.typingUsers.set(ev.userId, { name: ev.displayName, at: Date.now() });
      } else {
        state.typingUsers.delete(ev.userId);
      }
      renderTyping();
      return;
    }

    if (ev.type === 'message:new') {
      const room = state.rooms.find((r) => r.id === ev.roomId);
      if (room) {
        room.last_message = ev.message.content;
        room.last_message_at = ev.message.createdAt;
        renderRooms();
      }
      if (ev.roomId === state.currentRoomId) {
        if (!state.messages.some((m) => m.id === ev.message.id)) {
          const hadMessages = state.messages.length > 0;
          const prevMsg = hadMessages ? state.messages[state.messages.length - 1] : null;
          state.messages.push(ev.message);
          if (!hadMessages) {
            renderMessages(true);
          } else {
            appendLiveMessageDom(ev.message, prevMsg);
          }
        }
      }
      return;
    }

    if (ev.type === 'message:delta' && ev.roomId === state.currentRoomId) {
      const msg = state.messages.find((m) => m.id === ev.messageId);
      if (msg) {
        msg.content += ev.delta;
        updateSingleMessageDom(msg);
      }
      return;
    }

    if (ev.type === 'message:update' && ev.roomId === state.currentRoomId) {
      const idx = state.messages.findIndex((m) => m.id === ev.message.id);
      if (idx >= 0) {
        state.messages[idx] = ev.message;
        replaceSingleMessageDom(ev.message);
      }
    }
  }

  async function refreshRooms() {
    const { rooms } = await api('/api/rooms');
    state.rooms = rooms;
    renderRooms();
    if (state.ws && state.ws.readyState === WebSocket.OPEN) {
      state.ws.send(JSON.stringify({ type: 'room:sync' }));
    }
  }

  // --- Rendering ---
  function renderUserBar() {
    if (!state.user) return;
    const meAvatar = $('me-avatar');
    const avatarUrl = getUserAvatarUrl(state.user.avatar_color);
    if (avatarUrl) {
      meAvatar.classList.add('has-img');
      meAvatar.style.background = '';
      meAvatar.innerHTML = `<img class="avatar-img" src="${escapeHtml(avatarUrl)}" alt="${escapeHtml(state.user.display_name || 'U')}">`;
    } else {
      meAvatar.classList.remove('has-img');
      meAvatar.textContent = (state.user.display_name || 'U').slice(0, 1).toUpperCase();
      meAvatar.style.background = state.user.avatar_color || '#6366f1';
    }
    $('me-name').textContent = state.user.display_name;
    $('me-device').textContent = state.deviceName || '当前设备';
  }

  function renderRooms() {
    const botList = $('bot-rooms-list');
    const grpList = $('group-rooms-list');
    botList.innerHTML = '';
    grpList.innerHTML = '';

    const keyword = ($('room-filter-input')?.value || '').trim().toLowerCase();
    const botMap = Object.fromEntries(state.bots.map((b) => [b.botId, b]));

    for (const room of state.rooms) {
      if (
        keyword &&
        !String(room.name || '').toLowerCase().includes(keyword) &&
        !String(room.last_message || '').toLowerCase().includes(keyword)
      ) {
        continue;
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `room-item ${room.id === state.currentRoomId ? 'active' : ''}`;
      const isBotDm = room.type === 'dm-bot';
      const bot = isBotDm ? botMap[room.dm_bot_id] : null;
      const iconClass = isBotDm ? room.dm_bot_id : 'group';
      const iconChar = room.dm_bot_id === 'gemini' ? '✦' : room.dm_bot_id === 'chatgpt' ? '◈' : '群';
      const dotClass = bot
        ? (bot.activeBackend !== 'unconfigured' ? 'online' : 'warn')
        : '';
      const timeText = formatTime(room.last_message_at);

      const botAvatarUrl = isBotDm ? getBotAvatarUrl(room.dm_bot_id) : '';
      const roomIconInner = botAvatarUrl
        ? `<img class="avatar-img" src="${escapeHtml(botAvatarUrl)}" alt="${escapeHtml(room.name)}">`
        : `<img class="avatar-img" src="${escapeHtml(getAppIconUrl())}" alt="${escapeHtml(room.name)}">`;

      btn.innerHTML = `
        <div class="room-avatar-wrap">
          <div class="room-icon ${iconClass} has-img">${roomIconInner}</div>
          ${isBotDm ? `<span class="room-dot ${dotClass}" title="${escapeHtml(backendLabel(bot?.activeBackend))}"></span>` : ''}
        </div>
        <div class="room-meta">
          <div class="room-row-top">
            <div class="room-name">${escapeHtml(room.name)}</div>
            ${timeText ? `<span class="room-time">${escapeHtml(timeText)}</span>` : ''}
          </div>
          <div class="room-preview">${escapeHtml(room.last_message || room.description || '开始聊天…')}</div>
        </div>
      `;
      btn.addEventListener('click', () => {
        selectRoom(room.id);
        closeMobileSidebar();
      });
      if (isBotDm) botList.appendChild(btn);
      else grpList.appendChild(btn);
    }
  }

  function renderBotsBadges() {
    for (const bot of state.bots) {
      const el = $(bot.botId === 'gemini' ? 'badge-gemini' : 'badge-chatgpt');
      if (!el) continue;
      const ready = Boolean(bot.enabled && bot.activeBackend !== 'unconfigured');
      const fullStatus = bot.enabled ? backendLabel(bot.activeBackend) : '已禁用';
      el.classList.toggle('ready', ready);
      el.title = `${bot.displayName} · ${fullStatus}（点击配置）`;
      const chipImg = el.querySelector('.chip-avatar');
      const avatarUrl = getBotAvatarUrl(bot.botId);
      if (chipImg && avatarUrl) chipImg.src = avatarUrl;
      const textSpan = el.querySelector('.chip-text');
      if (textSpan) {
        textSpan.textContent = bot.displayName;
      }
    }
    updateHeaderRoomMeta();
  }

  function updateHeaderRoomMeta() {
    const room = state.rooms.find((r) => r.id === state.currentRoomId);
    const avatarWrap = $('header-room-avatar');
    const subEl = $('header-host-subtitle');
    if (!room) return;
    if (avatarWrap) {
      const imgSrc = room.type === 'dm-bot' ? getBotAvatarUrl(room.dm_bot_id) : getAppIconUrl();
      avatarWrap.innerHTML = `<img src="${escapeHtml(imgSrc)}" alt="${escapeHtml(room.name)}">`;
    }
    if (subEl) {
      if (room.type === 'dm-bot') {
        const bot = state.bots.find((b) => b.botId === room.dm_bot_id);
        subEl.textContent = bot ? `${backendLabel(bot.activeBackend)} · 私聊直连` : `${hubHostLabel()}在线`;
      } else {
        const readyCount = state.bots.filter((b) => b.enabled && b.activeBackend !== 'unconfigured').length;
        subEl.textContent = `${hubHostLabel()}在线 · ${readyCount} 位 AI 就绪`;
      }
    }
  }

  function renderPresence() {
    const list = $('presence-list');
    $('online-count').textContent = String(state.presence.length);
    list.innerHTML = '';
    for (const u of state.presence) {
      const row = document.createElement('div');
      row.className = 'presence-row';
      const devCount = u.devices?.length || 1;
      const uAvatarUrl = getUserAvatarUrl(u.avatarColor);
      const miniAvatarHtml = uAvatarUrl
        ? `<div class="mini-avatar has-img"><img class="avatar-img" src="${escapeHtml(uAvatarUrl)}" alt="${escapeHtml(u.displayName || 'U')}"></div>`
        : `<div class="mini-avatar" style="background:${escapeHtml(u.avatarColor || '#6366f1')}">${escapeHtml((u.displayName || 'U').slice(0, 1).toUpperCase())}</div>`;
      row.innerHTML = `
        ${miniAvatarHtml}
        <span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(u.displayName)}</span>
        <span class="msg-tag">${devCount} 设备</span>
      `;
      list.appendChild(row);
    }
  }

  function renderTyping() {
    const now = Date.now();
    const names = [];
    for (const [uid, info] of state.typingUsers.entries()) {
      if (now - info.at > 6000) state.typingUsers.delete(uid);
      else names.push(info.name);
    }
    $('typing-bar').textContent = names.length ? `${names.join('、')} 正在输入…` : '';
  }

  async function selectRoom(roomId, search = '') {
    state.currentRoomId = roomId;
    localStorage.setItem('xingyu_room', roomId);
    state.replyTo = null;
    updateReplyBanner();
    renderRooms();

    const room = state.rooms.find((r) => r.id === roomId);
    if (room) {
      $('room-title').textContent = room.name;
      $('room-desc').textContent = room.description || '';
      updateHeaderRoomMeta();
      const chip = $('room-invite-chip');
      if (room.type === 'group') {
        chip.textContent = `#${room.invite_code}`;
        chip.classList.remove('hidden');
        chip.onclick = async () => {
          const ok = await copyText(room.invite_code);
          showToast(ok ? `已复制房间邀请码: ${room.invite_code}` : `邀请码: ${room.invite_code}`);
        };
      } else {
        chip.classList.add('hidden');
      }
      $('target-bar').classList.toggle('hidden', room.type === 'dm-bot');
    }

    const q = search ? `?search=${encodeURIComponent(search)}` : '';
    const { messages } = await api(`/api/rooms/${encodeURIComponent(roomId)}/messages${q}`);
    state.messages = messages;
    renderMessages(true);
    const wrap = $('messages-wrap');
    if (wrap) {
      wrap.classList.remove('room-entering');
      void wrap.offsetWidth;
      wrap.classList.add('room-entering');
    }
  }

  function renderMessages(scrollToBottom = false) {
    const wrap = $('messages-wrap');
    wrap.innerHTML = '';

    if (state.messages.length === 0) {
      const room = state.rooms.find((r) => r.id === state.currentRoomId);
      const isDm = room?.type === 'dm-bot';
      wrap.innerHTML = `
        <div class="empty-state">
          <h3>欢迎来到 ${escapeHtml(room?.name || '星语聊')}</h3>
          <p>${isDm
            ? '直接发送消息即可与 AI 实时对话，所有设备同步历史记录。'
            : '这是跨设备群聊房间。你可以同时邀请好友加入，并用 @gemini、@chatgpt、@both、/debate 或 /collab 驱动双 AI 协作！'}</p>
          <div class="starter-grid">
            <button type="button" class="starter-card" data-prompt="@both 用3句话对比一下你们各自最擅长的场景">
              <strong>⚡ 双 Bot 同台对比</strong>
              让 Gemini 与 ChatGPT 并行回答同一个问题
            </button>
            <button type="button" class="starter-card" data-prompt="/debate 远程办公与线下协作哪种更适合AI时代的小团队？">
              <strong>⚖️ AI 圆桌辩论</strong>
              Gemini 先立论，ChatGPT 接力反驳与补充
            </button>
            <button type="button" class="starter-card" data-prompt="/collab 帮我规划一个周末2天城市微旅行方案">
              <strong>🤝 双脑接力协作</strong>
              Gemini 出创意框架，ChatGPT 出执行清单
            </button>
          </div>
        </div>
      `;
      wrap.querySelectorAll('.starter-card').forEach((card) => {
        card.addEventListener('click', () => {
          const prompt = isDm ? card.dataset.prompt.replace(/^@\w+\s+|^\/\w+\s+/, '') : card.dataset.prompt;
          $('composer-input').value = prompt;
          sendCurrentMessage();
        });
      });
      return;
    }

    const msgById = Object.fromEntries(state.messages.map((m) => [m.id, m]));
    let lastTs = 0;

    for (const msg of state.messages) {
      const ts = msg.createdAt ? new Date(msg.createdAt).getTime() : 0;
      if (ts && (!lastTs || ts - lastTs > 5 * 60 * 1000)) {
        const divider = document.createElement('div');
        divider.className = 'time-divider';
        divider.textContent = formatDividerTime(msg.createdAt);
        wrap.appendChild(divider);
      }
      if (ts) lastTs = ts;
      wrap.appendChild(createMessageNode(msg, msgById));
    }

    if (scrollToBottom) {
      wrap.scrollTop = wrap.scrollHeight;
    }
  }

  function appendLiveMessageDom(msg, prevMsg) {
    const wrap = $('messages-wrap');
    if (!wrap || wrap.querySelector('.empty-state')) {
      renderMessages(true);
      return;
    }
    const prevTs = prevMsg?.createdAt ? new Date(prevMsg.createdAt).getTime() : 0;
    const nextTs = msg.createdAt ? new Date(msg.createdAt).getTime() : 0;
    if (nextTs && (!prevTs || nextTs - prevTs > 5 * 60 * 1000)) {
      const divider = document.createElement('div');
      divider.className = 'time-divider';
      divider.textContent = formatDividerTime(msg.createdAt);
      wrap.appendChild(divider);
    }
    const msgById = Object.fromEntries(state.messages.map((m) => [m.id, m]));
    const node = createMessageNode(msg, msgById, { animate: true });
    wrap.appendChild(node);
    if (typeof wrap.scrollTo === 'function') {
      wrap.scrollTo({ top: wrap.scrollHeight, behavior: 'smooth' });
    } else {
      wrap.scrollTop = wrap.scrollHeight;
    }
  }

  function replaceSingleMessageDom(msg) {
    const wrap = $('messages-wrap');
    const existing = wrap?.querySelector(`[data-msg-id="${CSS.escape(msg.id)}"]`);
    if (!existing) {
      renderMessages(true);
      return;
    }
    const nearBottom = wrap.scrollHeight - wrap.scrollTop - wrap.clientHeight < 160;
    const msgById = Object.fromEntries(state.messages.map((m) => [m.id, m]));
    const nextRow = createMessageNode(msg, msgById, { animate: false });
    existing.replaceWith(nextRow);
    if (nearBottom) wrap.scrollTop = wrap.scrollHeight;
  }

  function createMessageNode(msg, msgById, { animate = false } = {}) {
    const row = document.createElement('div');
    row.dataset.msgId = msg.id;

    if (msg.senderType === 'system') {
      row.className = `msg-row system${animate ? ' msg-enter' : ''}`;
      row.innerHTML = `<div class="msg-system-pill">${escapeHtml(msg.content)}</div>`;
      return row;
    }

    const isSelf = msg.senderType === 'user' && msg.senderId === state.user?.id;
    const botClass = msg.senderType === 'bot' ? `bot-${msg.senderId}` : (isSelf ? 'self' : '');
    const streamClass = msg.status === 'streaming' ? ' is-streaming' : '';
    const enterClass = animate ? ' msg-enter' : '';
    row.className = `msg-row ${botClass}${streamClass}${enterClass}`;

    const avatarText =
      msg.senderId === 'gemini' ? '✦' :
      msg.senderId === 'chatgpt' ? '◈' :
      (msg.senderName || 'U').slice(0, 1).toUpperCase();
    const avatarBg =
      msg.senderId === 'gemini' ? 'linear-gradient(145deg,#9f90d8,#7c68be)' :
      msg.senderId === 'chatgpt' ? 'linear-gradient(145deg,#22b588,#0e9f6e)' :
      (msg.senderAvatar || '#8674c4');

    const metaParts = [];
    if (msg.senderType === 'bot') {
      const p = msg.metadata?.provider;
      if (p === 'bridge') metaParts.push(msg.metadata?.nodeName || '远程节点');
      else if (p === 'api') metaParts.push(`API · ${msg.metadata?.model || ''}`);
      else if (p === 'local-cli') metaParts.push(`${hubHostLabel()} CLI`);
      if (msg.metadata?.durationMs) metaParts.push(`${(msg.metadata.durationMs / 1000).toFixed(1)}s`);
    } else if (!isSelf && msg.metadata?.deviceName) {
      metaParts.push(msg.metadata.deviceName);
    }

    const replied = msg.replyToId ? msgById[msg.replyToId] : null;
    const quoteHtml = shouldShowQuote(msg, replied)
      ? `<div class="msg-quote">回复 ${escapeHtml(replied.senderName)}: ${escapeHtml(replied.content.slice(0, 80))}</div>`
      : '';

    const stopBtn = msg.status === 'streaming'
      ? `<button type="button" class="msg-action-btn stop" data-stop-msg="${msg.id}">停止</button>`
      : '';

    const showMetaLine = !isSelf || metaParts.length > 0;
    const metaLineHtml = showMetaLine
      ? `<div class="msg-meta-line">
           ${!isSelf ? `<span class="msg-author">${escapeHtml(msg.senderName)}</span>` : ''}
           ${metaParts.length ? `<span class="msg-subtag">${escapeHtml(metaParts.join(' · '))}</span>` : ''}
         </div>`
      : '';

    const avatarImgUrl = msg.senderType === 'bot'
      ? getBotAvatarUrl(msg.senderId)
      : getUserAvatarUrl(isSelf ? (state.user?.avatar_color || msg.senderAvatar) : msg.senderAvatar);
    const avatarHtml = avatarImgUrl
      ? `<div class="msg-avatar has-img"><img class="avatar-img" src="${escapeHtml(avatarImgUrl)}" alt="${escapeHtml(msg.senderName)}"></div>`
      : `<div class="msg-avatar" style="background:${avatarBg}">${escapeHtml(avatarText)}</div>`;

    row.innerHTML = `
      ${avatarHtml}
      <div class="msg-col">
        ${metaLineHtml}
        <div class="msg-bubble-wrap">
          <div class="msg-body">
            ${quoteHtml}
            <div class="msg-content">${renderMessageContentHtml(msg)}</div>
          </div>
          <div class="msg-hover-actions ${msg.status === 'streaming' ? 'visible' : ''}">
            ${stopBtn}
            <button type="button" class="msg-action-btn" data-reply-msg="${msg.id}">回复</button>
            <button type="button" class="msg-action-btn" data-copy-msg="${msg.id}">复制</button>
          </div>
        </div>
      </div>
    `;

    bindMessageActions(row, msg);
    return row;
  }

  function renderMessageContentHtml(msg) {
    const rendered = msg.content ? renderMarkdown(msg.content) : '';
    if (msg.status === 'streaming') {
      if (!rendered) {
        return '<span class="thinking-dots" aria-label="思考中"><span></span><span></span><span></span></span>';
      }
      return rendered + '<span class="streaming-cursor"></span>';
    }
    return rendered;
  }

  function updateSingleMessageDom(msg) {
    const wrap = $('messages-wrap');
    const row = wrap.querySelector(`[data-msg-id="${CSS.escape(msg.id)}"]`);
    if (!row) return;
    const contentEl = row.querySelector('.msg-content');
    if (contentEl) {
      contentEl.innerHTML = renderMessageContentHtml(msg);
      bindCodeCopyButtons(contentEl);
    }
    const nearBottom = wrap.scrollHeight - wrap.scrollTop - wrap.clientHeight < 140;
    if (nearBottom) wrap.scrollTop = wrap.scrollHeight;
  }

  function bindCodeCopyButtons(container) {
    container.querySelectorAll('.code-copy-btn').forEach((btn) => {
      btn.onclick = async () => {
        const idx = btn.dataset.copyCode;
        const codeEl = container.querySelector(`code[data-code-idx="${idx}"]`);
        if (codeEl) {
          const ok = await copyText(codeEl.textContent || '');
          btn.textContent = ok ? '已复制' : '复制失败';
          setTimeout(() => (btn.textContent = '复制'), 1400);
        }
      };
    });
  }

  function bindMessageActions(row, msg) {
    bindCodeCopyButtons(row);
    const replyBtn = row.querySelector('[data-reply-msg]');
    if (replyBtn) {
      replyBtn.onclick = () => {
        state.replyTo = msg;
        updateReplyBanner();
        $('composer-input').focus();
      };
    }
    const copyBtn = row.querySelector('[data-copy-msg]');
    if (copyBtn) {
      copyBtn.onclick = async () => {
        const ok = await copyText(msg.content || '');
        showToast(ok ? '已复制消息文本' : '请长按消息手动复制');
      };
    }
    const stopBtn = row.querySelector('[data-stop-msg]');
    if (stopBtn) {
      stopBtn.onclick = async () => {
        await api(`/api/messages/${encodeURIComponent(msg.id)}/cancel`, { method: 'POST' }).catch(() => {});
      };
    }
  }

  function updateReplyBanner() {
    const banner = $('reply-banner');
    if (!state.replyTo) {
      banner.classList.add('hidden');
      return;
    }
    $('reply-banner-text').textContent = `回复 ${state.replyTo.senderName}: ${state.replyTo.content.slice(0, 60)}`;
    banner.classList.remove('hidden');
  }

  // --- Composer ---
  function initComposer() {
    const input = $('composer-input');
    const menu = $('mention-menu');

    document.querySelectorAll('.target-chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        if (chip.dataset.slash) {
          input.value = chip.dataset.slash + input.value.replace(/^\/\w+\s*/, '');
          input.focus();
          return;
        }
        state.targetMode = chip.dataset.target;
        document.querySelectorAll('.target-chip[data-target]').forEach((c) => {
          c.classList.toggle('active', c.dataset.target === state.targetMode);
        });
      });
    });

    menu.querySelectorAll('.mention-option').forEach((opt) => {
      opt.addEventListener('click', () => {
        const ins = opt.dataset.insert;
        input.value = input.value.replace(/@[^\s]*$/, '') + ins;
        menu.classList.add('hidden');
        input.focus();
      });
    });

    const composerWrap = document.querySelector('.composer-wrap');
    const sendBtn = $('btn-send');
    const syncSendState = () => {
      if (sendBtn) sendBtn.classList.toggle('has-content', input.value.trim().length > 0);
    };
    input.addEventListener('focus', () => composerWrap?.classList.add('is-focused'));
    input.addEventListener('blur', () => composerWrap?.classList.remove('is-focused'));

    let typingTimer = null;
    input.addEventListener('input', () => {
      syncSendState();
      input.style.height = 'auto';
      input.style.height = Math.min(input.scrollHeight, 150) + 'px';
      const showMention = /(?:^|\s)@[a-zA-Z]*$/.test(input.value);
      menu.classList.toggle('hidden', !showMention);

      if (state.ws && state.ws.readyState === WebSocket.OPEN) {
        state.ws.send(JSON.stringify({ type: 'typing', roomId: state.currentRoomId, active: true }));
        clearTimeout(typingTimer);
        typingTimer = setTimeout(() => {
          if (state.ws && state.ws.readyState === WebSocket.OPEN) {
            state.ws.send(JSON.stringify({ type: 'typing', roomId: state.currentRoomId, active: false }));
          }
        }, 2500);
      }
    });

    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        menu.classList.add('hidden');
        return;
      }
      if (e.key === 'Enter' && ((e.metaKey || e.ctrlKey) || (!e.shiftKey && !e.isComposing))) {
        e.preventDefault();
        sendCurrentMessage();
      }
    });

    $('btn-send').addEventListener('click', sendCurrentMessage);
    $('reply-cancel-btn').addEventListener('click', () => {
      state.replyTo = null;
      updateReplyBanner();
    });
  }

  async function sendCurrentMessage() {
    const input = $('composer-input');
    const content = input.value.trim();
    if (!content) return;

    const room = state.rooms.find((r) => r.id === state.currentRoomId);
    let targetBots = [];
    if (room?.type !== 'dm-bot') {
      if (state.targetMode === 'gemini') targetBots = ['gemini'];
      else if (state.targetMode === 'chatgpt') targetBots = ['chatgpt'];
      else if (state.targetMode === 'both') targetBots = ['gemini', 'chatgpt'];
    }

    input.value = '';
    input.style.height = 'auto';
    $('btn-send')?.classList.remove('has-content');
    $('mention-menu').classList.add('hidden');
    const replyToId = state.replyTo?.id || null;
    state.replyTo = null;
    updateReplyBanner();

    try {
      window.starHaptic?.('send');
      await api(`/api/rooms/${encodeURIComponent(state.currentRoomId)}/messages`, {
        method: 'POST',
        body: { content, replyToId, targetBots },
      });
    } catch (err) {
      showToast(err.message);
      input.value = content;
    }
  }

  // --- Modals ---
  function openModal(title, html, modalKey = null) {
    state.activeModal = modalKey;
    $('modal-title').textContent = title;
    $('modal-body').innerHTML = html;
    $('modal-backdrop').classList.remove('hidden');
  }

  function closeModal() {
    state.activeModal = null;
    $('modal-backdrop').classList.add('hidden');
  }

  async function openBotsModal() {
    const { bots } = await api('/api/bots');
    state.bots = bots;
    renderBotsBadges();

    const hostLabel = hubHostLabel();
    const hostDetail = state.hubHost?.hostname ? `${hostLabel} (${state.hubHost.hostname})` : hostLabel;

    const cards = bots.map((b) => `
      <form class="card-panel bot-config-form" data-bot-id="${b.botId}">
        <div class="card-panel-head">
          <div style="display:flex;align-items:center;flex-wrap:wrap;gap:4px;">
            <img class="bot-modal-avatar" src="${escapeHtml(getBotAvatarUrl(b.botId))}" alt="${escapeHtml(b.displayName)}">
            <strong style="font-size:15px;">${escapeHtml(b.displayName)}</strong>
            <span class="msg-tag" style="margin-left:6px;">当前通道: ${escapeHtml(backendLabel(b.activeBackend))}</span>
            <span class="msg-tag">${escapeHtml(hostLabel)} ${escapeHtml(b.cliCommand)}: ${b.localCli?.available ? escapeHtml(b.localCli.version || '已就绪') : '未检测到'}</span>
            <span class="msg-tag">远程节点: ${b.onlineBridgeCount}</span>
          </div>
          <label style="display:flex;align-items:center;gap:6px;font-size:12.5px;">
            <input type="checkbox" name="enabled" ${b.enabled ? 'checked' : ''}> 启用
          </label>
        </div>

        <div class="two-col">
          <div class="field">
            <label>调度优先级</label>
            <select name="preferredMode">
              <option value="auto" ${b.preferredMode === 'auto' ? 'selected' : ''}>自动优先（远程节点 → 云端 API → ${escapeHtml(hostLabel)} CLI）</option>
              <option value="bridge" ${b.preferredMode === 'bridge' ? 'selected' : ''}>仅使用远程 Bridge 节点</option>
              <option value="api" ${b.preferredMode === 'api' ? 'selected' : ''}>仅使用云端 API</option>
              <option value="local-cli" ${b.preferredMode === 'local-cli' ? 'selected' : ''}>仅使用 ${escapeHtml(hostLabel)} CLI</option>
            </select>
          </div>
          <div class="field">
            <label>云端 API Key（${b.hasApiKey ? `已配置 ${escapeHtml(b.apiKeyMasked)}` : '未配置'}）</label>
            <input type="password" name="apiKey" placeholder="${b.hasApiKey ? '留空保持原 Key，输入新值可覆盖' : '粘贴 API Key（安全存储于本地 SQLite）'}">
          </div>
        </div>

        <div class="two-col">
          <div class="field">
            <label>API Base URL（支持官方或兼容中转/Ollama）</label>
            <input type="text" name="apiBaseUrl" value="${escapeHtml(b.apiBaseUrl)}">
          </div>
          <div class="field">
            <label>API 模型名</label>
            <input type="text" name="apiModel" value="${escapeHtml(b.apiModel)}">
          </div>
        </div>

        <div class="two-col">
          <div class="field">
            <label>CLI 命令（默认 ${b.botId === 'gemini' ? 'agy' : 'codex'}）</label>
            <input type="text" name="cliCommand" value="${escapeHtml(b.cliCommand)}">
          </div>
          <div class="field">
            <label>CLI 指定模型（留空用 CLI 默认）</label>
            <input type="text" name="cliModel" value="${escapeHtml(b.cliModel)}">
          </div>
        </div>

        <div class="field">
          <label>Bot 人设与安全提示词（System Prompt）</label>
          <textarea name="systemPrompt" rows="3">${escapeHtml(b.systemPrompt)}</textarea>
        </div>

        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
          <button type="button" class="btn btn-sm btn-danger" data-clear-key="${b.botId}">清除 API Key</button>
          <button type="submit" class="btn btn-sm btn-primary">保存 ${escapeHtml(b.displayName)} 配置</button>
        </div>
      </form>
    `).join('');

    openModal('🤖 Gemini & ChatGPT 双 Bot 配置', `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;gap:8px;flex-wrap:wrap;">
        <span style="font-size:12.5px;color:var(--text-muted);">当前算力宿主机：<strong>${escapeHtml(hostDetail)}</strong>。支持零 API 费用调用宿主机/远程节点的 agy (Gemini) 与 codex (ChatGPT) CLI，或显式填入云端流式 API Key。</span>
        <button id="btn-refresh-cli" type="button" class="btn btn-sm">重新检测 ${escapeHtml(hostLabel)} CLI</button>
      </div>
      ${cards}
    `, 'bots');

    $('btn-refresh-cli').onclick = async () => {
      await api('/api/bots/refresh-cli', { method: 'POST' });
      showToast(`已重新扫描 ${hostLabel} CLI`);
      openBotsModal();
    };

    document.querySelectorAll('.bot-config-form').forEach((form) => {
      const botId = form.dataset.botId;
      form.querySelector('[data-clear-key]').onclick = async () => {
        await api(`/api/bots/${botId}`, { method: 'PUT', body: { clearApiKey: true } });
        showToast(`已清除 ${botId} API Key`);
        openBotsModal();
      };
      form.onsubmit = async (e) => {
        e.preventDefault();
        const fd = new FormData(form);
        await api(`/api/bots/${botId}`, {
          method: 'PUT',
          body: {
            enabled: form.querySelector('[name="enabled"]').checked,
            preferredMode: fd.get('preferredMode'),
            apiKey: fd.get('apiKey'),
            apiBaseUrl: fd.get('apiBaseUrl'),
            apiModel: fd.get('apiModel'),
            cliCommand: fd.get('cliCommand'),
            cliModel: fd.get('cliModel'),
            systemPrompt: fd.get('systemPrompt'),
          },
        });
        showToast(`已保存 ${botId} 设置`);
        openBotsModal();
      };
    });
  }

  async function openNodesModal() {
    const { nodes } = await api('/api/nodes');
    state.nodes = nodes;

    const nodesHtml = nodes.length === 0
      ? '<div class="card-panel" style="text-align:center;color:var(--text-muted);">暂无已配对的远程 Bridge 算力节点。<br>生成配对码后，在任意 Windows / macOS / Linux 电脑运行 <strong>XingyuChat Bridge</strong> 即可把本机 Gemini / ChatGPT CLI 接入聊天室。</div>'
      : nodes.map((n) => {
          const gCap = n.capabilities?.gemini?.available;
          const cCap = n.capabilities?.chatgpt?.available;
          return `
            <div class="card-panel">
              <div class="card-panel-head">
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                  <span class="status-dot ${n.online && !n.paused ? 'online' : 'warn'}"></span>
                  <strong>${escapeHtml(n.name)}</strong>
                  <span class="msg-tag">${n.online ? (n.paused ? '已暂停' : '在线') : '离线'}</span>
                  <span class="msg-tag">${escapeHtml(n.platform || 'unknown')}</span>
                  ${gCap ? '<span class="mention-pill mention-gemini">✦ Gemini</span>' : ''}
                  ${cCap ? '<span class="mention-pill mention-chatgpt">◈ ChatGPT</span>' : ''}
                </div>
                <span class="msg-tag">任务: ${n.activeJobs}/${n.maxConcurrent} · 累计 ${n.tasksCompleted}</span>
              </div>
              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-top:8px;">
                <select class="node-policy-select" data-node-id="${n.id}" style="padding:5px 8px;border-radius:8px;background:var(--bg-elev);border:1px solid var(--border);font-size:12px;">
                  <option value="only-me" ${n.accessPolicy === 'only-me' ? 'selected' : ''}>权限：仅自己可用 (Only Me)</option>
                  <option value="room-members" ${n.accessPolicy === 'room-members' ? 'selected' : ''}>权限：房间成员可用</option>
                  <option value="specific-users" ${n.accessPolicy === 'specific-users' ? 'selected' : ''}>权限：指定成员可用</option>
                </select>
                <div style="display:flex;gap:6px;">
                  <button type="button" class="btn btn-sm" data-node-toggle="${n.id}" data-paused="${n.paused ? '1' : '0'}">${n.paused ? '▶ 恢复接单' : '⏸ 暂停'}</button>
                  <button type="button" class="btn btn-sm btn-danger" data-node-revoke="${n.id}">吊销下线</button>
                </div>
              </div>
            </div>
          `;
        }).join('');

    openModal('🖥️ 远程算力节点中心（星语 Bridge）', `
      <div class="card-panel">
        <div class="card-panel-head">
          <strong>配对新的 Bridge 节点（替代并升级 Xingyu-Windows-x64）</strong>
          ${state.bridgeZipReady ? '<a class="btn btn-sm" href="/api/bridge/download">⬇ 下载 XingyuChat-Bridge.zip</a>' : ''}
        </div>
        <p style="margin:0 0 10px;font-size:12.5px;color:var(--text-muted);line-height:1.5;">
          支持 <strong>Windows（双击 <code>Start.cmd</code>）</strong> 与 <strong>macOS（双击 <code>Start-Mac.command</code> 或 <code>bash start.sh</code>）</strong>，无需交出任何账号密码——输入一次性配对码即可把本地 <code>agy</code>(Gemini) / <code>codex</code>(ChatGPT) 安全接入聊天室，供 Mac / Windows / iPhone 三端共享使用。
        </p>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
          <select id="new-node-policy" style="padding:7px 10px;border-radius:9px;background:var(--bg-elev);border:1px solid var(--border);font-size:12.5px;">
            <option value="only-me">默认权限：仅自己 (最安全)</option>
            <option value="room-members" selected>默认权限：房间成员共享</option>
          </select>
          <button id="btn-gen-node-code" type="button" class="btn btn-primary btn-sm">生成一次性节点配对码</button>
        </div>
        <div id="node-pair-result" class="hidden" style="margin-top:12px;padding:12px;border-radius:10px;background:var(--bg-elev);border:1px dashed var(--accent);"></div>
      </div>
      ${nodesHtml}
    `, 'nodes');

    $('btn-gen-node-code').onclick = async () => {
      const policy = $('new-node-policy').value;
      const res = await api('/api/nodes/pair-code', { method: 'POST', body: { accessPolicy: policy } });
      const box = $('node-pair-result');
      box.classList.remove('hidden');
      box.innerHTML = `
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
          <div>
            <div style="font-size:12px;color:var(--text-muted);">15 分钟内有效的一次性配对码：</div>
            <div class="big-code">${escapeHtml(res.code)}</div>
          </div>
          <button id="btn-copy-node-cmd" type="button" class="btn btn-sm">复制命令行</button>
        </div>
        <div style="font-size:12px;margin-top:8px;word-break:break-all;color:var(--text-muted);">
          Hub 地址：<code>${escapeHtml(res.hubUrl)}</code><br>
          快捷命令：<code>node bridge/bridge.mjs pair --hub "${escapeHtml(res.hubUrl)}" --code ${escapeHtml(res.code)}</code>
        </div>
      `;
      $('btn-copy-node-cmd').onclick = async () => {
        const ok = await copyText(`node bridge.mjs pair --hub "${res.hubUrl}" --code ${res.code}`);
        showToast(ok ? '已复制节点配对命令' : '复制失败，请手动选中命令');
      };
    };

    document.querySelectorAll('.node-policy-select').forEach((sel) => {
      sel.onchange = async () => {
        await api(`/api/nodes/${sel.dataset.nodeId}`, { method: 'PATCH', body: { accessPolicy: sel.value } });
        showToast('已更新节点访问权限');
      };
    });

    document.querySelectorAll('[data-node-toggle]').forEach((btn) => {
      btn.onclick = async () => {
        const paused = btn.dataset.paused !== '1';
        await api(`/api/nodes/${btn.dataset.nodeToggle}`, { method: 'PATCH', body: { paused } });
        showToast(paused ? '已暂停节点接单' : '已恢复节点接单');
        openNodesModal();
      };
    });

    document.querySelectorAll('[data-node-revoke]').forEach((btn) => {
      btn.onclick = async () => {
        await api(`/api/nodes/${btn.dataset.nodeRevoke}`, { method: 'DELETE' });
        showToast('已吊销节点并强制下线');
        openNodesModal();
      };
    });
  }

  async function openDevicesModal() {
    const [{ devices }, pair] = await Promise.all([
      api('/api/devices'),
      api('/api/devices/pair-code', { method: 'POST' }),
    ]);

    const urls = pair.urls || [];
    let selectedBase = (urls.find((u) => u.primary) || urls[0])?.url || window.location.origin;
    const makePairUrl = (base) => `${base.replace(/\/+$/, '')}/?pair=${pair.code}`;

    const devRows = devices.map((d) => `
      <div class="card-panel" style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:8px;">
        <div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span class="status-dot ${d.online ? 'online' : ''}"></span>
            <span>${deviceBadgeIcon(d.device_type, d.device_name)}</span>
            <strong>${escapeHtml(d.device_name)}</strong>
            ${d.current ? '<span class="msg-tag">本机</span>' : ''}
          </div>
          <div style="font-size:11.5px;color:var(--text-muted);margin-top:3px;">
            IP: ${escapeHtml(d.ip_address || '-')} · 最近活跃: ${new Date(d.last_seen_at).toLocaleString()}
          </div>
        </div>
        ${d.current ? '' : `<button type="button" class="btn btn-sm btn-danger" data-revoke-dev="${d.id}">踢出</button>`}
      </div>
    `).join('');

    const urlButtons = urls.map((u, idx) => `
      <button type="button" class="url-option ${u.url === selectedBase ? 'active' : ''}" data-pick-url="${escapeHtml(u.url)}" data-idx="${idx}">
        <span><strong>${escapeHtml(u.label)}</strong></span>
        <code>${escapeHtml(u.url)}</code>
      </button>
    `).join('');

    openModal('📱 Mac / Windows / iPhone 跨设备秒连', `
      <div class="qr-box">
        <img id="pair-qr-img" src="/api/qr?text=${encodeURIComponent(makePairUrl(selectedBase))}" alt="跨设备扫码登录二维码">
        <div class="big-code">${escapeHtml(pair.code)}</div>
        <div id="pair-url-preview" style="font-size:11.5px;color:var(--text-muted);word-break:break-all;text-align:center;">
          ${escapeHtml(makePairUrl(selectedBase))}
        </div>
        <div style="font-size:12.5px;color:var(--text-muted);text-align:center;">
          用 iPhone 相机扫码，或在 Mac / Windows 浏览器打开链接即可免密秒登（10 分钟内有效）。
        </div>
        <button id="btn-copy-pair-url" type="button" class="btn btn-sm btn-primary">复制当前配对链接</button>
      </div>

      <div class="card-panel">
        <strong style="font-size:13px;">切换扫码地址（点击即可切换上方二维码）</strong>
        <div style="font-size:11.5px;color:var(--text-muted);margin-top:2px;">
          同一 Wi-Fi 请选局域网 IP 或 <code>.local</code>；跨网络远程访问请选 Tailscale / 公网穿透地址。
        </div>
        ${urlButtons}
      </div>

      <div class="card-panel">
        <strong style="font-size:13px;">三端使用指南</strong>
        <div class="platform-grid">
          <div class="platform-box">
            <strong>📱 iPhone</strong>
            相机扫码 → Safari 打开 → 点底部「分享 → <b>添加到主屏幕</b>」即可像原生 App 一样全屏聊天。若局域网连不上，请在 iOS 设置中允许 Safari 访问「本地网络」。
          </div>
          <div class="platform-box">
            <strong>🍎 Mac</strong>
            在 Mac 浏览器打开上方地址或 <code>.local</code> 域名，Safari 可点「文件 → 添加到程序坞」。在 Mac 上运行 Hub 请直接双击 <code>Start-Hub.command</code>。
          </div>
          <div class="platform-box">
            <strong>🪟 Windows</strong>
            Edge / Chrome 可点击地址栏安装为桌面应用。若 iPhone/Mac 无法连入 Windows 宿主机，请在 Windows 防火墙允许 Node.js 通过专用网络（端口 3456）。
          </div>
        </div>
      </div>

      <div style="font-size:13px;font-weight:700;margin:12px 0 8px;">已登录设备 (${devices.length})</div>
      ${devRows}
    `, 'devices');

    const updateSelectedUrl = (nextBase) => {
      selectedBase = nextBase;
      const full = makePairUrl(selectedBase);
      $('pair-qr-img').src = `/api/qr?text=${encodeURIComponent(full)}`;
      $('pair-url-preview').textContent = full;
      document.querySelectorAll('[data-pick-url]').forEach((b) => {
        b.classList.toggle('active', b.dataset.pickUrl === selectedBase);
      });
    };

    document.querySelectorAll('[data-pick-url]').forEach((btn) => {
      btn.onclick = () => updateSelectedUrl(btn.dataset.pickUrl);
    });

    $('btn-copy-pair-url').onclick = async () => {
      const ok = await copyText(makePairUrl(selectedBase));
      showToast(ok ? '已复制跨设备配对链接' : '复制失败，请手动长按上方链接复制');
    };

    document.querySelectorAll('[data-revoke-dev]').forEach((btn) => {
      btn.onclick = async () => {
        await api(`/api/devices/${btn.dataset.revokeDev}`, { method: 'DELETE' });
        showToast('已注销该设备');
        openDevicesModal();
      };
    });
  }

  function openNewRoomModal() {
    openModal('新建多人协作房间', `
      <form id="form-new-room">
        <div class="field">
          <label>房间名称</label>
          <input id="new-room-name" type="text" required maxlength="48" placeholder="例如: 产品头脑风暴 / 代码评审室">
        </div>
        <div class="field">
          <label>房间简介（可选）</label>
          <input id="new-room-desc" type="text" maxlength="200" placeholder="说明讨论主题，房间内均可 @gemini 和 @chatgpt">
        </div>
        <button type="submit" class="btn btn-primary btn-block">创建房间</button>
      </form>
    `, 'new-room');
    $('form-new-room').onsubmit = async (e) => {
      e.preventDefault();
      try {
        const { room } = await api('/api/rooms', {
          method: 'POST',
          body: { name: $('new-room-name').value, description: $('new-room-desc').value },
        });
        closeModal();
        await refreshRooms();
        await selectRoom(room.id);
        showToast(`已创建房间，邀请码: ${room.invite_code}`);
      } catch (err) { showToast(err.message); }
    };
  }

  function openJoinRoomModal() {
    openModal('通过邀请码加入房间', `
      <form id="form-join-room">
        <div class="field">
          <label>房间邀请码</label>
          <input id="join-room-code" type="text" required placeholder="输入 6 位邀请码，例如: XINGYU" style="text-transform:uppercase;letter-spacing:0.14em;font-weight:700;">
        </div>
        <button type="submit" class="btn btn-primary btn-block">加入聊天室</button>
      </form>
    `, 'join-room');
    $('form-join-room').onsubmit = async (e) => {
      e.preventDefault();
      try {
        const { room } = await api('/api/rooms/join', {
          method: 'POST',
          body: { inviteCode: $('join-room-code').value },
        });
        closeModal();
        await refreshRooms();
        await selectRoom(room.id);
        showToast(`已加入「${room.name}」`);
      } catch (err) { showToast(err.message); }
    };
  }

  function closeMobileSidebar() {
    $('sidebar').classList.remove('open');
    $('sidebar-overlay').classList.remove('open');
  }

  function initGlobalEvents() {
    $('mobile-menu-btn').onclick = () => {
      $('sidebar').classList.add('open');
      $('sidebar-overlay').classList.add('open');
    };
    $('sidebar-overlay').onclick = closeMobileSidebar;

    $('btn-open-bots').onclick = () => { closeMobileSidebar(); openBotsModal(); };
    $('me-avatar-btn').onclick = () => { closeMobileSidebar(); openDevicesModal(); };
    $('rail-chats').onclick = () => { closeModal(); };
    $('ws-pill').onclick = () => {
      if (!state.token) return;
      showToast('正在重新连接…');
      connectWs();
    };
    $('room-filter-input')?.addEventListener('input', renderRooms);

    const plusBtn = $('btn-list-plus');
    const plusMenu = $('plus-menu');
    if (plusBtn && plusMenu) {
      plusBtn.onclick = (e) => {
        e.stopPropagation();
        plusMenu.classList.toggle('hidden');
      };
      document.addEventListener('click', () => plusMenu.classList.add('hidden'));
    }

    $('badge-gemini').onclick = openBotsModal;
    $('badge-chatgpt').onclick = openBotsModal;
    $('btn-open-nodes').onclick = () => { closeMobileSidebar(); openNodesModal(); };
    $('btn-open-devices').onclick = () => { closeMobileSidebar(); openDevicesModal(); };
    $('btn-new-room').onclick = () => { plusMenu?.classList.add('hidden'); closeMobileSidebar(); openNewRoomModal(); };
    $('btn-join-room').onclick = () => { plusMenu?.classList.add('hidden'); closeMobileSidebar(); openJoinRoomModal(); };

    $('btn-logout').onclick = async () => {
      await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
      clearAuth();
    };

    $('btn-toggle-search').onclick = () => {
      const bar = $('search-bar');
      bar.classList.toggle('hidden');
      if (!bar.classList.contains('hidden')) $('search-input').focus();
    };
    $('btn-search-go').onclick = () => selectRoom(state.currentRoomId, $('search-input').value.trim());
    $('btn-search-reset').onclick = () => {
      $('search-input').value = '';
      $('search-bar').classList.add('hidden');
      selectRoom(state.currentRoomId, '');
    };
    $('search-input').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') selectRoom(state.currentRoomId, $('search-input').value.trim());
    });

    $('btn-export-room').onclick = async () => {
      const res = await fetch(`/api/rooms/${encodeURIComponent(state.currentRoomId)}/export?format=md`, {
        headers: { Authorization: `Bearer ${state.token}` },
      });
      if (!res.ok) return showToast('导出失败');
      const blob = await res.blob();
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = `${state.currentRoomId}.md`;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(blobUrl), 4000);
    };

    $('btn-clear-room').onclick = async () => {
      if (!confirm('确认清空当前房间的聊天记录？')) return;
      try {
        await api(`/api/rooms/${encodeURIComponent(state.currentRoomId)}/messages`, { method: 'DELETE' });
        showToast('已清空聊天记录');
      } catch (err) { showToast(err.message); }
    };

    $('modal-close').onclick = closeModal;
    $('modal-backdrop').onclick = (e) => {
      if (e.target === $('modal-backdrop')) closeModal();
    };

    // Mac / Windows shortcuts + Escape close
    document.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        const bar = $('search-bar');
        if (bar && !$('app-shell').classList.contains('hidden')) {
          bar.classList.remove('hidden');
          $('search-input').focus();
        }
      } else if (e.key === 'Escape') {
        if (state.activeModal) closeModal();
        else closeMobileSidebar();
      }
    });

    // iPhone Safari / Mobile wake & network recovery
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') handleForegroundResume();
    });
    window.addEventListener('pageshow', (e) => {
      if (e.persisted) handleForegroundResume();
    });
    window.addEventListener('online', handleForegroundResume);
  }

  // Clean temporary OTA cache-bust query param from URL bar
  if (window.location.search.includes('_u=')) {
    const cleanUrl = new URL(window.location.href);
    cleanUrl.searchParams.delete('_u');
    window.history.replaceState({}, '', cleanUrl.pathname + cleanUrl.search);
  }

  // Register PWA Service Worker (works on HTTPS & localhost; silently ignored on LAN HTTP)
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }

  function initLightingInteractions() {
    if (!window.matchMedia?.('(hover: hover) and (pointer: fine)').matches) return;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;

    const SPOTLIGHT_SEL = '.starter-card, .card-panel, .room-item, .bot-status-chip, .btn-primary, .send-btn, .auth-card, .modal-card';
    let rafId = 0;
    let pendingTarget = null;
    let pendingX = 0;
    let pendingY = 0;

    document.addEventListener('pointermove', (e) => {
      const target = e.target?.closest?.(SPOTLIGHT_SEL);
      if (!target) return;
      pendingTarget = target;
      pendingX = e.clientX;
      pendingY = e.clientY;
      if (rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        if (!pendingTarget || !pendingTarget.isConnected) return;
        const rect = pendingTarget.getBoundingClientRect();
        pendingTarget.style.setProperty('--mx', `${Math.round(pendingX - rect.left)}px`);
        pendingTarget.style.setProperty('--my', `${Math.round(pendingY - rect.top)}px`);
      });
    }, { passive: true });
  }

  initViewportSync();
  initTheme();
  initLightingInteractions();
  initPwaInstall();
  initAuth();
  initComposer();
  initGlobalEvents();

  if (state.token) {
    bootstrapApp();
  }
})();

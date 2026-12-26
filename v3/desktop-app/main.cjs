'use strict'
const { app, BrowserWindow, Menu, Tray, shell, nativeImage, nativeTheme, ipcMain, dialog, session, systemPreferences, powerMonitor } = require('electron')
const { spawn } = require('node:child_process')
const { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } = require('node:fs')
const { homedir } = require('node:os')
const path = require('node:path')
const http = require('node:http')
const https = require('node:https')

function resolveV3Root() {
  const candidates = []
  if (process.env.XINGYU_V3_DIR) candidates.push(process.env.XINGYU_V3_DIR)
  const parentDir = path.resolve(__dirname, '..')
  candidates.push(parentDir)
  try {
    const marker = path.join(__dirname, 'v3-root.txt')
    if (existsSync(marker)) {
      const recorded = readFileSync(marker, 'utf8').trim()
      if (recorded) candidates.push(recorded)
    }
  } catch {}
  candidates.push(path.join(homedir(), 'xingyu-v3'))
  for (const dir of candidates) {
    if (
      dir &&
      (existsSync(path.join(dir, 'Update-Mac-Client.command')) ||
        existsSync(path.join(dir, 'Start-Xingyu-v3.cmd')) ||
        existsSync(path.join(dir, 'work/openteam/packages/openteamcli/openteam-mobile-gateway.mjs')))
    ) {
      return dir
    }
  }
  return parentDir
}

function resolveBundledOrV2(bundledRel, v2Rel) {
  const bundled = path.resolve(__dirname, bundledRel)
  if (existsSync(bundled)) return bundled
  return path.resolve(V2_ROOT, v2Rel)
}

const V2_ROOT = resolveV3Root()
const GATEWAY_PORT = Number(process.env.XINGYU_PORT || 19330)
const GATEWAY_HOST = process.env.XINGYU_HOST || '0.0.0.0'
const TOKEN_PATH = path.join(homedir(), '.xingyu-v3-token')
const CONFIG_PATH = path.join(homedir(), '.xingyu-v3-desktop-config.json')
const GATEWAY_ENTRY = path.resolve(V2_ROOT, 'work/openteam/packages/openteamcli/openteam-mobile-gateway.mjs')
const ICON_MACOS = resolveBundledOrV2('assets/icon-macos.png', 'work/openteam/packages/openteamcli/mobile-web/icon-macos.png')
const ICON_512 = resolveBundledOrV2('assets/icon-512.png', 'work/openteam/packages/openteamcli/mobile-web/icon-512.png')
const ICON_192 = resolveBundledOrV2('assets/icon-192.png', 'work/openteam/packages/openteamcli/mobile-web/icon-192.png')
const CONNECT_HTML = path.resolve(__dirname, 'connect.html')
const UPDATE_MAC_SCRIPT = path.resolve(V2_ROOT, 'Update-Mac-Client.command')
const UPDATE_WIN_SCRIPT = path.resolve(V2_ROOT, 'Start-Xingyu-v3.cmd')

function readHostConfig() {
  const envRemote = (process.env.XINGYU_REMOTE_URL || '').trim()
  if (envRemote) {
    return { mode: 'remote', remoteUrl: envRemote }
  }
  try {
    if (existsSync(CONFIG_PATH)) {
      const parsed = JSON.parse(readFileSync(CONFIG_PATH, 'utf8'))
      if (parsed && typeof parsed === 'object') {
        const mode = parsed.mode === 'remote' ? 'remote' : 'local'
        const remoteUrl = typeof parsed.remoteUrl === 'string' ? parsed.remoteUrl.trim() : ''
        return { mode, remoteUrl }
      }
    }
  } catch {
    // ignore malformed config
  }
  return { mode: 'local', remoteUrl: '' }
}

function saveHostConfig(next) {
  const normalized = {
    mode: next?.mode === 'remote' ? 'remote' : 'local',
    remoteUrl: typeof next?.remoteUrl === 'string' ? next.remoteUrl.trim() : '',
    updatedAt: Date.now(),
  }
  mkdirSync(path.dirname(CONFIG_PATH), { recursive: true })
  writeFileSync(CONFIG_PATH, JSON.stringify(normalized, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 })
  return normalized
}

function normalizeDesktopTargetUrl(rawUrl) {
  const u = new URL(rawUrl.trim())
  if (!['http:', 'https:'].includes(u.protocol)) throw new Error('仅支持 http:// 或 https:// 地址')
  const hash = u.hash || ''
  const origin = u.origin
  return `${origin}/desktop/${hash}`
}

function buildDesktopEnv() {
  if (process.platform === 'win32') return { ...process.env }
  const home = homedir()
  const current = String(process.env.PATH || '').split(':').filter(Boolean)
  const extra = [
    '/opt/homebrew/bin',
    '/opt/homebrew/sbin',
    '/usr/local/bin',
    path.join(home, '.local', 'bin'),
    path.join(home, '.opencode', 'bin'),
    path.join(home, '.gemini', 'antigravity-cli', 'bin'),
    path.join(home, '.antigravity-ide', 'antigravity-ide', 'bin'),
    path.join(home, '.npm-global', 'bin'),
    path.join(home, '.volta', 'bin'),
    path.join(home, '.fnm', 'current', 'bin'),
    path.join(home, '.lmstudio', 'bin'),
    '/Applications/Antigravity.app/Contents/Resources/app/bin',
  ]
  const nvmDir = path.join(home, '.nvm', 'versions', 'node')
  try {
    if (existsSync(nvmDir)) {
      const latest = readdirSync(nvmDir).filter(d => d.startsWith('v')).sort().reverse()[0]
      if (latest) extra.unshift(path.join(nvmDir, latest, 'bin'))
    }
  } catch {}
  const merged = [...current]
  for (const dir of extra) {
    if (!merged.includes(dir) && existsSync(dir)) merged.push(dir)
  }
  return { ...process.env, PATH: merged.join(':') }
}

function resolveNodeBin(env) {
  if (process.env.XINGYU_NODE_PATH && existsSync(process.env.XINGYU_NODE_PATH)) {
    return process.env.XINGYU_NODE_PATH
  }
  if (process.platform !== 'win32') {
    for (const dir of String(env.PATH || '').split(':')) {
      const candidate = path.join(dir, 'node')
      if (candidate && existsSync(candidate)) return candidate
    }
  }
  return 'node'
}

let mainWindow = null
let tray = null
let gatewayChild = null
let isQuitting = false

function readToken() {
  try {
    return existsSync(TOKEN_PATH) ? readFileSync(TOKEN_PATH, 'utf8').trim() : ''
  } catch {
    return ''
  }
}

function checkGatewayHealth() {
  return new Promise(resolve => {
    const req = http.get(`http://127.0.0.1:${GATEWAY_PORT}/v1/health`, { timeout: 1200 }, res => {
      res.resume()
      resolve(res.statusCode === 200)
    })
    req.on('error', () => resolve(false))
    req.on('timeout', () => { req.destroy(); resolve(false) })
  })
}

async function ensureLocalGatewayRunning() {
  if (await checkGatewayHealth()) return
  const env = buildDesktopEnv()
  const nodeBin = resolveNodeBin(env)
  gatewayChild = spawn(nodeBin, [GATEWAY_ENTRY, '--host', GATEWAY_HOST, '--port', String(GATEWAY_PORT), '--mode', 'auto'], {
    cwd: V2_ROOT,
    env,
    stdio: 'ignore',
    windowsHide: true,
  })
  for (let i = 0; i < 40; i++) {
    if (await checkGatewayHealth()) return
    await new Promise(r => setTimeout(r, 200))
  }
}

function buildTargetUrl(cfg = readHostConfig(), options = {}) {
  const bust = options.forceReload ? `?_sync=${Date.now()}` : ''
  if (cfg.mode === 'remote' && cfg.remoteUrl) {
    try {
      const normalized = normalizeDesktopTargetUrl(cfg.remoteUrl)
      if (!bust) return normalized
      const u = new URL(normalized)
      u.searchParams.set('_sync', String(Date.now()))
      return u.toString()
    } catch {
      return null
    }
  }
  const token = readToken()
  return `http://127.0.0.1:${GATEWAY_PORT}/desktop/${bust}${token ? `#token=${encodeURIComponent(token)}` : ''}`
}

function checkRemoteOriginHealth(targetUrl, timeoutMs = 2500) {
  return new Promise(resolve => {
    try {
      const u = new URL(targetUrl)
      const client = u.protocol === 'https:' ? https : http
      const req = client.get(`${u.origin}/v1/health`, { timeout: timeoutMs }, res => {
        res.resume()
        resolve(res.statusCode >= 200 && res.statusCode < 500)
      })
      req.on('error', () => resolve(false))
      req.on('timeout', () => { req.destroy(); resolve(false) })
    } catch {
      resolve(false)
    }
  })
}

async function loadConfiguredDestination(options = {}) {
  if (!mainWindow || mainWindow.isDestroyed()) return
  const cfg = readHostConfig()
  if (cfg.mode === 'local') {
    await ensureLocalGatewayRunning()
  }
  const target = buildTargetUrl(cfg, options)
  if (!target) {
    await mainWindow.loadFile(CONNECT_HTML)
    return
  }
  if (cfg.mode === 'remote') {
    const reachable = await checkRemoteOriginHealth(target, 2800)
    if (!reachable) {
      await mainWindow.loadFile(CONNECT_HTML)
      return
    }
  }
  try {
    if (options.forceReload) {
      try { await mainWindow.webContents.session.clearCache() } catch {}
    }
    await mainWindow.loadURL(target)
  } catch {
    await mainWindow.loadFile(CONNECT_HTML)
  }
}

function openConnectScreen() {
  if (!mainWindow || mainWindow.isDestroyed()) return
  mainWindow.show()
  mainWindow.focus()
  void mainWindow.loadFile(CONNECT_HTML)
}

function triggerClientUpdate() {
  if (process.platform === 'darwin' && existsSync(UPDATE_MAC_SCRIPT)) {
    const env = buildDesktopEnv()
    const child = spawn('/bin/bash', [UPDATE_MAC_SCRIPT, '--relaunch'], {
      env,
      detached: true,
      stdio: 'ignore',
    })
    child.unref()
    isQuitting = true
    setTimeout(() => app.quit(), 400)
    return { ok: true, message: '正在后台同步 Mac 客户端并重启…' }
  }
  if (process.platform === 'win32' && existsSync(UPDATE_WIN_SCRIPT)) {
    shell.openPath(UPDATE_WIN_SCRIPT)
    return { ok: true, message: '已打开 Windows 更新脚本。' }
  }
  return { ok: false, message: '未找到本地客户端更新脚本。' }
}

function setupAppMenu() {
  const isMac = process.platform === 'darwin'
  const template = [
    ...(isMac ? [{
      label: '星语',
      submenu: [
        { role: 'about', label: '关于星语' },
        { type: 'separator' },
        { label: '主机连接设置…', accelerator: 'Command+,', click: () => openConnectScreen() },
        { label: '同步客户端更新…', click: () => {
          const res = triggerClientUpdate()
          if (!res.ok) dialog.showMessageBox({ message: res.message })
        }},
        { type: 'separator' },
        { role: 'hide', label: '隐藏星语' },
        { role: 'hideOthers', label: '隐藏其他' },
        { role: 'unhide', label: '全部显示' },
        { type: 'separator' },
        { label: '退出星语', accelerator: 'Command+Q', click: () => { isQuitting = true; app.quit() } },
      ],
    }] : []),
    {
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '复制' },
        { role: 'paste', label: '粘贴' },
        { role: 'selectAll', label: '全选' },
      ],
    },
    {
      label: '视图',
      submenu: [
        { label: '刷新同步', accelerator: 'CmdOrCtrl+R', click: () => void loadConfiguredDestination({ forceReload: true }) },
        { label: '主机连接设置…', accelerator: isMac ? 'Command+Shift+H' : 'Ctrl+,', click: () => openConnectScreen() },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '切换全屏' },
      ],
    },
    {
      label: '窗口',
      submenu: [
        { role: 'minimize', label: '最小化' },
        { role: 'zoom', label: '缩放' },
        { role: 'close', label: '关闭窗口' },
      ],
    },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

function createWindow() {
  const isMac = process.platform === 'darwin'
  const initialBg = nativeTheme.shouldUseDarkColors ? '#0a0b0f' : '#ffffff'
  mainWindow = new BrowserWindow({
    width: 1240,
    height: 820,
    minWidth: 920,
    minHeight: 620,
    show: false,
    title: '星语 · Xingyu v3',
    backgroundColor: initialBg,
    titleBarStyle: isMac ? 'hiddenInset' : 'default',
    ...(isMac ? { trafficLightPosition: { x: 16, y: 14 } } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })

  let revealed = false
  const revealWindow = () => {
    if (revealed || !mainWindow || mainWindow.isDestroyed()) return
    revealed = true
    mainWindow.show()
  }
  mainWindow.once('ready-to-show', revealWindow)
  setTimeout(revealWindow, 750)

  if (!isMac) mainWindow.setMenuBarVisibility(false)

  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    if (typeof targetUrl === 'string' && targetUrl.startsWith('file://')) {
      const normalized = targetUrl.toLowerCase()
      const allowedConnect = `file://${CONNECT_HTML.replace(/\\/g, '/').replace(/^\/?/, '/')}`.toLowerCase()
      if (normalized !== allowedConnect) {
        event.preventDefault()
      }
    }
  })

  mainWindow.webContents.on('did-fail-load', (_event, errorCode, _desc, validatedURL) => {
    if (errorCode === -3) return // ABORTED
    if (validatedURL && validatedURL.startsWith('http')) {
      void mainWindow.loadFile(CONNECT_HTML)
    }
  })

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })

  mainWindow.on('close', event => {
    if (!isQuitting && tray) {
      event.preventDefault()
      mainWindow.hide()
    }
  })
}

function createTray() {
  const iconSize = process.platform === 'darwin' ? 18 : 20
  const traySrc = existsSync(ICON_MACOS) ? ICON_MACOS : ICON_192
  const icon = existsSync(traySrc)
    ? nativeImage.createFromPath(traySrc).resize({ width: iconSize, height: iconSize })
    : nativeImage.createEmpty()
  tray = new Tray(icon)
  tray.setToolTip('星语 · GPT / Gemini / DeepSeek / DSH')
  const menu = Menu.buildFromTemplate([
    { label: '显示星语桌面端', click: () => { mainWindow?.show(); mainWindow?.focus() } },
    { label: '刷新同步', click: () => void loadConfiguredDestination({ forceReload: true }) },
    { label: '主机连接设置…', click: () => openConnectScreen() },
    { label: '同步客户端更新…', click: () => triggerClientUpdate() },
    { type: 'separator' },
    { label: '退出星语', click: () => { isQuitting = true; app.quit() } },
  ])
  tray.setContextMenu(menu)
  tray.on('double-click', () => { mainWindow?.show(); mainWindow?.focus() })
}

ipcMain.handle('xingyu:platform', () => {
  const cfg = readHostConfig()
  return { platform: process.platform, version: app.getVersion(), port: GATEWAY_PORT, mode: cfg.mode, remoteUrl: cfg.remoteUrl }
})
ipcMain.handle('xingyu:getHostConfig', () => readHostConfig())
ipcMain.handle('xingyu:setHostConfig', async (_event, next) => {
  if (next?.mode === 'remote') {
    normalizeDesktopTargetUrl(next.remoteUrl || '')
  }
  const saved = saveHostConfig(next)
  await loadConfiguredDestination()
  return saved
})
ipcMain.handle('xingyu:openHostSettings', () => { openConnectScreen(); return true })
ipcMain.handle('xingyu:syncClientUpdate', () => triggerClientUpdate())
ipcMain.handle('xingyu:reloadApp', async () => { await loadConfiguredDestination({ forceReload: true }); return true })
ipcMain.handle('xingyu:requestMicPermission', async () => {
  if (process.platform === 'darwin' && typeof systemPreferences?.askForMediaAccess === 'function') {
    try { return await systemPreferences.askForMediaAccess('microphone') } catch { return false }
  }
  return true
})

app.setName('星语')

// Allow microphone/WebAudio capture on configured LAN/ZeroTier HTTP Windows host origins
try {
  const initialCfg = readHostConfig()
  const origins = new Set()
  if (initialCfg.mode === 'remote' && initialCfg.remoteUrl) {
    origins.add(new URL(initialCfg.remoteUrl).origin)
  }
  if (origins.size) {
    app.commandLine.appendSwitch('unsafely-treat-insecure-origin-as-secure', [...origins].join(','))
  }
} catch {}

app.whenReady().then(async () => {
  try {
    const allowedPerms = new Set(['media', 'microphone', 'audioCapture'])
    const isTrustedOrigin = (originUrl) => {
      if (!originUrl) return false
      try {
        const u = new URL(originUrl)
        if (u.hostname === '127.0.0.1' || u.hostname === 'localhost') return true
        const cfg = readHostConfig()
        if (cfg.mode === 'remote' && cfg.remoteUrl) {
          return u.origin === new URL(cfg.remoteUrl).origin
        }
      } catch {}
      return false
    }
    session.defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
      const originUrl = details?.requestingUrl || webContents?.getURL?.() || ''
      if (!allowedPerms.has(permission) || !isTrustedOrigin(originUrl)) {
        callback(false)
        return
      }
      if (process.platform === 'darwin' && typeof systemPreferences?.askForMediaAccess === 'function') {
        systemPreferences.askForMediaAccess('microphone').then(granted => callback(Boolean(granted))).catch(() => callback(false))
        return
      }
      callback(true)
    })
    session.defaultSession.setPermissionCheckHandler((webContents, permission, requestingOrigin) => {
      const originUrl = requestingOrigin || webContents?.getURL?.() || ''
      return allowedPerms.has(permission) && isTrustedOrigin(originUrl)
    })
  } catch {}
  try {
    powerMonitor?.on('resume', () => {
      if (!mainWindow || mainWindow.isDestroyed()) return
      const cur = mainWindow.webContents.getURL() || ''
      if (cur.startsWith('file://')) {
        void loadConfiguredDestination()
      }
    })
  } catch {}
  const dockIconPath = existsSync(ICON_MACOS) ? ICON_MACOS : ICON_512
  if (process.platform === 'darwin' && app.dock && existsSync(dockIconPath)) {
    try { app.dock.setIcon(nativeImage.createFromPath(dockIconPath)) } catch {}
  }
  setupAppMenu()
  createWindow()
  createTray()
  await loadConfiguredDestination()
  app.on('activate', () => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      createWindow()
      void loadConfiguredDestination()
    } else {
      mainWindow.show()
    }
  })
})

app.on('before-quit', () => {
  isQuitting = true
  if (gatewayChild && !gatewayChild.killed) {
    try { gatewayChild.kill() } catch {}
  }
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

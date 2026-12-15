'use strict'
const { app, BrowserWindow, Menu, Tray, shell, nativeImage, ipcMain } = require('electron')
const { spawn } = require('node:child_process')
const { existsSync, readdirSync, readFileSync } = require('node:fs')
const { homedir } = require('node:os')
const path = require('node:path')
const http = require('node:http')

const GATEWAY_PORT = Number(process.env.XINGYU_PORT || 19310)
const GATEWAY_HOST = process.env.XINGYU_HOST || '0.0.0.0'
const TOKEN_PATH = path.join(homedir(), '.openteam-mobile-token')
const GATEWAY_ENTRY = path.resolve(__dirname, '../work/openteam/packages/openteamcli/openteam-mobile-gateway.mjs')
const ICON_512 = path.resolve(__dirname, '../work/openteam/packages/openteamcli/mobile-web/icon-512.png')
const ICON_192 = path.resolve(__dirname, '../work/openteam/packages/openteamcli/mobile-web/icon-192.png')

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
  } catch {
    // ignore nvm scan errors
  }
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

async function ensureGatewayRunning() {
  if (await checkGatewayHealth()) return
  const env = buildDesktopEnv()
  const nodeBin = resolveNodeBin(env)
  gatewayChild = spawn(nodeBin, [GATEWAY_ENTRY, '--host', GATEWAY_HOST, '--port', String(GATEWAY_PORT), '--mode', 'auto'], {
    cwd: path.resolve(__dirname, '..'),
    env,
    stdio: 'ignore',
    windowsHide: true,
  })
  for (let i = 0; i < 40; i++) {
    if (await checkGatewayHealth()) return
    await new Promise(r => setTimeout(r, 200))
  }
}

function buildDesktopUrl() {
  const token = readToken()
  return `http://127.0.0.1:${GATEWAY_PORT}/desktop/${token ? `#token=${encodeURIComponent(token)}` : ''}`
}

function setupAppMenu() {
  if (process.platform !== 'darwin') return
  const template = [
    {
      label: '星语',
      submenu: [
        { role: 'about', label: '关于星语' },
        { type: 'separator' },
        { role: 'hide', label: '隐藏星语' },
        { role: 'hideOthers', label: '隐藏其他' },
        { role: 'unhide', label: '全部显示' },
        { type: 'separator' },
        { label: '退出星语', accelerator: 'Command+Q', click: () => { isQuitting = true; app.quit() } },
      ],
    },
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
  mainWindow = new BrowserWindow({
    width: 1240,
    height: 820,
    minWidth: 900,
    minHeight: 620,
    title: '星语桌面端 · Xingyu v2',
    backgroundColor: '#f3f3f7',
    titleBarStyle: isMac ? 'hiddenInset' : 'default',
    ...(isMac ? { trafficLightPosition: { x: 14, y: 12 } } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })

  if (!isMac) mainWindow.setMenuBarVisibility(false)
  mainWindow.loadURL(buildDesktopUrl())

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
  const icon = existsSync(ICON_192)
    ? nativeImage.createFromPath(ICON_192).resize({ width: iconSize, height: iconSize })
    : nativeImage.createEmpty()
  tray = new Tray(icon)
  tray.setToolTip('星语桌面端 · GPT / Gemini / DeepSeek')
  const menu = Menu.buildFromTemplate([
    { label: '显示星语桌面端', click: () => { mainWindow?.show(); mainWindow?.focus() } },
    { label: '在浏览器打开手机端预览', click: () => shell.openExternal(buildDesktopUrl().replace('/desktop/', '/')) },
    { type: 'separator' },
    { label: '退出星语', click: () => { isQuitting = true; app.quit() } },
  ])
  tray.setContextMenu(menu)
  tray.on('double-click', () => { mainWindow?.show(); mainWindow?.focus() })
}

ipcMain.handle('xingyu:platform', () => ({ platform: process.platform, version: app.getVersion(), port: GATEWAY_PORT }))

app.setName('星语')

app.whenReady().then(async () => {
  if (process.platform === 'darwin' && app.dock && existsSync(ICON_512)) {
    try { app.dock.setIcon(nativeImage.createFromPath(ICON_512)) } catch {}
  }
  setupAppMenu()
  await ensureGatewayRunning()
  createWindow()
  createTray()
  app.on('activate', () => {
    if (!mainWindow || mainWindow.isDestroyed()) createWindow()
    else mainWindow.show()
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

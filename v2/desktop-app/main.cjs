'use strict'
const { app, BrowserWindow, Menu, Tray, shell, nativeImage, ipcMain } = require('electron')
const { spawn } = require('node:child_process')
const { existsSync, readFileSync } = require('node:fs')
const { homedir } = require('node:os')
const path = require('node:path')
const http = require('node:http')

const GATEWAY_PORT = Number(process.env.XINGYU_PORT || 19310)
const GATEWAY_HOST = process.env.XINGYU_HOST || '0.0.0.0'
const TOKEN_PATH = path.join(homedir(), '.openteam-mobile-token')
const GATEWAY_ENTRY = path.resolve(__dirname, '../work/openteam/packages/openteamcli/openteam-mobile-gateway.mjs')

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
  const nodeBin = process.env.XINGYU_NODE_PATH || 'node'
  gatewayChild = spawn(nodeBin, [GATEWAY_ENTRY, '--host', GATEWAY_HOST, '--port', String(GATEWAY_PORT), '--mode', 'auto'], {
    cwd: path.resolve(__dirname, '..'),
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

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1240,
    height: 820,
    minWidth: 900,
    minHeight: 620,
    title: '星语桌面端 · Xingyu v2',
    backgroundColor: '#f3f3f7',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })

  mainWindow.setMenuBarVisibility(false)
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
  const iconPath = path.resolve(__dirname, '../work/openteam/packages/openteamcli/mobile-web/icon-192.png')
  const icon = existsSync(iconPath)
    ? nativeImage.createFromPath(iconPath).resize({ width: 20, height: 20 })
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

app.whenReady().then(async () => {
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

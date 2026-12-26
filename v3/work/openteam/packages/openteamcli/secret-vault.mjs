import { execFileSync } from 'node:child_process'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

/**
 * Xingyu v3 Encrypted Secret Vault (inspired by Qushui's DPAPI vault).
 * - Windows: native Windows DPAPI (ProtectedData::Protect, CurrentUser scope)
 * - macOS / Linux / test fallback: AES-256-GCM with 0o600 local key file
 * Secrets are NEVER stored in plaintext in SQLite or JSON.
 */
export function createSecretVault(options = {}) {
  const vaultPath = options.vaultPath || null
  const useDpapi = options.useDpapi ?? (process.platform === 'win32' && !options.disableDpapi)
  const keyPath = vaultPath ? join(dirname(vaultPath), 'secrets.key') : null

  let mode = useDpapi ? 'dpapi' : 'aes-256-gcm'
  const ciphertextByKey = new Map()
  const plaintextCache = new Map()
  let aesKey = null

  function ensureAesKey() {
    if (aesKey) return aesKey
    if (keyPath && existsSync(keyPath)) {
      const raw = readFileSync(keyPath)
      if (raw.length === 32) {
        aesKey = raw
        return aesKey
      }
    }
    aesKey = randomBytes(32)
    if (keyPath) {
      mkdirSync(dirname(keyPath), { recursive: true })
      writeFileSync(keyPath, aesKey, { mode: 0o600 })
    }
    return aesKey
  }

  function dpapiProtect(plaintext) {
    const b64In = Buffer.from(String(plaintext), 'utf8').toString('base64')
    const ps = [
      'Add-Type -AssemblyName System.Security;',
      '$raw = [Convert]::FromBase64String($env:XY_VAULT_IN);',
      '$enc = [System.Security.Cryptography.ProtectedData]::Protect($raw, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser);',
      '[Console]::Out.Write([Convert]::ToBase64String($enc));',
    ].join(' ')
    const out = execFileSync('powershell.exe', ['-NoLogo', '-NoProfile', '-Command', ps], {
      env: { ...process.env, XY_VAULT_IN: b64In },
      encoding: 'utf8',
      windowsHide: true,
      timeout: 8000,
    })
    return String(out || '').trim()
  }

  function dpapiUnprotect(cipherB64) {
    const ps = [
      'Add-Type -AssemblyName System.Security;',
      '$enc = [Convert]::FromBase64String($env:XY_VAULT_IN);',
      '$raw = [System.Security.Cryptography.ProtectedData]::Unprotect($enc, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser);',
      '[Console]::Out.Write([Convert]::ToBase64String($raw));',
    ].join(' ')
    const out = execFileSync('powershell.exe', ['-NoLogo', '-NoProfile', '-Command', ps], {
      env: { ...process.env, XY_VAULT_IN: String(cipherB64 || '').trim() },
      encoding: 'utf8',
      windowsHide: true,
      timeout: 8000,
    })
    return Buffer.from(String(out || '').trim(), 'base64').toString('utf8')
  }

  function aesProtect(plaintext) {
    const key = ensureAesKey()
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', key, iv)
    const enc = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()])
    const tag = cipher.getAuthTag()
    return Buffer.concat([iv, tag, enc]).toString('base64')
  }

  function aesUnprotect(cipherB64) {
    const key = ensureAesKey()
    const raw = Buffer.from(String(cipherB64 || ''), 'base64')
    const iv = raw.subarray(0, 12)
    const tag = raw.subarray(12, 28)
    const enc = raw.subarray(28)
    const decipher = createDecipheriv('aes-256-gcm', key, iv)
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8')
  }

  function load() {
    if (!vaultPath || !existsSync(vaultPath)) return
    try {
      const parsed = JSON.parse(readFileSync(vaultPath, 'utf8'))
      if (parsed && typeof parsed === 'object' && parsed.entries && typeof parsed.entries === 'object') {
        if (parsed.mode === 'dpapi' || parsed.mode === 'aes-256-gcm') mode = parsed.mode
        for (const [k, v] of Object.entries(parsed.entries)) {
          if (typeof v === 'string' && v) ciphertextByKey.set(k, v)
        }
      }
    } catch (err) {
      console.warn(`[v3-vault] failed to load vault: ${err?.message || err}`)
    }
  }

  function persist() {
    if (!vaultPath) return
    try {
      mkdirSync(dirname(vaultPath), { recursive: true })
      const entries = Object.fromEntries(ciphertextByKey.entries())
      writeFileSync(vaultPath, JSON.stringify({ version: 1, mode, updatedAt: Date.now(), entries }, null, 2), { encoding: 'utf8', mode: 0o600 })
    } catch (err) {
      console.warn(`[v3-vault] failed to persist vault: ${err?.message || err}`)
    }
  }

  function setSecret(key, plaintext) {
    const cleanKey = String(key || '').trim()
    if (!cleanKey) return false
    const cleanVal = String(plaintext ?? '').trim()
    if (!cleanVal) {
      deleteSecret(cleanKey)
      return true
    }
    let enc
    if (mode === 'dpapi') {
      try {
        enc = dpapiProtect(cleanVal)
      } catch {
        mode = 'aes-256-gcm'
        enc = aesProtect(cleanVal)
      }
    } else {
      enc = aesProtect(cleanVal)
    }
    ciphertextByKey.set(cleanKey, enc)
    plaintextCache.set(cleanKey, cleanVal)
    persist()
    return true
  }

  function getSecret(key) {
    const cleanKey = String(key || '').trim()
    if (!cleanKey) return ''
    if (plaintextCache.has(cleanKey)) return plaintextCache.get(cleanKey)
    const enc = ciphertextByKey.get(cleanKey)
    if (!enc) return ''
    try {
      const plain = mode === 'dpapi' ? dpapiUnprotect(enc) : aesUnprotect(enc)
      plaintextCache.set(cleanKey, plain)
      return plain
    } catch (err) {
      console.warn(`[v3-vault] failed to decrypt key=${cleanKey}: ${err?.message || err}`)
      return ''
    }
  }

  function hasSecret(key) {
    return ciphertextByKey.has(String(key || '').trim())
  }

  function deleteSecret(key) {
    const cleanKey = String(key || '').trim()
    ciphertextByKey.delete(cleanKey)
    plaintextCache.delete(cleanKey)
    persist()
  }

  function info() {
    return {
      mode,
      count: ciphertextByKey.size,
      encrypted: true,
    }
  }

  load()

  return { getSecret, setSecret, hasSecret, deleteSecret, info }
}

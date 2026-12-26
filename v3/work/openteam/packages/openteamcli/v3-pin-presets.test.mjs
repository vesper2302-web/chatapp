import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createMobileGateway } from './openteam-mobile-gateway.mjs'

describe('Xingyu v3.15 chat pinning persistence, persona preset library, and batch team formations', () => {
  const cleanups = []

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()
      try { await fn() } catch {}
    }
  })

  it('exposes persona/team presets, persists pinned chat sort order, and applies/clears batch role personas across SQLite restarts', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xingyu-v3-pin-presets-'))
    const dbPath = path.join(tmpDir, 'xingyu-pin.db')
    const token = 'pin-preset-tok'
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }

    const startGw = () => createMobileGateway({
      host: '127.0.0.1',
      port: 0,
      token,
      standaloneMode: true,
      dbPath,
      disableDpapi: true,
      skipMcpCliSync: true,
      skipMcpAutoDiscover: true,
    })

    const gw1 = await startGw()
    cleanups.push(async () => {
      try { await gw1.close() } catch {}
      fs.rmSync(tmpDir, { recursive: true, force: true })
    })
    const base1 = `http://127.0.0.1:${gw1.port}`

    // 1. Persona presets & team formations endpoint
    const presetRes = await fetch(`${base1}/v1/personas/presets`, { headers }).then(r => r.json())
    expect(presetRes.ok).toBe(true)
    expect(presetRes.presets.length).toBeGreaterThanOrEqual(8)
    expect(presetRes.teams.length).toBeGreaterThanOrEqual(3)

    // 2. Create a new chat, pin it via POST /v1/chats/:id/pin, verify it sorts to index 0
    const createdChat = await fetch(`${base1}/v1/chats`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: '重要架构专项群', kind: 'group' }),
    }).then(r => r.json())
    const chatId = createdChat.id
    expect(chatId).toBeTruthy()

    const pinOn = await fetch(`${base1}/v1/chats/${encodeURIComponent(chatId)}/pin`, {
      method: 'POST',
      headers,
      body: '{}',
    }).then(r => r.json())
    expect(pinOn.ok).toBe(true)
    expect(pinOn.pinned).toBe(true)

    const chatsAfterPin = await fetch(`${base1}/v1/chats`, { headers }).then(r => r.json())
    expect(chatsAfterPin.chats[0].id).toBe(chatId)
    expect(chatsAfterPin.chats[0].pinned).toBe(true)

    // 3. Batch apply team formation "arch-board" across all roles in the chat
    const batchRes = await fetch(`${base1}/v1/chats/${encodeURIComponent(chatId)}/roles/batch-personas`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ teamId: 'arch-board' }),
    }).then(r => r.json())
    expect(batchRes.ok).toBe(true)
    expect(batchRes.updatedCount).toBeGreaterThanOrEqual(3)
    expect(batchRes.roles[0].systemPrompt).toContain('架构师')
    expect(batchRes.roles[1].systemPrompt).toContain('审稿人')

    // 4. Reject invalid batch payload with 400
    const badBatch = await fetch(`${base1}/v1/chats/${encodeURIComponent(chatId)}/roles/batch-personas`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ teamId: 'unknown-team' }),
    })
    expect(badBatch.status).toBe(400)

    // 5. Restart gateway and verify BOTH pinned chat order AND role systemPrompts survived SQLite restart
    await gw1.close()
    const gw2 = await startGw()
    cleanups.push(() => gw2.close())
    const base2 = `http://127.0.0.1:${gw2.port}`

    const chatsRestarted = await fetch(`${base2}/v1/chats`, { headers }).then(r => r.json())
    expect(chatsRestarted.chats[0].id).toBe(chatId)
    expect(chatsRestarted.chats[0].pinned).toBe(true)

    const chatDetail = await fetch(`${base2}/v1/chats/${encodeURIComponent(chatId)}`, { headers }).then(r => r.json())
    expect(chatDetail.pinned).toBe(true)
    expect(chatDetail.roles[0].systemPrompt).toContain('架构师')

    // 6. Toggle pin OFF and clear all personas
    const pinOff = await fetch(`${base2}/v1/chats/${encodeURIComponent(chatId)}/pin`, {
      method: 'POST',
      headers,
      body: '{}',
    }).then(r => r.json())
    expect(pinOff.ok).toBe(true)
    expect(pinOff.pinned).toBe(false)

    const cleared = await fetch(`${base2}/v1/chats/${encodeURIComponent(chatId)}/roles/batch-personas`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ teamId: 'clear-all' }),
    }).then(r => r.json())
    expect(cleared.ok).toBe(true)
    expect(cleared.roles.every(r => !r.systemPrompt)).toBe(true)
  }, 20_000)
})

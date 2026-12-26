import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createMobileGateway } from './openteam-mobile-gateway.mjs'

describe('Xingyu v3.14 SQLite-persisted prompt_templates CRUD & restart survival', () => {
  const cleanups = []

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()
      try { await fn() } catch {}
    }
  })

  it('seeds defaults once, supports create/update/pin-sort/delete, validates bad input, and survives SQLite restart', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xingyu-v3-templates-'))
    const dbPath = path.join(tmpDir, 'xingyu-tpl.db')
    const token = 'tpl-secret-tok'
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

    // 1. Fresh DB seeds 5 default templates with pinned first
    const initRes = await fetch(`${base1}/v1/templates`, { headers }).then(r => r.json())
    expect(initRes.ok).toBe(true)
    expect(initRes.templates.length).toBe(5)
    expect(initRes.templates[0].pinned).toBe(true)

    // 2. Reject empty title or text with 400
    const badRes = await fetch(`${base1}/v1/templates`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ title: '   ', text: '' }),
    })
    expect(badRes.status).toBe(400)

    // 3. Create a custom pinned template with ord=1 so it sorts at the very top
    const createRes = await fetch(`${base1}/v1/templates`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        icon: '🧪',
        title: '架构安全审计',
        text: '请从认证鉴权、数据隔离与性能瓶颈三方面审查：',
        pinned: true,
        ord: 1,
      }),
    })
    expect(createRes.status).toBe(201)
    const created = await createRes.json()
    expect(created.ok).toBe(true)
    expect(created.template.title).toBe('架构安全审计')
    expect(created.templates[0].id).toBe(created.template.id)

    // 4. PATCH title & unpin -> drops below pinned default
    const patchRes = await fetch(`${base1}/v1/templates/${encodeURIComponent(created.template.id)}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ title: '架构安全深度审计', pinned: false }),
    })
    expect(patchRes.status).toBe(200)
    const patched = await patchRes.json()
    expect(patched.template.title).toBe('架构安全深度审计')
    expect(patched.template.pinned).toBe(false)
    expect(patched.templates[0].pinned).toBe(true)
    expect(patched.templates[0].id).not.toBe(created.template.id)

    // 5. PATCH/DELETE unknown id returns 404
    const missPatch = await fetch(`${base1}/v1/templates/tpl-does-not-exist`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ title: 'nope' }),
    })
    expect(missPatch.status).toBe(404)
    const missDel = await fetch(`${base1}/v1/templates/tpl-does-not-exist`, {
      method: 'DELETE',
      headers,
    })
    expect(missDel.status).toBe(404)

    // 6. Delete one default template, then restart gateway to verify persistence & no re-seed
    const delDefaultId = initRes.templates[4].id
    const delRes = await fetch(`${base1}/v1/templates/${encodeURIComponent(delDefaultId)}`, {
      method: 'DELETE',
      headers,
    })
    expect(delRes.status).toBe(200)
    await gw1.close()

    const gw2 = await startGw()
    cleanups.push(() => gw2.close())
    const afterRestart = await fetch(`http://127.0.0.1:${gw2.port}/v1/templates`, { headers }).then(r => r.json())
    expect(afterRestart.ok).toBe(true)
    expect(afterRestart.templates.length).toBe(5) // 5 defaults - 1 deleted + 1 custom
    expect(afterRestart.templates.some(t => t.id === created.template.id && t.title === '架构安全深度审计')).toBe(true)
    expect(afterRestart.templates.some(t => t.id === delDefaultId)).toBe(false)
  }, 20_000)
})

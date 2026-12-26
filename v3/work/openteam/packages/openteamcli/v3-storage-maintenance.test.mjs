import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createMobileGateway } from './openteam-mobile-gateway.mjs'

describe('Xingyu v3.21 Storage Health Audit, VACUUM Compaction & Orphan Attachment GC', () => {
  const dirs = []
  const gateways = []

  afterEach(async () => {
    for (const gw of gateways.splice(0)) {
      try { await gw.close() } catch {}
    }
    for (const d of dirs.splice(0)) {
      try { rmSync(d, { recursive: true, force: true }) } catch {}
    }
  })

  it('audits SQLite integrity, detects orphan disk attachments, protects active/undoable attachments, and compacts via VACUUM', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'xingyu-v3-storage-'))
    dirs.push(tmpDir)
    const dbPath = join(tmpDir, 'xingyu.db')
    const attachmentsDir = join(tmpDir, 'attachments')
    const token = 'storage-secret-token'

    const gw = await createMobileGateway({
      host: '127.0.0.1',
      port: 0,
      token,
      standaloneMode: true,
      dbPath,
      attachmentsDir,
      disableDpapi: true,
      skipMcpCliSync: true,
      skipMcpAutoDiscover: true,
    })
    gateways.push(gw)

    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }
    const base = `http://127.0.0.1:${gw.port}`

    // 1. Send a live message with a real attachment
    const livePayload = Buffer.from('# Live Document\nKeep me safe!\n'.repeat(20), 'utf8').toString('base64')
    const rLive = await fetch(`${base}/v1/chats/chat-star-main/messages`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        clientMessageId: 'att-live-1',
        text: '保留这条带附件的消息',
        files: [{ name: 'keep.md', mimeType: 'text/markdown', dataBase64: livePayload }],
        targetRoleIds: [],
      }),
    })
    expect(rLive.status).toBe(202)
    const liveMsg = await rLive.json()
    const list1 = await fetch(`${base}/v1/chats/chat-star-main/messages`, { headers }).then(r => r.json())
    const liveRow = list1.messages.find(m => m.id === liveMsg.messageId)
    const liveAttId = liveRow.attachments[0].id
    expect(existsSync(join(attachmentsDir, `${liveAttId}.bin`))).toBe(true)

    // 2. Send a second message with attachment, then soft-delete it (still within 30-min undo window!)
    const undoPayload = Buffer.from('Undoable attachment payload'.repeat(25), 'utf8').toString('base64')
    const rUndo = await fetch(`${base}/v1/chats/chat-star-main/messages`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        clientMessageId: 'att-undo-1',
        text: '稍后软删除但在撤销期内的附件',
        files: [{ name: 'undo.txt', mimeType: 'text/plain', dataBase64: undoPayload }],
        targetRoleIds: [],
      }),
    })
    expect(rUndo.status).toBe(202)
    const undoMsg = await rUndo.json()
    const list2 = await fetch(`${base}/v1/chats/chat-star-main/messages`, { headers }).then(r => r.json())
    const undoRow = list2.messages.find(m => m.id === undoMsg.messageId)
    const undoAttId = undoRow.attachments[0].id

    const rDel = await fetch(`${base}/v1/chats/chat-star-main/messages/${encodeURIComponent(undoMsg.messageId)}`, {
      method: 'DELETE',
      headers,
    })
    expect(rDel.status).toBe(200)

    // 3. Drop an unreferenced orphan attachment pair directly in attachmentsDir
    const orphanId = 'att-orphan-deadbeef'
    const orphanBin = join(attachmentsDir, `${orphanId}.bin`)
    const orphanMeta = join(attachmentsDir, `${orphanId}.json`)
    writeFileSync(orphanBin, Buffer.alloc(16384, 0x41))
    writeFileSync(orphanMeta, JSON.stringify({ type: 'file', mimeType: 'application/octet-stream', fileName: 'orphan.bin', size: 16384 }), 'utf8')

    // 4. Audit storage
    const rAudit1 = await fetch(`${base}/v1/storage/audit`, { headers })
    expect(rAudit1.status).toBe(200)
    const audit1 = await rAudit1.json()
    expect(audit1.ok).toBe(true)
    expect(audit1.integrityOk).toBe(true)
    expect(audit1.dbBytes).toBeGreaterThan(0)
    expect(audit1.tombstones).toBe(1)
    expect(audit1.expiredTombstones).toBe(0)
    expect(audit1.orphanAttachmentCount).toBe(1)
    expect(audit1.orphanAttachmentBytes).toBeGreaterThanOrEqual(16384)

    // 5. Run default cleanup (keeps active 30-min tombstone & live attachment, removes orphan + runs VACUUM)
    const rClean1 = await fetch(`${base}/v1/storage/cleanup`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ vacuum: true, purgeTombstones: true, purgeOrphanAttachments: true }),
    })
    expect(rClean1.status).toBe(200)
    const clean1 = await rClean1.json()
    expect(clean1.ok).toBe(true)
    expect(clean1.vacuumed).toBe(true)
    expect(clean1.removedOrphanFiles).toBeGreaterThanOrEqual(2) // .bin + .json
    expect(clean1.reclaimedAttachmentBytes).toBeGreaterThanOrEqual(16384)
    expect(clean1.after.integrityOk).toBe(true)
    expect(clean1.after.orphanAttachmentCount).toBe(0)
    expect(clean1.after.tombstones).toBe(1)
    expect(existsSync(orphanBin)).toBe(false)
    expect(existsSync(orphanMeta)).toBe(false)
    // Live & active-tombstone attachments must STILL exist on disk!
    expect(existsSync(join(attachmentsDir, `${liveAttId}.bin`))).toBe(true)
    expect(existsSync(join(attachmentsDir, `${undoAttId}.bin`))).toBe(true)

    // 6. Force purgeAllTombstones: permanently drops tombstone AND reclaims its now-unreferenced attachment!
    const rClean2 = await fetch(`${base}/v1/storage/cleanup`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ vacuum: true, purgeAllTombstones: true, purgeOrphanAttachments: true }),
    })
    expect(rClean2.status).toBe(200)
    const clean2 = await rClean2.json()
    expect(clean2.ok).toBe(true)
    expect(clean2.purgedTombstones).toBe(1)
    expect(clean2.after.tombstones).toBe(0)
    expect(clean2.after.orphanAttachmentCount).toBe(0)
    expect(existsSync(join(attachmentsDir, `${undoAttId}.bin`))).toBe(false)
    expect(existsSync(join(attachmentsDir, `${liveAttId}.bin`))).toBe(true)
  })
})

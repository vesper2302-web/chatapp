import { createHash } from 'node:crypto'
import { appendFile, mkdir, rename, stat } from 'node:fs/promises'
import { dirname } from 'node:path'

const hash = key => key ? createHash('sha256').update(String(key)).digest('hex').slice(0, 16) : undefined
const stages = new Set(['dispatch','ack','heartbeat','stale','captured','page-error','missing-reply',
  'dispatch-failed','attempt-expired','queue-expired','upstream-failed'])
const delays = [90_000, 210_000, 285_000, 480_000, 570_000]
const number = n => Number.isSafeInteger(n) && n >= 0 ? n : undefined

// No raw IDs, page details, error strings, message text, image names or URLs on disk.
export function createDeliveryMonitor(file, probe, now = Date.now) {
  let pending = Promise.resolve(), bytes, warned = false, lastEvent = '', online
  const states = new Map(), checks = new Map()
  function record(phase, id, role, data = {}) {
    if (!file) return
    const line = JSON.stringify({ at: new Date(now()).toISOString(), phase, turn: hash(id), role: hash(role), ...data }) + '\n'
    pending = pending.then(async () => {
      if (bytes === undefined) {
        await mkdir(dirname(file), { recursive: true })
        bytes = await stat(file).then(s => s.size, e => { if (e.code === 'ENOENT') return 0; throw e })
      }
      if (bytes + line.length > 2 * 1024 * 1024) {
        await rename(file, file + '.1')
        bytes = 0
      }
      await appendFile(file, line, { mode: 0o600 })
      bytes += line.length
    }).catch(() => {
      bytes = undefined
      if (!warned) console.warn('星语诊断日志暂时无法写入')
      warned = true
    })
  }
  async function track(kind, id, role, run) {
    record(kind + '-start', id, role)
    try {
      const result = await run()
      const m = result?.message
      record(kind + '-ok', m?.sourceMessageId || m?.id || result?.messageId || id, role,
        { request: hash(id), seq: number(m?.seq), chars: number(m?.content?.length), images: number(m?.attachments?.length) })
      return result
    } catch (e) {
      const why = /role_busy/.test(e.message) ? 'busy' : /未就绪|unavailable|disconnected/.test(e.message + e.code) ?
        'offline' : /唯一|没有可确认|没有这条消息|没有可同步|还没有/.test(e.message) ? 'unmatched' : 'failed'
      record(kind + '-' + why, id, role)
      throw e
    }
  }
  function connection(ok) {
    if (online !== ok) record(ok ? 'connected' : 'disconnected')
    online = ok
  }
  function poll(store, trace = []) {
    connection(true)
    const eventKey = e => e.at + ':' + e.n + ':' + e.source
    const start = trace.findLastIndex(e => eventKey(e) === lastEvent) + 1
    for (const e of trace.slice(start)) {
      lastEvent = eventKey(e)
      if (stages.has(e.phase)) record(e.phase, e.source, e.role,
        { time: number(e.at), seq: number(store.messagesById[e.source]?.seq), chars: number(e.chars), images: number(e.images) })
    }
    const seen = new Set()
    for (const chatId of store.chatOrder) {
      for (const id of store.chatsById[chatId]?.messageIds ?? []) {
        const m = store.messagesById[id]
        if (m?.type !== 'user' || !m.clientMessageId) continue
        for (const roleId of m.targetRoleIds ?? []) {
          const role = store.rolesById[roleId], status = m.deliveryStatus?.[roleId]
          if (!role || !['pending','dispatching','sent','received','error','delivery_unknown'].includes(status)) continue
          const key = JSON.stringify([chatId,id,roleId])
          seen.add(key)
          const health = role.lastPromptMessageId === id && ['generating','ready','error'].includes(role.siteHealth?.status)
            ? role.siteHealth.status : undefined
          const state = status + '/' + (health || '')
          const age = Math.max(0, now() - m.createdAt)
          if (states.get(key) !== state) {
            if (states.has(key) || status !== 'received') record(status, id, roleId, {
              seq: number(m.seq), ageMs: number(age), health, site: ['chatgpt','gemini'].includes(role.chatSite) ? role.chatSite : undefined })
            states.set(key, state)
          }
          const prior = checks.get(key)
          const active = ['sent','delivery_unknown'].includes(status) && role.lastPromptMessageId === id
          const justEnded = prior && !role.lastPromptMessageId && ['error','delivery_unknown'].includes(status)
          if ((!active && !justEnded) || !['chatgpt','gemini'].includes(role.chatSite)) {
            checks.delete(key)
            continue
          }
          // Read only. Don't replay old questions or issue a burst of overdue probes on restart.
          const check = prior ?? { next: 0, busy: false, since: role.updatedAt || m.createdAt }
          checks.set(key, check)
          const elapsed = now() - check.since
          if (check.busy) continue
          if (justEnded) {
            if (elapsed > 20 * 60_000 || check.late || role.siteHealth?.status !== 'ready') continue
            check.late = true
          } else {
            if (check.next >= delays.length || elapsed < delays[check.next]) continue
            while (check.next < delays.length && elapsed >= delays[check.next]) check.next++
          }
          check.busy = true
          void track('auto', id, roleId, () => probe(chatId,id,roleId)).catch(() => {}).finally(() => { check.busy = false })
        }
      }
    }
    for (const key of states.keys()) if (!seen.has(key)) { states.delete(key); checks.delete(key) }
  }
  function pushed(item, clients) {
    if (item?.type === 'assistant' && item.sourceMessageId) record('published', item.sourceMessageId, item.roleId,
      { seq: number(item.seq), clients, chars: number(item.content?.length), images: number(item.attachments?.length) })
  }
  function rendered(item) {
    if (item?.type === 'assistant' && item.sourceMessageId) record('rendered', item.sourceMessageId, item.roleId,
      { seq: number(item.seq) })
  }
  return { poll, track, connection, pushed, rendered, flush: () => pending }
}

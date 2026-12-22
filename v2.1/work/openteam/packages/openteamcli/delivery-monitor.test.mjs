import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { createDeliveryMonitor } from './delivery-monitor.mjs'

it('probes the original only, bounds retries, deduplicates traces and never logs private payloads', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'xingyu-trace-'))
  try {
    const file = join(dir, 'delivery.jsonl')
    await writeFile(file, 'x'.repeat(2 * 1024 * 1024))
    let time = 1
    const probe = vi.fn(async () => { throw new Error('role_busy SECRET') })
    const monitor = createDeliveryMonitor(file, probe, () => time)
    const role = { chatSite:'gemini', lastPromptMessageId:'SECRET', updatedAt:1, siteHealth:{status:'generating'} }
    const msg = { seq:31, id:'SECRET', content:'SECRET'.repeat(200), clientMessageId:'SECRET', createdAt:1,
      type:'user', targetRoleIds:['r'], deliveryStatus:{r:'sent'} }
    const store = { chatOrder:['c'], chatsById:{c:{messageIds:['SECRET']}}, messagesById:{SECRET:msg}, rolesById:{r:role} }
    const poll = () => monitor.poll(store,[{at:1,n:1,phase:'dispatch',source:'SECRET',role:'r',images:4,chars:1199}])
    poll()
    expect(probe).not.toHaveBeenCalled()
    time += 90000
    poll(); poll()
    await Promise.resolve()
    expect(probe.mock.calls).toEqual([['c','SECRET','r']])
    await vi.waitFor(async () => { await monitor.flush(); expect(await readFile(file,'utf8')).toContain('auto-busy') })
    time += 700000
    poll(); poll()
    expect(probe).toHaveBeenCalledTimes(2)
    msg.deliveryStatus.r = 'received'
    poll()
    await monitor.flush()
    const text = await readFile(file,'utf8')
    expect(text).not.toContain('SECRET')
    expect(text.match(/"dispatch"/g)).toHaveLength(1)
    expect(text).toContain('"images":4')
    expect(text).toContain('"received"')
    expect((await readFile(file+'.1')).length).toBe(2 * 1024 * 1024)
  } finally { await rm(dir,{recursive:true,force:true}) }
})

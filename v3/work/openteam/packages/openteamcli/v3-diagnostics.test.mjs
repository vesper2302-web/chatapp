import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createMobileGateway } from './openteam-mobile-gateway.mjs'

describe('Xingyu v3.23 Sanitized System Diagnostics Bundle', () => {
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

  it('returns structured + Markdown diagnostics and strictly redacts tokens, API keys, and MCP secrets', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'xingyu-v3-diag-'))
    dirs.push(tmpDir)
    const secretToken = 'diag-secret-token-8888'
    const secretApiKey = 'sk-super-secret-leak-check-9999'
    const secretMcpVal = 'mcp-top-secret-env-7777'

    const gw = await createMobileGateway({
      host: '127.0.0.1',
      port: 0,
      token: secretToken,
      standaloneMode: true,
      dbPath: join(tmpDir, 'xingyu.db'),
      disableDpapi: true,
      skipMcpCliSync: true,
      skipMcpAutoDiscover: true,
    })
    gateways.push(gw)

    const headers = { Authorization: `Bearer ${secretToken}`, 'Content-Type': 'application/json' }
    const base = `http://127.0.0.1:${gw.port}`

    // Configure an API key on a role and add an MCP server with a secret env var
    const detail = await fetch(`${base}/v1/chats/chat-star-main`, { headers }).then(r => r.json())
    const gpt = detail.roles[0]
    await fetch(`${base}/v1/chats/chat-star-main/roles/${encodeURIComponent(gpt.id)}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ backendMode: 'api', apiBaseUrl: 'https://api.example.com/v1', apiKey: secretApiKey, apiModel: 'gpt-4.1-mini' }),
    })
    await fetch(`${base}/v1/mcp/servers`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: 'diag-mcp-test',
        transport: 'stdio',
        command: 'node',
        args: ['-e', 'process.exit(0)'],
        env: { SECRET_API_TOKEN: secretMcpVal },
      }),
    })

    const resp = await fetch(`${base}/v1/system/diagnostics`, { headers })
    expect(resp.status).toBe(200)
    const rawText = await resp.text()
    const diag = JSON.parse(rawText)

    expect(diag.ok).toBe(true)
    expect(diag.sanitized).toBe(true)
    expect(diag.app.channel).toBe('v3')
    expect(diag.storage.integrityOk).toBe(true)
    expect(diag.chatsSummary.totalChats).toBeGreaterThanOrEqual(1)
    expect(diag.chatsSummary.rolesWithApiKeyConfigured).toBeGreaterThanOrEqual(1)
    expect(diag.mcp.totalServers).toBeGreaterThanOrEqual(1)
    expect(diag.markdown).toContain('星语 v3 脱敏系统诊断报告')

    // Zero secret leakage check across entire serialized JSON + Markdown
    expect(rawText).not.toContain(secretToken)
    expect(rawText).not.toContain(secretApiKey)
    expect(rawText).not.toContain(secretMcpVal)
    expect(rawText).not.toContain(tmpDir)
  })
})

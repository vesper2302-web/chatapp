import { createServer } from 'node:http'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { runHttpApi } from './local-cli-runner.mjs'
import { createGlobalMcpManager, parseCodexMcpToml, parseMcpServersJson } from './mcp-manager.mjs'
import { createMobileGateway } from './openteam-mobile-gateway.mjs'

const cleanups = []
afterEach(async () => {
  while (cleanups.length) {
    try { await cleanups.pop()() } catch {}
  }
})

function writeFakeStdioMcpServer(dir) {
  const scriptPath = join(dir, 'fake-mcp.cjs')
  writeFileSync(scriptPath, `
const rl = require('node:readline').createInterface({ input: process.stdin });
rl.on('line', line => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'fake-tft', version: '1.0' } },
    }) + '\\n');
  } else if (msg.method === 'tools/list') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        tools: [{
          name: 'read_board',
          description: 'Read current TFT board state',
          inputSchema: { type: 'object', properties: { stage: { type: 'string' } }, required: ['stage'] },
        }],
      },
    }) + '\\n');
  } else if (msg.method === 'tools/call') {
    const stage = msg.params?.arguments?.stage || 'unknown';
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: { content: [{ type: 'text', text: 'BOARD_OK:' + stage + ':gold=50' }] },
    }) + '\\n');
  }
});
`, 'utf8')
  return scriptPath
}

describe('Global MCP manager, stdio/API bridge, and gateway endpoints', () => {
  it('parses Codex TOML and standard mcpServers JSON cleanly', () => {
    const toml = `
[mcp_servers.node_repl]
command = "ignored.exe"

[mcp_servers.xiaohongshu]
url = "http://127.0.0.1:18060/mcp"

[mcp_servers.bilibili]
command = "python.exe"
args = ["mcp_server.py"]
[mcp_servers.bilibili.env]
PYTHONIOENCODING = "utf-8"
`
    const parsedToml = parseCodexMcpToml(toml)
    expect(parsedToml.map(s => s.name)).toEqual(['xiaohongshu', 'bilibili'])
    expect(parsedToml[0].transport).toBe('http')
    expect(parsedToml[1].env.PYTHONIOENCODING).toBe('utf-8')

    const fromJson = parseMcpServersJson(JSON.stringify({
      mcpServers: {
        cua: { command: 'cua-driver.exe', args: ['mcp'], description: 'Desktop control' },
        remote: { url: 'https://mcp.example.com/mcp', headers: { Authorization: 'Bearer x' } },
      },
    }))
    expect(fromJson).toHaveLength(2)
    expect(fromJson[0]).toMatchObject({ name: 'cua', transport: 'stdio', args: ['mcp'] })
    expect(fromJson[1]).toMatchObject({ name: 'remote', transport: 'http', url: 'https://mcp.example.com/mcp' })
  })

  it('connects to a real stdio MCP server, exposes CRUD/test APIs, and executes MCP tool loop in runHttpApi', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'xingyu-mcp-test-'))
    cleanups.push(() => rmSync(tmpDir, { recursive: true, force: true }))
    const fakeMcpScript = writeFakeStdioMcpServer(tmpDir)

    const mcpManager = createGlobalMcpManager({
      configPath: join(tmpDir, 'global-mcp.json'),
      skipAutoDiscover: true,
      skipCliSync: true,
    })
    cleanups.push(() => mcpManager.close())

    const gateway = await createMobileGateway({
      host: '127.0.0.1',
      port: 0,
      standaloneMode: true,
      storePath: join(tmpDir, 'store.json'),
      token: 'mcp-test-token',
      mcpManager,
      voiceService: {
        status: async () => ({ ok: true, asr: { ready: false }, tts: { ready: false } }),
        transcribe: async () => ({ ok: true, text: '' }),
        synthesize: async () => ({ buffer: Buffer.alloc(0), mimeType: 'audio/wav', engine: 'mock' }),
        close: () => {},
      },
    })
    cleanups.push(() => gateway.close())

    const base = `http://127.0.0.1:${gateway.port}`
    const headers = { Authorization: 'Bearer mcp-test-token', 'Content-Type': 'application/json' }

    // Add stdio MCP via REST API
    const addRes = await fetch(`${base}/v1/mcp/servers`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: 'fake-tft',
        transport: 'stdio',
        command: process.execPath,
        args: [fakeMcpScript],
        description: 'Fake TFT MCP',
        enabled: true,
      }),
    })
    expect(addRes.status).toBe(201)

    // Test live connection via REST API
    const testRes = await fetch(`${base}/v1/mcp/servers/fake-tft/test`, { method: 'POST', headers, body: '{}' }).then(r => r.json())
    expect(testRes.ok).toBe(true)
    expect(testRes.toolCount).toBe(1)
    expect(testRes.tools[0].name).toBe('read_board')

    // Start mock OpenAI-compatible server to verify HTTP API tool-calling loop uses Global MCP
    let apiRound = 0
    const receivedToolResults = []
    const mockApiServer = createServer(async (req, res) => {
      const chunks = []
      for await (const c of req) chunks.push(c)
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      apiRound++
      res.writeHead(200, { 'Content-Type': 'application/json' })
      if (apiRound === 1) {
        expect(body.tools.some(t => t.function.name === 'mcp__fake_tft__read_board')).toBe(true)
        res.end(JSON.stringify({
          choices: [{
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [{
                id: 'call_1',
                type: 'function',
                function: { name: 'mcp__fake_tft__read_board', arguments: JSON.stringify({ stage: '3-2' }) },
              }],
            },
          }],
        }))
      } else {
        const toolMsg = body.messages.find(m => m.role === 'tool')
        receivedToolResults.push(toolMsg?.content)
        res.end(JSON.stringify({
          choices: [{
            message: { role: 'assistant', content: `已读取云顶棋盘：${toolMsg?.content}` },
          }],
        }))
      }
    })
    await new Promise(resolve => mockApiServer.listen(0, '127.0.0.1', resolve))
    cleanups.push(() => new Promise(resolve => mockApiServer.close(resolve)))
    const apiPort = mockApiServer.address().port

    const reply = await runHttpApi({
      provider: 'deepseek',
      apiBaseUrl: `http://127.0.0.1:${apiPort}/v1`,
      apiKey: 'test-key',
      apiModel: 'deepseek-chat',
      prompt: '帮我看看现在 3-2 阶段的棋盘经济',
      mcpManager,
    })
    expect(receivedToolResults).toEqual(['BOARD_OK:3-2:gold=50'])
    expect(reply.text).toContain('BOARD_OK:3-2:gold=50')
  }, 20_000)
})

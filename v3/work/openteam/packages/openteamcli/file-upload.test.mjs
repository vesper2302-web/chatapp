import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateRawSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import { buildFilesPromptSection, extractReadableFileText, runLocalCli } from './local-cli-runner.mjs'
import { createMobileGateway } from './openteam-mobile-gateway.mjs'

function makeZipBuffer(entries) {
  const localParts = []
  const centralParts = []
  let offset = 0
  for (const [name, content] of Object.entries(entries)) {
    const nameBuf = Buffer.from(name, 'utf8')
    const rawBuf = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8')
    const compBuf = deflateRawSync(rawBuf)
    const local = Buffer.alloc(30 + nameBuf.length)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(8, 8)
    local.writeUInt32LE(compBuf.length, 18)
    local.writeUInt32LE(rawBuf.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    nameBuf.copy(local, 30)
    localParts.push(local, compBuf)

    const central = Buffer.alloc(46 + nameBuf.length)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(8, 10)
    central.writeUInt32LE(compBuf.length, 20)
    central.writeUInt32LE(rawBuf.length, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt32LE(offset, 42)
    nameBuf.copy(central, 46)
    centralParts.push(central)
    offset += local.length + compBuf.length
  }
  const cdBuf = Buffer.concat(centralParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(centralParts.length, 8)
  eocd.writeUInt16LE(centralParts.length, 10)
  eocd.writeUInt32LE(cdBuf.length, 12)
  eocd.writeUInt32LE(offset, 16)
  return Buffer.concat([...localParts, cdBuf, eocd])
}

const cleanups = []
afterEach(async () => {
  while (cleanups.length) {
    try { await cleanups.pop()() } catch {}
  }
})

describe('general file extraction & gateway upload', () => {
  it('extracts text from .md, .docx, .xlsx, .pptx and keeps .pdf as binary', () => {
    const mdText = '# 架构方案\n\n支持 **Markdown** 与代码阅读。\n'
    expect(extractReadableFileText(Buffer.from(mdText, 'utf8'), 'spec.md', '')).toBe(mdText)

    const docx = makeZipBuffer({
      'word/document.xml': '<w:document><w:body><w:p><w:r><w:t>第一段 Word 内容</w:t></w:r></w:p><w:p><w:r><w:t>Second line &amp; check</w:t></w:r></w:p></w:body></w:document>',
    })
    expect(extractReadableFileText(docx, 'plan.docx', '')).toBe('第一段 Word 内容\nSecond line & check')

    const xlsx = makeZipBuffer({
      'xl/sharedStrings.xml': '<sst><si><t>项目</t></si><si><t>星语</t></si></sst>',
      'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row><c t="s"><v>0</v></c><c t="s"><v>1</v></c><c><v>2026</v></c></row></sheetData></worksheet>',
    })
    expect(extractReadableFileText(xlsx, 'sheet.xlsx', '')).toContain('项目\t星语\t2026')

    const pptx = makeZipBuffer({
      'ppt/slides/slide1.xml': '<p:sld><p:cSld><a:p><a:r><a:t>第一页标题</a:t></a:r></a:p></p:cSld></p:sld>',
    })
    expect(extractReadableFileText(pptx, 'deck.pptx', '')).toContain('第 1 页')
    expect(extractReadableFileText(pptx, 'deck.pptx', '')).toContain('第一页标题')

    const pdfStub = Buffer.from('%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n', 'utf8')
    expect(extractReadableFileText(pdfStub, 'manual.pdf', 'application/pdf')).toBeNull()

    const section = buildFilesPromptSection([
      { fileName: 'spec.md', size: Buffer.byteLength(mdText), path: '/tmp/spec.md', extractedText: mdText },
      { fileName: 'manual.pdf', size: pdfStub.length, path: '/tmp/manual.pdf', extractedText: null },
    ], true)
    expect(section).toContain('spec.md')
    expect(section).toContain('# 架构方案')
    expect(section).toContain('manual.pdf')
    expect(section).toContain('/tmp/manual.pdf')
  })

  it('uploads .md file via standalone gateway, delivers it to CLI executor, and serves download safely', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'xingyu-files-test-'))
    cleanups.push(() => rmSync(tmpDir, { recursive: true, force: true }))

    const received = []
    const gateway = await createMobileGateway({
      host: '127.0.0.1',
      port: 0,
      standaloneMode: true,
      storePath: join(tmpDir, 'store.json'),
      token: 'test-token-files',
      runLocalCli: async (opts) => {
        received.push(opts)
        return { text: `已阅读 ${opts.files?.map(f => f.fileName).join(', ')}`, raw: '' }
      },
      runHttpApi: async (opts) => {
        received.push(opts)
        return { text: 'api ok', raw: '' }
      },
    })
    cleanups.push(() => gateway.close())

    const base = `http://127.0.0.1:${gateway.port}`
    const headers = { Authorization: 'Bearer test-token-files', 'Content-Type': 'application/json' }
    const chatsRes = await fetch(`${base}/v1/chats`, { headers }).then(r => r.json())
    const chat = chatsRes.chats[0]
    const roleId = chat.roles[0].id

    const mdContent = '# 需求文档\n\n- 允许上传 md 文件\n- Agent 可以直接阅读\n'
    const postRes = await fetch(`${base}/v1/chats/${encodeURIComponent(chat.id)}/messages`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        clientMessageId: 'file-msg-1',
        text: '',
        targetRoleIds: [roleId],
        files: [{
          name: '需求说明.md',
          mimeType: '',
          dataBase64: Buffer.from(mdContent, 'utf8').toString('base64'),
        }],
      }),
    })
    expect(postRes.status).toBe(202)
    const postData = await postRes.json()
    expect(postData.attachments).toHaveLength(1)
    expect(postData.attachments[0]).toMatchObject({
      type: 'file',
      fileName: '需求说明.md',
      mimeType: 'text/markdown',
      size: Buffer.byteLength(mdContent),
    })

    // Wait briefly for async role executor
    const deadline = Date.now() + 3000
    while (!received.length && Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 30))
    }
    expect(received).toHaveLength(1)
    expect(received[0].files).toHaveLength(1)
    expect(received[0].files[0].fileName).toBe('需求说明.md')
    expect(received[0].files[0].buffer.toString('utf8')).toBe(mdContent)

    // Verify safe attachment download endpoint
    const attId = postData.attachments[0].id
    const dlRes = await fetch(`${base}/v1/chats/${encodeURIComponent(chat.id)}/attachments/${encodeURIComponent(attId)}`, {
      headers: { Authorization: 'Bearer test-token-files' },
    })
    expect(dlRes.status).toBe(200)
    expect(dlRes.headers.get('x-content-type-options')).toBe('nosniff')
    expect(dlRes.headers.get('content-disposition')).toContain('attachment')
    expect(await dlRes.text()).toBe(mdContent)

    // Verify >6 files rejected with 400
    const tooMany = Array.from({ length: 7 }, (_, i) => ({
      name: `f${i}.txt`,
      mimeType: 'text/plain',
      dataBase64: Buffer.from('hi').toString('base64'),
    }))
    const badRes = await fetch(`${base}/v1/chats/${encodeURIComponent(chat.id)}/messages`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ clientMessageId: 'file-msg-bad', text: 'x', targetRoleIds: [roleId], files: tooMany }),
    })
    expect(badRes.status).toBe(400)
  })

  it('runLocalCli materializes uploaded .md file on disk and injects its contents into prompt', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'xingyu-cli-file-test-'))
    cleanups.push(() => rmSync(tmpDir, { recursive: true, force: true }))
    const scriptPath = join(tmpDir, 'echo-file.cjs')
    writeFileSync(scriptPath, [
      'const fs = require("node:fs");',
      'const p = process.argv[2] || "";',
      'const m = p.match(/本地路径:\\s*([^\\n)]+)/);',
      'const onDisk = m && fs.existsSync(m[1].trim()) ? fs.readFileSync(m[1].trim(), "utf8") : "";',
      'console.log(JSON.stringify({ hasInline: p.includes("XINGYU_FILE_READ_OK"), hasDisk: onDisk.includes("XINGYU_FILE_READ_OK") }));',
    ].join('\n'), 'utf8')
    const mdContent = '# 测试文档\n\n关键词：XINGYU_FILE_READ_OK\n'
    const result = await runLocalCli({
      provider: 'gemini',
      cliCommand: process.execPath,
      cliArgs: `"${scriptPath}" "{prompt}"`,
      prompt: '请阅读我发的 Markdown 文件',
      files: [{
        fileName: 'guide.md',
        mimeType: 'text/markdown',
        buffer: Buffer.from(mdContent, 'utf8'),
      }],
    })
    const parsed = JSON.parse(result.text.trim())
    expect(parsed).toEqual({ hasInline: true, hasDisk: true })
  }, 15_000)
})

import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createMobileGateway } from './openteam-mobile-gateway.mjs'
import {
  analyzeUploadedVideoFile,
  buildVideosPromptSection,
  detectVideoTools,
  extractVideoUrls,
  parseJson3ToTranscript,
  parseVttOrSrtToTranscript,
  parseXmlCaptionsToTranscript,
} from './video-reader.mjs'

const cleanups = []
afterEach(async () => {
  while (cleanups.length) {
    try { await cleanups.pop()() } catch {}
  }
})

describe('video-reader module & multi-agent video integration', () => {
  it('extracts video URLs cleanly across platforms and ignores regular web links', () => {
    const urls = extractVideoUrls(
      '帮我看看这个视频 https://www.bilibili.com/video/BV1xx411c7mD，还有 https://youtu.be/dQw4w9WgXcQ?t=10。普通网页 https://example.com/blog 不要抓。',
    )
    expect(urls).toEqual([
      'https://www.bilibili.com/video/BV1xx411c7mD',
      'https://youtu.be/dQw4w9WgXcQ?t=10',
    ])
    expect(extractVideoUrls('直链 https://cdn.example.com/demo/clip.mp4?token=1')).toEqual([
      'https://cdn.example.com/demo/clip.mp4?token=1',
    ])
    expect(extractVideoUrls('抖音短链 https://v.douyin.com/iRNBho6u/ 看看')).toEqual([
      'https://v.douyin.com/iRNBho6u/',
    ])
    expect(extractVideoUrls('普通文档 https://github.com/vesper2302-web/chatapp')).toEqual([])
  })

  it('parses VTT, JSON3, and XML captions into deduplicated timestamped transcripts', () => {
    const vtt = [
      'WEBVTT',
      '',
      '00:00:01.000 --> 00:00:03.500',
      '大家好，欢迎来到星语。',
      '',
      '00:00:03.500 --> 00:00:06.000',
      '<c>今天我们来聊多 Agent 协作。</c>',
    ].join('\n')
    expect(parseVttOrSrtToTranscript(vtt)).toBe(
      '[00:00:01] 大家好，欢迎来到星语。\n[00:00:03] 今天我们来聊多 Agent 协作。',
    )

    const json3 = JSON.stringify({
      events: [
        { tStartMs: 2000, segs: [{ utf8: 'Hello ' }, { utf8: 'world' }] },
        { tStartMs: 65000, segs: [{ utf8: 'Second minute' }] },
      ],
    })
    expect(parseJson3ToTranscript(json3)).toBe('[00:02] Hello world\n[01:05] Second minute')

    const xml = '<transcript><text start="12.4">第一句 &amp; 测试</text></transcript>'
    expect(parseXmlCaptionsToTranscript(xml)).toBe('[00:12] 第一句 & 测试')
  })

  it('extracts audio for local ASR and visual keyframes from a real MP4 via host ffmpeg', async () => {
    const tools = await detectVideoTools(true)
    if (!tools.ffmpeg) return

    const tmpDir = mkdtempSync(join(tmpdir(), 'xingyu-vid-test-'))
    cleanups.push(() => rmSync(tmpDir, { recursive: true, force: true }))
    const mp4Path = join(tmpDir, 'sample.mp4')
    const gen = spawnSync(tools.ffmpeg, [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'color=c=blue:s=320x240:d=2',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest',
      mp4Path,
    ], { windowsHide: true })
    expect(gen.status).toBe(0)

    const asrCalls = []
    const mockVoiceService = {
      async transcribe({ buffer, mimeType }) {
        asrCalls.push({ size: buffer.length, mimeType })
        return { ok: true, text: '这是一段测试视频里的口播内容' }
      },
    }

    const result = await analyzeUploadedVideoFile(
      { fileName: 'sample.mp4', mimeType: 'video/mp4', buffer: readFileSync(mp4Path) },
      { voiceService: mockVoiceService },
    )
    expect(asrCalls.length).toBeGreaterThanOrEqual(1)
    expect(result.transcript).toContain('这是一段测试视频里的口播内容')
    expect(result.keyframes.length).toBeGreaterThanOrEqual(1)
    expect(result.keyframes[0].mimeType).toBe('image/jpeg')

    const section = buildVideosPromptSection([result])
    expect(section).toContain('sample.mp4')
    expect(section).toContain('这是一段测试视频里的口播内容')
    expect(section).toContain('关键帧')
  }, 20_000)

  it('injects parsed video transcript & keyframe into every targeted agent in standalone gateway', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'xingyu-vid-gw-'))
    cleanups.push(() => rmSync(tmpDir, { recursive: true, force: true }))

    const cliCalls = []
    const fakeFrame = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])
    const gateway = await createMobileGateway({
      host: '127.0.0.1',
      port: 0,
      standaloneMode: true,
      storePath: join(tmpDir, 'store.json'),
      token: 'video-test-token',
      voiceService: {
        status: async () => ({ ok: true, asr: { ready: true, engine: 'mock-asr' }, tts: { ready: true } }),
        transcribe: async () => ({ ok: true, text: '' }),
        synthesize: async () => ({ buffer: Buffer.alloc(0), mimeType: 'audio/wav', engine: 'mock' }),
        close: () => {},
      },
      videoAnalyzer: async ({ texts }) => {
        if (!extractVideoUrls(texts.join('\n')).length) return []
        return [{
          url: 'https://www.bilibili.com/video/BV1testVideo',
          platform: 'Bilibili',
          title: '星语架构讲解',
          author: '测试UP',
          durationSec: 125,
          method: 'yt-dlp 音轨 + 本地语音转写(ASR)',
          transcript: '[00:00] 大家好，本期视频介绍星语多模型聊天软件的核心原理。',
          keyframes: [{ fileName: 'video-cover.jpg', mimeType: 'image/jpeg', buffer: fakeFrame }],
        }]
      },
      runLocalCli: async (opts) => {
        cliCalls.push(opts)
        return { text: '我看完这个视频了', provider: 'mock-cli', model: 'mock' }
      },
      runHttpApi: async (opts) => {
        cliCalls.push(opts)
        return { text: 'API 看完视频了', provider: 'mock-api', model: 'mock' }
      },
    })
    cleanups.push(() => gateway.close())

    const base = `http://127.0.0.1:${gateway.port}`
    const headers = { Authorization: 'Bearer video-test-token', 'Content-Type': 'application/json' }

    const statusRes = await fetch(`${base}/v1/video/status`, { headers }).then(r => r.json())
    expect(statusRes.ok).toBe(true)
    expect(statusRes.tools).toHaveProperty('ffmpeg')
    expect(statusRes.tools).toHaveProperty('ytdlp')

    const chats = (await fetch(`${base}/v1/chats`, { headers }).then(r => r.json())).chats
    const group = chats[0]
    const targetIds = group.roles.slice(0, 2).map(r => r.id)

    const postRes = await fetch(`${base}/v1/chats/${encodeURIComponent(group.id)}/messages`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        clientMessageId: 'video-msg-1',
        text: '帮我总结这个视频的核心观点 https://www.bilibili.com/video/BV1testVideo',
        targetRoleIds: targetIds,
        mode: 'parallel',
      }),
    })
    expect(postRes.status).toBe(202)

    const deadline = Date.now() + 5000
    while (cliCalls.length < 2 && Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 40))
    }
    expect(cliCalls).toHaveLength(2)
    for (const call of cliCalls) {
      expect(call.prompt).toContain('星语架构讲解')
      expect(call.prompt).toContain('核心原理')
      expect(call.images.some(img => img.fileName === 'video-cover.jpg')).toBe(true)
    }
  })
})

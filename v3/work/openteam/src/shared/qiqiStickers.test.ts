import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { isQiqiStickerRole, parseQiqiStickerReply, qiqiStickerInstruction } from './qiqiStickers'
import {
  ROLE_STICKER_PACKS,
  nainaiGemSystemPromptSnippet,
  nainaiStickerInstruction,
  parseRoleStickerReply,
  resolveRoleStickerPack,
  rolePromptAlreadyHasStickerRule,
} from './roleStickers'

describe('琪琪 & 奈奈 local stickers', () => {
  it('parses only a standalone final line and preserves paragraph breaks', () => {
    expect(parseQiqiStickerReply('好开心！\r\n\r\n来抱抱。\r\n [[STICKER:heart]] \n')).toMatchObject({
      content: '好开心！\r\n\r\n来抱抱。', sticker: { id: 'heart', assetPath: 'stickers/qiqi/heart.png', mimeType: 'image/png' },
    })
    expect(parseQiqiStickerReply('[[STICKER:invite]]')).toMatchObject({ content: '', sticker: { id: 'invite' } })
    expect(parseQiqiStickerReply('文章里有 [[STICKER:heart]]')).toBeUndefined()
    expect(parseQiqiStickerReply('[[STICKER:heart]]\n正文')).toBeUndefined()
    expect(parseQiqiStickerReply('正文\n[[STICKER:../../private]]')).toEqual({ content: '正文', sticker: undefined })
  })

  it('limits Qiqi protocol helper to ChatGPT web role named 琪琪 while supporting 奈奈 on Gemini', () => {
    expect(isQiqiStickerRole({ name: '琪琪', chatSite: 'chatgpt' }, 'gemini')).toBe(true)
    expect(isQiqiStickerRole({ name: '琪琪' }, 'chatgpt')).toBe(true)
    expect(isQiqiStickerRole({ name: '琪琪', chatSite: 'gemini' }, 'chatgpt')).toBe(false)
    expect(isQiqiStickerRole({ name: '奈奈', chatSite: 'chatgpt' }, 'chatgpt')).toBe(false)
    expect(isQiqiStickerRole({ name: '琪琪', modelSource: 'external' }, 'chatgpt')).toBe(false)
    expect(qiqiStickerInstruction).toContain('[[STICKER:heart]]')

    expect(resolveRoleStickerPack({ name: '奈奈', chatSite: 'gemini' }, 'chatgpt')?.id).toBe('nainai')
    expect(resolveRoleStickerPack({ name: '奈奈' }, 'gemini')?.id).toBe('nainai')
    expect(resolveRoleStickerPack({ name: '奈奈', chatSite: 'chatgpt' }, 'gemini')).toBeUndefined()
    expect(resolveRoleStickerPack({ name: '奈奈', modelSource: 'external' }, 'gemini')).toBeUndefined()
    expect(ROLE_STICKER_PACKS.qiqi.stickers).toHaveLength(14)
    expect(ROLE_STICKER_PACKS.nainai.stickers).toHaveLength(51)
    expect(nainaiStickerInstruction).toContain('[[表情:情绪词]]')
    expect(nainaiStickerInstruction.length).toBeLessThanOrEqual(420)
    expect(nainaiGemSystemPromptSnippet).toContain('[[表情:情绪词]]')
  })

  it('supports expanded Qiqi & Nainai static stickers, Chinese emotion tags, and deterministic mood rotation', () => {
    const qiqi = ROLE_STICKER_PACKS.qiqi
    expect(parseRoleStickerReply('让我喝口茶看看戏～\n[[STICKER:sip]]', qiqi)).toMatchObject({
      content: '让我喝口茶看看戏～',
      sticker: { id: 'sip', name: '端茶淡定吃瓜', assetPath: 'stickers/qiqi/sip.png', mimeType: 'image/png' },
    })
    expect(parseRoleStickerReply('早点睡呀，晚安。\n[[表情:困困]]', qiqi)).toMatchObject({
      content: '早点睡呀，晚安。',
      sticker: { id: 'sleepy', name: '抱枕头困困', assetPath: 'stickers/qiqi/sleepy.png' },
    })
    expect(parseRoleStickerReply('干得漂亮！\n[[表情:夸夸]]', qiqi)).toMatchObject({
      content: '干得漂亮！',
      sticker: { id: 'pat', name: '温柔点赞夸夸' },
    })
    expect(parseRoleStickerReply('哼哼，早被我看穿啦。\n[[表情:坏笑]]', qiqi)).toMatchObject({
      content: '哼哼，早被我看穿啦。',
      sticker: { id: 'smug', name: '俏皮得意坏笑' },
    })

    const nainai = ROLE_STICKER_PACKS.nainai
    expect(parseRoleStickerReply('今天也辛苦啦～\n\n过来让我蹭蹭！\n[[表情：贴贴♡]]', nainai)).toMatchObject({
      content: '今天也辛苦啦～\n\n过来让我蹭蹭！',
      sticker: { id: 'snuggle', name: '抱尾巴幸福贴贴', assetPath: 'stickers/nainai/snuggle.png', mimeType: 'image/png' },
    })
    expect(parseRoleStickerReply('我才没有生气呢\n[[表情:小本本]]', nainai)).toMatchObject({
      content: '我才没有生气呢',
      sticker: { id: 'hmph', name: '抱臂气鼓鼓哼' },
    })
    expect(parseRoleStickerReply('真的假的\n`[[表情:!?]]`', nainai)).toMatchObject({
      content: '真的假的',
      sticker: { id: 'shock', name: '异色瞳震惊呆住' },
    })
    expect(parseRoleStickerReply('[[表情：暗中观察]]', nainai)).toMatchObject({
      content: '',
      sticker: { id: 'peek', name: '墙边探头在吗' },
    })
    expect(parseRoleStickerReply('宵夜时间到！\n[[表情:鲷鱼烧]]', nainai)).toMatchObject({
      content: '宵夜时间到！',
      sticker: { id: 'snack', name: '吃鲷鱼烧偷笑' },
    })
    expect(parseRoleStickerReply('哈哈哈笑死我了！\n[[表情:大笑]]', nainai)).toMatchObject({
      content: '哈哈哈笑死我了！',
      sticker: { id: 'laugh', name: '捧腹开心大笑', assetPath: 'stickers/nainai/laugh.png' },
    })
    expect(parseRoleStickerReply('加班到灵魂出窍了…\n[[表情:累瘫]]', nainai)).toMatchObject({
      content: '加班到灵魂出窍了…',
      sticker: { id: 'tired', name: '累瘫灵魂出窍' },
    })
    expect(parseRoleStickerReply('包在我身上！\n[[表情:OK]]', nainai)).toMatchObject({
      content: '包在我身上！',
      sticker: { id: 'ok', name: '元气比OK没问题' },
    })

    // Deterministic rotation on broad mood words (idempotent for same message/resync, rotates across distinct messages)
    const happyIds = new Set<string>()
    for (let index = 0; index < 20; index += 1) {
      const parsed = parseRoleStickerReply(`太好啦第 ${index} 次庆祝！\n[[表情:开心]]`, nainai)
      expect(parsed?.sticker?.id).toBeDefined()
      if (parsed?.sticker) happyIds.add(parsed.sticker.id)
      // Same text resync must return identical sticker
      expect(parseRoleStickerReply(`太好啦第 ${index} 次庆祝！\n[[表情:开心]]`, nainai)?.sticker?.id).toBe(parsed?.sticker?.id)
    }
    expect(happyIds.size).toBeGreaterThan(1)
  })

  it('verifies every Qiqi and Nainai sticker asset exists on disk as a real RGBA PNG (colorType 6)', async () => {
    const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    for (const pack of Object.values(ROLE_STICKER_PACKS)) {
      for (const sticker of pack.stickers) {
        expect(sticker.mimeType).toBe('image/png')
        const bytes = await readFile(resolve(process.cwd(), 'public', sticker.assetPath))
        expect(bytes.subarray(0, 8).equals(pngSig)).toBe(true)
        // PNG IHDR color type at byte 25 must be 6 (Truecolor with alpha)
        expect(bytes[25]).toBe(6)
      }
    }
  })

  it('detects when a role persona already embeds the sticker rule for zero-tail Gem mode', () => {
    expect(rolePromptAlreadyHasStickerRule({ systemPrompt: '你是奈奈' })).toBe(false)
    expect(rolePromptAlreadyHasStickerRule({ systemPrompt: nainaiGemSystemPromptSnippet })).toBe(true)
  })
})

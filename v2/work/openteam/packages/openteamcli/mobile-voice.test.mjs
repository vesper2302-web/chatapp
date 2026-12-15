import { expect, it, vi } from 'vitest'
import { createMobileVoice, spokenText } from './mobile-voice.mjs'

const chat = 'room'
const role = { id: 'g', site: 'chatgpt' }
const reply = { id: 'm', roleId: 'g', sourceMessageId: 'u', type: 'assistant', status: 'received', content: '琪琪：你好呀（摇尾巴）' }
const streamedWave = Buffer.from('52494646ffffffff57415645666d74201000000001000100c05d000080bb00000200100064617461ffffffff01000200', 'hex')
const waveResponse = () => new Response(streamedWave, { headers: { 'Content-Type': 'audio/wav' } })

it('reads dialogue without changing the source message', () => {
  expect(spokenText('琪琪：你好呀（摇尾巴） [看看](https://example.org)\n```js\nconsole.log(1)\n```')).toBe('你好呀 看看')
  expect(reply.content).toBe('琪琪：你好呀（摇尾巴）')
})

it('lets a one-shot request override the off setting without selecting more replies', () => {
  const voice = createMobileVoice()
  expect(voice.shouldSelect(chat, reply, role)).toBe(false)
  voice.request(chat, 'u', ['g'])
  expect(voice.shouldSelect(chat, reply, role)).toBe(true)
  expect(voice.shouldSelect(chat, { ...reply, id: 'again' }, role)).toBe(false)
})

it('deduplicates the same synthesis and uses the assigned local voice', async () => {
  const fetchAudio = vi.fn(async () => waveResponse())
  const voice = createMobileVoice({ fetchAudio })
  const [first, second] = await Promise.all([voice.speak(chat, reply, role), voice.speak(chat, reply, role)])
  expect(first).toEqual(second)
  expect(first.readUInt32LE(4)).toBe(first.length - 8)
  expect(first.readUInt32LE(40)).toBe(first.length - 44)
  expect(first.subarray(44)).toEqual(streamedWave.subarray(44))
  expect(fetchAudio).toHaveBeenCalledTimes(1)
  const [url, request] = fetchAudio.mock.calls[0]
  expect(url).toBe('http://127.0.0.1:8137/v1/audio/speech')
  expect(JSON.parse(request.body)).toMatchObject({ input: '你好呀', voice: 'xingyu-qiqi', response_format: 'wav' })
})

it('rejects errors and allows a later retry', async () => {
  const fetchAudio = vi.fn().mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(waveResponse())
  const voice = createMobileVoice({ fetchAudio })
  await expect(voice.speak(chat, reply, role)).rejects.toThrow('voice_unavailable')
  await expect(voice.speak(chat, reply, role)).resolves.toMatchObject({ length: streamedWave.length })
})

it('leaves displayed text in place during manual synthesis and returns to it if replay fails after eviction', async () => {
  const fetchAudio = vi.fn(async () => waveResponse())
  const voice = createMobileVoice({ fetchAudio })
  const audio = voice.play(chat, reply, role)
  expect(voice.presentation(chat, reply)).toBeUndefined()
  await audio
  expect(voice.presentation(chat, reply).state).toBe('ready')
  for (let index = 0; index < 30; index++) await voice.speak(chat, { ...reply, id: 'other-' + index }, role)
  fetchAudio.mockRejectedValueOnce(new Error('offline'))
  await expect(voice.play(chat, reply, role)).rejects.toThrow('voice_unavailable')
  expect(voice.presentation(chat, reply)).toMatchObject({ state: 'failed', explicit: false })
})

it('only selects one eligible short reply per round in occasional mode', async () => {
  const random = vi.fn().mockReturnValueOnce(0.8).mockReturnValue(0.1)
  const voice = createMobileVoice({ random })
  const short = { ...reply, content: '今天过得好吗？' }
  await voice.setMode(chat, 'g', 'sometimes')
  await voice.setMode(chat, 'gem', 'sometimes')
  expect(voice.shouldSelect(chat, { ...short, content: '（微笑）' }, role)).toBe(false)
  expect(voice.shouldSelect(chat, short, role)).toBe(false)
  const other = { ...short, id: 'gem-reply', roleId: 'gem' }
  expect(voice.shouldSelect(chat, other, { id: 'gem', site: 'gemini' })).toBe(true)
  expect(voice.shouldSelect(chat, short, role)).toBe(false)
  expect(random).toHaveBeenCalledTimes(2)
})

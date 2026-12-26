import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const desktopHtml = readFileSync(fileURLToPath(new URL('../../../../desktop-app/renderer/index.html', import.meta.url)), 'utf8')
const desktopJs = readFileSync(fileURLToPath(new URL('../../../../desktop-app/renderer/app.js', import.meta.url)), 'utf8')
const desktopCss = readFileSync(fileURLToPath(new URL('../../../../desktop-app/renderer/styles.css', import.meta.url)), 'utf8')
const mobileHtml = readFileSync(fileURLToPath(new URL('./mobile-web/index.html', import.meta.url)), 'utf8')
const mobileJs = readFileSync(fileURLToPath(new URL('./mobile-web/app.js', import.meta.url)), 'utf8')
const mobileCss = readFileSync(fileURLToPath(new URL('./mobile-web/styles.css', import.meta.url)), 'utf8')

describe('Xingyu v3.22 Smart @Role Mention Autocomplete & TTS Playback Speed Parity', () => {
  it('wires Desktop and Mobile/iPad @mention popups and persistent TTS playback speed controls', () => {
    // Desktop markup, JS, CSS parity
    expect(desktopHtml).toContain('id="mentionPopup"')
    expect(desktopHtml).toContain('id="btnTtsSpeed"')
    expect(desktopJs).toContain('const TTS_SPEEDS = [0.8, 1.0, 1.25, 1.5, 2.0]')
    expect(desktopJs).toContain('activeAudio.playbackRate = state.ttsRate')
    expect(desktopJs).toContain('function updateMentionSuggestions()')
    expect(desktopJs).toContain('function applyMentionSelection(idx)')
    expect(desktopCss).toContain('.mention-popup')

    // Mobile/iPad markup, JS, CSS parity
    expect(mobileHtml).toContain('id="mobileMentionPopup"')
    expect(mobileHtml).toContain('id="ttsSpeedPills"')
    expect(mobileHtml).toContain('data-tts-speed="1.5"')
    expect(mobileJs).toContain('const MOBILE_TTS_SPEEDS = [0.8, 1, 1.25, 1.5, 2]')
    expect(mobileJs).toContain('player.playbackRate = mobileTtsRate')
    expect(mobileJs).toContain('if (source.playbackRate) source.playbackRate.value = mobileTtsRate')
    expect(mobileJs).toContain('updateMobileMention')
    expect(mobileCss).toContain('.mobile-mention-popup')
  })

  it('matches @mention regex cleanly across Chinese, English, start-of-line, and mid-sentence boundaries', () => {
    const re = /(?:^|\s)@([^\s@]{0,24})$/
    expect('@'.match(re)?.[1]).toBe('')
    expect('@ge'.match(re)?.[1]).toBe('ge')
    expect('帮我看一下 @深蓝'.match(re)?.[1]).toBe('深蓝')
    expect('email@example.com'.match(re)).toBeNull()
    expect('@GPT 已经完成'.match(re)).toBeNull()
  })
})

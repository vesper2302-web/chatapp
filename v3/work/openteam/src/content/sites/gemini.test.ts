// @vitest-environment jsdom

import { describe, expect, it, vi } from 'vitest'
import { createGeminiAdapter, findGeminiRelayAnswer } from './gemini'

describe('Gemini site adapter', () => {
  it('reads unstyled reply IDs but never the prompt or hidden thoughts', () => {
    document.body.innerHTML = `<section id="user-query-content-0"><message-content>prompt</message-content></section>
      <model-thoughts><div id="model-response-message-contentr_x">thought</div></model-thoughts>
      <div id="model-response-message-contentr_1"><p>真的回答</p></div>`
    expect(createGeminiAdapter().getAllAssistantReplies()).toEqual(['真的回答'])
  })

  it('pairs only a unique answered relay turn, even with a later pending echo', () => {
    const turn = '<div id="user-query-content-0">我：这是第一轮问题<p>琪琪：先答</p></div><div id="model-response-message-contentr_1">第一条回答</div>'
    document.body.innerHTML = turn + '<div id="user-query-content-1">我：这是第二轮问题</div><div id="model-response-message-contentr_2">第二条回答</div><div id="user-query-content-undefined">我：这是第二轮问题</div>'
    expect(findGeminiRelayAnswer('这是第一轮问题')?.textContent).toBe('第一条回答')
    expect(findGeminiRelayAnswer('这是第二轮问题')?.textContent).toBe('第二条回答')
    expect(findGeminiRelayAnswer('这是第三轮问题')).toBeUndefined()
    document.body.insertAdjacentHTML('beforeend', turn.replace('content-0','content-3'))
    expect(findGeminiRelayAnswer('这是第一轮问题')).toBeUndefined()
  })

  it('finds a clickable generated image and ignores reply icons and avatars', () => {
    document.body.innerHTML = `<model-response><message-content>
      <img class="profile-avatar" src="https://lh3.googleusercontent.com/avatar" />
      <single-image><div role="button"><img alt="生成图" data-src="https://lh3.googleusercontent.com/generated" /></div></single-image>
      <button><img src="https://lh3.googleusercontent.com/icon" width="24" height="24" /></button>
    </message-content></model-response>`
    const adapter = createGeminiAdapter()
    expect(adapter.readResponseImages?.(document.querySelector('message-content')!)).toEqual([
      { sourceUrl: 'https://lh3.googleusercontent.com/generated', alt: '生成图' },
    ])
  })

  it('extracts Gemini conversation ids and normalized safe urls', () => {
    const adapter = createGeminiAdapter({ href: 'https://gemini.google.com/app/abc-123?hl=en' })

    expect(adapter.getConversationSnapshot()).toEqual({
      conversationId: 'abc-123',
      conversationUrl: 'https://gemini.google.com/app/abc-123?hl=en',
    })
  })

  it('does not report non-Gemini urls', () => {
    const adapter = createGeminiAdapter({ href: 'https://example.com/app/abc-123' })

    expect(adapter.getConversationSnapshot()).toEqual({
      conversationId: undefined,
      conversationUrl: undefined,
    })
  })

  it('writes prompt text into Gemini contenteditable editors', async () => {
    document.body.innerHTML = '<rich-textarea><div contenteditable="true"><p><br></p></div></rich-textarea>'
    const editor = document.querySelector<HTMLElement>('[contenteditable="true"]')!
    const inputListener = vi.fn()
    editor.addEventListener('input', inputListener)

    await createGeminiAdapter().fillAndSend('你好', false)

    expect(editor.textContent).toBe('你好')
    expect(editor.querySelector('hello')).toBeNull()
    expect(inputListener).toHaveBeenCalledTimes(1)
  })

  it('waits for a clickable send button before clicking', async () => {
    document.body.innerHTML = `
      <rich-textarea><div contenteditable="true"></div></rich-textarea>
      <button class="send-button" aria-label="Send" disabled>Send</button>
    `
    const button = document.querySelector<HTMLButtonElement>('button')!
    const clickListener = vi.fn()
    button.addEventListener('click', clickListener)
    window.setTimeout(() => {
      button.disabled = false
    }, 20)

    await createGeminiAdapter({ inputTimeoutMs: 250 }).fillAndSend('hello', true)

    expect(clickListener).toHaveBeenCalledTimes(1)
  })

  it('uses a later clickable Gemini send button when the first match stays disabled', async () => {
    document.body.innerHTML = `
      <rich-textarea><div contenteditable="true"></div></rich-textarea>
      <button class="send-button" aria-label="Send" disabled>Old Send</button>
      <button class="send-button" aria-label="Send">Live Send</button>
    `
    const buttons = [...document.querySelectorAll<HTMLButtonElement>('button')]
    const clickListener = vi.fn()
    buttons[1]?.addEventListener('click', clickListener)

    await createGeminiAdapter({ inputTimeoutMs: 250 }).fillAndSend('hello', true)

    expect(clickListener).toHaveBeenCalledTimes(1)
  })

  it('falls back to one Enter when Gemini clears the editor asynchronously', async () => {
    document.body.innerHTML = '<rich-textarea><div contenteditable="true"></div></rich-textarea>'
    const editor = document.querySelector<HTMLElement>('[contenteditable="true"]')!
    const keydownListener = vi.fn((event: KeyboardEvent) => {
      if (event.key === 'Enter') window.setTimeout(() => { editor.innerHTML = '<p><br></p>' }, 30)
    })
    const keypressListener = vi.fn()
    editor.addEventListener('keydown', keydownListener)
    editor.addEventListener('keypress', keypressListener)

    await createGeminiAdapter({ inputTimeoutMs: 50 }).fillAndSend('hello', true)

    expect(keydownListener).toHaveBeenCalledTimes(1)
    expect(keydownListener.mock.calls[0]?.[0]?.key).toBe('Enter')
    expect(keydownListener.mock.calls[0]?.[0]?.metaKey).toBe(false)
    expect(keypressListener).not.toHaveBeenCalled()
  })

  it('rejects an unhandled keyboard fallback when the prompt remains in the composer', async () => {
    document.body.innerHTML = '<rich-textarea><div contenteditable="true"></div></rich-textarea>'

    await expect(createGeminiAdapter({ inputTimeoutMs: 50 }).fillAndSend('hello')).rejects.toThrow('delivery_unknown')
    expect(document.querySelector('rich-textarea')?.textContent).toBe('hello')
  })

  it('ignores hidden and stop controls even when they match the send selector', async () => {
    document.body.innerHTML = `
      <rich-textarea><div class="ql-editor" contenteditable="true"></div></rich-textarea>
      <button class="send-button" aria-label="Stop generating">Stop</button>
      <button data-test-id="send-button" title="停止生成">Stop</button>
      <button data-test-id="send-button" hidden>Hidden send</button>
      <button data-test-id="send-button">Send</button>
    `
    const clicks = [...document.querySelectorAll('button')].map(button => {
      const click = vi.fn()
      button.addEventListener('click', click)
      return click
    })
    const editor = document.querySelector('.ql-editor')!
    await createGeminiAdapter({ inputTimeoutMs: 250 }).fillAndSend('我：问题\n\n琪琪：回复')
    expect(editor.innerHTML).toBe('<p>我：问题</p><p><br></p><p>琪琪：回复</p>')
    expect(clicks.map(click => click.mock.calls.length)).toEqual([0, 0, 0, 1])
  })

  it('does not press Enter or click stop while Gemini is already generating', async () => {
    document.body.innerHTML = `
      <rich-textarea><div class="ql-editor" contenteditable="true"></div></rich-textarea>
      <button class="send-button stop-button" aria-label="Stop generating">Stop</button>
    `
    const editor = document.querySelector('.ql-editor')!
    const stop = document.querySelector('button')!
    vi.spyOn(stop, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList)
    const keydown = vi.fn()
    const click = vi.fn()
    editor.addEventListener('keydown', keydown)
    stop.addEventListener('click', click)
    await expect(createGeminiAdapter({ inputTimeoutMs: 50 }).fillAndSend('hello')).rejects.toThrow('Gemini 发送按钮暂不可用')
    expect(keydown).not.toHaveBeenCalled()
    expect(click).not.toHaveBeenCalled()
  })

  it('reads assistant replies from deepest Gemini response containers', () => {
    document.body.innerHTML = `
      <model-response>
        <message-content>第一段 <button>copy</button><span aria-hidden="true">hidden</span><p>第二段</p></message-content>
      </model-response>
    `

    expect(createGeminiAdapter().getAllAssistantReplies()).toEqual(['第一段\n第二段'])
  })

  it('uses the Gemini copy action to read markdown replies and restores the clipboard', async () => {
    let clipboardText = '用户原来的剪贴板'
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        readText: vi.fn(async () => clipboardText),
        writeText: vi.fn(async (text: string) => {
          clipboardText = text
        }),
      },
    })
    document.body.innerHTML = `
      <model-response>
        <message-content>
          <p>标题</p>
          <pre><code>const answer = 42</code></pre>
        </message-content>
        <message-actions>
          <copy-button>
            <button aria-label="复制" data-test-id="copy-button">复制</button>
          </copy-button>
        </message-actions>
      </model-response>
    `
    document.querySelector<HTMLButtonElement>('[data-test-id="copy-button"]')?.addEventListener('click', () => {
      clipboardText = '标题\n\n```ts\nconst answer = 42\n```'
    })
    const response = document.querySelector('message-content')!

    const copied = await createGeminiAdapter({ clipboardPollMs: 5, clipboardTimeoutMs: 50 }).readResponseTextFromCopy?.(response)

    expect(copied).toBe('标题\n\n```ts\nconst answer = 42\n```')
    expect(clipboardText).toBe('用户原来的剪贴板')
  })

  it('converts Gemini reply DOM to markdown when copy output is unavailable', () => {
    document.body.innerHTML = `
      <model-response>
        <message-content>
          <h2>方案</h2>
          <p><strong>结论</strong>：可以做</p>
          <ul><li>先做复制</li><li>再做兜底</li></ul>
          <pre><code>const ok = true</code></pre>
        </message-content>
      </model-response>
    `
    const response = document.querySelector('message-content')!

    expect(createGeminiAdapter().readResponseMarkdown?.(response)).toBe('## 方案\n\n**结论**：可以做\n\n- 先做复制\n- 再做兜底\n\n```\nconst ok = true\n```')
  })

  it('extracts generated images from Gemini response containers', () => {
    document.body.innerHTML = `
      <model-response>
        <message-content>
          <p>这里是图片结果。</p>
          <img
            alt="生成图片：产品草图"
            width="1024"
            height="768"
            src="https://lh3.googleusercontent.com/generated-image=s2048"
          >
          <img
            alt="外部跟踪图"
            width="1"
            height="1"
            src="https://example.com/tracker.png"
          >
        </message-content>
        <message-actions>
          <button><img alt="复制图标" src="https://lh3.googleusercontent.com/icon=s24"></button>
        </message-actions>
      </model-response>
    `
    const response = document.querySelector('message-content')!

    expect(createGeminiAdapter().readResponseImages?.(response)).toEqual([{
      sourceUrl: 'https://lh3.googleusercontent.com/generated-image=s2048',
      alt: '生成图片：产品草图',
      width: 1024,
      height: 768,
    }])
  })

  it('captures sibling generated-image inside aria-hidden button and prioritizes it in diagnostics over sparkle/avatar', () => {
    document.body.innerHTML = `
      <main>
        <img width="150" height="150" src="https://www.gstatic.com/lamda/images/gemini_sparkle_aurora_v1.svg" />
        <img width="96" height="96" src="https://lh3.googleusercontent.com/a/ACg8ocAvatar" />
        <model-response>
          <message-content>
            <div class="markdown" id="model-response-message-contentr_3"><p>画好啦喵～</p></div>
          </message-content>
          <generated-image>
            <single-image>
              <button type="button" aria-label="展开图片">
                <img aria-hidden="true" width="1024" height="1024" alt="生成图片" src="https://lh3.googleusercontent.com/gg-dl/new-cat-art=s1024" />
              </button>
            </single-image>
          </generated-image>
        </model-response>
      </main>
    `

    const adapter = createGeminiAdapter({ href: 'https://gemini.google.com/app/test-img' })
    const markdown = document.querySelector('#model-response-message-contentr_3')!
    expect(adapter.readResponseImages?.(markdown)).toEqual([{
      sourceUrl: 'https://lh3.googleusercontent.com/gg-dl/new-cat-art=s1024',
      alt: '生成图片',
      width: 1024,
      height: 1024,
    }])

    const diag = adapter.collectReplyDiagnostics?.() ?? ''
    expect(diag).toContain('lh3.googleusercontent.com/gg-dl/new-cat-art=s1024')
    expect(diag).not.toContain('gemini_sparkle_aurora')
    expect(diag).not.toContain('ACg8ocAvatar')
  })

  it('captures blob generated-image even when response wrapper class contains avatar', () => {
    document.body.innerHTML = `
      <main>
        <div class="conversation-container">
          <model-response class="response-with-avatar">
            <div class="response-container-with-avatar">
              <message-content><div class="markdown" id="model-response-message-contentr_11"></div></message-content>
              <generated-image>
                <single-image>
                  <img width="1376" height="768" src="blob:https://gemini.google.com/abc-123" />
                </single-image>
              </generated-image>
            </div>
          </model-response>
        </div>
      </main>
    `

    const adapter = createGeminiAdapter({ href: 'https://gemini.google.com/app/test-blob' })
    const markdown = document.querySelector('#model-response-message-contentr_11')!
    expect(adapter.readResponseImages?.(markdown)).toEqual([{
      sourceUrl: 'blob:https://gemini.google.com/abc-123',
      width: 1376,
      height: 768,
    }])
  })

  it('treats Gemini image-creation status placeholder as generating and empty text', () => {
    document.body.innerHTML = `
      <main>
        <model-response>
          <message-content><div class="markdown"><p>正在创建您的图片</p></div></message-content>
        </model-response>
      </main>
    `
    const adapter = createGeminiAdapter({ href: 'https://gemini.google.com/app/test-status' })
    const container = adapter.getResponseContainers()[0]
    expect(adapter.readResponseText(container)).toBe('')
    expect(adapter.isGenerating()).toBe(true)
  })
})

// @vitest-environment jsdom

import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createChatGptAdapter } from './chatgpt'
import { createGeminiAdapter } from './gemini'
import { attachImagesToSite } from './imageUpload'

const image = { name: 'screenshot.png', mimeType: 'image/png', dataBase64: 'AQID' }

class Transfer {
  files: File[] = []
  items = { add: (file: File) => this.files.push(file) }
}

class Paste extends Event {
  clipboardData: Transfer
  constructor(type: string, options: EventInit & { clipboardData: Transfer }) {
    super(type, options)
    this.clipboardData = options.clipboardData
  }
}

class Drop extends Event {
  dataTransfer: Transfer
  constructor(type: string, options: EventInit & { dataTransfer: Transfer }) {
    super(type, options)
    this.dataTransfer = options.dataTransfer
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('DataTransfer', Transfer)
  vi.stubGlobal('ClipboardEvent', Paste)
  vi.stubGlobal('DragEvent', Drop)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('uses the ChatGPT file input and sends a pure image only after upload completes', async () => {
  document.body.innerHTML = `<form data-type="unified-composer">
    <div id="prompt-textarea" contenteditable="true"></div><input type="file" multiple />
    <button type="button" data-testid="send-button" disabled>Send</button>
  </form>`
  const form = document.querySelector('form')!
  const fileInput = form.querySelector('input')!
  const send = form.querySelector('button')!
  Object.defineProperty(fileInput, 'files', { writable: true, value: [] })
  const clicked = vi.fn()
  const pasted = vi.fn()
  fileInput.addEventListener('change', () => {
    expect(fileInput.files?.[0]).toMatchObject({ name: image.name, type: image.mimeType, size: 3 })
    form.insertAdjacentHTML('beforeend', '<span data-testid="file-preview"></span>')
    setTimeout(() => { send.disabled = false }, 12_000)
  })
  form.addEventListener('paste', pasted)
  send.addEventListener('click', clicked)
  const sent = createChatGptAdapter().fillAndSend('', true, [image])
  await vi.advanceTimersByTimeAsync(10_000)
  expect(clicked).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(2500)
  await sent
  expect(clicked).toHaveBeenCalledTimes(1)
  expect(pasted).not.toHaveBeenCalled()
})

it('pastes multiple Gemini images into the editor and sends once the button is ready', async () => {
  document.body.innerHTML = `<input-area-v2><rich-textarea><div contenteditable="true"></div></rich-textarea>
    <input type="file" multiple /><button class="send-button" aria-label="Send" disabled>Send</button></input-area-v2>`
  const composer = document.querySelector('input-area-v2')!
  const editor = composer.querySelector('[contenteditable]')!
  const send = composer.querySelector('button')!
  const clicked = vi.fn()
  const changed = vi.fn()
  composer.querySelector('input')!.addEventListener('change', changed)
  editor.addEventListener('paste', event => {
    const files = (event as Paste).clipboardData.files
    expect(files.map(file => file.name)).toEqual(['screenshot.png', 'two.png'])
    composer.insertAdjacentHTML('beforeend', '<file-preview></file-preview><file-preview></file-preview>')
    send.disabled = false
  })
  send.addEventListener('click', clicked)
  const sent = createGeminiAdapter().fillAndSend('', true, [image, { ...image, name: 'two.png' }])
  await vi.advanceTimersByTimeAsync(300)
  await sent
  expect(clicked).toHaveBeenCalledTimes(1)
  expect(changed).not.toHaveBeenCalled()
})

it('falls back from unhandled paste to drop when no file input is available', async () => {
  document.body.innerHTML = '<form><div contenteditable="true"></div></form>'
  const form = document.querySelector('form')!
  const editor = form.querySelector<HTMLElement>('div')!
  const pasted = vi.fn()
  const dropped = vi.fn((event: Event) => {
    expect((event as Drop).dataTransfer.files[0]).toMatchObject({ name: image.name, size: 3 })
    form.insertAdjacentHTML('beforeend', '<img src="blob:preview">')
  })
  editor.addEventListener('paste', pasted)
  editor.addEventListener('drop', dropped)
  const attaching = attachImagesToSite('chatgpt', editor, [image])
  await vi.advanceTimersByTimeAsync(1800)
  await attaching
  expect(pasted).toHaveBeenCalledTimes(1)
  expect(dropped).toHaveBeenCalledTimes(1)
})

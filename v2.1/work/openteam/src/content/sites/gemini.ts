import type { ReplyImageSource } from '../../group/types'
import type { ChatSiteAdapter, ConversationSnapshot } from './types'
import { keepDeepestResponseContainers } from '../responseContainers'
import { readResponseTextFromCopyAction, findClickableCopyButton } from './clipboardCopy'
import { matchesEditorText, readEditorText, setContentEditableText } from './contentEditable'
import { extractMarkdownFromDom } from './domMarkdown'
import { describeElement, extractCleanTextFromDom, findClosestMatchingAncestor } from './domText'
import { isClickableButton, waitForClickableButton, waitForElement } from './waitForElement'
import { attachImagesToSite, IMAGE_UPLOAD_TIMEOUT_MS } from './imageUpload'
import type { PromptImage } from '../../shared/promptImages'

const GEMINI_ORIGIN = 'https://gemini.google.com'
const GEMINI_HOME_URL = `${GEMINI_ORIGIN}/`
const GEMINI_APP_PREFIX = '/app/'
const DEFAULT_INPUT_TIMEOUT_MS = 9000
const DEFAULT_CLIPBOARD_TIMEOUT_MS = 900
const DEFAULT_CLIPBOARD_POLL_MS = 40
const KEYBOARD_SUBMIT_CONFIRM_MS = 1000

const GEMINI_SELECTORS = {
  editor: 'div.ql-editor[contenteditable="true"], rich-textarea div[contenteditable="true"]',
  sendButton:
    'button[data-test-id="send-button"], button[data-testid="send-button"], button.send-button, button[aria-label="Send" i], button[aria-label^="Send message" i], button[aria-label^="发送消息"], button[aria-label="发送"], button[title="Send message" i]',
  response: 'model-response, .model-response-text, message-content, [data-message-author-role="assistant"], [id^="model-response-message-content"]',
  copyButton:
    'button[data-test-id="copy-button"], copy-button button, button[mattooltip="复制回答"], button[aria-label="复制"], button[aria-label*="Copy"], button[aria-label*="复制"]',
  turn: 'model-response',
  image: 'img[src], img[srcset], img[data-src]',
}

const SKIP_TAGS = new Set([
  'MAT-ICON',
  'SCRIPT',
  'STYLE',
  'BUTTON',
  'MS-THOUGHT-CHUNK',
  'MODEL-THOUGHTS',
  'MESSAGE-ACTIONS',
  'MAT-EXPANSION-PANEL-HEADER',
])

interface GeminiAdapterOptions {
  href?: string
  inputTimeoutMs?: number
  clipboardTimeoutMs?: number
  clipboardPollMs?: number
}

export function createGeminiAdapter(options: GeminiAdapterOptions = {}): ChatSiteAdapter {
  const inputTimeoutMs = options.inputTimeoutMs ?? DEFAULT_INPUT_TIMEOUT_MS
  const clipboardTimeoutMs = options.clipboardTimeoutMs ?? DEFAULT_CLIPBOARD_TIMEOUT_MS
  const clipboardPollMs = options.clipboardPollMs ?? DEFAULT_CLIPBOARD_POLL_MS

  function currentHref(): string {
    return options.href ?? location.href
  }

  function getConversationSnapshot(): ConversationSnapshot {
    return getGeminiConversationLocation(currentHref())
  }

  function getConversationId(): string {
    return getConversationSnapshot().conversationId || '__default__'
  }

  function getResponseContainers(): Element[] {
    const containers = [...document.querySelectorAll(GEMINI_SELECTORS.response)].filter(isGeminiResponse)
    const set = new Set<Element>(containers)
    for (const imgCard of document.querySelectorAll('generated-image, single-image, [class*="generated-image"]')) {
      if (!isGeminiResponse(imgCard)) continue
      if (containers.some(existing => existing.contains(imgCard))) continue
      if (extractResponseImages(imgCard).length > 0) set.add(imgCard)
    }
    return [...set]
  }

  function getAllAssistantReplies(): string[] {
    return keepDeepestResponseContainers(getResponseContainers()).map(container => extractCleanText(container)).filter(Boolean)
  }

  async function fillAndSend(content: string, autoSend = true, images: PromptImage[] = []): Promise<void> {
    const editor = await waitForElement(GEMINI_SELECTORS.editor, inputTimeoutMs)

    setContentEditableText(editor, content)
    if ((content.trim() || !images.length) && !matchesEditorText(editor, content)) {
      throw new Error('Gemini editor did not accept the prompt text')
    }

    if (images.length) await attachImagesToSite('gemini', editor, images)
    if (!autoSend) return

    const sendUnavailable = 'Gemini 发送按钮暂不可用，请稍后重试'
    const sendButton = await waitForClickableButton(
      GEMINI_SELECTORS.sendButton, images.length ? IMAGE_UPLOAD_TIMEOUT_MS : inputTimeoutMs, sendUnavailable, isGeminiSendButton,
    ).catch(() => undefined)
    if (sendButton && isClickableButton(sendButton) && isGeminiSendButton(sendButton)) {
      sendButton.click()
      return
    }
    if (images.length || !editor.isConnected || !matchesEditorText(editor, content) || isGeminiGenerating()) throw new Error(sendUnavailable)
    await tryKeyboardSubmit(editor)
  }

  return {
    id: 'gemini',
    getConversationSnapshot,
    getConversationId,
    getResponseContainers,
    getResponseContainerId: element => element.closest('[id^="model-response-message-content"]')?.id || undefined,
    getAllAssistantReplies,
    readResponseText: extractCleanText,
    readResponseImages: extractResponseImages,
    readResponseTextFromCopy: node => readResponseTextFromCopy(node, clipboardTimeoutMs, clipboardPollMs),
    readResponseMarkdown: extractMarkdownFromDom,
    findResponseContainer,
    isGenerating: isGeminiGenerating,
    stopGenerating: stopGeminiGenerating,
    fillAndSend,
    hasComposer: () => Boolean(document.querySelector(GEMINI_SELECTORS.editor)),
    checkStatus: () => ({
      status: isGeminiGenerating() ? 'generating' : document.querySelector(GEMINI_SELECTORS.editor) ? 'ready' : 'error',
      timestamp: Date.now(),
    }),
    collectPromptDiagnostics,
    collectReplyDiagnostics() {
      const count = (selector: string) => document.querySelectorAll(selector).length
      const containers = getResponseContainers()
      const latest = containers[containers.length - 1]
      const latestImgs = latest ? extractResponseImages(latest).length : 0
      const latestModelResp = [...document.querySelectorAll('model-response')].pop()
      const genImgNodes = [...document.querySelectorAll<HTMLImageElement>('generated-image img, single-image img, [class*="generated-image"] img')]
      const otherImgNodes = [...document.querySelectorAll<HTMLImageElement>('model-response img, main img')]
        .filter(img => !genImgNodes.includes(img) && !isGeminiChromeOrAvatarImage(img))
      const prioritized = [...genImgNodes, ...otherImgNodes]
      const imgList = prioritized.slice(-6).map(img => {
        const raw = img.currentSrc || img.src || img.dataset.src || ''
        let brief = raw.slice(0, 40)
        try {
          const parsed = new URL(raw, location.href)
          brief = parsed.protocol === 'https:' ? `${parsed.hostname}${parsed.pathname.slice(0, 40)}` : raw.slice(0, 38)
        } catch {}
        const inGen = Boolean(img.closest('generated-image, single-image, [class*="generated-image"]')) ? 1 : 0
        const inLatest = Boolean(latestModelResp && latestModelResp.contains(img)) ? 1 : 0
        const rej = diagnoseGeminiImageRejection(img)
        return `${brief}(${img.naturalWidth || img.width}x${img.naturalHeight || img.height},g=${inGen},mr=${inLatest},rej=${rej})`
      }).join('; ')
      return `Gemini DOM: responses=${count('model-response')} genImgs=${count('generated-image, single-image')} genImgTags=${genImgNodes.length} latestImgs=${latestImgs} imgs=${count('model-response img, main img')}${imgList ? `[${imgList}]` : ''} containers=${containers.length} textLength=${latest ? extractCleanText(latest).length : 0}`
    },
  }
}

export function getGeminiConversationLocation(href: string): ConversationSnapshot {
  const url = parseSafeGeminiUrl(href)
  if (!url) return {}

  return {
    conversationId: extractConversationId(url),
    conversationUrl: url.href,
  }
}

function parseSafeGeminiUrl(value: string | undefined): URL | undefined {
  if (!value || !value.startsWith(GEMINI_HOME_URL)) return undefined

  try {
    const url = new URL(value)
    return url.protocol === 'https:' && url.hostname === 'gemini.google.com' ? url : undefined
  } catch {
    return undefined
  }
}

function extractConversationId(url: URL): string | undefined {
  if (!url.pathname.startsWith(GEMINI_APP_PREFIX)) return undefined

  const conversationId = url.pathname.slice(GEMINI_APP_PREFIX.length).split('/')[0]
  return conversationId ? decodeURIComponent(conversationId) : undefined
}

function collectPromptDiagnostics(): Record<string, unknown> {
  return {
    href: location.href,
    readyState: document.readyState,
    visibilityState: document.visibilityState,
    title: document.title,
    editorMatches: [...document.querySelectorAll(GEMINI_SELECTORS.editor)].slice(0, 5).map(describeElement),
    sendButtonMatches: [...document.querySelectorAll(GEMINI_SELECTORS.sendButton)].slice(0, 5).map(describeElement),
    visibleButtonSamples: [...document.querySelectorAll('button')].slice(0, 12).map(describeElement),
  }
}

function isGeminiImageStatusText(text: string): boolean {
  return /^(?:正在)?(?:创建|生成|绘制)(?:您的|你的)?图片[中。.．…\s]*$|^(?:creating|generating)\s+(?:your\s+)?image[.\s…]*$/i.test(text.trim())
}

function extractCleanText(node: Node): string {
  const text = extractCleanTextFromDom(node, { skipTags: SKIP_TAGS })
  return isGeminiImageStatusText(text) ? '' : text
}

function findResponseContainer(element: Element | null): Element | null {
  const response = findClosestMatchingAncestor(element, GEMINI_SELECTORS.response)
  return response && isGeminiResponse(response) ? response : null
}

function isGeminiResponse(element: Element): boolean {
  return !element.closest('user-query, [id^="user-query-content-"], [data-message-author-role="user"], ms-thought-chunk, model-thoughts, [hidden], [aria-hidden="true"]')
}

// A page reload loses the observer baseline. Never substitute the most recent answer.
export function findGeminiRelayAnswer(prompt: string): Element | undefined {
  const normalize = (s: string) => s.replace(/[\s\u200b]+/g, '')
  const key = normalize(prompt)
  if (key.length < 6) return
  const turns = [...document.querySelectorAll('[id^="user-query-content-"], [id^="model-response-message-content"]')]
    .filter(node => !node.closest('[hidden], [aria-hidden="true"], model-thoughts, ms-thought-chunk'))
  const answers: Element[] = []
  for (const [index, query] of turns.entries()) {
    if (!/^user-query-content-\d+$/.test(query.id)) continue
    const text = normalize(extractCleanTextFromDom(query, { skipTags: SKIP_TAGS })).replace(/^你说[:：]?/, '')
    if (!text.startsWith('我：' + key)) continue
    const rest = text.slice(key.length + 2)
    if (rest && !/^(琪琪：|奈奈：|\[星语|\[发送)/.test(rest)) continue
    const answer = turns[index + 1]
    if (!answer?.id.startsWith('model-response-message-content') || !isGeminiResponse(answer) ||
        !extractCleanText(answer) || turns[index + 2]?.id.startsWith('model-response-message-content')) return
    answers.push(answer)
  }
  return answers.length === 1 ? answers[0] : undefined
}

function isGeminiChromeOrAvatarImage(image: HTMLImageElement): boolean {
  const raw = image.currentSrc || image.src || image.dataset.src || ''
  if (/\/lamda\/images\/|gemini_sparkle/i.test(raw)) return true
  if (/googleusercontent\.com\/a\//i.test(raw)) return true
  return false
}

function isInsideGeneratedImageCard(image: Element): boolean {
  return Boolean(image.closest('generated-image, single-image, [class*="generated-image"]'))
}

function diagnoseGeminiImageRejection(image: HTMLImageElement): string {
  if (image.closest('user-query, [data-message-author-role="user"]')) return 'user'
  if (image.closest('ms-thought-chunk, model-thoughts')) return 'thought'
  if (image.closest('[hidden], message-actions')) return 'hidden'
  if (isGeminiChromeOrAvatarImage(image)) return 'chrome'
  const inGen = isInsideGeneratedImageCard(image)
  if (!inGen && image.closest('[data-test-id*="avatar" i], [class*="avatar" i]')) return 'avatar'
  if (!inGen && image.closest('[aria-hidden="true"]')) return 'aria'
  const dimensions = readImageDimensions(image)
  if ((dimensions.width && dimensions.width < 64) || (dimensions.height && dimensions.height < 64)) return 'small'
  if (/^(?:头像|avatar|profile picture)$/i.test(image.alt.trim())) return 'alt'
  const sourceUrl = [image.currentSrc, image.src, image.dataset.src, ...parseSrcsetUrls(image.srcset)]
    .map(value => value && normalizeGeneratedImageUrl(value, dimensions))
    .find(Boolean)
  if (!sourceUrl) return 'url'
  return 'ok'
}

function isGeminiImageEligible(image: HTMLImageElement): boolean {
  if (image.closest('user-query, [data-message-author-role="user"], ms-thought-chunk, model-thoughts, [hidden], message-actions')) {
    return false
  }
  if (isGeminiChromeOrAvatarImage(image)) return false
  const inGen = isInsideGeneratedImageCard(image)
  // Do not reject generated-image cards if an outer layout wrapper uses a class containing "avatar" (e.g. with-avatar) or aria-hidden.
  if (!inGen && image.closest('[data-test-id*="avatar" i], [class*="avatar" i]')) {
    return false
  }
  if (!inGen && image.closest('[aria-hidden="true"]')) {
    return false
  }
  return true
}

function extractResponseImagesFromScope(scope: Element): ReplyImageSource[] {
  const bySourceUrl = new Map<string, ReplyImageSource>()
  const images = scope instanceof HTMLImageElement ? [scope] : scope.querySelectorAll<HTMLImageElement>(GEMINI_SELECTORS.image)
  for (const image of images) {
    if (!isGeminiImageEligible(image)) continue
    const dimensions = readImageDimensions(image)
    if ((dimensions.width && dimensions.width < 64) || (dimensions.height && dimensions.height < 64) || /^(?:头像|avatar|profile picture)$/i.test(image.alt.trim())) continue

    const sourceUrl = [image.currentSrc, image.src, image.dataset.src, ...parseSrcsetUrls(image.srcset)]
      .map(value => value && normalizeGeneratedImageUrl(value, dimensions))
      .find(Boolean)
    if (!sourceUrl) continue
    if (image.closest('button, [role="button"]') &&
        !isInsideGeneratedImageCard(image) &&
        !(dimensions.width && dimensions.width >= 128 && dimensions.height && dimensions.height >= 128) &&
        !/googleusercontent\.com|usercontent\.google\.com|ggpht\.com|googleapis\.com/i.test(sourceUrl)) continue

    bySourceUrl.set(sourceUrl, {
      sourceUrl,
      ...(image.alt.trim() ? { alt: image.alt.trim() } : {}),
      ...dimensions,
    })
  }
  return [...bySourceUrl.values()]
}

function extractResponseImages(node: Node): ReplyImageSource[] {
  const rawScope = node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement
  if (!rawScope) return []
  // Gemini renders <generated-image> as a sibling of <message-content> / .markdown inside <model-response>,
  // or occasionally inside the enclosing conversation-container turn wrapper.
  const modelResp = rawScope.closest(GEMINI_SELECTORS.turn)
  const direct = extractResponseImagesFromScope(modelResp ?? rawScope)
  if (direct.length > 0) return direct

  const convTurn = (modelResp ?? rawScope).closest('.conversation-container, [data-test-id*="conversation-turn"]')
  if (convTurn && convTurn.querySelectorAll('model-response').length <= 1) {
    return extractResponseImagesFromScope(convTurn)
  }
  return direct
}

function parseSrcsetUrls(srcset: string | undefined): string[] {
  if (!srcset) return []
  return srcset
    .split(',')
    .map(part => part.trim().split(/\s+/)[0])
    .filter(Boolean)
    .reverse()
}

function normalizeGeneratedImageUrl(value: string, dimensions?: Pick<ReplyImageSource, 'width' | 'height'>): string | undefined {
  const trimmed = value.trim()
  if (/^data:image\/(?:png|jpeg|jpg|webp|gif|avif);base64,/i.test(trimmed)) return trimmed
  if (trimmed.startsWith('blob:https://gemini.google.com/')) return trimmed
  try {
    const url = new URL(trimmed, location.href)
    if (url.protocol !== 'https:') return undefined
    if (isGoogleusercontentHost(url.hostname)) return url.href
    const isLarge = Boolean(dimensions?.width && dimensions.width >= 160 && dimensions?.height && dimensions.height >= 160)
    if (isLarge && (url.hostname === 'gemini.google.com' || url.hostname.endsWith('.gstatic.com'))) return url.href
    return undefined
  } catch {
    return undefined
  }
}

function isGoogleusercontentHost(hostname: string): boolean {
  return hostname === 'googleusercontent.com' ||
    hostname.endsWith('.googleusercontent.com') ||
    hostname === 'usercontent.google.com' ||
    hostname.endsWith('.usercontent.google.com') ||
    hostname === 'ggpht.com' ||
    hostname.endsWith('.ggpht.com') ||
    hostname === 'storage.googleapis.com' ||
    hostname.endsWith('.googleapis.com')
}

function readImageDimensions(image: HTMLImageElement): Pick<ReplyImageSource, 'width' | 'height'> {
  const width = image.naturalWidth || image.width
  const height = image.naturalHeight || image.height
  return {
    ...(width > 0 ? { width } : {}),
    ...(height > 0 ? { height } : {}),
  }
}

async function readResponseTextFromCopy(node: Node, timeoutMs: number, pollMs: number): Promise<string | undefined> {
  return readResponseTextFromCopyAction({ node, timeoutMs, pollMs, findCopyButton })
}

function findCopyButton(response: Element): HTMLButtonElement | undefined {
  const turn = response.closest(GEMINI_SELECTORS.turn) ?? response.parentElement
  return findClickableCopyButton(turn, GEMINI_SELECTORS.copyButton)
}

function isGeminiGenerating(): boolean {
  if (findGeminiStopButton()) return true
  const latest = [...document.querySelectorAll(GEMINI_SELECTORS.turn)].pop()
  if (latest && extractResponseImages(latest).length === 0) {
    const rawText = extractCleanTextFromDom(latest, { skipTags: SKIP_TAGS })
    if (isGeminiImageStatusText(rawText)) return true
  }
  return false
}

async function stopGeminiGenerating(): Promise<boolean> {
  const button = findGeminiStopButton()
  if (!button) return false
  button.click()
  return true
}

function findGeminiStopButton(): HTMLButtonElement | undefined {
  return [...document.querySelectorAll<HTMLButtonElement>('button')].find(button =>
    isClickableButton(button) && button.getClientRects().length > 0 && isVisibleButton(button) && isGeminiStopButton(button),
  )
}

function isGeminiSendButton(button: HTMLElement): boolean {
  return button instanceof HTMLButtonElement && isVisibleButton(button) && !isGeminiStopButton(button) &&
    !geminiButtonLabels(button).some(label => /^(?:stop\b|停止|中止)/i.test(label))
}

function isVisibleButton(button: HTMLElement): boolean {
  return button.isConnected && !button.closest('[hidden], [aria-hidden="true"], [inert]') &&
    (button.checkVisibility?.({ visibilityProperty: true }) ?? getComputedStyle(button).visibility === 'visible')
}

function isGeminiStopButton(button: HTMLButtonElement): boolean {
  const label = geminiButtonLabels(button).find(Boolean) ?? ''
  return button.matches('.stop-button, [data-test-id="stop-button"], [data-testid="stop-button"]') ||
    /^(?:stop(?: generating(?: response)?| generation| response)?|(?:停止|中止)(?:生成|回答|回复|响应)?)$/i.test(label)
}

function geminiButtonLabels(button: HTMLButtonElement): string[] {
  return [button.getAttribute('aria-label') ?? '', button.title, button.textContent ?? ''].map(label => label.trim())
}

async function tryKeyboardSubmit(editor: HTMLElement): Promise<void> {
  editor.focus()
  editor.dispatchEvent(new KeyboardEvent('keydown', {
    bubbles: true,
    cancelable: true,
    composed: true,
    key: 'Enter',
    code: 'Enter',
    keyCode: 13,
    which: 13,
  }))
  const deadline = Date.now() + KEYBOARD_SUBMIT_CONFIRM_MS
  do {
    if (isGeminiGenerating() || (editor.isConnected && !readEditorText(editor))) return
    await new Promise<void>(resolve => window.setTimeout(resolve, 50))
  } while (Date.now() < deadline)
  // Gemini may process Enter asynchronously. Keep listening for the reply without submitting again.
  throw new Error('delivery_unknown')
}

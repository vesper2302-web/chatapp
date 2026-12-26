import type { ReplyImageSource } from '../../group/types'
import type { PromptImage } from '../../shared/promptImages'
import type { ChatSiteAdapter, ConversationSnapshot, SiteStatusInfo } from './types'
import { keepDeepestResponseContainers } from '../responseContainers'
import { readResponseTextFromCopyAction } from './clipboardCopy'
import { matchesEditorText, setContentEditableText } from './contentEditable'
import { extractMarkdownFromDom } from './domMarkdown'
import { buttonLabelMatches, describeElement, extractCleanTextFromDom } from './domText'
import { isClickableButton, waitForClickableButton, waitForElement } from './waitForElement'
import { attachImagesToSite, IMAGE_UPLOAD_TIMEOUT_MS } from './imageUpload'

const CHATGPT_HOSTS = new Set(['chatgpt.com', 'chat.openai.com'])
const DEFAULT_INPUT_TIMEOUT_MS = 9000
const DEFAULT_CLIPBOARD_TIMEOUT_MS = 900
const DEFAULT_CLIPBOARD_POLL_MS = 40

const CHATGPT_SELECTORS = {
  editor: '#prompt-textarea[contenteditable="true"], textarea#prompt-textarea, div[contenteditable="true"][id*="prompt"], main [contenteditable="true"][role="textbox"]',
  sendButton:
    'button[data-testid="send-button"], button#composer-submit-button:not([data-testid="stop-button"]), form[data-type="unified-composer"] button[type="submit"], button[aria-label*="发送"], button[aria-label="Send" i], button[aria-label="Send message" i], button[title="Send message" i], form button[aria-label^="Send " i], button[aria-label*="提交"], button[aria-label="Submit" i]',
  response: '[data-message-author-role="assistant"], [data-chatgpt-search-unit-key$=":assistant"], [data-content-search-unit-key$=":assistant"]',
  assistantBody: '[data-markdown-text-style="assistant-message"]',
  imageResponse: '[data-conversation-screenshot-content], [class*="imagegen-image"], [data-testid*="imagegen" i], img#generated-image, img[alt^="已生成图片"], img[alt^="已生成图像"], img[alt^="Generated image" i]',
  generatedImage:
    'img[src], img[srcset], img[data-src]',
  responseActions: '[role="group"][aria-label="回复操作"], [role="group"][aria-label="Message actions"], [aria-label="回复操作"], [aria-label="Message actions"]',
  turnCopyButton: 'button[data-testid="copy-turn-action-button"], button[aria-label="复制回复"], button[aria-label="Copy response"]',
  copyButton:
    'button[data-testid="copy-turn-action-button"], button[aria-label="复制回复"], button[aria-label="Copy response"], button[aria-label="复制"], button[aria-label="Copy"]',
  turn: '[data-turn="assistant"], [data-testid^="conversation-turn-"]',
  userTurn: '[data-turn="user"], [data-message-author-role="user"], [data-chatgpt-search-unit-key$=":user"], [data-content-search-unit-key$=":user"], [data-user-message-bubble], .user-message-bubble-color, [data-testid*="user-message"]',
  assistantHint: '.agent-turn, [data-markdown-text-style="assistant-message"], button[data-testid="copy-turn-action-button"], button[aria-label="Copy response" i], button[aria-label="复制回复"]',
  hiddenResponse: '[hidden], [aria-hidden="true"], [inert]',
  reasoning: '[data-testid*="thinking"], [data-testid*="reasoning"], thinking-overlay',
  activityIndicator: '.result-streaming[aria-busy="true"], [aria-busy="true"] .result-streaming, [data-testid*="thinking"][aria-busy="true"], [data-testid*="reasoning"][aria-busy="true"]',
  errorDialog: '[role="dialog"] .text-red-500, .error-message, [data-testid="error-message"]',
  blockedPage: 'title:contains("Access Denied"), .cloudflare-challenge, [data-testid="access-denied"]',
}

const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'BUTTON', 'TEXTAREA', 'SVG'])
const RESPONSE_BODY = [CHATGPT_SELECTORS.assistantBody, '.markdown', '.prose'].join(', ')
const RESPONSE_CHROME = [
  CHATGPT_SELECTORS.hiddenResponse, CHATGPT_SELECTORS.reasoning, CHATGPT_SELECTORS.responseActions,
  CHATGPT_SELECTORS.userTurn, '[role="button"], [role="status"], .sr-only',
].join(', ')
const CONTAINER_CHROME = [
  CHATGPT_SELECTORS.hiddenResponse, CHATGPT_SELECTORS.reasoning, CHATGPT_SELECTORS.responseActions,
  CHATGPT_SELECTORS.userTurn, '[role="status"], .sr-only',
].join(', ')
const RESPONSE_ROOTS = [CHATGPT_SELECTORS.turn, CHATGPT_SELECTORS.response, CHATGPT_SELECTORS.imageResponse, CHATGPT_SELECTORS.assistantBody].join(', ')
const RESPONSE_WRAPPERS = [CHATGPT_SELECTORS.response, '[data-message-id]'].join(', ')
const RESPONSE_BODY_PARENTS = [CHATGPT_SELECTORS.imageResponse, RESPONSE_BODY].join(', ')
const TURN_RESPONSE_CANDIDATES = [RESPONSE_WRAPPERS, RESPONSE_BODY_PARENTS].join(', ')
const ASSISTANT_TURN_HINTS = ['[data-turn="assistant"]', CHATGPT_SELECTORS.response, CHATGPT_SELECTORS.assistantHint].join(', ')

interface ChatGptAdapterOptions {
  href?: string
  inputTimeoutMs?: number
  clipboardTimeoutMs?: number
  clipboardPollMs?: number
}

export function createChatGptAdapter(options: ChatGptAdapterOptions = {}): ChatSiteAdapter {
  const inputTimeoutMs = options.inputTimeoutMs ?? DEFAULT_INPUT_TIMEOUT_MS
  const clipboardTimeoutMs = options.clipboardTimeoutMs ?? DEFAULT_CLIPBOARD_TIMEOUT_MS
  const clipboardPollMs = options.clipboardPollMs ?? DEFAULT_CLIPBOARD_POLL_MS

  function currentHref(): string {
    return options.href ?? location.href
  }

  function getConversationSnapshot(): ConversationSnapshot {
    return getChatGptConversationLocation(currentHref())
  }

  function getConversationId(): string {
    return getConversationSnapshot().conversationId || '__default__'
  }

  function getResponseContainers(): Element[] {
    const responses = new Set<Element>()
    for (const root of document.querySelectorAll(RESPONSE_ROOTS)) {
      const turn = root.closest(CHATGPT_SELECTORS.turn)
      if (turn && root !== turn) continue
      const response = findResponseContainer(root)
      if (response) responses.add(response)
    }
    for (const section of document.querySelectorAll('main section, main article')) {
      if (section.closest(CONTAINER_CHROME)) continue
      if (isAssistantTurn(section)) {
        const response = findResponseContainer(section)
        if (response) responses.add(response)
      }
    }
    // Fallback for newer ChatGPT DOMs that omit data-turn / data-message-author-role / screenshot attributes on image replies.
    const mainRoot = document.querySelector('main')
    if (mainRoot) {
      const collected = [...responses]
      const userTurns = [...mainRoot.querySelectorAll(CHATGPT_SELECTORS.userTurn)]
      const lastUserTurn = userTurns[userTurns.length - 1]
      for (const image of mainRoot.querySelectorAll<HTMLImageElement>(CHATGPT_SELECTORS.generatedImage)) {
        if (collected.some(existing => existing.contains(image))) continue
        if (lastUserTurn && !(lastUserTurn.compareDocumentPosition(image) & Node.DOCUMENT_POSITION_FOLLOWING)) continue
        if (!isStandaloneGeneratedImage(image)) continue
        const wrapper = findStandaloneImageContainer(image, collected)
        if (wrapper && !responses.has(wrapper)) {
          responses.add(wrapper)
          collected.push(wrapper)
        }
      }
    }
    return sortElementsInDocumentOrder([...responses])
  }

  function getAllAssistantReplies(): string[] {
    return keepDeepestResponseContainers(getResponseContainers()).map(container => extractCleanText(container)).filter(Boolean)
  }

  async function fillAndSend(content: string, autoSend = true, images: PromptImage[] = []): Promise<void> {
    const editor = await waitForElement(CHATGPT_SELECTORS.editor, inputTimeoutMs)

    setContentEditableText(editor, content)
    if ((content.trim() || !images.length) && !matchesEditorText(editor, content)) {
      throw new Error('ChatGPT editor did not accept the prompt text')
    }

    if (images.length) await attachImagesToSite('chatgpt', editor, images)
    if (!autoSend) return

    const sendButton = await waitForClickableButton(CHATGPT_SELECTORS.sendButton, images.length ? IMAGE_UPLOAD_TIMEOUT_MS : inputTimeoutMs,
      'ChatGPT 发送按钮暂不可用，请稍后重试', button => !images.length ||
      button.id !== 'composer-submit-button' || button.matches('[data-testid="send-button"], [aria-label*="send" i], [aria-label*="发送"], [aria-label*="提交"], [type="submit"]'))
    sendButton.click()
  }

  return {
    id: 'chatgpt',
    getConversationSnapshot,
    getConversationId,
    getResponseContainers,
    getAllAssistantReplies,
    readResponseText: extractCleanText,
    readResponseImages: extractResponseImages,
    readResponseTextFromCopy: node => readResponseTextFromCopy(node, clipboardTimeoutMs, clipboardPollMs),
    readResponseMarkdown: node => extractMarkdownFromDom(replyContent(node)),
    findResponseContainer,
    getResponseContainerId,
    isGenerating: isChatGptGenerating,
    checkStatus: checkChatGptStatus,
    hasComposer: () => Boolean(document.querySelector(CHATGPT_SELECTORS.editor)),
    stopGenerating: stopChatGptGenerating,
    fillAndSend,
    collectPromptDiagnostics,
    collectReplyDiagnostics() {
      const count = (selector: string) => document.querySelectorAll(selector).length
      const containers = getResponseContainers()
      const latest = containers[containers.length - 1]
      const latestImgs = latest ? extractResponseImages(latest).length : 0
      const allImgs = [...document.querySelectorAll<HTMLImageElement>('main img')]
      const prioritized = [
        ...allImgs.filter(img => !img.closest(`form, ${CHATGPT_SELECTORS.userTurn}, [data-testid*="avatar" i], [class*="avatar" i]`)),
        ...allImgs.filter(img => Boolean(img.closest(`form, ${CHATGPT_SELECTORS.userTurn}, [data-testid*="avatar" i], [class*="avatar" i]`))),
      ]
      const imgList = prioritized.slice(0, 6).map(img => {
        const raw = img.currentSrc || img.src || img.dataset.src || ''
        let brief = raw.slice(0, 40)
        try {
          const parsed = new URL(raw, location.href)
          brief = parsed.protocol === 'https:' ? `${parsed.hostname}${parsed.pathname.slice(0, 36)}` : `${parsed.protocol}${raw.slice(0, 24)}`
        } catch {}
        return `${brief}(${img.naturalWidth || img.width}x${img.naturalHeight || img.height},alt=${(img.alt || '').slice(0, 14)},u=${Boolean(img.closest(CHATGPT_SELECTORS.userTurn)) ? 1 : 0},f=${Boolean(img.closest('form')) ? 1 : 0})`
      }).join('; ')
      return `ChatGPT DOM: article=${count('article')} section=${count('section')} dataTurns=${count('[data-turn]')} authors=${count('[data-message-author-role]')} turns=${count('[data-testid^="conversation-turn"]')} imgs=${allImgs.length} latestImgs=${latestImgs}${imgList ? `[${imgList}]` : ''} containers=${containers.length} textLength=${latest ? extractCleanText(latest).length : 0}`
    },
  }
}

function checkChatGptStatus(): SiteStatusInfo {
  const timestamp = Date.now()

  // 1. Check for blockage (Cloudflare, Access Denied)
  if (document.title.includes('Access Denied') || document.querySelector('.cloudflare-challenge')) {
    return { status: 'blocked', detail: 'Access Denied / Cloudflare Challenge', timestamp }
  }

  // 2. Check for authentication issues
  if (location.pathname.includes('/auth/login') || location.pathname.includes('/login')) {
    return { status: 'unauthorized', detail: 'Session expired, please login', timestamp }
  }

  // 3. Check for explicit error messages in the UI
  const errorEl = document.querySelector(CHATGPT_SELECTORS.errorDialog)
  if (errorEl) {
    return { status: 'error', detail: errorEl.textContent?.trim() || 'Unknown API Error', timestamp }
  }

  // 4. Check if generating
  if (isChatGptGenerating()) {
    return { status: 'generating', detail: 'AI is thinking...', timestamp }
  }

  return document.querySelector(CHATGPT_SELECTORS.editor)
    ? { status: 'ready', timestamp }
    : { status: 'error', detail: missingComposerDetail(), timestamp }
}

function missingComposerDetail(): string {
  const has = (selector: string) => Boolean(document.querySelector(selector))
  const login = has('a[href*="/login"], button[data-testid*="login"]') ||
    [...document.querySelectorAll('button, [role="button"]')].some(button =>
      buttonLabelMatches(button, /log\s*in|sign\s*in|\u767b\u5f55/i))
  return `Waiting for chat composer (pathname=${location.pathname}, title=${document.title.slice(0, 100)}, contenteditable=${has('[contenteditable]')}, textarea=${has('textarea')}, login=${login})`
}

async function readResponseTextFromCopy(node: Node, timeoutMs: number, pollMs: number): Promise<string | undefined> {
  return readResponseTextFromCopyAction({ node, timeoutMs, pollMs, findCopyButton })
}

function findCopyButton(response: Element): HTMLButtonElement | undefined {
  const turn = response.closest(CHATGPT_SELECTORS.turn) ?? response.parentElement
  const turnActionCopyButton = findTurnActionCopyButton(turn)
  if (turnActionCopyButton) return turnActionCopyButton

  return findLastClickableCopyButton(turn, CHATGPT_SELECTORS.copyButton)
}

function findTurnActionCopyButton(turn: Element | null): HTMLButtonElement | undefined {
  const actions = turn?.querySelector(CHATGPT_SELECTORS.responseActions)
  const button = actions?.querySelector<HTMLButtonElement>(CHATGPT_SELECTORS.turnCopyButton)
  return button && isClickableButton(button) ? button : undefined
}

function findLastClickableCopyButton(scope: Element | null, selectors: string): HTMLButtonElement | undefined {
  const buttons = [...(scope?.querySelectorAll<HTMLButtonElement>(selectors) ?? [])]
  return buttons.reverse().find(button => isClickableButton(button) && isVisibleElement(button))
}

export function getChatGptConversationLocation(href: string): ConversationSnapshot {
  const url = parseSafeChatGptUrl(href)
  if (!url) return {}

  return {
    conversationId: extractConversationId(url),
    conversationUrl: url.href,
  }
}

function parseSafeChatGptUrl(value: string | undefined): URL | undefined {
  if (!value) return undefined

  try {
    const url = new URL(value)
    return url.protocol === 'https:' && CHATGPT_HOSTS.has(url.hostname) ? url : undefined
  } catch {
    return undefined
  }
}

function extractConversationId(url: URL): string | undefined {
  const directConversationId = url.pathname.startsWith('/c/') ? url.pathname.slice('/c/'.length).split('/')[0] : undefined
  const gptsConversationId = url.pathname.match(/^\/g\/[^/]+\/c\/([^/]+)/)?.[1]
  const conversationId = directConversationId ?? gptsConversationId
  return conversationId ? decodeURIComponent(conversationId) : undefined
}

function collectPromptDiagnostics(): Record<string, unknown> {
  return {
    href: location.href,
    readyState: document.readyState,
    visibilityState: document.visibilityState,
    title: document.title,
    editorMatches: [...document.querySelectorAll(CHATGPT_SELECTORS.editor)].slice(0, 5).map(describeElement),
    sendButtonMatches: [...document.querySelectorAll(CHATGPT_SELECTORS.sendButton)].slice(0, 5).map(describeElement),
    visibleButtonSamples: [...document.querySelectorAll('button')].slice(0, 12).map(describeElement),
  }
}

function extractCleanText(node: Node): string {
  return extractCleanTextFromDom(replyContent(node), { skipTags: SKIP_TAGS })
}

function replyContent(node: Node): Node {
  if (!(node instanceof Element)) return node
  if (node.closest(RESPONSE_CHROME)) return document.createElement('div')

  const bodies = [...node.querySelectorAll(RESPONSE_BODY)].filter(body =>
    body.textContent?.trim() && !body.closest(RESPONSE_CHROME) && !body.parentElement?.closest(RESPONSE_BODY),
  )
  if (bodies.length === 0 && !node.querySelector(RESPONSE_CHROME)) return node

  const content = document.createElement('div')
  for (const part of bodies.length > 0 ? bodies : [node]) content.append(part.cloneNode(true))
  content.querySelectorAll(RESPONSE_CHROME).forEach(element => element.remove())
  return content
}

function findResponseContainer(element: Element | null): Element | null {
  if (!element || element.closest(CONTAINER_CHROME)) return null
  const turn = element.closest(CHATGPT_SELECTORS.turn)
  if (turn) return findPrimaryResponseInTurn(turn)

  if (!element.closest(RESPONSE_CHROME)) {
    const textResponse = element.closest(CHATGPT_SELECTORS.response) ?? element.closest(CHATGPT_SELECTORS.assistantBody)
    if (textResponse && isReportableResponse(textResponse)) return textResponse
  }

  const imageResponse = element.closest(CHATGPT_SELECTORS.imageResponse)
  if (imageResponse && !imageResponse.closest(CONTAINER_CHROME) && isGeneratedImageResponse(imageResponse)) {
    return imageResponse.closest('[data-conversation-screenshot-content]') ?? imageResponse.parentElement?.closest('[class*="imagegen"]') ?? imageResponse
  }

  const standaloneImage = element instanceof HTMLImageElement ? element : element.closest('img')
  if (standaloneImage instanceof HTMLImageElement && standaloneImage.closest('main') && isStandaloneGeneratedImage(standaloneImage)) {
    return findStandaloneImageContainer(standaloneImage, [])
  }

  const sectionTurn = element.closest('main section, main article')
  if (sectionTurn && isAssistantTurn(sectionTurn)) {
    return findPrimaryResponseInTurn(sectionTurn)
  }
  return null
}

function getResponseContainerId(element: Element): string | undefined {
  const message = element.closest('[data-message-id], [data-chatgpt-search-message-ids], [data-content-search-message-ids]')
  return message?.getAttribute('data-message-id') ||
    message?.getAttribute('data-chatgpt-search-message-ids') ||
    message?.getAttribute('data-content-search-message-ids') ||
    element.closest('[data-turn-id]')?.getAttribute('data-turn-id') || undefined
}

function isChatGptGenerating(): boolean {
  return Boolean(findChatGptStopButton() || findChatGptActivityIndicator())
}

async function stopChatGptGenerating(): Promise<boolean> {
  const button = findChatGptStopButton()
  if (!button) return false
  button.click()
  return true
}

function findChatGptStopButton(): HTMLButtonElement | undefined {
  const explicit = [...document.querySelectorAll<HTMLButtonElement>(
    'button[data-testid="stop-button"], button#composer-submit-button[aria-label*="停止"], button#composer-submit-button[aria-label*="Stop" i], form[data-type="unified-composer"] button[aria-label*="停止"], form[data-type="unified-composer"] button[aria-label*="Stop" i], form[data-chatgpt-composer] button[aria-label="Stop" i]',
  )]
    .find(button => isClickableButton(button) && isVisibleInteractiveElement(button))
  if (explicit) return explicit
  return [...document.querySelectorAll<HTMLButtonElement>('button')].find(button =>
    buttonLabelMatches(button, /^(?:stop|停止|中止)$|stop\s*(?:generating|streaming|responding)|停止\s*(?:生成|回答|响应|输出|流式|回复)/i)
    && isClickableButton(button)
    && isVisibleInteractiveElement(button),
  )
}

function findChatGptActivityIndicator(): Element | undefined {
  const turns = [...document.querySelectorAll(CHATGPT_SELECTORS.turn)]
  const lastTurn = turns[turns.length - 1]
  const explicitIndicator = [...document.querySelectorAll(CHATGPT_SELECTORS.activityIndicator)].find(indicator => {
    const turn = indicator.closest(CHATGPT_SELECTORS.turn)
    return (!turn || turn === lastTurn) && isVisibleOrDocumentedIndicator(indicator)
  })
  if (explicitIndicator) return explicitIndicator

  const streamingCursor = [...document.querySelectorAll('main .result-streaming, main [data-streaming="true"]')].find(indicator => {
    const turn = indicator.closest(CHATGPT_SELECTORS.turn)
    return (!turn || turn === lastTurn) && isVisibleElement(indicator)
  })
  if (streamingCursor) return streamingCursor

  if (lastTurn && isAssistantTurn(lastTurn) && hasShortThinkingStatus(lastTurn) && !findPrimaryResponseInTurn(lastTurn)) {
    return lastTurn
  }
  return undefined
}

function hasShortThinkingStatus(scope: Element): boolean {
  return [...scope.querySelectorAll<HTMLElement>('div, span, p')].some(element => {
    const text = element.textContent?.trim()
    return Boolean(text && isThinkingStatusText(text) && isVisibleOrDocumentedIndicator(element))
  })
}

function findPrimaryResponseInTurn(turn: Element): Element | null {
  if (!isAssistantTurn(turn) || turn.closest(CONTAINER_CHROME)) return null

  // A turn can start with a reasoning message and append a separate answer message.
  const candidates = [...turn.querySelectorAll(TURN_RESPONSE_CANDIDATES)].filter(candidate => {
    const nearestTurn = candidate.closest(CHATGPT_SELECTORS.turn)
    if ((nearestTurn && nearestTurn !== turn) || candidate.closest(CONTAINER_CHROME)) return false
    const isImageCandidate = candidate.matches(CHATGPT_SELECTORS.imageResponse)
    if (!isImageCandidate && candidate.closest(RESPONSE_CHROME)) return false
    const parent = candidate.parentElement?.closest(RESPONSE_WRAPPERS)
    if (parent && turn.contains(parent)) return false
    if (isImageCandidate) {
      return !candidate.querySelector(RESPONSE_WRAPPERS) &&
        !candidate.parentElement?.closest(CHATGPT_SELECTORS.imageResponse)
    }
    if (candidate.matches(RESPONSE_BODY)) {
      return !candidate.parentElement?.closest(RESPONSE_BODY_PARENTS)
    }
    return true
  })
  return candidates.reverse().find(isReportableResponse) ?? (isReportableResponse(turn) ? turn : null)
}

function isAssistantTurn(turn: Element): boolean {
  if (turn.closest(CHATGPT_SELECTORS.userTurn)) return false
  if (turn.matches(ASSISTANT_TURN_HINTS)) return true
  if (turn.querySelector(CHATGPT_SELECTORS.userTurn)) return false
  return Boolean(turn.querySelector(ASSISTANT_TURN_HINTS)) ||
    isGeneratedImageResponse(turn) ||
    [...turn.querySelectorAll('h5.sr-only, h6.sr-only')].some(heading =>
      /^(chatgpt\s+(said|says)|chatgpt\s*[说說])\s*[:：]?$/i.test(heading.textContent?.trim() ?? ''),
    )
}

function isThinkingStatusText(text: string): boolean {
  return /^(正在)?思考中?[。.．…\s]*$|^(thinking|reasoning)[.\s…]*$|^(正在)?(创建|生成|绘制)图片[中。.．…\s]*$|^(creating|generating)\s+image[.\s…]*$|^getting\s+started[.\s…]*$/i.test(text)
}

function isGeneratedImageResponse(element: Element): boolean {
  return extractResponseImagesFromScope(element).length > 0
}

function isReportableResponse(element: Element): boolean {
  const text = extractCleanText(element)
  return isGeneratedImageResponse(element) || Boolean(text && (
    !isThinkingStatusText(text) || element.matches(RESPONSE_BODY) || element.querySelector(RESPONSE_BODY)
  ))
}

function findSingleAssistantTurnScope(element: Element): Element {
  const explicitTurn = element.closest(CHATGPT_SELECTORS.turn)
  if (explicitTurn && !explicitTurn.closest(CHATGPT_SELECTORS.userTurn) && !explicitTurn.querySelector(CHATGPT_SELECTORS.userTurn)) {
    return explicitTurn
  }
  const main = element.closest('main')
  let best = element
  let parent = element.parentElement
  while (parent && parent !== main && parent !== document.body && parent !== document.documentElement) {
    if (parent.closest(CHATGPT_SELECTORS.userTurn) || parent.querySelector(CHATGPT_SELECTORS.userTurn)) break
    if (parent.querySelector('form')) break
    if (parent.querySelectorAll(CHATGPT_SELECTORS.assistantBody).length > 1) break
    best = parent
    parent = parent.parentElement
  }
  return best
}

function extractResponseImages(node: Node): ReplyImageSource[] {
  const rawScope = node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement
  if (!rawScope) return []
  // ChatGPT can render generated images in a sibling container of the markdown text within the same assistant turn,
  // even when newer DOMs omit data-turn / conversation-turn attributes.
  const scope = findSingleAssistantTurnScope(rawScope)
  const directImages = extractResponseImagesFromScope(scope)
  if (directImages.length > 0) return directImages

  // Flat-DOM fallback: if ChatGPT rendered the generated image and assistant text as separate flat siblings
  // inside <main> without an enclosing data-turn, pick standalone generated images strictly bounded between
  // the immediately preceding turn boundary (userTurn / prior assistantBody) and the next turn boundary.
  const main = rawScope.closest('main')
  if (!main || rawScope.closest(CHATGPT_SELECTORS.turn)) return directImages
  return extractFlatTurnSiblingImages(main, rawScope)
}

function isExplicitGeneratedImageAlt(alt: string | undefined): boolean {
  return Boolean(alt && /已生成图[片像]|generated\s*image/i.test(alt))
}

function keepGeneratedImagesOverReferences(images: ReplyImageSource[]): ReplyImageSource[] {
  if (images.length <= 1) return images
  const labeled = images.filter(item => isExplicitGeneratedImageAlt(item.alt))
  return labeled.length > 0 ? labeled : images
}

function extractFlatTurnSiblingImages(main: Element, anchor: Element): ReplyImageSource[] {
  const boundaries = sortElementsInDocumentOrder([
    ...main.querySelectorAll(`${CHATGPT_SELECTORS.userTurn}, ${CHATGPT_SELECTORS.assistantBody}`),
  ]).filter(el => el !== anchor && !el.contains(anchor) && !anchor.contains(el))

  let prevBoundary: Element | undefined
  let nextBoundary: Element | undefined
  for (const boundary of boundaries) {
    const rel = boundary.compareDocumentPosition(anchor)
    if (rel & Node.DOCUMENT_POSITION_FOLLOWING) {
      prevBoundary = boundary
    } else if (rel & Node.DOCUMENT_POSITION_PRECEDING) {
      nextBoundary = boundary
      break
    }
  }

  const bySourceUrl = new Map<string, ReplyImageSource>()
  for (const image of main.querySelectorAll<HTMLImageElement>(CHATGPT_SELECTORS.generatedImage)) {
    if (prevBoundary && !(prevBoundary.compareDocumentPosition(image) & Node.DOCUMENT_POSITION_FOLLOWING)) continue
    if (nextBoundary && !(image.compareDocumentPosition(nextBoundary) & Node.DOCUMENT_POSITION_FOLLOWING)) continue
    if (!isStandaloneGeneratedImage(image)) continue
    const dimensions = readImageDimensions(image)
    const sourceUrl = [image.currentSrc, image.src, image.dataset.src, ...parseSrcsetUrls(image.srcset)]
      .map(value => value && normalizeGeneratedImageUrl(value, dimensions))
      .find(Boolean)
    if (!sourceUrl) continue
    const current = bySourceUrl.get(sourceUrl)
    bySourceUrl.set(sourceUrl, mergeImageCandidate(current, {
      sourceUrl,
      ...(image.alt.trim() ? { alt: image.alt.trim() } : {}),
      ...dimensions,
    }))
  }
  return keepGeneratedImagesOverReferences([...bySourceUrl.values()])
}

function sortElementsInDocumentOrder(elements: Element[]): Element[] {
  return elements.sort((a, b) => {
    if (a === b) return 0
    const pos = a.compareDocumentPosition(b)
    if (pos & Node.DOCUMENT_POSITION_FOLLOWING) return -1
    if (pos & Node.DOCUMENT_POSITION_PRECEDING) return 1
    return 0
  })
}

function isLikelyUserUploadedImage(image: HTMLImageElement): boolean {
  const alt = image.alt.trim()
  if (/^(?:uploaded\s*image|已上传图片|上传的图片|用户上传)$/i.test(alt)) return true
  if (image.closest('[data-user-message-bubble], .user-message-bubble-color, [data-testid*="user-message"]')) return true
  return false
}

function isStandaloneGeneratedImage(image: HTMLImageElement): boolean {
  if (image.closest(`form, nav, aside, header, footer, ${CHATGPT_SELECTORS.userTurn}, ${CHATGPT_SELECTORS.hiddenResponse}, ${CHATGPT_SELECTORS.reasoning}, ${CHATGPT_SELECTORS.responseActions}, [data-testid*="avatar" i], [class*="avatar" i]`)) {
    return false
  }
  if (isLikelyUserUploadedImage(image)) return false
  const dimensions = readImageDimensions(image)
  if ((dimensions.width && dimensions.width < 64) || (dimensions.height && dimensions.height < 64) || /^(?:头像|avatar|profile picture)$/i.test(image.alt.trim())) {
    return false
  }
  return [image.currentSrc, image.src, image.dataset.src, ...parseSrcsetUrls(image.srcset)]
    .some(value => Boolean(value && normalizeGeneratedImageUrl(value, dimensions)))
}

function findStandaloneImageContainer(image: HTMLImageElement, existing: Element[]): Element {
  const preferred = image.closest('[data-conversation-screenshot-content], [class*="imagegen"], [data-testid*="image"], figure')
  const candidates = [preferred, image.parentElement, image].filter((el): el is Element => Boolean(el))
  for (const candidate of candidates) {
    if (candidate.closest('form, nav, aside, header, footer')) continue
    if (candidate.querySelector(CHATGPT_SELECTORS.userTurn)) continue
    if (existing.some(other => candidate.contains(other) || other.contains(candidate))) continue
    return candidate
  }
  return image
}

function extractResponseImagesFromScope(scope: Element): ReplyImageSource[] {
  const bySourceUrl = new Map<string, ReplyImageSource>()
  const images = scope instanceof HTMLImageElement ? [scope] : scope.querySelectorAll<HTMLImageElement>(CHATGPT_SELECTORS.generatedImage)
  for (const image of images) {
    if (image.closest(`form, ${CHATGPT_SELECTORS.userTurn}, ${CHATGPT_SELECTORS.hiddenResponse}, ${CHATGPT_SELECTORS.reasoning}, ${CHATGPT_SELECTORS.responseActions}, [data-testid*="avatar" i], [class*="avatar" i]`)) continue
    if (isLikelyUserUploadedImage(image)) continue
    const dimensions = readImageDimensions(image)
    if ((dimensions.width && dimensions.width < 64) || (dimensions.height && dimensions.height < 64) || /^(?:头像|avatar|profile picture)$/i.test(image.alt.trim())) continue
    const sourceUrl = [image.currentSrc, image.src, image.dataset.src, ...parseSrcsetUrls(image.srcset)]
      .map(value => value && normalizeGeneratedImageUrl(value, dimensions))
      .find(Boolean)
    if (!sourceUrl) continue

    const current = bySourceUrl.get(sourceUrl)
    const candidate: ReplyImageSource = {
      sourceUrl,
      ...(image.alt.trim() ? { alt: image.alt.trim() } : {}),
      ...dimensions,
    }
    bySourceUrl.set(sourceUrl, mergeImageCandidate(current, candidate))
  }

  return keepGeneratedImagesOverReferences([...bySourceUrl.values()])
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
  if (trimmed.startsWith('blob:https://chatgpt.com/') || trimmed.startsWith('blob:https://chat.openai.com/')) return trimmed
  try {
    const url = new URL(trimmed, location.href)
    if (url.protocol !== 'https:') return undefined
    if ((CHATGPT_HOSTS.has(url.hostname) && url.pathname.startsWith('/backend-api/')) ||
        url.hostname === 'oaiusercontent.com' || url.hostname.endsWith('.oaiusercontent.com') ||
        url.hostname === 'openai.com' || url.hostname.endsWith('.openai.com') ||
        url.hostname.endsWith('.blob.core.windows.net')) return url.href
    const isLarge = Boolean(dimensions?.width && dimensions.width >= 160 && dimensions?.height && dimensions.height >= 160)
    if (isLarge && (CHATGPT_HOSTS.has(url.hostname) || url.hostname.endsWith('.oaistatic.com'))) {
      return url.href
    }
    return undefined
  } catch {
    return undefined
  }
}

function readImageDimensions(image: HTMLImageElement): Pick<ReplyImageSource, 'width' | 'height'> {
  const width = image.naturalWidth || image.width
  const height = image.naturalHeight || image.height
  return {
    ...(width > 0 ? { width } : {}),
    ...(height > 0 ? { height } : {}),
  }
}

function mergeImageCandidate(current: ReplyImageSource | undefined, candidate: ReplyImageSource): ReplyImageSource {
  if (!current) return candidate
  return {
    sourceUrl: current.sourceUrl,
    alt: current.alt ?? candidate.alt,
    width: current.width ?? candidate.width,
    height: current.height ?? candidate.height,
  }
}

function isVisibleElement(element: Element): boolean {
  const style = window.getComputedStyle(element)
  if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false
  return element.getClientRects().length > 0 || Boolean((element as HTMLElement).offsetParent)
}

function isVisibleInteractiveElement(element: Element): boolean {
  const style = window.getComputedStyle(element)
  if (style.pointerEvents === 'none') return false
  return isVisibleElement(element)
}

function isVisibleOrDocumentedIndicator(element: Element): boolean {
  if (element.closest(CHATGPT_SELECTORS.hiddenResponse)) return false
  return element.hasAttribute('aria-busy') || element.hasAttribute('data-testid') || isVisibleElement(element)
}

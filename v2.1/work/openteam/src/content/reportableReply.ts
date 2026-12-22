import { keepDeepestResponseContainers } from './responseContainers'
import type { ReplyImageSource } from '../group/types'
import { encodeImageBlob } from '../shared/promptImages'
import type { ContentLogger } from './runtimeClient'
import type { ChatSiteAdapter } from './sites/types'

export interface ReportableReplyText {
  text: string
  contentFormat?: 'markdown'
  images?: ReplyImageSource[]
}

const LONG_REPLY_TEXT_LENGTH = 160
const SHORT_COPY_TEXT_LENGTH = 40
const MIN_COPY_TO_DOM_TEXT_RATIO = 0.2
const MAX_INLINE_IMAGE_BYTES = 12 * 1024 * 1024

export async function resolveReportableReplyText(
  siteAdapter: ChatSiteAdapter,
  element: Element,
  fallbackText: string,
  log: ContentLogger,
  { preferDom = false } = {},
): Promise<ReportableReplyText> {
  const rawImages = siteAdapter.readResponseImages?.(element) ?? []
  const images = rawImages.length > 0 ? await hydrateReplyImagesInPage(rawImages, log) : []
  if (!fallbackText.trim()) return { text: '', ...(images.length > 0 ? { images } : {}) }

  try {
    const copiedText = preferDom ? undefined : await siteAdapter.readResponseTextFromCopy?.(element)
    const trimmedCopiedText = copiedText?.trim()
    if (trimmedCopiedText && !isSuspiciousCopiedReply(trimmedCopiedText, fallbackText)) {
      return { text: trimmedCopiedText, contentFormat: 'markdown', ...(images.length > 0 ? { images } : {}) }
    }
    if (trimmedCopiedText) {
      log.warn('reply-copy:ignored-suspicious-short-text', {
        copiedLength: normalizeReplyForLengthCheck(trimmedCopiedText).length,
        domTextLength: normalizeReplyForLengthCheck(fallbackText).length,
      })
    }
  } catch (error) {
    log.warn('reply-copy:failed', { error: error instanceof Error ? error.message : String(error) })
  }

  try {
    const markdownText = siteAdapter.readResponseMarkdown?.(element).trim()
    if (markdownText) return { text: markdownText, contentFormat: 'markdown', ...(images.length > 0 ? { images } : {}) }
  } catch (error) {
    log.warn('reply-markdown:failed', { error: error instanceof Error ? error.message : String(error) })
  }

  return { text: fallbackText, ...(images.length > 0 ? { images } : {}) }
}

export async function readResyncReplyText(
  siteAdapter: ChatSiteAdapter,
  currentContent: string | undefined,
  log: ContentLogger,
  { preferDom = false } = {},
): Promise<ReportableReplyText> {
  const candidate = findResyncReplyCandidate(siteAdapter, currentContent, log)
  if (!candidate) throw new Error('当前页面没有可同步的回复内容')
  return resolveReportableReplyText(siteAdapter, candidate.element, candidate.text, log, { preferDom })
}

function findResyncReplyCandidate(siteAdapter: ChatSiteAdapter, currentContent: string | undefined, log: ContentLogger): { element: Element; text: string } | undefined {
  const candidates = keepDeepestResponseContainers(siteAdapter.getResponseContainers())
    .map(element => ({
      element,
      text: siteAdapter.readResponseText(element).trim(),
      imageCount: siteAdapter.readResponseImages?.(element).length ?? 0,
    }))
    .filter(candidate => candidate.text || candidate.imageCount > 0)

  if (candidates.length === 0) return undefined

  const normalizedCurrent = normalizeReplyForMatch(currentContent)
  const currentLength = normalizedCurrent.length
  if (!normalizedCurrent) {
    const latestCandidate = candidates[candidates.length - 1]
    log.warn('reply-resync:candidate-selected', {
      strategy: 'latest-no-current',
      candidateCount: candidates.length,
      candidateLengths: candidates.map(candidate => normalizeReplyForMatch(candidate.text).length),
      selectedLength: normalizeReplyForMatch(latestCandidate.text).length,
    })
    return latestCandidate
  }

  const longerMatchingCandidate = [...candidates].reverse().find(candidate => {
    const normalizedText = normalizeReplyForMatch(candidate.text)
    return normalizedText.length > currentLength && normalizedText.includes(normalizedCurrent)
  })
  if (longerMatchingCandidate) {
    log.warn('reply-resync:candidate-selected', {
      strategy: 'longer-match',
      currentLength,
      candidateCount: candidates.length,
      candidateLengths: candidates.map(candidate => normalizeReplyForMatch(candidate.text).length),
      selectedLength: normalizeReplyForMatch(longerMatchingCandidate.text).length,
    })
    return longerMatchingCandidate
  }

  const latestCandidate = candidates[candidates.length - 1]
  const latestLength = normalizeReplyForMatch(latestCandidate.text).length
  if (latestLength > currentLength) {
    log.warn('reply-resync:candidate-selected', {
      strategy: 'latest-longer',
      currentLength,
      candidateCount: candidates.length,
      candidateLengths: candidates.map(candidate => normalizeReplyForMatch(candidate.text).length),
      selectedLength: latestLength,
    })
    return latestCandidate
  }

  const matchingCandidate = [...candidates].reverse().find(candidate => {
    const normalizedText = normalizeReplyForMatch(candidate.text)
    return normalizedText.includes(normalizedCurrent) || normalizedCurrent.includes(normalizedText)
  })

  const selectedCandidate = matchingCandidate ?? latestCandidate
  log.warn('reply-resync:candidate-selected', {
    strategy: matchingCandidate ? 'same-or-shorter-match' : 'latest-fallback',
    currentLength,
    candidateCount: candidates.length,
    candidateLengths: candidates.map(candidate => normalizeReplyForMatch(candidate.text).length),
    selectedLength: normalizeReplyForMatch(selectedCandidate.text).length,
  })
  return selectedCandidate
}

function isSuspiciousCopiedReply(copiedText: string, fallbackText: string): boolean {
  const copiedLength = normalizeReplyForLengthCheck(copiedText).length
  const fallbackLength = normalizeReplyForLengthCheck(fallbackText).length
  if (fallbackLength < LONG_REPLY_TEXT_LENGTH) return false
  if (copiedLength < SHORT_COPY_TEXT_LENGTH) return true
  return copiedLength / fallbackLength < MIN_COPY_TO_DOM_TEXT_RATIO
}

function normalizeReplyForLengthCheck(text: string): string {
  return text.replace(/\s+/g, '')
}

function normalizeReplyForMatch(text: string | undefined): string {
  return (text ?? '').replace(/\s+/g, '')
}

async function hydrateReplyImagesInPage(images: ReplyImageSource[], log: ContentLogger): Promise<ReplyImageSource[]> {
  return Promise.all(images.map(async image => {
    if (image.dataBase64) return image
    const url = image.sourceUrl.trim()
    const dataMatch = url.match(/^data:(image\/(?:png|jpeg|jpg|webp|gif|avif));base64,([A-Za-z0-9+/=\s]+)$/i)
    if (dataMatch) {
      const mimeType = dataMatch[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : dataMatch[1].toLowerCase()
      const dataBase64 = dataMatch[2].replace(/\s+/g, '')
      if (dataBase64.length <= Math.ceil(MAX_INLINE_IMAGE_BYTES / 3) * 4) {
        return { ...image, dataBase64, mimeType }
      }
      return image
    }
    const isBlob = url.startsWith('blob:')
    const isSameOriginHttps = (() => {
      try {
        const parsed = new URL(url)
        return parsed.protocol === 'https:' && parsed.origin === location.origin
      } catch {
        return false
      }
    })()
    if (!isBlob && !isSameOriginHttps) return image
    try {
      const response = isBlob ? await fetch(url) : await fetch(url, { credentials: 'include', cache: 'no-store' })
      if (!response.ok) return image
      const blob = await response.blob()
      if (!blob.size || blob.size > MAX_INLINE_IMAGE_BYTES) return image
      const dataBase64 = await encodeImageBlob(blob)
      const mimeType = blob.type || response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() || undefined
      return { ...image, dataBase64, ...(mimeType ? { mimeType } : {}) }
    } catch (error) {
      log.debug('reply-image:inpage-fetch-fallback', { error: error instanceof Error ? error.message : String(error) })
      return image
    }
  }))
}

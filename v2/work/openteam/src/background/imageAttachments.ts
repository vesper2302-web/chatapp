import type { MessageImageAttachment, ReplyImageSource } from '../group/types'
import type { ImageAttachmentBlobRecord, ImageAttachmentRepository } from '../shared/imageAttachmentRepository'
import { decodeImageBase64, encodeImageBlob, type PromptImage } from '../shared/promptImages'

const MAX_IMAGE_BYTES = 25 * 1024 * 1024
const CHATGPT_IMAGE_SOURCE_HOSTS = new Set(['chatgpt.com', 'chat.openai.com'])
const OPENAI_IMAGE_HOST_SUFFIXES = ['.chatgpt.com', '.openai.com', '.oaiusercontent.com', '.blob.core.windows.net']
const GEMINI_IMAGE_SOURCE_HOSTS = new Set(['gemini.google.com'])
const GOOGLE_IMAGE_HOST_SUFFIXES = ['.googleusercontent.com', '.usercontent.google.com', '.ggpht.com', '.googleapis.com', '.gstatic.com']
const SAFE_IMAGE_MIME_TYPES = new Set([
  'image/avif',
  'image/gif',
  'image/jpeg',
  'image/png',
  'image/webp',
])

export type { ImageAttachmentBlobRecord, ImageAttachmentRepository } from '../shared/imageAttachmentRepository'

export interface ImageAttachmentService {
  captureReplyImages(input: {
    chatId: string
    messageId: string
    images: ReplyImageSource[]
  }): Promise<MessageImageAttachment[]>
  deleteByIds(ids: string[]): Promise<void>
  storePromptImages(chatId: string, messageId: string, images: PromptImage[]): Promise<MessageImageAttachment[]>
  loadPromptImages(chatId: string, messageId: string, ids: string[]): Promise<PromptImage[]>
}

export function createImageAttachmentService(deps: {
  fetchImage(url: string, init: RequestInit): Promise<Response>
  repository: ImageAttachmentRepository
  newId(): string
  now(): number
  maxImageBytes?: number
}): ImageAttachmentService {
  const maxImageBytes = deps.maxImageBytes ?? MAX_IMAGE_BYTES

  return {
    async storePromptImages(chatId, messageId, images) {
      const attachments: MessageImageAttachment[] = []
      try {
        for (const [index, image] of images.entries()) {
          const id = deps.newId()
          const { mimeType } = image
          const blob = new Blob([decodeImageBase64(image.dataBase64)], { type: mimeType })
          const fileName = image.name?.replace(/[\\/\x00-\x1f\x7f]/g, '_') || `image-${index + 1}.${extensionForMimeType(mimeType)}`
          attachments.push({ id, type: 'image', status: 'ready', mimeType, size: blob.size, fileName })
          await deps.repository.put({ id, chatId, messageId, blob, mimeType, size: blob.size, fileName, createdAt: deps.now() })
        }
      } catch (error) {
        await deps.repository.deleteByIds(attachments.map(item => item.id)).catch(() => undefined)
        throw error
      }
      return attachments
    },
    async loadPromptImages(chatId, messageId, ids) {
      return Promise.all(ids.map(async id => {
        const record = await deps.repository.get(id)
        if (!record || record.chatId !== chatId || record.messageId !== messageId) throw new Error('attachment_not_found')
        return { name: record.fileName, mimeType: record.mimeType, dataBase64: await encodeImageBlob(record.blob) }
      }))
    },
    async captureReplyImages(input): Promise<MessageImageAttachment[]> {
      const uniqueImages = deduplicateImages(input.images)
      const attachments: MessageImageAttachment[] = []
      for (const [index, image] of uniqueImages.entries()) {
        attachments.push(await captureImage(image, index))
      }
      return attachments

      async function captureImage(image: ReplyImageSource, index: number): Promise<MessageImageAttachment> {
        const id = deps.newId()
        const shared = {
          id,
          type: 'image' as const,
          ...normalizeImagePresentation(image),
        }

        try {
          let blob: Blob | undefined
          let mimeType: string | undefined
          let provider: ImageSourceProvider = inferProviderFromUrl(image.sourceUrl)

          if (image.dataBase64) {
            const rawBytes = decodeImageBase64(image.dataBase64)
            const candidateBlob = new Blob([rawBytes], { type: image.mimeType || '' })
            if (candidateBlob.size > 0 && candidateBlob.size <= maxImageBytes) {
              const detected = await detectImageMimeType(candidateBlob)
              const declared = image.mimeType && SAFE_IMAGE_MIME_TYPES.has(image.mimeType) ? image.mimeType : undefined
              const resolvedMime = detected ?? declared
              if (resolvedMime && SAFE_IMAGE_MIME_TYPES.has(resolvedMime)) {
                blob = candidateBlob
                mimeType = resolvedMime
              }
            }
          }

          if (!blob || !mimeType) {
            const source = requireSafeImageSourceUrl(image.sourceUrl)
            provider = source.provider
            const response = await deps.fetchImage(source.href, {
              method: 'GET',
              credentials: 'include',
              redirect: 'follow',
              cache: 'no-store',
            })
            if (!response.ok) throw new Error(`图片下载失败（HTTP ${response.status}）`)
            if (response.url) requireSafeImageRedirectUrl(response.url, source.provider)

            const contentType = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()
            if (contentType && contentType !== 'application/octet-stream' && !SAFE_IMAGE_MIME_TYPES.has(contentType)) throw new Error('远端内容不是图片')
            const declaredSize = readContentLength(response.headers.get('content-length'))
            if (declaredSize !== undefined && declaredSize > maxImageBytes) throw new Error('图片超过 25 MB 上限')

            blob = await response.blob()
            if (blob.size > maxImageBytes) throw new Error('图片超过 25 MB 上限')
            mimeType = contentType && SAFE_IMAGE_MIME_TYPES.has(contentType) ? contentType : await detectImageMimeType(blob)
            if (!mimeType || !blob.size) throw new Error('远端内容不是图片')
          }

          const normalizedBlob = blob.type === mimeType ? blob : blob.slice(0, blob.size, mimeType)
          const fileName = `${provider}-image-${index + 1}.${extensionForMimeType(mimeType)}`
          const record: ImageAttachmentBlobRecord = {
            id,
            chatId: input.chatId,
            messageId: input.messageId,
            blob: normalizedBlob,
            mimeType,
            size: normalizedBlob.size,
            fileName,
            createdAt: deps.now(),
          }
          await deps.repository.put(record)

          return {
            ...shared,
            status: 'ready',
            mimeType,
            size: normalizedBlob.size,
            fileName,
          }
        } catch (error) {
          return {
            ...shared,
            status: 'error',
            error: safeCaptureError(error),
          }
        }
      }
    },
    deleteByIds(ids): Promise<void> {
      return deps.repository.deleteByIds(ids)
    },
  }
}

function deduplicateImages(images: ReplyImageSource[]): ReplyImageSource[] {
  const byUrl = new Map<string, ReplyImageSource>()
  for (const image of images) {
    const sourceUrl = image.sourceUrl.trim()
    if (!sourceUrl) continue
    const current = byUrl.get(sourceUrl)
    byUrl.set(sourceUrl, {
      sourceUrl,
      alt: current?.alt ?? image.alt,
      width: current?.width ?? image.width,
      height: current?.height ?? image.height,
      ...(current?.dataBase64 || image.dataBase64 ? { dataBase64: current?.dataBase64 ?? image.dataBase64 } : {}),
      ...(current?.mimeType || image.mimeType ? { mimeType: current?.mimeType ?? image.mimeType } : {}),
    })
  }
  return [...byUrl.values()]
}

type ImageSourceProvider = 'chatgpt' | 'gemini'

function inferProviderFromUrl(value: string): ImageSourceProvider {
  if (/gemini\.google\.com|googleusercontent\.com|usercontent\.google\.com|ggpht\.com|googleapis\.com|gstatic\.com/i.test(value)) return 'gemini'
  return 'chatgpt'
}

function requireSafeImageSourceUrl(value: string): { href: string; provider: ImageSourceProvider } {
  const url = parseHttpsUrl(value)
  if (!url) throw new Error('不支持的图片来源')
  if (isOpenAiImageHost(url.hostname)) {
    return { href: url.href, provider: 'chatgpt' }
  }
  if (GEMINI_IMAGE_SOURCE_HOSTS.has(url.hostname) || isGoogleImageHost(url.hostname)) return { href: url.href, provider: 'gemini' }
  throw new Error('不支持的图片来源')
}

function requireSafeImageRedirectUrl(value: string, provider: ImageSourceProvider): string {
  const url = parseHttpsUrl(value)
  if (!url) throw new Error('图片重定向到了不受信任的站点')
  if (provider === 'chatgpt' && !isOpenAiImageHost(url.hostname)) throw new Error('图片重定向到了不受信任的站点')
  if (provider === 'gemini' && !isGeminiImageHost(url.hostname)) throw new Error('图片重定向到了不受信任的站点')
  return url.href
}

function parseHttpsUrl(value: string): URL | undefined {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password && !url.port ? url : undefined
  } catch {
    return undefined
  }
}

function isOpenAiImageHost(hostname: string): boolean {
  return CHATGPT_IMAGE_SOURCE_HOSTS.has(hostname) ||
    hostname === 'openai.com' ||
    hostname === 'oaiusercontent.com' ||
    OPENAI_IMAGE_HOST_SUFFIXES.some(suffix => hostname.endsWith(suffix))
}

function isGeminiImageHost(hostname: string): boolean {
  return GEMINI_IMAGE_SOURCE_HOSTS.has(hostname) || isGoogleImageHost(hostname)
}

function isGoogleImageHost(hostname: string): boolean {
  return hostname === 'googleusercontent.com' ||
    hostname === 'ggpht.com' ||
    GOOGLE_IMAGE_HOST_SUFFIXES.some(suffix => hostname.endsWith(suffix))
}

async function detectImageMimeType(blob: Blob): Promise<string | undefined> {
  const bytes = new Uint8Array(await blob.slice(0, 16).arrayBuffer())
  const header = String.fromCharCode(...bytes)
  if (header.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png'
  if (header.startsWith('\xff\xd8\xff')) return 'image/jpeg'
  if (header.startsWith('GIF87a') || header.startsWith('GIF89a')) return 'image/gif'
  if (header.startsWith('RIFF') && header.slice(8, 12) === 'WEBP') return 'image/webp'
  if (header.slice(4, 12) === 'ftypavif' || header.slice(4, 12) === 'ftypavis') return 'image/avif'
  return undefined
}

function readContentLength(value: string | null): number | undefined {
  if (!value) return undefined
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined
}

function extensionForMimeType(mimeType: string): string {
  if (mimeType === 'image/jpeg') return 'jpg'
  if (mimeType === 'image/webp') return 'webp'
  if (mimeType === 'image/gif') return 'gif'
  if (mimeType === 'image/avif') return 'avif'
  return 'png'
}

function normalizeImagePresentation(image: ReplyImageSource): Pick<MessageImageAttachment, 'alt' | 'width' | 'height'> {
  const alt = image.alt?.trim().slice(0, 500)
  const width = normalizeDimension(image.width)
  const height = normalizeDimension(image.height)
  return {
    ...(alt ? { alt } : {}),
    ...(width ? { width } : {}),
    ...(height ? { height } : {}),
  }
}

function normalizeDimension(value: number | undefined): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 20_000 ? value : undefined
}

function safeCaptureError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  if (message === '不支持的图片来源' || message === '远端内容不是图片') return message
  if (message.includes('25 MB')) return '图片超过 25 MB 上限'
  if (message.includes('HTTP')) return message
  if (message.includes('重定向')) return message
  return '图片获取失败'
}

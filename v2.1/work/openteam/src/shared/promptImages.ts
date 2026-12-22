import { isRecord, OPENTEAM_CONTROL_MAX_BYTES } from './localControlProtocol'

export interface PromptImage {
  name?: string
  mimeType: string
  dataBase64: string
}

const MAX_IMAGE_BYTES = 10 * 1024 * 1024
const MAX_IMAGE_PAYLOAD = OPENTEAM_CONTROL_MAX_BYTES - 64 * 1024
const USER_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif'])

export function readPromptImages(value: unknown): PromptImage[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 4) throw new Error('invalid_images')
  let total = 0
  return value.map(image => {
    if (!isRecord(image) || typeof image.mimeType !== 'string' || !USER_IMAGE_TYPES.has(image.mimeType) ||
        (image.name !== undefined && typeof image.name !== 'string') || typeof image.dataBase64 !== 'string') throw new Error('invalid_images')
    const { dataBase64 } = image
    const padding = dataBase64.endsWith('==') ? 2 : dataBase64.endsWith('=') ? 1 : 0
    const size = dataBase64.length / 4 * 3 - padding
    total += dataBase64.length
    if (!size || size > MAX_IMAGE_BYTES || total > MAX_IMAGE_PAYLOAD || dataBase64.length % 4 ||
        /[^A-Za-z0-9+/]/.test(dataBase64.slice(0, dataBase64.length - padding))) throw new Error('invalid_images')
    return { name: image.name?.trim().slice(0, 200) || undefined, mimeType: image.mimeType, dataBase64 }
  })
}

export function decodeImageBase64(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < bytes.length; index++) bytes[index] = binary.charCodeAt(index)
  return bytes
}

export async function encodeImageBlob(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  const parts: string[] = []
  // Multiples of three keep padding confined to the last chunk.
  for (let offset = 0; offset < bytes.length; offset += 24_576) {
    parts.push(btoa(String.fromCharCode(...bytes.subarray(offset, offset + 24_576))))
  }
  return parts.join('')
}

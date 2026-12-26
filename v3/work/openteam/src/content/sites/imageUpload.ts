import { decodeImageBase64, type PromptImage } from '../../shared/promptImages'

export const IMAGE_UPLOAD_TIMEOUT_MS = 20_000

const COMPOSERS = {
  chatgpt: 'form, [data-type="unified-composer"], [data-testid="composer"], #composer-background',
  gemini: 'input-area-v2, input-area, .input-area, .input-area-container, form',
}
const PREVIEWS = {
  chatgpt: '[data-testid*="attachment"], [data-testid*="file-preview"], [data-testid*="file-thumbnail"], [data-testid*="composer-file"]',
  gemini: 'file-preview, image-preview, attachment-preview, .file-preview, .file-preview-container, .attachment-chip, [data-test-id*="attachment"]',
}
const REMOVE_BUTTON = 'button[aria-label*="Remove" i], button[aria-label*="Delete" i], button[aria-label*="移除"], button[aria-label*="删除"]'
const PREVIEW_IMAGE = 'img[src^="blob:"], img[src^="data:image/"], img[src*="/backend-api/estuary/content"], img[src*="oaiusercontent.com"], [style*="background-image"][style*="blob:"], [style*="background-image"][style*="estuary"], [style*="background-image"][style*="oaiusercontent"]'
const UPLOAD_ACTIVITY = '[role="progressbar"], [aria-label*="upload" i], [aria-label*="上传"]'

export async function attachImagesToSite(site: keyof typeof COMPOSERS, editor: HTMLElement, images: PromptImage[]): Promise<void> {
  if (!images.length) return
  const scope = editor.closest(COMPOSERS[site]) ?? editor.parentElement ?? editor
  const previewSelector = PREVIEWS[site]
  const previewCount = () => Math.max(
    [...scope.querySelectorAll(previewSelector)].filter(item => !item.querySelector(previewSelector)).length,
    scope.querySelectorAll(PREVIEW_IMAGE).length,
    scope.querySelectorAll(REMOVE_BUTTON).length,
  )
  const activityCount = () => previewCount() + scope.querySelectorAll(UPLOAD_ACTIVITY).length
  const baseline = previewCount()
  const activityBaseline = activityCount()
  const files = images.map((image, index) => new File([decodeImageBase64(image.dataBase64)],
    image.name ?? `image-${index + 1}.${image.mimeType.split('/')[1]}`, { type: image.mimeType }))
  const input = () => {
    const inputs = [...scope.querySelectorAll<HTMLInputElement>('input[type="file"]')]
    if (site === 'chatgpt') {
      inputs.push(...editor.ownerDocument.querySelectorAll<HTMLInputElement>('input#upload-photos, input#upload-files'))
    }
    const matching = inputs.filter(item => !item.disabled && (!item.accept || /image|\.(jpe?g|png|gif|webp)\b/i.test(item.accept)))
    return matching.find(item => item.multiple) ?? matching[0]
  }
  const attachUsingInput = () => {
    const fileInput = input()
    if (!fileInput) return { tried: false, handled: false, waitMs: 1600 }
    fileInput.files = transferFiles(files).files
    fileInput.dispatchEvent(new Event('change', { bubbles: true, composed: true }))
    return { tried: true, handled: false, waitMs: 5000 }
  }
  const paste = () => {
    const event = new ClipboardEvent('paste', { clipboardData: transferFiles(files), bubbles: true, cancelable: true, composed: true })
    editor.dispatchEvent(event)
    return { tried: true, handled: event.defaultPrevented, waitMs: 1600 }
  }
  const drop = () => {
    const event = new DragEvent('drop', { dataTransfer: transferFiles(files), bubbles: true, cancelable: true, composed: true })
    editor.dispatchEvent(event)
    return { tried: true, handled: event.defaultPrevented, waitMs: 1600 }
  }
  const methods = site === 'chatgpt' ? [attachUsingInput, paste, drop] : [paste, attachUsingInput, drop]
  for (const method of methods) {
    if (!editor.isConnected) break
    const attempt = method()
    if (!attempt.tried) continue
    const sawActivity = await waitForPreview(() => previewCount() > baseline || activityCount() > activityBaseline, attempt.waitMs)
    if (!sawActivity && !attempt.handled) continue
    // Once the site accepts the event or renders any preview/upload spinner, never attach a second time.
    if (await waitForPreview(() => previewCount() >= baseline + files.length, IMAGE_UPLOAD_TIMEOUT_MS)) return
    if (sawActivity || attempt.handled) return
    break
  }
  throw new Error('网页未能添加全部图片，请检查网页后重试')
}

function transferFiles(files: File[]): DataTransfer {
  const transfer = new DataTransfer()
  for (const file of files) transfer.items.add(file)
  return transfer
}

async function waitForPreview(check: () => boolean, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (check()) return true
    await new Promise<void>(resolve => setTimeout(resolve, 100))
  }
  return check()
}

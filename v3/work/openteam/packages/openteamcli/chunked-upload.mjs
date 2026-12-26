import { createHash, randomUUID } from 'node:crypto'
import { createWriteStream, existsSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { open, readFile } from 'node:fs/promises'
import { extname, join } from 'node:path'

export const MAX_CHUNKED_FILE_BYTES = 500 * 1024 * 1024 // 500 MB per file (no Base64 bloat!)
export const DEFAULT_CHUNK_BYTES = 4 * 1024 * 1024 // 4 MB chunks

const RASTER_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif'])

/**
 * Xingyu v3 Chunked Resumable Upload Manager (inspired by Qushui's chunked file upload).
 * Supports large files (videos, PDFs, Office docs, archives, folder drops) without Base64 overhead.
 */
export function createChunkedUploadManager({ attachmentsDir, tempDir, onComplete } = {}) {
  const sessions = new Map() // uploadId -> { id, chatId, fileName, mimeType, expectedSize, receivedBytes, tempPath, createdAt }
  if (attachmentsDir) mkdirSync(attachmentsDir, { recursive: true })
  if (tempDir) mkdirSync(tempDir, { recursive: true })

  function initUpload({ chatId = '', fileName = 'file.bin', mimeType = 'application/octet-stream', size = 0 }) {
    const cleanSize = Number(size)
    if (!Number.isFinite(cleanSize) || cleanSize < 0 || cleanSize > MAX_CHUNKED_FILE_BYTES) {
      throw Object.assign(new Error(`文件大小超出上限（最大 ${Math.round(MAX_CHUNKED_FILE_BYTES / (1024 * 1024))} MB）`), { status: 413, code: 'upload_too_large' })
    }
    const id = `upl-${randomUUID().slice(0, 12)}`
    const safeName = String(fileName || 'file.bin').trim().slice(0, 200) || 'file.bin'
    const tempPath = join(tempDir || attachmentsDir, `${id}.part`)
    writeFileSync(tempPath, Buffer.alloc(0))
    const session = {
      id,
      chatId: String(chatId || ''),
      fileName: safeName,
      mimeType: String(mimeType || 'application/octet-stream').trim() || 'application/octet-stream',
      expectedSize: cleanSize,
      receivedBytes: 0,
      tempPath,
      createdAt: Date.now(),
    }
    sessions.set(id, session)
    return {
      uploadId: id,
      chunkSize: DEFAULT_CHUNK_BYTES,
      maxBytes: MAX_CHUNKED_FILE_BYTES,
    }
  }

  async function writeChunk(uploadId, offset, buffer) {
    const session = sessions.get(uploadId)
    if (!session) throw Object.assign(new Error('upload_not_found'), { status: 404, code: 'upload_not_found' })
    const pos = Number(offset)
    if (!Number.isSafeInteger(pos) || pos < 0 || pos + buffer.length > MAX_CHUNKED_FILE_BYTES) {
      throw Object.assign(new Error('invalid_chunk_offset'), { status: 400, code: 'invalid_chunk_offset' })
    }
    const fh = await open(session.tempPath, 'r+')
    try {
      await fh.write(buffer, 0, buffer.length, pos)
    } finally {
      await fh.close()
    }
    session.receivedBytes = Math.max(session.receivedBytes, pos + buffer.length)
    return {
      uploadId,
      receivedBytes: session.receivedBytes,
      expectedSize: session.expectedSize,
      complete: session.expectedSize > 0 ? session.receivedBytes >= session.expectedSize : false,
    }
  }

  async function completeUpload(uploadId) {
    const session = sessions.get(uploadId)
    if (!session) throw Object.assign(new Error('upload_not_found'), { status: 404, code: 'upload_not_found' })
    const st = statSync(session.tempPath)
    if (session.expectedSize > 0 && st.size !== session.expectedSize) {
      throw Object.assign(new Error(`文件分块不完整（已收到 ${st.size} / 预期 ${session.expectedSize} 字节）`), { status: 400, code: 'upload_incomplete' })
    }
    const buf = await readFile(session.tempPath)
    const sha256 = createHash('sha256').update(buf).digest('hex')
    const attId = `att-${randomUUID().slice(0, 12)}`
    const finalPath = join(attachmentsDir, `${attId}.bin`)
    const metaPath = join(attachmentsDir, `${attId}.json`)
    renameSync(session.tempPath, finalPath)
    const isImage = RASTER_MIMES.has(session.mimeType.toLowerCase()) || /\.(jpe?g|png|webp|gif)$/i.test(extname(session.fileName))
    const type = isImage ? 'image' : 'file'
    const meta = {
      id: attId,
      chatId: session.chatId,
      type,
      mimeType: session.mimeType,
      fileName: session.fileName,
      size: buf.length,
      sha256,
      diskPath: finalPath,
    }
    writeFileSync(metaPath, JSON.stringify({ mimeType: meta.mimeType, fileName: meta.fileName, type: meta.type, size: meta.size, sha256 }), 'utf8')
    sessions.delete(uploadId)
    await onComplete?.(meta, buf)
    return meta
  }

  function cleanupExpired() {
    const cutoff = Date.now() - 2 * 60 * 60_000
    for (const [id, s] of sessions) {
      if (s.createdAt < cutoff) {
        try { rmSync(s.tempPath, { force: true }) } catch {}
        sessions.delete(id)
      }
    }
  }

  const timer = setInterval(cleanupExpired, 15 * 60_000)
  timer.unref?.()

  function close() {
    clearInterval(timer)
    for (const s of sessions.values()) {
      try { if (existsSync(s.tempPath)) rmSync(s.tempPath, { force: true }) } catch {}
    }
    sessions.clear()
  }

  return { initUpload, writeChunk, completeUpload, close }
}

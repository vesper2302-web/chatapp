import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const home = fileURLToPath(new URL('./', import.meta.url))
const python = join(home, 'index-tts', '.venv', 'Scripts', 'python.exe')
let worker
let idle

// The gateway serializes synthesis. Keep only one GPU worker and never pass chat text on the command line.
export function stopIndexVoice() {
  clearTimeout(idle)
  const old = worker
  worker = undefined
  old?.stdin.end()
}

function start() {
  const child = spawn(python, ['-X','utf8','-u',join(home,'worker.py')], {
    cwd: home, windowsHide: true, stdio: ['pipe','pipe','ignore']
  })
  child.stdin.on('error', () => child.kill())
  child.on('close', () => { if (child === worker) worker = undefined })
  return child
}

export function synthesize({input, voice}, signal) {
  signal.throwIfAborted()
  clearTimeout(idle)
  const child = worker ??= start()
  return new Promise((resolve, reject) => {
    const chunks = []
    let length = 0
    function finish(error, data) {
      child.stdout.off('data', receive)
      child.off('error', failed)
      child.off('close', failed)
      signal.removeEventListener('abort', failed)
      if (error) {
        if (worker === child) worker = undefined
        child.kill()
        reject(error)
      } else {
        idle = setTimeout(stopIndexVoice, 90000)
        idle.unref()
        resolve(new Response(data, {headers: {'Content-Type': 'audio/wav'}}))
      }
    }
    function failed() { finish(new Error('voice_worker_failed')) }
    function receive(chunk) {
      chunks.push(chunk)
      length += chunk.length
      if (length < 4) return
      if (chunks[0].length < 4) chunks.splice(0, chunks.length, Buffer.concat(chunks))
      const size = chunks[0].readUInt32LE(0)
      if (size > 3 * 1024 * 1024 || size <= 44 || length > size+4) return failed()
      if (length === size+4) finish(null, Buffer.concat(chunks).subarray(4))
    }
    child.once('error', failed)
    child.once('close', failed)
    signal.addEventListener('abort', failed, {once:true})
    child.stdout.on('data', receive)
    child.stdin.write(JSON.stringify({input,voice}) + '\n')
  })
}

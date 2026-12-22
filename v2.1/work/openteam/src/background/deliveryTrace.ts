// Ephemeral bridge across the 200 ms gateway polls. Never keep message bodies here.
const events: Array<{ n: number; at: number; phase: string; source: string; role: string; chars: number; images: number }> = []
let serial = 0
export function traceDelivery(phase: string, source: string | undefined, role: string, chars = 0, images = 0) {
  if (!source) return
  events.push({ n: ++serial, at: Date.now(), phase, source, role, chars, images })
  if (events.length > 96) events.shift()
}
export function recentDeliveryTrace() {
  return events.slice()
}

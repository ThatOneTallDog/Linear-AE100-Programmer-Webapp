import type { Key } from '../core/keys'

const ROWS = [697, 770, 852, 941] as const
const COLS = [1209, 1336, 1477] as const
const LAYOUT = ['123', '456', '789', '*0#'] as const

/** DTMF: each key is one row (low) tone plus one column (high) tone. */
export function dtmfFrequencies(key: Key): [low: number, high: number] {
  for (const [r, row] of LAYOUT.entries()) {
    const c = row.indexOf(key)
    if (c !== -1) return [ROWS[r]!, COLS[c]!]
  }
  throw new Error(`Not a DTMF key: ${key}`)
}

/**
 * Schedule one DTMF key on an AudioContext. The short attack/release ramp
 * avoids clicks, which voice codecs and DTMF decoders both dislike.
 */
export function scheduleTone(ctx: AudioContext, destination: AudioNode, key: Key, durationMs: number, level = 0.3): void {
  scheduleFrequencies(ctx, destination, dtmfFrequencies(key), durationMs, level)
}

/** Schedule a mix of sine tones (a DTMF pair, or one plain tone) with the same click-free envelope. */
export function scheduleFrequencies(ctx: AudioContext, destination: AudioNode, frequencies: readonly number[], durationMs: number, level = 0.3): void {
  const start = ctx.currentTime + 0.02
  const end = start + durationMs / 1000
  const gain = ctx.createGain()
  gain.gain.setValueAtTime(0, start)
  gain.gain.linearRampToValueAtTime(level, start + 0.005)
  gain.gain.setValueAtTime(level, end - 0.005)
  gain.gain.linearRampToValueAtTime(0, end)
  gain.connect(destination)
  for (const f of frequencies) {
    const osc = ctx.createOscillator()
    osc.frequency.value = f
    osc.connect(gain)
    osc.start(start)
    osc.stop(end + 0.01)
  }
}

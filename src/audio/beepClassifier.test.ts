import { describe, expect, test } from 'vitest'
import { BeepClassifier, frameHasTone } from './beepClassifier'

/** Feed [toneMs, silenceMs, toneMs, ...] in 10 ms frames; collect completed patterns. */
function run(segments: number[]) {
  const c = new BeepClassifier()
  const out: string[] = []
  let t = 0
  segments.forEach((ms, i) => {
    for (const end = t + ms; t < end; t += 10) {
      const p = c.push(i % 2 === 0, t)
      if (p) out.push(p.join(','))
    }
  })
  return out
}

describe('BeepClassifier', () => {
  test('counts short beeps and ends the pattern after a pause', () => {
    expect(run([150, 150, 150, 150, 150, 1200])).toEqual(['short,short,short'])
  })
  test('tells long from short', () => {
    expect(run([800, 1200])).toEqual(['long'])
    expect(run([800, 200, 150, 200, 150, 1200])).toEqual(['long,short,short'])
  })
  test('ignores clicks', () => expect(run([20, 1200])).toEqual([]))
  test('separates two patterns', () => expect(run([150, 1000, 150, 150, 150, 1000])).toEqual(['short', 'short,short']))
})

describe('frameHasTone', () => {
  const spectrum = (fill: number, peaks: Record<number, number> = {}) => {
    const s = new Float32Array(512).fill(fill)
    for (const [bin, db] of Object.entries(peaks)) s[Number(bin)] = db
    return s
  }
  // 48 kHz, 512 bins -> 46.9 Hz per bin; bin 21 is about 1 kHz.
  test('a narrow peak in the voice band is a tone', () => expect(frameHasTone(spectrum(-90, { 21: -30 }), 48000)).toBe(true))
  test('broadband noise is not', () => expect(frameHasTone(spectrum(-35), 48000)).toBe(false))
  test('quiet peaks and out-of-band peaks are not', () => {
    expect(frameHasTone(spectrum(-100, { 21: -70 }), 48000)).toBe(false)
    expect(frameHasTone(spectrum(-90, { 200: -20 }), 48000)).toBe(false)
  })
})

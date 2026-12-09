/**
 * Turns a stream of "is a tone sounding right now?" frames into beep patterns
 * (e.g. short + short + short). Pure logic so it can be tested without audio.
 *
 * The manual does not give beep frequencies or durations, so the thresholds
 * here are starting points to calibrate against a real unit (docs/ROADMAP.md).
 */
import type { Beep, BeepPattern } from '../core/protocol/beeps'

export interface ClassifierConfig {
  /** Shorter bursts are ignored as clicks/noise. */
  minBeepMs: number
  /** A beep at least this long counts as "long". */
  longBeepMs: number
  /** Silence after a beep that ends the pattern. */
  patternEndMs: number
}

export const DEFAULT_CLASSIFIER: ClassifierConfig = { minBeepMs: 50, longBeepMs: 500, patternEndMs: 900 }

export class BeepClassifier {
  private readonly cfg: ClassifierConfig
  private beeps: Beep[] = []
  private toneStart: number | null = null
  private lastToneEnd: number | null = null

  constructor(cfg: ClassifierConfig = DEFAULT_CLASSIFIER) {
    this.cfg = cfg
  }

  /** Feed one frame. Returns a completed pattern once enough silence has followed it. */
  push(toneActive: boolean, timeMs: number): BeepPattern | null {
    if (toneActive) {
      this.toneStart ??= timeMs
      return null
    }
    if (this.toneStart !== null) {
      const length = timeMs - this.toneStart
      if (length >= this.cfg.minBeepMs) {
        this.beeps.push(length >= this.cfg.longBeepMs ? 'long' : 'short')
        this.lastToneEnd = timeMs
      }
      this.toneStart = null
    }
    if (this.beeps.length > 0 && this.lastToneEnd !== null && timeMs - this.lastToneEnd >= this.cfg.patternEndMs) {
      const pattern = this.beeps
      this.beeps = []
      this.lastToneEnd = null
      return pattern
    }
    return null
  }
}

export interface ToneDetectorConfig {
  /** Telephone voice band to inspect. */
  bandHz: [number, number]
  /** Minimum level of the strongest bin, in dBFS. */
  minPeakDb: number
  /** How far the strongest bin must stand above the band average (a tone is narrow; speech and noise are not). */
  minProminenceDb: number
}

export const DEFAULT_TONE_DETECTOR: ToneDetectorConfig = { bandHz: [300, 3400], minPeakDb: -55, minProminenceDb: 18 }

/** Decide whether a spectrum frame (dB per FFT bin, as from AnalyserNode) contains a steady tone. */
export function frameHasTone(spectrumDb: ArrayLike<number>, sampleRate: number, cfg: ToneDetectorConfig = DEFAULT_TONE_DETECTOR): boolean {
  const binHz = sampleRate / 2 / spectrumDb.length
  const from = Math.max(1, Math.floor(cfg.bandHz[0] / binHz))
  const to = Math.min(spectrumDb.length - 1, Math.ceil(cfg.bandHz[1] / binHz))
  let peak = -Infinity
  let sum = 0
  let n = 0
  for (let i = from; i <= to; i++) {
    const v = Math.max(spectrumDb[i]!, -120)
    if (v > peak) peak = v
    sum += v
    n++
  }
  if (n === 0) return false
  return peak >= cfg.minPeakDb && peak - sum / n >= cfg.minProminenceDb
}

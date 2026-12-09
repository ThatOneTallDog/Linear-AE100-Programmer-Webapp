/**
 * Turns a stream of "is a tone sounding right now?" frames into beep patterns
 * (e.g. short + short + short). Pure logic so it can be tested without audio.
 *
 * The manual does not give beep frequencies or durations, so the thresholds
 * here are starting points. The Calibrate tab measures them on a live call and
 * saves per-site values in the audio profile (see calibration.ts).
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

/** The telephone voice band. Calibration measures over all of it before narrowing `bandHz`. */
export const TELEPHONE_BAND_HZ: readonly [number, number] = [300, 3400]

/** What one spectrum frame looks like inside a band. */
export interface SpectrumFeatures {
  /** Strongest bin, dBFS (bins are floored at -120). */
  peakDb: number
  /** Average of the bins in the band, dB. `peakDb - meanDb` is the prominence. */
  meanDb: number
  /** Centre frequency of the strongest bin. */
  peakHz: number
}

/** First and last FFT bin inspected for a band (inclusive). */
export function bandBins(binCount: number, sampleRate: number, bandHz: readonly [number, number]): [from: number, to: number] {
  const binHz = sampleRate / 2 / binCount
  return [Math.max(1, Math.floor(bandHz[0] / binHz)), Math.min(binCount - 1, Math.ceil(bandHz[1] / binHz))]
}

/**
 * Peak, mean and peak frequency of a spectrum frame (dB per FFT bin, as from
 * AnalyserNode) within a band. Null if the band holds no bins.
 */
export function spectrumFeatures(spectrumDb: ArrayLike<number>, sampleRate: number, bandHz: readonly [number, number] = TELEPHONE_BAND_HZ): SpectrumFeatures | null {
  const binHz = sampleRate / 2 / spectrumDb.length
  const [from, to] = bandBins(spectrumDb.length, sampleRate, bandHz)
  let peak = -Infinity
  let peakBin = from
  let sum = 0
  let n = 0
  for (let i = from; i <= to; i++) {
    const v = Math.max(spectrumDb[i]!, -120)
    if (v > peak) {
      peak = v
      peakBin = i
    }
    sum += v
    n++
  }
  if (n === 0) return null
  return { peakDb: peak, meanDb: sum / n, peakHz: peakBin * binHz }
}

/** The tone test on precomputed features (same rule as `frameHasTone`). */
export function featuresHaveTone(f: SpectrumFeatures, cfg: ToneDetectorConfig): boolean {
  return f.peakDb >= cfg.minPeakDb && f.peakDb - f.meanDb >= cfg.minProminenceDb
}

/** Decide whether a spectrum frame (dB per FFT bin, as from AnalyserNode) contains a steady tone. */
export function frameHasTone(spectrumDb: ArrayLike<number>, sampleRate: number, cfg: ToneDetectorConfig = DEFAULT_TONE_DETECTOR): boolean {
  const f = spectrumFeatures(spectrumDb, sampleRate, cfg.bandHz)
  return f !== null && featuresHaveTone(f, cfg)
}

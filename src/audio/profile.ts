/**
 * Per-site audio setup: how tones reach the unit and how its beeps are recognised.
 * Saved with the site (localStorage and backups). Device ids are specific to this
 * browser; a saved device that is not connected makes a session fail to start (setSinkId and
 * getUserMedia reject), so the status banners and the audio setup fields say so.
 */
import { DEFAULT_TIMING } from '../core/sync/plan'
import { type ClassifierConfig, DEFAULT_CLASSIFIER, DEFAULT_TONE_DETECTOR, type ToneDetectorConfig } from './beepClassifier'

export interface CalibrationRecord {
  /** ISO time the values were saved. */
  at: string
  source: 'auto' | 'manual'
  /** Human-readable findings, e.g. "Beep tone ≈ 1.0 kHz", "Shortest reliable tone 90 ms". */
  notes: string[]
}

export interface AudioProfile {
  /** '' = system default. */
  outputDeviceId: string
  /** '' = system default. */
  inputDeviceId: string
  /** 0-1 output level of the tones. */
  level: number
  toneMs: number
  gapMs: number
  classifier: ClassifierConfig
  detector: ToneDetectorConfig
  /** null = the defaults have never been calibrated for this site. */
  calibration: CalibrationRecord | null
}

export const DEFAULT_AUDIO_PROFILE: AudioProfile = {
  outputDeviceId: '',
  inputDeviceId: '',
  level: 0.3,
  toneMs: DEFAULT_TIMING.toneMs,
  gapMs: DEFAULT_TIMING.gapMs,
  classifier: { ...DEFAULT_CLASSIFIER },
  detector: { ...DEFAULT_TONE_DETECTOR, bandHz: [...DEFAULT_TONE_DETECTOR.bandHz] },
  calibration: null,
}

const num = (v: unknown, fallback: number, min: number, max: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback

/** Fill gaps and clamp values from stored or imported data. Never throws. */
export function normalizeAudioProfile(raw: unknown): AudioProfile {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<AudioProfile>
  const d = DEFAULT_AUDIO_PROFILE
  const c = (r.classifier ?? {}) as Partial<ClassifierConfig>
  const t = (r.detector ?? {}) as Partial<ToneDetectorConfig>
  const band = Array.isArray(t.bandHz) && t.bandHz.length === 2 ? t.bandHz : d.detector.bandHz
  const lo = num(band[0], d.detector.bandHz[0], 100, 3900)
  const hi = num(band[1], d.detector.bandHz[1], 200, 4000)
  const cal = r.calibration
  return {
    outputDeviceId: typeof r.outputDeviceId === 'string' ? r.outputDeviceId : '',
    inputDeviceId: typeof r.inputDeviceId === 'string' ? r.inputDeviceId : '',
    level: num(r.level, d.level, 0.01, 1),
    toneMs: num(r.toneMs, d.toneMs, 40, 1000),
    gapMs: num(r.gapMs, d.gapMs, 40, 2000),
    classifier: {
      minBeepMs: num(c.minBeepMs, d.classifier.minBeepMs, 10, 500),
      longBeepMs: num(c.longBeepMs, d.classifier.longBeepMs, 50, 5000),
      patternEndMs: num(c.patternEndMs, d.classifier.patternEndMs, 100, 5000),
    },
    detector: {
      bandHz: lo < hi ? [lo, hi] : [...d.detector.bandHz],
      minPeakDb: num(t.minPeakDb, d.detector.minPeakDb, -120, 0),
      minProminenceDb: num(t.minProminenceDb, d.detector.minProminenceDb, 1, 80),
    },
    calibration:
      cal && typeof cal === 'object' && typeof cal.at === 'string'
        ? { at: cal.at, source: cal.source === 'manual' ? 'manual' : 'auto', notes: Array.isArray(cal.notes) ? cal.notes.filter((n): n is string => typeof n === 'string') : [] }
        : null,
  }
}

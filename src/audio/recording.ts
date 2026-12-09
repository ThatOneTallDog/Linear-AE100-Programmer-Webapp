/**
 * Raw microphone frames for calibration: one spectrum every ~10 ms, its features over the whole
 * telephone band, and a flag for frames where our own DTMF was playing. Pure, so the analysis
 * and the simulated call (tests, rehearsal) share it with the real AudioTransport.
 */
import type { Key } from '../core/keys'
import { type SpectrumFeatures, TELEPHONE_BAND_HZ, type ToneDetectorConfig, bandBins, frameHasTone, spectrumFeatures } from './beepClassifier'

/** Nominal spacing of recorded frames (the real one jitters with browser timers). */
export const FRAME_MS = 10

/**
 * The part of each spectrum that is kept for replay. It covers every band the audio profile
 * accepts (normalizeAudioProfile clamps bandHz to 100-4000 Hz), so any detector setting can be
 * replayed exactly.
 */
export const STORED_BAND_HZ: readonly [number, number] = [100, 4000]

export interface RecordedFrame extends SpectrumFeatures {
  /** ms since the recording started. Features are over TELEPHONE_BAND_HZ. */
  t: number
  /** Our own DTMF was playing, or had just stopped (echo guard): never treated as the unit's sound. */
  sending: boolean
  /** dB per FFT bin from `Recording.firstBin` on, covering STORED_BAND_HZ. */
  bins: Float32Array
}

export interface Recording {
  sampleRate: number
  /** Bins in a full spectrum (AnalyserNode.frequencyBinCount). */
  binCount: number
  /** Index in the full spectrum of `bins[0]` of every frame. */
  firstBin: number
  frames: RecordedFrame[]
}

export function newRecording(sampleRate: number, binCount: number): Recording {
  return { sampleRate, binCount, firstBin: bandBins(binCount, sampleRate, STORED_BAND_HZ)[0], frames: [] }
}

/**
 * Turn one full spectrum into a frame and append it. Frames taken while we send are stored blank:
 * they are never analysed, and keeping them would keep our DTMF, master password included.
 */
export function captureFrame(rec: Recording, spectrumDb: ArrayLike<number>, t: number, sending: boolean): RecordedFrame {
  const [from, to] = bandBins(rec.binCount, rec.sampleRate, STORED_BAND_HZ)
  const bins = new Float32Array(to - from + 1).fill(-120)
  const blank = { peakDb: -120, meanDb: -120, peakHz: 0 }
  if (!sending) for (let i = from; i <= to; i++) bins[i - from] = spectrumDb[i]!
  const f = sending ? blank : (spectrumFeatures(spectrumDb, rec.sampleRate, TELEPHONE_BAND_HZ) ?? blank)
  const frame: RecordedFrame = { t, sending, ...f, bins }
  rec.frames.push(frame)
  return frame
}

/**
 * Rebuild a full spectrum for a recorded frame so the live code (frameHasTone) can be replayed on it.
 * Bins outside STORED_BAND_HZ read as -120 dB, the floor frameHasTone applies anyway.
 */
export function replaySpectrum(rec: Recording, frame: RecordedFrame, scratch?: Float32Array): Float32Array {
  const out = scratch && scratch.length === rec.binCount ? scratch : new Float32Array(rec.binCount)
  out.fill(-120)
  out.set(frame.bins, rec.firstBin)
  return out
}

/** A replayer that answers "would the live detector call this frame a tone?" with any config. */
export function toneReplayer(rec: Recording, cfg: ToneDetectorConfig): (frame: RecordedFrame) => boolean {
  const scratch = new Float32Array(rec.binCount)
  return (frame) => !frame.sending && frameHasTone(replaySpectrum(rec, frame, scratch), rec.sampleRate, cfg)
}

/** Features of a recorded frame over another band (e.g. a proposed `bandHz`). */
export function frameFeatures(rec: Recording, frame: RecordedFrame, bandHz: readonly [number, number], scratch?: Float32Array): SpectrumFeatures | null {
  return spectrumFeatures(replaySpectrum(rec, frame, scratch), rec.sampleRate, bandHz)
}

/**
 * What calibration needs from a call: keys out, frames in, one clock. AudioTransport (real call)
 * and SimulatedCall (tests, rehearsal) both provide it.
 */
export interface CalibrationLink {
  /** Sound one key; resolves when it has ended. */
  sendKey(key: Key, durationMs: number): Promise<void>
  sleep(ms: number): Promise<void>
  /** Start capturing frames into a fresh recording, which keeps growing until stopRecording. */
  startRecording(): Recording
  stopRecording(): Recording
  /** ms on the recording clock (the `t` of its frames). */
  now(): number
}

/** Frames with fromMs <= t < toMs (frames are in time order). */
export function framesBetween(rec: Recording, fromMs: number, toMs: number): RecordedFrame[] {
  const first = (ms: number) => {
    let lo = 0
    let hi = rec.frames.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (rec.frames[mid]!.t < ms) lo = mid + 1
      else hi = mid
    }
    return lo
  }
  return rec.frames.slice(first(fromMs), first(toMs))
}

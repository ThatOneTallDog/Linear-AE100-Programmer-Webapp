/**
 * A synthetic phone call to a virtual AE-100, at the level of microphone spectrum frames.
 *
 * It wraps the protocol simulator (core/session/simulator.ts) for what the unit answers, and
 * synthesises what the microphone would hear, in virtual time: a noise floor, the unit's beeps at a
 * chosen frequency and duration, and the echo of our own DTMF. Keys shorter than a chosen minimum
 * are not heard by the unit. Everything about the sound (frequency, durations, levels) is made up
 * for testing and rehearsal; none of it describes a real AE-100.
 */
import type { Key } from '../core/keys'
import { type BeepPattern, samePattern } from '../core/protocol/beeps'
import { CALIBRATION_PROBES } from '../core/protocol/commands'
import { Ae100Simulator } from '../core/session/simulator'
import { dtmfFrequencies } from './dtmf'
import { type CalibrationLink, FRAME_MS, type Recording, STORED_BAND_HZ, captureFrame, newRecording } from './recording'
import { bandBins } from './beepClassifier'

export interface SyntheticUnit {
  /** Beep frequency, Hz. */
  beepHz: number
  /** A second tone sounding with every beep (a dual-tone or harmonic-rich beeper). */
  secondHz?: number
  shortMs: number
  longMs: number
  /** Silence between the beeps of one pattern. */
  gapMs: number
  /** From the end of a key to the first beep of the answer. */
  responseMs: number
  /** Level of the beep's spectral peak, dBFS. */
  beepDb: number
  /** Average noise level per FFT bin, dBFS. */
  noiseDb: number
  /** Keys shorter than this never reach the unit. */
  minToneMs: number
  /** Keys shorter than this (and at least minToneMs) reach it half the time. */
  flakyBelowMs?: number
  /** Level of our own DTMF picked up by the microphone while we send (undefined = none). */
  echoDb?: number
  /** Standard method: the unit stays silent after a step number (PROTOCOL.md question 1). */
  silentAfterStepNumber?: boolean
  /** Replace the answer to the unknown-step probe (undefined = the simulator's error beeps). */
  unknownStepAnswer?: BeepPattern | null
}

export const SYNTHETIC_UNITS = {
  quiet1k: { beepHz: 1000, shortMs: 150, longMs: 800, gapMs: 150, responseMs: 180, beepDb: -30, noiseDb: -85, minToneMs: 70, flakyBelowMs: 80, echoDb: -25 },
  noisy2k: { beepHz: 2200, shortMs: 100, longMs: 450, gapMs: 250, responseMs: 220, beepDb: -42, noiseDb: -66, minToneMs: 95, echoDb: -30 },
  tooNoisy: { beepHz: 1000, shortMs: 150, longMs: 800, gapMs: 150, responseMs: 180, beepDb: -47, noiseDb: -60, minToneMs: 70 },
} as const satisfies Record<string, SyntheticUnit>

export const SYNTHETIC_UNIT_TITLES: Record<keyof typeof SYNTHETIC_UNITS, string> = {
  quiet1k: 'Synthetic unit: 1 kHz beeps, quiet line',
  noisy2k: 'Synthetic unit: 2.2 kHz beeps, noisy line',
  tooNoisy: 'Synthetic unit: beeps buried in noise (calibration should refuse)',
}

/** Analyser window: 1024 samples. */
const FFT_SIZE = 1024
/** Matches AudioTransport: tones start 20 ms after scheduling; sendKey waits 30 ms past the end; echo guard 120 ms. */
const TONE_START_MS = 20
const SEND_TAIL_MS = 30
const ECHO_GUARD_MS = 120

/** The simulator's interim answers (core/session/simulator.ts), to follow where it is in a step. */
const INTERIM: Record<'standard' | 'alternate', BeepPattern> = { standard: ['short', 'short'], alternate: ['short'] }

interface Sound {
  kind: 'beep' | 'echo'
  from: number
  to: number
  hz: readonly number[]
  db: number
}

/** Small seeded PRNG (mulberry32) so synthetic calls are repeatable. */
function prng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export interface SimulatedCallOptions {
  sampleRate?: number
  seed?: number
  /** 0 = virtual time (tests); 0.1 = ten times faster than real time (rehearsal). */
  realtime?: number
}

export class SimulatedCall implements CalibrationLink {
  readonly sim: Ae100Simulator
  readonly unit: SyntheticUnit
  private readonly sampleRate: number
  private readonly binCount = FFT_SIZE / 2
  private readonly windowMs: number
  private readonly realtime: number
  private readonly random: () => number
  private clock = 0
  private sounds: Sound[] = []
  private sendingKey = false
  private guardUntil = -Infinity
  private recording: Recording | null = null
  private recordStart = 0
  private nextFrameAt = 0
  private lastPeakDb = -120
  private readonly spectrum: Float32Array
  /** Digits of the field being entered, and whether it is the step number. */
  private field = ''
  private atStepNumber = false

  constructor(unit: SyntheticUnit, sim: Ae100Simulator = new Ae100Simulator(), options: SimulatedCallOptions = {}) {
    this.unit = unit
    this.sim = sim
    this.sampleRate = options.sampleRate ?? 48000
    this.realtime = options.realtime ?? 0
    this.random = prng(options.seed ?? 1)
    this.windowMs = (FFT_SIZE / this.sampleRate) * 1000
    this.spectrum = new Float32Array(this.binCount)
    sim.answer() // the status beeps have finished before calibration starts
  }

  now(): number {
    return this.clock - this.recordStart
  }

  /** Peak level of the latest frame, for the input meter. */
  levelDb(): number {
    return this.lastPeakDb
  }

  startRecording(): Recording {
    this.recording = newRecording(this.sampleRate, this.binCount)
    this.recordStart = this.clock
    this.nextFrameAt = this.clock
    return this.recording
  }

  stopRecording(): Recording {
    const r = this.recording
    if (!r) throw new Error('Not recording')
    this.recording = null
    return r
  }

  async sleep(ms: number): Promise<void> {
    await this.advance(ms)
  }

  async sendKey(key: Key, durationMs: number): Promise<void> {
    const start = this.clock + TONE_START_MS
    const end = start + durationMs
    if (this.unit.echoDb !== undefined) this.sounds.push({ kind: 'echo', from: start, to: end, hz: dtmfFrequencies(key), db: this.unit.echoDb })
    const heard = durationMs >= this.unit.minToneMs && !(this.unit.flakyBelowMs !== undefined && durationMs < this.unit.flakyBelowMs && this.random() < 0.5)
    if (heard) {
      const answer = this.press(key, durationMs, end)
      if (answer && answer.length > 0) this.schedule(answer, end + this.unit.responseMs)
    }
    this.sendingKey = true
    await this.advance(durationMs + SEND_TAIL_MS)
    this.sendingKey = false
    this.guardUntil = this.clock + ECHO_GUARD_MS
  }

  /**
   * Test helper: as if a key had just been sent and the unit answered with `pattern`
   * (the protocol simulator is not involved).
   */
  async keyThenAnswer(pattern: BeepPattern, toneMs = 120): Promise<void> {
    const end = this.clock + TONE_START_MS + toneMs
    this.schedule(pattern, end + this.unit.responseMs)
    this.sendingKey = true
    await this.advance(toneMs + SEND_TAIL_MS)
    this.sendingKey = false
    this.guardUntil = this.clock + ECHO_GUARD_MS
  }

  /** Pass a key to the protocol simulator, applying the unit's quirks to its answer. */
  private press(key: Key, durationMs: number, at: number): BeepPattern | null {
    const wasInCommand = this.sim.phase === 'command'
    const answer = this.sim.press(key, durationMs, at)
    if (!wasInCommand || this.sim.phase !== 'command') {
      // Logging on (or leaving): a new step starts next.
      this.field = ''
      this.atStepNumber = true
      return answer
    }
    if (key !== '#') {
      // A digit extends the field; `*` clears the partly entered step.
      this.field = key === '*' ? '' : this.field + key
      if (key === '*') this.atStepNumber = true
      return answer
    }
    let heard = answer
    if (this.atStepNumber && this.field === CALIBRATION_PROBES.unknownStep && this.unit.unknownStepAnswer !== undefined) heard = this.unit.unknownStepAnswer
    else if (this.atStepNumber && this.unit.silentAfterStepNumber && this.sim.method === 'standard' && answer && samePattern(answer, INTERIM.standard)) heard = null
    // The simulator's own answer says where it is: after an interim answer a value field follows;
    // after an error or a complete command a new step starts; no answer = still inside a text field.
    if (answer !== null) this.atStepNumber = !samePattern(answer, INTERIM[this.sim.method])
    this.field = ''
    return heard
  }

  private schedule(pattern: BeepPattern, at: number): void {
    const busyUntil = this.sounds.filter((s) => s.kind === 'beep').reduce((m, s) => Math.max(m, s.to), -Infinity)
    let t = Math.max(at, busyUntil + this.unit.gapMs)
    const hz = this.unit.secondHz ? [this.unit.beepHz, this.unit.secondHz] : [this.unit.beepHz]
    for (const beep of pattern) {
      const len = beep === 'long' ? this.unit.longMs : this.unit.shortMs
      this.sounds.push({ kind: 'beep', from: t, to: t + len, hz, db: this.unit.beepDb })
      t += len + this.unit.gapMs
    }
  }

  private async advance(ms: number): Promise<void> {
    const target = this.clock + ms
    while (this.nextFrameAt <= target) {
      if (this.recording) this.frame(this.nextFrameAt)
      this.nextFrameAt += FRAME_MS
    }
    this.clock = target
    this.sounds = this.sounds.filter((s) => s.to > this.clock - this.windowMs)
    if (this.realtime > 0) await new Promise((r) => setTimeout(r, ms * this.realtime))
  }

  /** Synthesise the analyser spectrum at time `at` (window = the preceding FFT_SIZE samples). */
  private frame(at: number): void {
    const binHz = this.sampleRate / 2 / this.binCount
    const [from, to] = bandBins(this.binCount, this.sampleRate, STORED_BAND_HZ)
    const s = this.spectrum
    s.fill(-120)
    // Noise: the dB of an exponential variable, as for a periodogram bin of white noise.
    for (let i = from; i <= to; i++) s[i] = this.unit.noiseDb + 10 * Math.log10(-Math.log(1 - this.random()) + 1e-12)
    for (const snd of this.sounds) {
      const overlap = (Math.min(at, snd.to) - Math.max(at - this.windowMs, snd.from)) / this.windowMs
      if (overlap <= 0) continue
      const level = snd.db + 20 * Math.log10(overlap)
      for (const hz of snd.hz) {
        const centre = hz / binHz
        // Each tone wanders independently (±0.5 dB; ±1.5 dB for dual tones, so either can peak).
        const jitter = (snd.hz.length > 1 ? 3 : 1) * (this.random() - 0.5)
        for (let i = Math.max(from, Math.floor(centre) - 3); i <= Math.min(to, Math.ceil(centre) + 3); i++) {
          const d = i - centre
          const tone = level + jitter - 12 * d * d // a narrow main lobe
          s[i] = 10 * Math.log10(10 ** (s[i]! / 10) + 10 ** (tone / 10))
        }
      }
    }
    const sending = this.sendingKey || at < this.guardUntil
    const f = captureFrame(this.recording!, s, at - this.recordStart, sending)
    if (!sending) this.lastPeakDb = f.peakDb
  }
}

/**
 * Real-call transport: DTMF out of the chosen speaker (or virtual audio cable),
 * beeps in from the chosen microphone. The user's dialer app (Teams, softphone,
 * a handset on speaker) carries the audio to and from the AE-100.
 */
import type { Key } from '../core/keys'
import type { BeepPattern } from '../core/protocol/beeps'
import type { Transport } from '../core/session/runner'
import { BeepClassifier, type ClassifierConfig, DEFAULT_CLASSIFIER, DEFAULT_TONE_DETECTOR, type ToneDetectorConfig, frameHasTone } from './beepClassifier'
import { scheduleFrequencies, scheduleTone } from './dtmf'
import { FRAME_MS as RECORD_FRAME_MS, type Recording, captureFrame, newRecording } from './recording'

export interface AudioOptions {
  outputDeviceId?: string
  inputDeviceId?: string
  /** 0-1 output level of the tones. */
  level?: number
  /** Open the microphone (needed for verify mode and the level meter). */
  listen?: boolean
  classifier?: ClassifierConfig
  detector?: ToneDetectorConfig
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

/** The AudioContext constructor (prefixed in old Safari), or null without Web Audio. */
function audioContextClass(): typeof AudioContext | null {
  const w = (typeof window !== 'undefined' ? window : globalThis) as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext }
  return w.AudioContext ?? w.webkitAudioContext ?? null
}

function newAudioContext(): AudioContext {
  const Ctx = audioContextClass()
  if (!Ctx) throw new Error('This browser cannot play audio (no Web Audio). Use guided mode.')
  return new Ctx()
}

const FRAME_MS = 10
/** Ignore the microphone briefly after we stop sending, so our own tones are not counted. */
const ECHO_GUARD_MS = 120

export class AudioTransport implements Transport {
  private ctx: AudioContext | null = null
  private stream: MediaStream | null = null
  private analyser: AnalyserNode | null = null
  private spectrum: Float32Array<ArrayBuffer> | null = null
  private lastSendEnd = 0
  /** Keys currently being sounded (sendKey in progress). */
  private sendingKeys = 0
  private recorder: { recording: Recording; start: number; timer: ReturnType<typeof setInterval> } | null = null
  private readonly options: AudioOptions

  constructor(options: AudioOptions = {}) {
    this.options = options
  }

  /** Must be called from a user gesture (browser autoplay and microphone rules). */
  async start(): Promise<void> {
    const ctx = newAudioContext()
    this.ctx = ctx
    const sinkable = ctx as AudioContext & { setSinkId?: (id: string) => Promise<void> }
    if (this.options.outputDeviceId && sinkable.setSinkId) await sinkable.setSinkId(this.options.outputDeviceId)
    if (this.options.listen) {
      // Browser voice processing would strip the very beeps we are listening for.
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          deviceId: this.options.inputDeviceId ? { exact: this.options.inputDeviceId } : undefined,
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      })
      const analyser = ctx.createAnalyser()
      analyser.fftSize = 1024
      analyser.smoothingTimeConstant = 0
      ctx.createMediaStreamSource(this.stream).connect(analyser)
      this.analyser = analyser
      this.spectrum = new Float32Array(analyser.frequencyBinCount)
    }
    await ctx.resume()
  }

  async stop(): Promise<void> {
    if (this.recorder) this.stopRecording()
    this.stream?.getTracks().forEach((t) => t.stop())
    await this.ctx?.close()
    this.ctx = null
    this.stream = null
    this.analyser = null
  }

  /** True if the output device could not be chosen (browser lacks setSinkId). */
  static get outputSelectionSupported(): boolean {
    return typeof AudioContext !== 'undefined' && 'setSinkId' in AudioContext.prototype
  }

  async sendKey(key: Key, durationMs: number): Promise<void> {
    if (!this.ctx) throw new Error('Audio is not started')
    this.sendingKeys++
    try {
      scheduleTone(this.ctx, this.ctx.destination, key, durationMs, this.options.level ?? 0.3)
      await sleep(durationMs + 30)
    } finally {
      this.sendingKeys--
      this.lastSendEnd = performance.now()
    }
  }

  /**
   * Start capturing raw frames (calibration): every ~10 ms, the spectrum's features over the
   * telephone band plus the bins needed to replay it, tagged `sending` while our own DTMF plays and
   * for the echo guard after it. Replaces any capture in progress. The tab must stay in the
   * foreground: browsers slow timers in background tabs.
   */
  startRecording(): Recording {
    if (!this.analyser || !this.spectrum || !this.ctx) throw new Error('The microphone is not open; enable listening')
    if (this.recorder) this.stopRecording()
    const recording = newRecording(this.ctx.sampleRate, this.analyser.frequencyBinCount)
    const start = performance.now()
    const tick = () => {
      if (!this.analyser || !this.spectrum || !this.ctx) return
      const now = performance.now()
      this.analyser.getFloatFrequencyData(this.spectrum)
      captureFrame(recording, this.spectrum, now - start, this.sendingAt(now))
    }
    this.recorder = { recording, start, timer: setInterval(tick, RECORD_FRAME_MS) }
    return recording
  }

  /** Stop capturing and return everything captured. */
  stopRecording(): Recording {
    const r = this.recorder
    if (!r) throw new Error('Not recording')
    clearInterval(r.timer)
    this.recorder = null
    return r.recording
  }

  /** ms on the recording clock (the `t` of recorded frames). */
  now(): number {
    return performance.now() - (this.recorder?.start ?? 0)
  }

  /** Is our own tone (or its echo) on the line at `now`? Includes the output device's latency. */
  private sendingAt(now: number): boolean {
    const latencyMs = ((this.ctx?.outputLatency ?? 0) + (this.ctx?.baseLatency ?? 0)) * 1000
    return this.sendingKeys > 0 || now < this.lastSendEnd + ECHO_GUARD_MS + latencyMs
  }

  sleep(ms: number): Promise<void> {
    return sleep(ms)
  }

  /** Is a steady tone present on the microphone right now? */
  toneNow(): boolean {
    if (!this.analyser || !this.spectrum || !this.ctx) return false
    this.analyser.getFloatFrequencyData(this.spectrum)
    return frameHasTone(this.spectrum, this.ctx.sampleRate, this.options.detector ?? DEFAULT_TONE_DETECTOR)
  }

  /** Peak level in dBFS, for the input meter. */
  levelDb(): number {
    if (!this.analyser || !this.spectrum) return -120
    this.analyser.getFloatFrequencyData(this.spectrum)
    return this.spectrum.reduce((m, v) => Math.max(m, v), -120)
  }

  async listen(timeoutMs: number): Promise<BeepPattern | null> {
    if (!this.analyser) throw new Error('The microphone is not open; use blind mode or enable listening')
    const guard = this.lastSendEnd + ECHO_GUARD_MS - performance.now()
    if (guard > 0) await sleep(guard)
    const classifier = new BeepClassifier(this.options.classifier ?? DEFAULT_CLASSIFIER)
    const start = performance.now()
    let heardSomething = false
    // Keep listening past the timeout while a pattern is still in progress.
    for (;;) {
      const now = performance.now()
      const active = this.toneNow()
      heardSomething ||= active
      const pattern = classifier.push(active, now)
      if (pattern) return pattern
      if (!heardSomething && now - start > timeoutMs) return null
      if (now - start > timeoutMs + 6000) return null
      await sleep(FRAME_MS)
    }
  }
}

/**
 * A plain tone (one frequency, so no DTMF decoder takes it for a key) through the chosen output at the
 * chosen level, so the user can hear where the tones go. Call from a click (autoplay rules). Rejects
 * with NotFoundError if the output device is not connected.
 */
export async function playTestTone(options: { outputDeviceId?: string; level?: number; durationMs?: number } = {}): Promise<void> {
  const ctx = newAudioContext()
  try {
    const sinkable = ctx as AudioContext & { setSinkId?: (id: string) => Promise<void> }
    if (options.outputDeviceId && sinkable.setSinkId) await sinkable.setSinkId(options.outputDeviceId)
    await ctx.resume()
    const ms = options.durationMs ?? 600
    scheduleFrequencies(ctx, ctx.destination, [TEST_TONE_HZ], ms, options.level ?? 0.3)
    await sleep(ms + 80)
  } finally {
    await ctx.close().catch(() => {})
  }
}

/** Not a DTMF frequency. */
export const TEST_TONE_HZ = 440

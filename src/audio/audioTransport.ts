/**
 * Real-call transport: DTMF out of the chosen speaker (or virtual audio cable),
 * beeps in from the chosen microphone. The user's dialer app (Teams, softphone,
 * a handset on speaker) carries the audio to and from the AE-100.
 */
import type { Key } from '../core/keys'
import type { BeepPattern } from '../core/protocol/beeps'
import type { Transport } from '../core/session/runner'
import { BeepClassifier, type ClassifierConfig, DEFAULT_CLASSIFIER, DEFAULT_TONE_DETECTOR, type ToneDetectorConfig, frameHasTone } from './beepClassifier'
import { scheduleTone } from './dtmf'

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
const FRAME_MS = 10
/** Ignore the microphone briefly after we stop sending, so our own tones are not counted. */
const ECHO_GUARD_MS = 120

export class AudioTransport implements Transport {
  private ctx: AudioContext | null = null
  private stream: MediaStream | null = null
  private analyser: AnalyserNode | null = null
  private spectrum: Float32Array<ArrayBuffer> | null = null
  private lastSendEnd = 0
  private readonly options: AudioOptions

  constructor(options: AudioOptions = {}) {
    this.options = options
  }

  /** Must be called from a user gesture (browser autoplay and microphone rules). */
  async start(): Promise<void> {
    const ctx = new AudioContext()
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
    scheduleTone(this.ctx, this.ctx.destination, key, durationMs, this.options.level ?? 0.3)
    await sleep(durationMs + 30)
    this.lastSendEnd = performance.now()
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

export async function listAudioDevices(): Promise<{ inputs: MediaDeviceInfo[]; outputs: MediaDeviceInfo[] }> {
  const devices = await navigator.mediaDevices.enumerateDevices()
  return { inputs: devices.filter((d) => d.kind === 'audioinput'), outputs: devices.filter((d) => d.kind === 'audiooutput') }
}

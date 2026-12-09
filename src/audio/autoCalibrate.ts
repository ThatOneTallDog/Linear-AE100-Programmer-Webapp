/**
 * Auto-calibration on a live call (or a SimulatedCall): records the line while sending known key
 * sequences, then hands the recording to the pure analysis in calibration.ts.
 *
 * Stages, runnable together or one at a time:
 *   noise   ~3 s of the connected call with nothing sent.
 *   learn   log on, an interim probe (harmless step number + # + *), an unknown-step probe
 *           (+ *), exit. Never sends a value, so no setting can change. Includes its own noise
 *           recording when run alone.
 *   timing  the interim probe at decreasing tone lengths, 3 trials each, judged with the learned
 *           (or saved) detection settings.
 *
 * The master password is used for the log-on keys only. It is never logged, put in an event or a
 * result, and the frames recorded while keys are sent are stored blank (recording.ts).
 */
import { type Key, type ProgrammingMethod, type Signal, type Step } from '../core/keys'
import { acceptedPatterns, describePattern, samePattern } from '../core/protocol/beeps'
import { type Dialect, build } from '../core/protocol/builders'
import { CALIBRATION_PROBES, LIMITS, command } from '../core/protocol/commands'
import { type AudioProfile, normalizeAudioProfile } from './profile'
import {
  type CalibrationAnalysis,
  type DetectionConfig,
  type NoiseSummary,
  type StimulusWindow,
  type TimeWindow,
  type TimingRecommendation,
  type TimingTrial,
  analyzeCalibration,
  checkStimuli,
  classifyWindow,
  describeNoise,
  recommendTiming,
  summarizeNoise,
} from './calibration'
import { type CalibrationLink, type Recording, framesBetween } from './recording'

export type StageId = 'noise' | 'learn' | 'timing'
export const STAGE_ORDER: readonly StageId[] = ['noise', 'learn', 'timing']
export const STAGE_TITLES: Record<StageId, string> = { noise: 'Noise floor', learn: 'Learn the beeps', timing: 'Tone timing' }

/** Tone lengths tried by the timing stage, longest first; the gap equals the tone. */
export const SWEEP_MS: readonly number[] = [200, 160, 130, 110, 90, 75, 60]
export const TRIALS_PER_LENGTH = 3
/** Quiet-line recording. */
export const NOISE_MS = 3000
/** Keys outside the timing sweep are sent at least this long (and with at least this gap). */
export const SAFE_TONE_MS = 150
/** How long to listen after the last key of a stimulus before deciding it is over. */
const LISTEN_MS: Record<Signal, number> = { status: 3000, login: 3000, interim: 2500, complete: 3000, exit: 3000, error: 3500, poll: 3000 }
/** Keep listening while something is still sounding, up to this much longer. */
const MAX_EXTRA_LISTEN_MS = 5000
/** Pause after the `*` that ends a probe. */
const SETTLE_MS = 400

export interface CurrentAudio extends DetectionConfig {
  toneMs: number
  gapMs: number
}

export interface CalibrationRequest {
  stages: readonly StageId[]
  method: ProgrammingMethod
  unitNumber: number
  /** Used for the log-on keys only; never stored, logged or returned. */
  masterPassword: string
  current: CurrentAudio
  sweepMs?: readonly number[]
  trialsPerLength?: number
  signal?: AbortSignal
  onEvent?: (e: CalibrationEvent) => void
}

export type StageState = 'running' | 'done' | 'failed' | 'skipped'

export type CalibrationEvent =
  | { type: 'stage'; stage: StageId; state: StageState; detail?: string }
  | { type: 'log'; message: string }
  | { type: 'trial'; toneMs: number; ok: boolean; heard: string; index: number; total: number }

export interface CalibrationOutcome {
  method: ProgrammingMethod
  stages: StageId[]
  noise: NoiseSummary | null
  analysis: CalibrationAnalysis | null
  timing: TimingRecommendation | null
  /** Stopped by the user (or the page). */
  aborted: boolean
  /** Why the run stopped early, if it did. */
  error: string | null
  /** Longest pause between two keys while logged on; kept far below the inactivity timeout. */
  longestKeyPauseMs: number
  durationMs: number
}

class Aborted extends Error {}
class Stop extends Error {}

/** Rough duration of a run, for the instructions. */
export function estimateCalibrationMs(stages: readonly StageId[], current: Pick<CurrentAudio, 'toneMs' | 'gapMs'>): number {
  const key = Math.max(current.toneMs, SAFE_TONE_MS) + Math.max(current.gapMs, SAFE_TONE_MS)
  let ms = NOISE_MS
  if (stages.includes('learn') || stages.includes('timing')) ms += 8 * key + LISTEN_MS.login + 3 * key + LISTEN_MS.exit
  if (stages.includes('learn')) ms += 2 * (4 * key + SETTLE_MS) + LISTEN_MS.interim + LISTEN_MS.error
  if (stages.includes('timing')) ms += SWEEP_MS.reduce((s, l) => s + TRIALS_PER_LENGTH * (6 * l + 2 * SAFE_TONE_MS + 2000 + SETTLE_MS), 0)
  return ms
}

export async function runCalibration(link: CalibrationLink, req: CalibrationRequest): Promise<CalibrationOutcome> {
  const d: Dialect = { method: req.method, nameCase: 'title' }
  const emit = req.onEvent ?? (() => {})
  const log = (message: string) => emit({ type: 'log', message })
  const stages = STAGE_ORDER.filter((s) => req.stages.includes(s))
  if (stages.length === 0) throw new Error('Choose at least one calibration stage')
  const safe = { toneMs: Math.max(req.current.toneMs, SAFE_TONE_MS), gapMs: Math.max(req.current.gapMs, SAFE_TONE_MS) }
  const outcome: CalibrationOutcome = { method: req.method, stages, noise: null, analysis: null, timing: null, aborted: false, error: null, longestKeyPauseMs: 0, durationMs: 0 }

  const rec: Recording = link.startRecording()
  const startedAt = link.now()
  let loggedOn = false
  let lastKeyAt: number | null = null
  let noiseWindow: TimeWindow | null = null
  let activityDb = req.current.detector.minPeakDb
  const stimuli: StimulusWindow[] = []
  let current: StageId | null = null

  const check = () => {
    if (req.signal?.aborted) throw new Aborted()
  }
  const wait = async (ms: number) => {
    for (let left = ms; left > 0; left -= 250) {
      check()
      await link.sleep(Math.min(250, left))
    }
  }
  const send = async (key: Key, toneMs: number) => {
    check()
    if (loggedOn && lastKeyAt !== null) outcome.longestKeyPauseMs = Math.max(outcome.longestKeyPauseMs, link.now() - lastKeyAt)
    await link.sendKey(key, toneMs)
    lastKeyAt = link.now()
  }
  /** Something louder than the line noise in the last `ms` (to keep listening while beeps go on). */
  const soundingNow = (ms: number) => framesBetween(rec, link.now() - ms, link.now() + 1).some((f) => !f.sending && f.peakDb >= activityDb)
  const listen = async (fromMs: number, baseMs: number): Promise<TimeWindow> => {
    await wait(baseMs - (link.now() - fromMs))
    for (let extra = 0; extra < MAX_EXTRA_LISTEN_MS && soundingNow(400); extra += 250) await wait(250)
    return { fromMs, toMs: link.now() }
  }

  /**
   * Play a builder's key script: keys before the first `expect` at `probe` timing, then listen,
   * then any keys after it (the clearing `*`) at the safe timing.
   */
  async function stimulus(steps: Step[], probe: { toneMs: number; gapMs: number }, meta: { id: string; label: string; documented: boolean; listenMs?: number }): Promise<StimulusWindow> {
    const at = steps.findIndex((s) => s.kind === 'expect')
    const before = steps.slice(0, at).flatMap((s) => (s.kind === 'key' ? [s.key] : []))
    const signal = (steps[at] as Extract<Step, { kind: 'expect' }>).signal
    const after = steps.slice(at + 1).flatMap((s) => (s.kind === 'key' ? [s.key] : []))
    for (const [i, key] of before.entries()) {
      await send(key, probe.toneMs)
      if (i < before.length - 1) await wait(probe.gapMs)
    }
    const window = await listen(link.now(), meta.listenMs ?? LISTEN_MS[signal])
    const accepted = acceptedPatterns(req.method, signal)
    const s: StimulusWindow = { ...window, id: meta.id, label: meta.label, documented: meta.documented, expected: accepted === 'silent' ? null : accepted[0]! }
    for (const key of after) {
      await send(key, safe.toneMs)
      await wait(safe.gapMs)
    }
    if (after.length) await wait(SETTLE_MS)
    return s
  }

  const begin = (stage: StageId) => {
    current = stage
    emit({ type: 'stage', stage, state: 'running' })
  }
  const end = (stage: StageId, state: StageState, detail?: string) => {
    emit({ type: 'stage', stage, state, detail })
    if (current === stage) current = null
  }

  try {
    // --- 1. Noise floor. Every run records it first: the analysis needs it, and the check that the
    // unit answered the log-on is relative to it (not to saved settings that may be wrong).
    {
      begin(stages[0]!)
      log(`Listening to the quiet line for ${NOISE_MS / 1000} s. Send nothing and keep the room quiet.`)
      const from = link.now()
      await wait(NOISE_MS)
      noiseWindow = { fromMs: from, toMs: link.now() }
      outcome.noise = summarizeNoise(rec, noiseWindow, req.current)
      activityDb = Math.max(outcome.noise.peakDb.p99 + 6, -100)
      log(describeNoise(outcome.noise, req.current.detector))
      outcome.noise.warnings.forEach((w) => log(`Warning: ${w}`))
      if (stages.includes('noise')) end('noise', outcome.noise.frames < 50 ? 'failed' : 'done', describeNoise(outcome.noise))
    }

    // --- Log on (learn and timing need it).
    if (stages.includes('learn') || stages.includes('timing')) {
      if (current === null) begin(stages.includes('learn') ? 'learn' : 'timing')
      log(`Logging on to unit ${req.unitNumber} (${req.method} method): ${req.unitNumber} # ●●●●●● ${req.method === 'standard' ? '#' : '*'}`)
      const login = await stimulus(build.login(d, req.unitNumber, req.masterPassword), safe, { id: 'login', label: 'Log on (two short beeps)', documented: true })
      stimuli.push(login)
      loggedOn = true
      // Lenient on purpose (2 dB above the noise): weak beeps should reach the analysis, which can
      // then say the line is too noisy. This only stops keys going into a unit that never answered.
      const loginDb = outcome.noise!.peakDb.p99 + 2
      const heardAnything = framesBetween(rec, login.fromMs, login.toMs).filter((f) => !f.sending && f.peakDb >= loginDb).length >= 4
      if (!heardAnything) {
        loggedOn = false // nothing says the unit is listening; do not send more keys into an unknown state
        throw new Stop(
          'Nothing was heard after logging on. Check that the call is connected and the unit answered, the master password, and that the microphone hears the call (raise the call volume, turn off noise suppression, or use a virtual audio cable). Only the log-on keys were sent; nothing in the unit was changed.',
        )
      }
    }

    // --- 2. Learn the beeps from known stimuli.
    if (stages.includes('learn')) {
      const interimCode = command(CALIBRATION_PROBES.interim)[req.method]
      log(`Interim probe: ${interimCode} # then * (clears the step; no value is sent)`)
      stimuli.push(
        await stimulus(build.probeInterim(d), safe, {
          id: 'interim',
          label: `Step number ${interimCode}# (interim beep)`,
          // Standard: beeps after the step number are an assumption (PROTOCOL.md question 1).
          documented: req.method === 'alternate',
        }),
      )
      log(`Error probe: unknown step ${CALIBRATION_PROBES.unknownStep} # then * (the unit's answer is not documented)`)
      stimuli.push(await stimulus(build.probeUnknownStep(), safe, { id: 'error', label: `Unknown step ${CALIBRATION_PROBES.unknownStep}# (error beep?)`, documented: false }))
      outcome.analysis = analyzeCalibration({ recording: rec, noise: noiseWindow!, stimuli, current: req.current })
      const a = outcome.analysis
      if (a.refusal) log(a.refusal)
      a.notes.forEach((n) => log(n))
      a.warnings.forEach((w) => log(`Warning: ${w}`))
      end('learn', a.ok ? 'done' : 'failed', a.refusal ?? (a.ok ? 'Every expected pattern recognised with the proposed values.' : 'The proposed values did not verify.'))
    }

    // --- 3. Tone timing.
    if (stages.includes('timing')) {
      if (current !== 'timing') begin('timing')
      const cfg: DetectionConfig = outcome.analysis?.ok && outcome.analysis.proposed ? outcome.analysis.proposed : req.current
      log(`Judging acknowledgments with the ${cfg === req.current ? 'saved' : 'learned'} detection settings.`)
      const interim = acceptedPatterns(req.method, 'interim')
      const expected = interim === 'silent' ? [] : interim[0]!
      const loginHeard = classifyWindow(rec, stimuli[0]!, cfg)
      const interimHeard = outcome.analysis ? outcome.analysis.verification.find((v) => v.id === 'interim')?.heard ?? classifyWindow(rec, stimuli[1]!, cfg) : null
      if (!(loginHeard.length === 1 && samePattern(loginHeard[0]!, ['short', 'short']))) {
        outcome.timing = recommendTiming([], req.method)
        // Learn ran but did not verify (cfg fell back to the saved values), or was not run at all.
        const fix = outcome.analysis ? 'Fix what "Learn the beeps" reported and run again.' : 'Run "Learn the beeps" first.'
        const heard = loginHeard.map(describePattern).join(', ') || 'silence'
        outcome.timing.message = `The log-on beeps were not recognised with the saved detection settings (heard ${heard}), so acknowledgments cannot be judged. ${fix} Tone length and gap are unchanged.`
        end('timing', 'skipped', outcome.timing.message)
      } else if (interimHeard && interimHeard.length === 0) {
        outcome.timing = recommendTiming([], req.method)
        outcome.timing.message = `The unit did not beep after the step number, so it cannot acknowledge the timing probe.${req.method === 'standard' ? ' In the Standard method the manual does not confirm a beep there (open question 1).' : ''} Tone length and gap are unchanged.`
        end('timing', 'skipped', outcome.timing.message)
      } else {
        const lengths = [...new Set([...(req.current.toneMs > 200 ? [req.current.toneMs] : []), ...(req.sweepMs ?? SWEEP_MS)])].sort((a, b) => b - a)
        const n = req.trialsPerLength ?? TRIALS_PER_LENGTH
        const m = outcome.analysis?.measurements
        // Enough to hear the whole acknowledgment and its end, from what stage 2 measured.
        const listenMs = m?.responseMs != null && m.shortMs
          ? Math.max(1200, m.responseMs + expected.length * (m.shortMs.max + (m.maxGapMs ?? 0)) + cfg.classifier.patternEndMs + 400)
          : LISTEN_MS.interim
        const trials: TimingTrial[] = []
        const total = lengths.length * n
        const code = command(CALIBRATION_PROBES.interim)[req.method]
        log(`Timing: ${code} # at ${lengths.join(', ')} ms (gap = tone), ${n} trials each; * at ${safe.toneMs} ms between trials.`)
        for (const toneMs of lengths) {
          let passed = 0
          for (let k = 0; k < n; k++) {
            const w = await stimulus(build.probeInterim(d), { toneMs, gapMs: toneMs }, { id: `timing-${toneMs}-${k}`, label: '', documented: true, listenMs })
            const heard = classifyWindow(rec, w, cfg)
            const ok = heard.length === 1 && samePattern(heard[0]!, expected)
            if (ok) passed++
            trials.push({ toneMs, ok, heard })
            emit({ type: 'trial', toneMs, ok, heard: heard.map(describePattern).join(', ') || 'silence', index: trials.length, total })
          }
          log(`  ${toneMs} ms: ${passed}/${n} acknowledged`)
          // The recommendation counts down from the longest length; a failure ends it.
          if (passed < n) break
        }
        outcome.timing = recommendTiming(trials, req.method)
        log(outcome.timing.message)
        end('timing', outcome.timing.ok ? 'done' : 'failed', outcome.timing.message)
      }
    }

    // --- Exit.
    if (loggedOn) {
      log(`Exit: ${command('exit')[req.method]} #`)
      const exit = await stimulus(build.exit(d), safe, {
        id: 'exit',
        label: `Exit (${req.method === 'standard' ? 'no beeps' : 'three short beeps'})`,
        // Documented, but the call may end here with the dialer's own sounds: informational only.
        documented: false,
      })
      loggedOn = false
      if (outcome.analysis?.proposed) {
        const exitCheck = { ...exit, measure: false }
        outcome.analysis.verification.push(...checkStimuli(rec, [exitCheck], outcome.analysis.proposed))
        outcome.analysis.currentVerification.push(...checkStimuli(rec, [exitCheck], req.current))
      }
    }
  } catch (e) {
    if (e instanceof Aborted) {
      outcome.aborted = true
      log('Stopped.')
    } else {
      outcome.error = e instanceof Error ? e.message : String(e)
      log(outcome.error)
    }
    if (current) end(current, outcome.aborted ? 'skipped' : 'failed', outcome.error ?? 'Stopped')
    if (loggedOn) {
      // Best effort: clear anything partly entered and leave programming mode.
      try {
        for (const key of ['*', ...`${command('exit')[req.method]}#`] as Key[]) {
          await link.sendKey(key, safe.toneMs)
          await link.sleep(safe.gapMs)
        }
        log('Sent * and the exit step.')
      } catch {
        // The audio may already be closed (page left).
      }
    }
  } finally {
    outcome.durationMs = link.now() - startedAt
    try {
      link.stopRecording()
    } catch {
      // Already stopped with the audio (page left mid-run).
    }
  }
  return outcome
}

/** The inactivity timeout for a method, for display. */
export const inactivityLimitMs = (method: ProgrammingMethod) => LIMITS.inactivityTimeoutMs[method]

/**
 * The audio profile with what a calibration found. Detection values are taken when they verified
 * (or with `includeUnverified`), tone timing when it was measured. Null if there is nothing to save.
 */
export function calibratedProfile(audio: AudioProfile, outcome: CalibrationOutcome, at: Date, opts: { includeUnverified?: boolean } = {}): AudioProfile | null {
  const a = outcome.analysis
  const takeDetection = !!a?.proposed && (a.ok || !!opts.includeUnverified)
  const takeTiming = !!outcome.timing?.ok
  if (!takeDetection && !takeTiming) return null
  const notes = [`${outcome.method === 'standard' ? 'Standard' : 'Alternate'} method`]
  const next: AudioProfile = { ...audio }
  if (takeDetection) {
    next.classifier = { ...a!.proposed!.classifier }
    next.detector = { ...a!.proposed!.detector, bandHz: [...a!.proposed!.detector.bandHz] }
    notes.push(...a!.notes)
    if (!a!.ok) notes.push('Saved although verification failed')
  }
  if (takeTiming) {
    next.toneMs = outcome.timing!.toneMs!
    next.gapMs = outcome.timing!.gapMs!
    notes.push(...outcome.timing!.notes)
  }
  next.calibration = { at: at.toISOString(), source: 'auto', notes }
  return normalizeAudioProfile(next)
}

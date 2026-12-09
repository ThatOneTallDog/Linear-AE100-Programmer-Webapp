import { describe, expect, test } from 'vitest'
import type { ProgrammingMethod } from '../core/keys'
import { type BeepPattern, acceptedPatterns, errorPattern } from '../core/protocol/beeps'
import { LIMITS } from '../core/protocol/commands'
import { Ae100Simulator } from '../core/session/simulator'
import { type CalibrationEvent, type CalibrationRequest, type CurrentAudio, calibratedProfile, runCalibration } from './autoCalibrate'
import { DEFAULT_CLASSIFIER, DEFAULT_TONE_DETECTOR } from './beepClassifier'
import { type DetectionConfig, classifyWindow } from './calibration'
import { DEFAULT_AUDIO_PROFILE } from './profile'
import { SYNTHETIC_UNITS, SimulatedCall, type SyntheticUnit } from './simulatedCall'

const S = 'short' as const
const current: CurrentAudio = { classifier: DEFAULT_CLASSIFIER, detector: DEFAULT_TONE_DETECTOR, toneMs: 120, gapMs: 120 }
const PASSWORD = '482916'

async function calibrate(unit: SyntheticUnit, method: ProgrammingMethod, extra: Partial<CalibrationRequest> = {}, seed = 11) {
  const sim = new Ae100Simulator()
  sim.masterPassword = PASSWORD
  const call = new SimulatedCall(unit, sim, { seed })
  const events: CalibrationEvent[] = []
  const outcome = await runCalibration(call, {
    stages: ['noise', 'learn', 'timing'],
    method,
    unitNumber: 1,
    masterPassword: PASSWORD,
    current,
    onEvent: (e) => events.push(e),
    ...extra,
  })
  return { outcome, events, sim }
}

/** Every pattern the unit can sound in a method (status beeps aside). */
function patterns(method: ProgrammingMethod): BeepPattern[] {
  const all = (['login', 'interim', 'complete', 'exit'] as const).flatMap((s) => {
    const a = acceptedPatterns(method, s)
    return a === 'silent' ? [] : a
  })
  return [...all, errorPattern(method), [S, S, S]]
}

/** On a fresh synthetic call (different noise), does `cfg` hear each pattern exactly? */
async function classifiesEverything(unit: SyntheticUnit, method: ProgrammingMethod, cfg: DetectionConfig) {
  const call = new SimulatedCall(unit, undefined, { seed: 999 })
  const rec = call.startRecording()
  await call.sleep(1000)
  const heard: string[] = []
  for (const p of patterns(method)) {
    await call.keyThenAnswer(p)
    const fromMs = call.now()
    await call.sleep(4000)
    heard.push(classifyWindow(rec, { fromMs, toMs: call.now() }, cfg).map((x) => x.join('+')).join(' | '))
  }
  expect(heard).toEqual(patterns(method).map((p) => p.join('+')))
}

const UNITS: [string, SyntheticUnit][] = [
  ['1 kHz, quiet line, echo of our tones', SYNTHETIC_UNITS.quiet1k],
  ['2.2 kHz, noisy line, short beeps', SYNTHETIC_UNITS.noisy2k],
  ['650 Hz, long beeps, short gaps, slow decoder', { beepHz: 650, shortMs: 250, longMs: 1200, gapMs: 100, responseMs: 300, beepDb: -45, noiseDb: -75, minToneMs: 120, echoDb: -40 }],
  ['3.1 kHz, quick to answer (first beep clipped)', { beepHz: 3100, shortMs: 120, longMs: 600, gapMs: 200, responseMs: 60, beepDb: -38, noiseDb: -70, minToneMs: 60 }],
  ['dual-tone beep', { ...SYNTHETIC_UNITS.quiet1k, beepHz: 800, secondHz: 1600 }],
]

describe.each(UNITS)('auto-calibration against a synthetic unit: %s', (_name, unit) => {
  test.each(['standard', 'alternate'] as const)('%s method', async (method) => {
    const { outcome, events, sim } = await calibrate(unit, method)
    expect(outcome.error).toBeNull()
    expect(outcome.analysis!.refusal).toBeNull()
    expect(outcome.analysis!.ok).toBe(true)
    expect(outcome.analysis!.verification.filter((v) => v.status === 'fail')).toEqual([])

    // The recovered settings hear every pattern of the method on a new call.
    await classifiesEverything(unit, method, outcome.analysis!.proposed!)

    // Tone timing: at least what the unit needs, with margin, never above the top of the sweep + margin.
    const t = outcome.timing!
    expect(t.ok).toBe(true)
    expect(t.shortestReliableMs!).toBeGreaterThanOrEqual(unit.minToneMs)
    expect(t.toneMs!).toBeGreaterThanOrEqual(Math.ceil((t.shortestReliableMs! * 1.3) / 10) * 10)
    expect(t.toneMs).toBe(t.gapMs)

    // Nothing in the unit changed, and the session was closed.
    const fresh = new Ae100Simulator()
    expect(sim.settings).toEqual(fresh.settings)
    expect([sim.residents.size, sim.codes.size, sim.relayLatched, sim.autoAnswer]).toEqual([0, 0, false, true])
    expect(sim.masterPassword).toBe(PASSWORD)
    expect(sim.phase).toBe('disconnected')

    // Well inside the inactivity timeout between keys.
    expect(outcome.longestKeyPauseMs).toBeLessThan(LIMITS.inactivityTimeoutMs[method] / 10)

    // The master password appears nowhere in what the run reports.
    expect(JSON.stringify({ outcome, events })).not.toContain(PASSWORD)

    // Saving writes the per-site values.
    const saved = calibratedProfile(DEFAULT_AUDIO_PROFILE, outcome, new Date('2026-12-09T10:00:00Z'))!
    expect(saved.detector).toEqual(outcome.analysis!.proposed!.detector)
    expect(saved.classifier).toEqual(outcome.analysis!.proposed!.classifier)
    expect([saved.toneMs, saved.gapMs]).toEqual([t.toneMs, t.gapMs])
    expect(saved.calibration).toMatchObject({ at: '2026-12-09T10:00:00.000Z', source: 'auto' })
    expect(saved.calibration!.notes.join('\n')).toMatch(/Beep tone/)
  })
})

describe('auto-calibration when the unit does not behave as assumed', () => {
  test('Standard unit silent after a step number (open question 1): timing says so and keeps the values', async () => {
    const { outcome } = await calibrate({ ...SYNTHETIC_UNITS.quiet1k, silentAfterStepNumber: true }, 'standard')
    expect(outcome.analysis!.ok).toBe(true)
    expect(outcome.analysis!.verification.find((v) => v.id === 'interim')).toMatchObject({ status: 'unverified', heard: [] })
    expect(outcome.timing!.ok).toBe(false)
    expect(outcome.timing!.message).toMatch(/did not beep after the step number.*open question 1.*unchanged/)
    const saved = calibratedProfile({ ...DEFAULT_AUDIO_PROFILE, toneMs: 140, gapMs: 160 }, outcome, new Date())!
    expect([saved.toneMs, saved.gapMs]).toEqual([140, 160])
  })

  test('no long beep for the unknown step: still calibrates, flags the estimate', async () => {
    const { outcome } = await calibrate({ ...SYNTHETIC_UNITS.quiet1k, unknownStepAnswer: null }, 'alternate')
    expect(outcome.analysis!.ok).toBe(true)
    expect(outcome.analysis!.longEstimated).toBe(true)
    expect(outcome.analysis!.notes.join('\n')).toMatch(/Unknown step 68#.*heard silence/)
  })

  test('a line too noisy to tell beeps from noise is refused, and nothing is saved', async () => {
    const { outcome } = await calibrate(SYNTHETIC_UNITS.tooNoisy, 'standard')
    expect(outcome.analysis!.ok).toBe(false)
    expect(outcome.analysis!.refusal).toMatch(/too noisy/)
    expect(calibratedProfile(DEFAULT_AUDIO_PROFILE, outcome, new Date())).toBeNull()
  })

  test('a wrong master password stops after the log-on keys', async () => {
    const sim = new Ae100Simulator()
    const call = new SimulatedCall(SYNTHETIC_UNITS.quiet1k, sim, { seed: 4 })
    sim.press = ((orig) => (...args: Parameters<Ae100Simulator['press']>) => {
      const answer = orig.apply(sim, args)
      return answer && answer[0] === 'long' && sim.phase === 'disconnected' ? null : answer // a unit that hangs up silently
    })(sim.press)
    const outcome = await runCalibration(call, { stages: ['noise', 'learn', 'timing'], method: 'standard', unitNumber: 1, masterPassword: '000000', current })
    expect(outcome.error).toMatch(/Nothing was heard after logging on/)
    expect(outcome.analysis).toBeNull()
  })
})

describe('stages run on their own', () => {
  test('noise only: listens, sends nothing', async () => {
    const { outcome, sim } = await calibrate(SYNTHETIC_UNITS.noisy2k, 'standard', { stages: ['noise'] })
    expect(outcome.noise!.frames).toBeGreaterThan(250)
    expect(outcome.analysis).toBeNull()
    expect(outcome.timing).toBeNull()
    expect(sim.phase).toBe('unit') // never logged on
  })

  test('timing only: uses the saved detection settings', async () => {
    const { outcome } = await calibrate(SYNTHETIC_UNITS.quiet1k, 'alternate', { stages: ['timing'] })
    expect(outcome.analysis).toBeNull()
    expect(outcome.timing!.ok).toBe(true)
  })

  test('timing only with settings that cannot hear the unit: skipped with a reason', async () => {
    const deaf = { ...current, detector: { ...DEFAULT_TONE_DETECTOR, minPeakDb: -5 } }
    const { outcome, sim } = await calibrate(SYNTHETIC_UNITS.quiet1k, 'standard', { stages: ['timing'], current: deaf })
    expect(outcome.timing!.ok).toBe(false)
    expect(outcome.timing!.message).toMatch(/log-on beeps were not recognised/)
    expect(sim.phase).toBe('disconnected')
  })

  test('learn only: proposes detection values, leaves tone timing alone', async () => {
    const { outcome } = await calibrate(SYNTHETIC_UNITS.quiet1k, 'standard', { stages: ['learn'] })
    expect(outcome.analysis!.ok).toBe(true)
    expect(outcome.timing).toBeNull()
    const saved = calibratedProfile(DEFAULT_AUDIO_PROFILE, outcome, new Date())!
    expect([saved.toneMs, saved.gapMs]).toEqual([DEFAULT_AUDIO_PROFILE.toneMs, DEFAULT_AUDIO_PROFILE.gapMs])
  })
})

test('stopping mid-run clears the step and exits programming mode', async () => {
  const controller = new AbortController()
  const { outcome, sim } = await calibrate(SYNTHETIC_UNITS.quiet1k, 'alternate', {
    signal: controller.signal,
    onEvent: (e) => e.type === 'trial' && e.index === 2 && controller.abort(),
  })
  expect(outcome.aborted).toBe(true)
  expect(sim.phase).toBe('disconnected')
  expect(sim.settings).toEqual(new Ae100Simulator().settings)
})

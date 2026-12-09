import { describe, expect, test } from 'vitest'
import type { BeepPattern } from '../core/protocol/beeps'
import { DEFAULT_CLASSIFIER, DEFAULT_TONE_DETECTOR, featuresHaveTone, frameHasTone } from './beepClassifier'
import { type DetectionConfig, RULES, type StimulusWindow, analyzeCalibration, classifyWindow, quantile, recommendTiming, summarizeNoise } from './calibration'
import { STORED_BAND_HZ, frameFeatures, replaySpectrum } from './recording'
import { SYNTHETIC_UNITS, SimulatedCall, type SyntheticUnit } from './simulatedCall'

const S = 'short' as const
const L = 'long' as const
const current: DetectionConfig = { classifier: DEFAULT_CLASSIFIER, detector: DEFAULT_TONE_DETECTOR }

interface Cue {
  id: string
  /** What the synthetic unit sounds. */
  plays: BeepPattern
  /** What the analysis is told to expect (defaults to `plays`). */
  expected?: BeepPattern | null
  documented?: boolean
}

/** Record 3 s of quiet line, then each cue: a key, the unit's answer, 3 s of listening. */
async function record(unit: SyntheticUnit, cues: Cue[], seed = 3) {
  const call = new SimulatedCall(unit, undefined, { seed })
  const recording = call.startRecording()
  const from = call.now()
  await call.sleep(3000)
  const noise = { fromMs: from, toMs: call.now() }
  const stimuli: StimulusWindow[] = []
  for (const c of cues) {
    await call.keyThenAnswer(c.plays)
    const start = call.now()
    await call.sleep(3000)
    stimuli.push({ id: c.id, label: c.id, expected: c.expected === undefined ? c.plays : c.expected, documented: c.documented ?? true, fromMs: start, toMs: call.now() })
  }
  return { recording, noise, stimuli, current }
}

const standardCues: Cue[] = [
  { id: 'login', plays: [S, S] },
  { id: 'interim', plays: [S, S], documented: false },
  { id: 'error', plays: [L], documented: false },
]

describe('analyzeCalibration', () => {
  test('derives every threshold from a clean recording and verifies it by replay', async () => {
    const a = analyzeCalibration(await record(SYNTHETIC_UNITS.quiet1k, standardCues))
    expect(a.refusal).toBeNull()
    expect(a.ok).toBe(true)
    const { detector, classifier } = a.proposed!
    // Band: the beep frequency with margin, inside the telephone band.
    expect(detector.bandHz[0]).toBeLessThan(1000 - 200)
    expect(detector.bandHz[1]).toBeGreaterThan(1000 + 200)
    expect(detector.bandHz[0]).toBeGreaterThanOrEqual(300)
    // Levels: between the noise p99 and the beep p10.
    const m = a.measurements
    expect(detector.minPeakDb).toBeGreaterThan(m.noisePeakDb!)
    expect(detector.minPeakDb).toBeLessThan(m.beepPeakDb!)
    expect(detector.minProminenceDb).toBeGreaterThan(m.noiseProminenceDb!)
    expect(detector.minProminenceDb).toBeLessThan(m.beepProminenceDb!)
    // Durations: short ~150 ms, long ~800 ms, gaps ~150 ms.
    expect(m.shortMs!.max).toBeGreaterThanOrEqual(150)
    expect(m.shortMs!.max).toBeLessThan(200)
    expect(classifier.longBeepMs).toBeGreaterThan(m.shortMs!.max)
    expect(classifier.longBeepMs).toBeLessThan(m.longMs!.min)
    expect(classifier.patternEndMs).toBeGreaterThan(m.maxGapMs! + 250)
    expect(classifier.minBeepMs).toBeLessThan(m.shortMs!.min)
    expect(a.longEstimated).toBe(false)
    expect(a.verification.map((v) => [v.id, v.status])).toEqual([['login', 'pass'], ['interim', 'pass'], ['error', 'pass'], ['quiet', 'pass']])
    expect(a.notes.join('\n')).toMatch(/Beep tone ≈ 98\d Hz/)
  })

  test('the band covers every frequency cluster', async () => {
    const a = analyzeCalibration(await record({ ...SYNTHETIC_UNITS.quiet1k, beepHz: 700, secondHz: 2000 }, standardCues))
    expect(a.ok).toBe(true)
    expect(a.measurements.beepHz).toHaveLength(2)
    expect(a.proposed!.detector.bandHz[0]).toBeLessThan(700)
    expect(a.proposed!.detector.bandHz[1]).toBeGreaterThan(2000)
  })

  test('refuses when the beeps are under 6 dB above the noise, and says what to do', async () => {
    const a = analyzeCalibration(await record(SYNTHETIC_UNITS.tooNoisy, standardCues))
    expect(a.ok).toBe(false)
    expect(a.proposed).toBeNull()
    expect(a.measurements.separationDb!).toBeLessThan(RULES.minSeparationDb)
    expect(a.refusal).toMatch(/too noisy.*virtual audio cable/)
  })

  test('refuses when nothing beeps', async () => {
    const a = analyzeCalibration(await record(SYNTHETIC_UNITS.quiet1k, [{ id: 'login', plays: [], expected: [S, S] }]))
    expect(a.ok).toBe(false)
    expect(a.refusal).toMatch(/No beeps stood out/)
  })

  test('no long beep: the threshold is estimated and flagged', async () => {
    const a = analyzeCalibration(await record(SYNTHETIC_UNITS.quiet1k, [standardCues[0]!, standardCues[1]!, { id: 'error', plays: [], expected: [L], documented: false }]))
    expect(a.ok).toBe(true)
    expect(a.longEstimated).toBe(true)
    expect(a.proposed!.classifier.longBeepMs).toBeGreaterThanOrEqual(2 * a.measurements.shortMs!.max)
    expect(a.warnings.join(' ')).toMatch(/No long beep was heard/)
    expect(a.verification.find((v) => v.id === 'error')!.status).toBe('unverified')
  })

  test('an undocumented answer that differs is reported, not failed; a documented one fails', async () => {
    const input = await record(SYNTHETIC_UNITS.quiet1k, [...standardCues, { id: 'odd', plays: [S], expected: [L, L], documented: false }])
    expect(analyzeCalibration(input).verification.find((v) => v.id === 'odd')).toMatchObject({ status: 'unverified', heard: [[S]] })
    const strict = analyzeCalibration({ ...input, stimuli: input.stimuli.map((s) => (s.id === 'odd' ? { ...s, documented: true } : s)) })
    expect(strict.verification.find((v) => v.id === 'odd')!.status).toBe('fail')
    expect(strict.ok).toBe(false)
  })

  test('the replay catches settings that would misread a pattern (current vs proposed)', async () => {
    // 450 ms gaps: the default pattern end (900 ms) works; a 300 ms one splits "short short" in two.
    const input = await record({ ...SYNTHETIC_UNITS.quiet1k, gapMs: 450 }, standardCues)
    const tight: DetectionConfig = { ...current, classifier: { ...DEFAULT_CLASSIFIER, patternEndMs: 300 } }
    const a = analyzeCalibration({ ...input, current: tight })
    expect(a.currentVerification.find((v) => v.id === 'login')).toMatchObject({ status: 'fail', heard: [[S], [S]] })
    expect(a.verification.find((v) => v.id === 'login')).toMatchObject({ status: 'pass', heard: [[S, S]] })
    // Measured gaps are ~10 ms shorter than played (the analyser window smears each beep).
    expect(a.measurements.maxGapMs!).toBeGreaterThan(420)
    expect(a.proposed!.classifier.patternEndMs).toBeGreaterThanOrEqual(2 * a.measurements.maxGapMs!)
  })

  test('our own tones never count: echo frames are tagged and stored blank', async () => {
    const input = await record({ ...SYNTHETIC_UNITS.quiet1k, echoDb: -10 }, standardCues)
    const sending = input.recording.frames.filter((f) => f.sending)
    expect(sending.length).toBeGreaterThan(0)
    expect(sending.every((f) => f.peakDb === -120 && f.bins.every((b) => b === -120))).toBe(true)
    const a = analyzeCalibration(input)
    expect(a.ok).toBe(true)
    expect(a.measurements.beepHz).toHaveLength(1)
  })
})

describe('replay', () => {
  test('a recorded frame replays exactly as the live detector saw it', async () => {
    const { recording: rec } = await record(SYNTHETIC_UNITS.noisy2k, standardCues)
    const cfgs = [DEFAULT_TONE_DETECTOR, { bandHz: [1800, 2600] as [number, number], minPeakDb: -50, minProminenceDb: 15 }]
    const scratch = new Float32Array(rec.binCount)
    for (const f of rec.frames.filter((x) => !x.sending).slice(0, 2000)) {
      for (const cfg of cfgs) {
        const feats = frameFeatures(rec, f, cfg.bandHz, scratch)!
        expect(frameHasTone(replaySpectrum(rec, f, scratch), rec.sampleRate, cfg)).toBe(featuresHaveTone(feats, cfg))
      }
    }
    expect(STORED_BAND_HZ[0]).toBeLessThanOrEqual(100)
  })

  test('classifyWindow reports each pattern once, as the live classifier would', async () => {
    const { recording, stimuli } = await record(SYNTHETIC_UNITS.quiet1k, [{ id: 'x', plays: [S, S, S] }, { id: 'y', plays: [L, S, S] }])
    expect(classifyWindow(recording, stimuli[0]!, current)).toEqual([[S, S, S]])
    expect(classifyWindow(recording, stimuli[1]!, current)).toEqual([[L, S, S]])
  })
})

describe('summarizeNoise', () => {
  test('measures the quiet line and counts false patterns under the current settings', async () => {
    const { recording, noise } = await record(SYNTHETIC_UNITS.noisy2k, [])
    const n = summarizeNoise(recording, noise, current)
    expect(n.frames).toBeGreaterThan(250)
    expect(n.peakDb.p99).toBeGreaterThan(n.peakDb.p50)
    expect(n.falsePatternsWithCurrent).toBe(0)
    const twitchy = summarizeNoise(recording, noise, { ...current, detector: { ...DEFAULT_TONE_DETECTOR, minPeakDb: -90, minProminenceDb: 3 }, classifier: { ...DEFAULT_CLASSIFIER, minBeepMs: 10 } })
    expect(twitchy.falsePatternsWithCurrent).toBeGreaterThan(0)
    expect(twitchy.warnings.join(' ')).toMatch(/mistake noise for beeps/)
  })
})

describe('recommendTiming', () => {
  const trials = (rows: [number, ...boolean[]][]) => rows.flatMap(([toneMs, ...oks]) => oks.map((ok) => ({ toneMs, ok, heard: [] })))

  test('shortest length acknowledged 3/3 from the top, +30 %, rounded up to 10 ms', () => {
    const r = recommendTiming(trials([[200, true, true, true], [160, true, true, true], [130, true, true, true], [110, true, false, true]]), 'alternate')
    expect(r).toMatchObject({ ok: true, shortestReliableMs: 130, toneMs: 170, gapMs: 170 })
    expect(r.lengths.map((l) => `${l.toneMs}:${l.passed}/${l.total}`)).toEqual(['200:3/3', '160:3/3', '130:3/3', '110:2/3'])
  })

  test('a lucky pass below a failure does not count', () => {
    const r = recommendTiming(trials([[200, true, true, true], [160, false, true, true], [130, true, true, true]]), 'alternate')
    expect(r.shortestReliableMs).toBe(200)
    expect(r.toneMs).toBe(260)
  })

  test('no acknowledgment even at the longest length: say so, keep the values', () => {
    const r = recommendTiming(trials([[200, false, false, false]]), 'standard')
    expect(r).toMatchObject({ ok: false, toneMs: null, gapMs: null })
    expect(r.message).toMatch(/never acknowledged.*200 ms.*unchanged.*open question 1/)
    expect(recommendTiming(trials([[200, true, false, true]]), 'alternate').message).toMatch(/only 2 of 3/)
  })
})

test('quantile interpolates', () => {
  expect(quantile([1, 2, 3, 4, 5], 0.5)).toBe(3)
  expect(quantile([0, 10], 0.99)).toBeCloseTo(9.9)
  expect(quantile([], 0.5)).toBeNaN()
})

/**
 * Calibration analysis: from a recording of a quiet line and of the unit's answers to known key
 * sequences, derive per-site detection settings (detector band and levels, beep classifier
 * durations), then prove them by replaying the recording through the live code (frameHasTone +
 * BeepClassifier). Pure: no audio, no timers.
 *
 * The manual gives no beep frequency or duration (PROTOCOL.md question 10); everything here is
 * measured. What the unit is expected to sound comes from protocol/beeps.ts.
 */
import { type BeepPattern, describePattern, samePattern } from '../core/protocol/beeps'
import type { ProgrammingMethod } from '../core/keys'
import { BeepClassifier, type ClassifierConfig, TELEPHONE_BAND_HZ, type ToneDetectorConfig } from './beepClassifier'
import { FRAME_MS, type RecordedFrame, type Recording, frameFeatures, framesBetween, toneReplayer } from './recording'

export interface TimeWindow {
  fromMs: number
  toMs: number
}

/** One known key sequence and the window in which the unit's answer was recorded. */
export interface StimulusWindow extends TimeWindow {
  id: string
  label: string
  /** What the unit should sound; null = silence. */
  expected: BeepPattern | null
  /**
   * false = the manual does not document this answer (or the window may hold other sounds), so a
   * mismatch is reported as "unverified" instead of failing, and it is not used to label beeps.
   */
  documented: boolean
  /** Use this window's beeps for measurements (default true). */
  measure?: boolean
}

export interface DetectionConfig {
  classifier: ClassifierConfig
  detector: ToneDetectorConfig
}

/** The rules the derivation follows; exported so tests and the UI can quote them. */
export const RULES = {
  /** Beeps (10th percentile) must stand this far above the line noise (99th percentile). */
  minSeparationDb: 6,
  /**
   * A frame at least this far above the noise p99 is a candidate beep frame. Zero on purpose: beep
   * frames are told from noise by sharing one frequency in runs of 3+ frames, so weak beeps are
   * still measured and then refused by `minSeparationDb` with a clear message.
   */
  candidateMarginDb: 0,
  /** A frequency cluster needs this share of the candidate frames (and at least 3 frames). */
  minClusterShare: 0.15,
  /** Detector band: each cluster plus max(250 Hz, 25 %) either side, at least 500 Hz wide. */
  bandMarginHz: 250,
  bandMarginRatio: 0.25,
  minBandWidthHz: 500,
  /** A burst this many times the longest short beep is a long beep; up to `shortRatio` it is short. */
  longRatio: 1.8,
  shortRatio: 1.3,
} as const

export interface NoiseSummary {
  frames: number
  durationMs: number
  /** Strongest bin per frame over the telephone band, dBFS. */
  peakDb: { p50: number; p99: number; max: number }
  /** Strongest bin above the band average, dB. */
  prominenceDb: { p50: number; p99: number }
  /** Patterns the current settings "heard" on the quiet line (should be 0). */
  falsePatternsWithCurrent: number
  warnings: string[]
}

export interface Burst {
  stimulusId: string
  startMs: number
  endMs: number
  durationMs: number
  /** Starts against our own tones (or the window edge), so its length is not trustworthy. */
  clipped: boolean
  peakHz: number
  kind: 'short' | 'long' | null
}

export interface StimulusCheck {
  id: string
  label: string
  expected: BeepPattern | null
  documented: boolean
  heard: BeepPattern[]
  status: 'pass' | 'fail' | 'unverified'
}

export interface CalibrationMeasurements {
  /** In the proposed band when there is one, else over the telephone band. */
  noisePeakDb: number | null
  noiseProminenceDb: number | null
  beepPeakDb: number | null
  beepProminenceDb: number | null
  separationDb: number | null
  /** Centres of the beep frequency clusters, Hz. */
  beepHz: number[]
  shortMs: { min: number; max: number } | null
  longMs: { min: number; max: number } | null
  maxGapMs: number | null
  /** From the end of our last key to the first beep, longest seen. */
  responseMs: number | null
  bursts: Burst[]
}

export interface CalibrationAnalysis {
  /** A proposal exists and every documented expectation verified. */
  ok: boolean
  /** Why no values could be proposed. */
  refusal: string | null
  proposed: DetectionConfig | null
  measurements: CalibrationMeasurements
  /** Replay with the proposed settings (empty without a proposal). */
  verification: StimulusCheck[]
  /** Replay with the settings in use before calibration. */
  currentVerification: StimulusCheck[]
  /** No long beep was heard, so `longBeepMs` is an estimate. */
  longEstimated: boolean
  /** Findings worth keeping with the saved values. */
  notes: string[]
  warnings: string[]
}

export interface CalibrationInput {
  recording: Recording
  /** Quiet line: the call connected, nothing sent. */
  noise: TimeWindow
  stimuli: StimulusWindow[]
  current: DetectionConfig
}

// ---------------------------------------------------------------------------------------------
// Small helpers

export function quantile(xs: readonly number[], q: number): number {
  if (xs.length === 0) return Number.NaN
  const s = [...xs].sort((a, b) => a - b)
  const pos = (s.length - 1) * q
  const lo = Math.floor(pos)
  const hi = Math.ceil(pos)
  return s[lo]! + (s[hi]! - s[lo]!) * (pos - lo)
}
const round10 = (x: number) => Math.round(x / 10) * 10
const ceil10 = (x: number) => Math.ceil(x / 10) * 10
const floor10 = (x: number) => Math.floor(x / 10) * 10
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x))
const fmtDb = (x: number) => `${Math.round(x)}`
export const formatHz = (hz: number) => (hz >= 1000 ? `${(hz / 1000).toFixed(2)} kHz` : `${Math.round(hz)} Hz`)

/** The quiet-line window as a check: nothing should be heard there. */
const quietCheck = (noise: TimeWindow): StimulusWindow => ({ id: 'quiet', label: 'Quiet line (nothing sent)', expected: null, documented: true, measure: false, ...noise })

// ---------------------------------------------------------------------------------------------
// Replay

/** Feed frames through a BeepClassifier exactly as AudioTransport.listen does, then let it finish. */
export function classifyFrames(frames: readonly RecordedFrame[], active: (f: RecordedFrame) => boolean, classifier: ClassifierConfig): BeepPattern[] {
  const c = new BeepClassifier(classifier)
  const out: BeepPattern[] = []
  for (const f of frames) {
    const p = c.push(active(f), f.t)
    if (p) out.push(p)
  }
  const last = frames.at(-1)?.t ?? 0
  for (const dt of [FRAME_MS, classifier.patternEndMs + FRAME_MS]) {
    const p = c.push(false, last + dt)
    if (p) out.push(p)
  }
  return out
}

/** The patterns the live detector would report for a window of the recording with `cfg`. */
export function classifyWindow(rec: Recording, w: TimeWindow, cfg: DetectionConfig): BeepPattern[] {
  return classifyFrames(framesBetween(rec, w.fromMs, w.toMs), toneReplayer(rec, cfg.detector), cfg.classifier)
}

export function checkStimuli(rec: Recording, stimuli: readonly StimulusWindow[], cfg: DetectionConfig): StimulusCheck[] {
  return stimuli.map((s) => {
    const heard = classifyWindow(rec, s, cfg)
    const match = s.expected === null ? heard.length === 0 : heard.length === 1 && samePattern(heard[0]!, s.expected)
    return { id: s.id, label: s.label, expected: s.expected, documented: s.documented, heard, status: match ? 'pass' : s.documented ? 'fail' : 'unverified' }
  })
}

// ---------------------------------------------------------------------------------------------
// Noise

export function summarizeNoise(rec: Recording, w: TimeWindow, current?: DetectionConfig): NoiseSummary {
  const frames = framesBetween(rec, w.fromMs, w.toMs).filter((f) => !f.sending)
  const peaks = frames.map((f) => f.peakDb)
  const proms = frames.map((f) => f.peakDb - f.meanDb)
  const summary: NoiseSummary = {
    frames: frames.length,
    durationMs: w.toMs - w.fromMs,
    peakDb: { p50: quantile(peaks, 0.5), p99: quantile(peaks, 0.99), max: Math.max(...peaks, -120) },
    prominenceDb: { p50: quantile(proms, 0.5), p99: quantile(proms, 0.99) },
    falsePatternsWithCurrent: current ? classifyWindow(rec, w, current).length : 0,
    warnings: [],
  }
  if (frames.length < 50) summary.warnings.push('The quiet-line recording is too short to measure the noise (the browser may have slowed its timers: keep this tab in front).')
  else if (summary.peakDb.max - summary.peakDb.p50 > 25) summary.warnings.push('Something loud sounded while the line should have been quiet. Wait for the unit\'s status beeps to finish and keep the room quiet.')
  if (summary.falsePatternsWithCurrent > 0) summary.warnings.push(`The current settings heard ${summary.falsePatternsWithCurrent} beep pattern(s) on the quiet line: they would mistake noise for beeps.`)
  return summary
}

export function describeNoise(n: NoiseSummary, current?: ToneDetectorConfig): string {
  const parts = [`Line noise: typical peak ${fmtDb(n.peakDb.p50)} dBFS, 99th percentile ${fmtDb(n.peakDb.p99)} dBFS`]
  if (current) parts.push(`current beep threshold ${fmtDb(current.minPeakDb)} dBFS (${fmtDb(current.minPeakDb - n.peakDb.p99)} dB above the noise)`)
  return parts.join('; ')
}

// ---------------------------------------------------------------------------------------------
// Bursts

/** Runs of tone frames in a window, measured the way BeepClassifier measures them. */
export function findBursts(rec: Recording, w: TimeWindow & { id: string }, active: (f: RecordedFrame) => boolean): Burst[] {
  const frames = framesBetween(rec, w.fromMs, w.toMs)
  const bursts: Burst[] = []
  let start = -1
  const close = (i: number, endMs: number, openAtEnd: boolean) => {
    const run = frames.slice(start, i)
    const before = frames[start - 1]
    const hz = quantile(run.map((f) => f.peakHz), 0.5)
    bursts.push({
      stimulusId: w.id,
      startMs: frames[start]!.t,
      endMs,
      durationMs: endMs - frames[start]!.t,
      clipped: openAtEnd || before === undefined || before.sending,
      peakHz: hz,
      kind: null,
    })
    start = -1
  }
  frames.forEach((f, i) => {
    const on = active(f)
    if (on && start < 0) start = i
    else if (!on && start >= 0) close(i, f.t, false)
  })
  if (start >= 0) close(frames.length, frames.at(-1)!.t + FRAME_MS, true)
  return bursts
}

// ---------------------------------------------------------------------------------------------
// The derivation

interface Cluster {
  bins: Set<number>
  loHz: number
  hiHz: number
  centreHz: number
  frames: number
}

/**
 * Group candidate frames by the FFT bin of their peak: repeatedly take the busiest bin and the
 * bins within 2 of it. Clusters with too small a share of the frames are dropped as noise.
 */
function frequencyClusters(peakBins: number[], binHz: number): Cluster[] {
  const counts = new Map<number, number>()
  for (const b of peakBins) counts.set(b, (counts.get(b) ?? 0) + 1)
  const minFrames = Math.max(3, Math.ceil(peakBins.length * RULES.minClusterShare))
  const clusters: Cluster[] = []
  while (counts.size > 0) {
    let best = -1
    let bestCount = 0
    for (const [b, n] of counts) if (n > bestCount) [best, bestCount] = [b, n]
    const members = [...counts.keys()].filter((b) => Math.abs(b - best) <= 2)
    let frames = 0
    let weighted = 0
    for (const b of members) {
      frames += counts.get(b)!
      weighted += b * counts.get(b)!
      counts.delete(b)
    }
    if (frames < minFrames) continue
    clusters.push({ bins: new Set(members), loHz: Math.min(...members) * binHz, hiHz: Math.max(...members) * binHz, centreHz: (weighted / frames) * binHz, frames })
  }
  return clusters.sort((a, b) => a.centreHz - b.centreHz)
}

function proposeBand(clusters: Cluster[]): [number, number] {
  const margin = (hz: number) => Math.max(RULES.bandMarginHz, hz * RULES.bandMarginRatio)
  const first = clusters[0]!
  const last = clusters.at(-1)!
  let lo = Math.max(TELEPHONE_BAND_HZ[0], first.loHz - margin(first.centreHz))
  let hi = Math.min(TELEPHONE_BAND_HZ[1], last.hiHz + margin(last.centreHz))
  const short = RULES.minBandWidthHz - (hi - lo)
  if (short > 0) {
    lo = Math.max(TELEPHONE_BAND_HZ[0], lo - short / 2)
    hi = Math.min(TELEPHONE_BAND_HZ[1], lo + RULES.minBandWidthHz)
    lo = Math.max(TELEPHONE_BAND_HZ[0], hi - RULES.minBandWidthHz)
  }
  return [Math.max(TELEPHONE_BAND_HZ[0], floor10(lo)), Math.min(TELEPHONE_BAND_HZ[1], ceil10(hi))]
}

export function analyzeCalibration(input: CalibrationInput): CalibrationAnalysis {
  const { recording: rec, noise, stimuli, current } = input
  const checks = [...stimuli, quietCheck(noise)]
  const measured = stimuli.filter((s) => s.measure !== false)
  const binHz = rec.sampleRate / 2 / rec.binCount
  const scratch = new Float32Array(rec.binCount)
  const warnings: string[] = []
  const notes: string[] = []
  const m: CalibrationMeasurements = {
    noisePeakDb: null,
    noiseProminenceDb: null,
    beepPeakDb: null,
    beepProminenceDb: null,
    separationDb: null,
    beepHz: [],
    shortMs: null,
    longMs: null,
    maxGapMs: null,
    responseMs: null,
    bursts: [],
  }
  const result = (refusal: string | null, proposed: DetectionConfig | null, longEstimated = false): CalibrationAnalysis => {
    const verification = proposed ? checkStimuli(rec, checks, proposed) : []
    const failed = verification.filter((v) => v.status === 'fail')
    if (proposed && failed.length > 0) {
      warnings.push(`The proposed values did not reproduce what the unit should have sounded for: ${failed.map((f) => f.label).join(', ')}. Do not save them; check the call audio and run again.`)
    }
    return {
      ok: refusal === null && proposed !== null && failed.length === 0,
      refusal,
      proposed,
      measurements: m,
      verification,
      currentVerification: checkStimuli(rec, checks, current),
      longEstimated,
      notes,
      warnings,
    }
  }

  // 1. The quiet line.
  const noiseFrames = framesBetween(rec, noise.fromMs, noise.toMs).filter((f) => !f.sending)
  if (noiseFrames.length < 50) return result('The quiet-line recording is too short to measure the noise. Keep this tab in front during calibration and run it again.', null)
  const noisePeakFull = quantile(noiseFrames.map((f) => f.peakDb), 0.99)
  m.noisePeakDb = noisePeakFull
  m.noiseProminenceDb = quantile(noiseFrames.map((f) => f.peakDb - f.meanDb), 0.99)

  // 2. Frames in the answer windows that stand out from the noise, and the frequencies they share.
  const windows = measured.map((s) => ({ s, frames: framesBetween(rec, s.fromMs, s.toMs) }))
  const isCandidate = (f: RecordedFrame) => !f.sending && f.peakDb >= noisePeakFull + RULES.candidateMarginDb
  const candidates = windows.flatMap((w) => w.frames.filter(isCandidate))
  const tooQuiet =
    'No beeps stood out from the line noise. Check that the call is connected and the unit answered, then raise the call volume, move the microphone closer to the speaker, or use a virtual audio cable.'
  if (candidates.length < 3) return result(tooQuiet, null)
  const binOf = (f: RecordedFrame) => Math.round(f.peakHz / binHz)
  const clusters = frequencyClusters(candidates.map(binOf), binHz)
  if (clusters.length === 0) return result(tooQuiet, null)
  m.beepHz = clusters.map((c) => c.centreHz)
  const inCluster = (f: RecordedFrame) => clusters.some((c) => c.bins.has(binOf(f)))

  // 3. Detector band around every cluster; levels inside that band.
  const bandHz = proposeBand(clusters)
  const beepFrames: RecordedFrame[] = []
  for (const w of windows) {
    // Steady parts of beeps: runs of at least 3 frames, without their first and last frame.
    let run: RecordedFrame[] = []
    const flush = () => {
      if (run.length >= 3) beepFrames.push(...run.slice(1, -1))
      run = []
    }
    for (const f of w.frames) {
      if (isCandidate(f) && inCluster(f)) run.push(f)
      else flush()
    }
    flush()
  }
  if (beepFrames.length < 3) return result('Only clicks were heard, no steady beep. Check the call audio and run again.', null)
  const inBand = (frames: RecordedFrame[]) => frames.map((f) => frameFeatures(rec, f, bandHz, scratch)).filter((x) => x !== null)
  const noiseIn = inBand(noiseFrames)
  const beepIn = inBand(beepFrames)
  const noisePeak = quantile(noiseIn.map((f) => f.peakDb), 0.99)
  const noiseProm = quantile(noiseIn.map((f) => f.peakDb - f.meanDb), 0.99)
  const beepPeak = quantile(beepIn.map((f) => f.peakDb), 0.1)
  const beepProm = quantile(beepIn.map((f) => f.peakDb - f.meanDb), 0.1)
  Object.assign(m, { noisePeakDb: noisePeak, noiseProminenceDb: noiseProm, beepPeakDb: beepPeak, beepProminenceDb: beepProm, separationDb: beepPeak - noisePeak })
  notes.push(`Beep tone ≈ ${m.beepHz.map(formatHz).join(' and ')}; detector band ${bandHz[0]}-${bandHz[1]} Hz`)
  notes.push(`Line noise ${fmtDb(noisePeak)} dBFS (99th percentile), beeps ${fmtDb(beepPeak)} dBFS (10th percentile): ${fmtDb(beepPeak - noisePeak)} dB apart`)
  if (beepPeak - noisePeak < RULES.minSeparationDb) {
    return result(
      `The beeps are only ${Math.max(0, Math.round(beepPeak - noisePeak))} dB above the line noise (at least ${RULES.minSeparationDb} dB is needed). The call is too noisy or too quiet: raise the call volume, turn off noise suppression in the dialer, or use a virtual audio cable instead of a speaker and microphone.`,
      null,
    )
  }
  let minProminenceDb: number
  if (beepProm - noiseProm >= 2) minProminenceDb = Math.round((noiseProm + beepProm) / 2)
  else {
    minProminenceDb = Math.max(1, Math.floor(beepProm - 3))
    warnings.push('The beep is not much narrower than the noise; detection relies on its level. Avoid talking or other sounds near the microphone while programming.')
  }
  const detector: ToneDetectorConfig = { bandHz, minPeakDb: Math.round((noisePeak + beepPeak) / 2), minProminenceDb: clamp(minProminenceDb, 1, 80) }

  // 4. Bursts as the proposed detector sees them; label them from what each stimulus should sound.
  const active = toneReplayer(rec, detector)
  for (const s of measured) m.bursts.push(...findBursts(rec, s, active))
  const noiseBlips = findBursts(rec, { id: 'quiet', ...noise }, active)
  const byStimulus = (id: string) => m.bursts.filter((b) => b.stimulusId === id)
  for (const s of measured) {
    const bs = byStimulus(s.id)
    if (s.documented && s.expected && bs.length === s.expected.length) bs.forEach((b, i) => (b.kind = s.expected![i]!))
  }
  const shorts = m.bursts.filter((b) => b.kind === 'short' && !b.clipped).map((b) => b.durationMs)
  if (shorts.length === 0) {
    return result(
      'The beeps heard did not match what the unit should sound (two short beeps after logging on). Check the master password and the call audio, keep the room quiet, and run again.',
      null,
    )
  }
  const maxShort = Math.max(...shorts)
  // Answers the manual does not document (the unknown step): judge their beeps by length alone.
  // A clipped burst is only shorter than the beep, so a clipped one that is long enough is long.
  for (const s of measured.filter((x) => !x.documented)) {
    const bs = byStimulus(s.id)
    for (const b of bs) {
      if (b.durationMs >= maxShort * RULES.longRatio) b.kind = 'long'
      else if (s.expected && bs.length === s.expected.length && b.durationMs <= maxShort * RULES.shortRatio) b.kind = 'short'
    }
  }
  const shortAll = m.bursts.filter((b) => b.kind === 'short' && !b.clipped).map((b) => b.durationMs)
  // Clipped long beeps count: live detection clips them the same way (same echo guard, same unit).
  const longs = m.bursts.filter((b) => b.kind === 'long').map((b) => b.durationMs)
  m.shortMs = { min: Math.min(...shortAll), max: Math.max(...shortAll) }
  m.longMs = longs.length ? { min: Math.min(...longs), max: Math.max(...longs) } : null

  // 5. Durations -> classifier.
  let longBeepMs: number
  let longEstimated = false
  const range = (r: { min: number; max: number }) => (r.min === r.max ? `${r.min} ms` : `${r.min}-${r.max} ms`)
  if (m.longMs) {
    // Long beeps are labelled only at >= longRatio x the longest short, so the midpoint separates them.
    longBeepMs = round10((m.shortMs.max + m.longMs.min) / 2)
    notes.push(`Short beep ${range(m.shortMs)}, long beep ${range(m.longMs)}; long from ${longBeepMs} ms`)
  } else {
    longEstimated = true
    longBeepMs = Math.max(current.classifier.longBeepMs, round10(m.shortMs.max * 2))
    notes.push(`Short beep ${range(m.shortMs)}; no long beep heard, long from ${longBeepMs} ms (estimate)`)
    warnings.push(`No long beep was heard, so the short/long threshold (${longBeepMs} ms) is an estimate: the unit's error beeps may be misread until it is checked.`)
  }

  const gaps: number[] = []
  for (const s of measured) {
    const bs = byStimulus(s.id)
    for (let i = 1; i < bs.length; i++) gaps.push(bs[i]!.startMs - bs[i - 1]!.endMs)
  }
  let patternEndMs: number
  if (gaps.length) {
    m.maxGapMs = Math.max(...gaps)
    patternEndMs = clamp(round10(Math.max(m.maxGapMs * 2, m.maxGapMs + 300)), 300, 5000)
    notes.push(`Longest gap inside a pattern ${m.maxGapMs} ms; a pattern ends after ${patternEndMs} ms of silence`)
  } else {
    patternEndMs = current.classifier.patternEndMs
    warnings.push(`No pattern of several beeps was measured, so the pattern end (${patternEndMs} ms) is unchanged.`)
  }

  const labelled = m.bursts.filter((b) => b.kind !== null).map((b) => b.durationMs)
  const upper = Math.max(10, floor10(Math.min(...labelled) * 0.6))
  const lower = Math.max(20, ceil10(Math.max(0, ...noiseBlips.map((b) => b.durationMs)) + 10))
  let minBeepMs = clamp(round10(m.shortMs.min * 0.4), lower, upper)
  if (lower > upper) {
    minBeepMs = upper
    warnings.push('Noise blips on the quiet line last almost as long as the shortest beep; clicks may be mistaken for beeps.')
  }

  const responses = measured.map((s) => byStimulus(s.id)[0]?.startMs).map((t, i) => (t === undefined ? null : t - measured[i]!.fromMs)).filter((x) => x !== null)
  m.responseMs = responses.length ? Math.max(...responses) : null

  for (const s of measured.filter((x) => !x.documented)) {
    const heard = classifyWindow(rec, s, { detector, classifier: { minBeepMs, longBeepMs, patternEndMs } })
    notes.push(`${s.label}: heard ${heard.length ? heard.map(describePattern).join(', then ') : 'silence'} (not documented in the manual)`)
  }

  return result(null, { detector, classifier: { minBeepMs: clamp(minBeepMs, 10, 500), longBeepMs, patternEndMs } }, longEstimated)
}

// ---------------------------------------------------------------------------------------------
// Tone timing

export interface TimingTrial {
  toneMs: number
  ok: boolean
  heard: BeepPattern[]
}

export interface TimingRecommendation {
  ok: boolean
  toneMs: number | null
  gapMs: number | null
  shortestReliableMs: number | null
  lengths: { toneMs: number; passed: number; total: number }[]
  message: string
  notes: string[]
}

/**
 * Shortest tone length (gap = tone) acknowledged every time, counting down from the longest
 * tested length without a failure in between, plus a margin, rounded up to 10 ms.
 */
export function recommendTiming(trials: readonly TimingTrial[], method: ProgrammingMethod, marginRatio = 0.3): TimingRecommendation {
  const lengths: TimingRecommendation['lengths'] = []
  for (const t of trials) {
    let row = lengths.find((l) => l.toneMs === t.toneMs)
    if (!row) lengths.push((row = { toneMs: t.toneMs, passed: 0, total: 0 }))
    row.total++
    if (t.ok) row.passed++
  }
  lengths.sort((a, b) => b.toneMs - a.toneMs)
  let shortest: number | null = null
  for (const l of lengths) {
    if (l.total > 0 && l.passed === l.total) shortest = l.toneMs
    else break
  }
  const none = { ok: false, toneMs: null, gapMs: null, shortestReliableMs: null, lengths, notes: [] }
  if (lengths.length === 0) return { ...none, message: 'No tone-timing trials were run. Tone length and gap are unchanged.' }
  if (shortest === null) {
    const top = lengths[0]!
    const standardNote =
      method === 'standard'
        ? ' In the Standard method the manual does not confirm that the unit beeps after a step number (open question 1), so it may simply stay silent there; use the speaker-only or guided mode, or find the tone length by hand.'
        : ' Check that the dialer passes tones (noise suppression off) and that the learned beep settings recognise the unit.'
    return {
      ...none,
      message:
        top.passed === 0
          ? `The unit never acknowledged the probe, even with ${top.toneMs} ms tones. Tone length and gap are unchanged.${standardNote}`
          : `Even ${top.toneMs} ms tones were acknowledged only ${top.passed} of ${top.total} times. Tone length and gap are unchanged.${standardNote}`,
    }
  }
  const toneMs = clamp(ceil10(shortest * (1 + marginRatio)), 40, 1000)
  const total = lengths[0]!.total
  return {
    ok: true,
    toneMs,
    gapMs: toneMs,
    shortestReliableMs: shortest,
    lengths,
    message: `Shortest tone acknowledged ${total} of ${total} times: ${shortest} ms. Recommended tone and gap: ${toneMs} ms (${Math.round(marginRatio * 100)} % margin).`,
    notes: [`Shortest reliable tone ${shortest} ms; tone and gap set to ${toneMs} ms`],
  }
}

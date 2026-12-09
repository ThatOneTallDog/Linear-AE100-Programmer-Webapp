import { useEffect, useRef, useState } from 'react'
import { AudioTransport } from '../audio/audioTransport'
import {
  type CalibrationEvent,
  type CalibrationOutcome,
  STAGE_ORDER,
  STAGE_TITLES,
  type StageId,
  type StageState,
  calibratedProfile,
  estimateCalibrationMs,
  inactivityLimitMs,
  runCalibration,
} from '../audio/autoCalibrate'
import type { AudioProfile } from '../audio/profile'
import type { CalibrationLink } from '../audio/recording'
import { SYNTHETIC_UNITS, SYNTHETIC_UNIT_TITLES, SimulatedCall } from '../audio/simulatedCall'
import type { Project } from '../core/model/types'
import { CALIBRATION_PROBES, command } from '../core/protocol/commands'
import { Ae100Simulator } from '../core/session/simulator'
import { AudioSetupFields } from './AudioSetupFields'
import { CalibrationAdvanced } from './CalibrationAdvanced'
import { CalibrationResults } from './CalibrationResults'

interface Props {
  project: Project
  audio: AudioProfile
  setAudio: (update: (a: AudioProfile) => AudioProfile) => void
  /** Called with true while a calibration is running (e.g. to stop the user leaving the tab). */
  onBusyChange?: (busy: boolean) => void
}

type SimUnit = keyof typeof SYNTHETIC_UNITS
type Live = CalibrationLink & { levelDb(): number }

const STAGE_DETAIL: Record<StageId, string> = {
  noise: 'About 3 s of the connected call with nothing sent. Does not log on.',
  learn: 'Logs on, sends two probes that change nothing, exits. Learns the beep frequency, levels and lengths.',
  timing: 'Logs on and repeats a probe with shorter and shorter tones to find the shortest the unit hears reliably.',
}
const STATE_BADGE: Record<StageState, string> = { running: '', done: 'yes', failed: 'no', skipped: 'unverified' }
const minutes = (ms: number) => (ms < 90_000 ? `${Math.round(ms / 1000)} seconds` : `${Math.round(ms / 30_000) / 2} minutes`)

export function CalibrationTab({ project, audio, setAudio, onBusyChange }: Props) {
  const [password, setPassword] = useState('')
  const [rehearse, setRehearse] = useState(false)
  const [simUnit, setSimUnit] = useState<SimUnit>('quiet1k')
  const [running, setRunning] = useState<StageId[] | null>(null)
  const [stages, setStages] = useState<Partial<Record<StageId, { state: StageState; detail?: string }>>>({})
  const [trial, setTrial] = useState<{ index: number; total: number; toneMs: number } | null>(null)
  const [log, setLog] = useState<string[]>([])
  const [result, setResult] = useState<{ outcome: CalibrationOutcome; rehearsal: boolean; savedAt: string | null } | null>(null)
  const [monitoring, setMonitoring] = useState(false)
  const [level, setLevel] = useState<number | null>(null)

  const liveRef = useRef<Live | null>(null)
  const monitorRef = useRef<AudioTransport | null>(null)
  const runTransportRef = useRef<AudioTransport | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const mountedRef = useRef(false)
  const busyRef = useRef(onBusyChange)
  const logRef = useRef<HTMLPreElement>(null)
  useEffect(() => {
    busyRef.current = onBusyChange
  }, [onBusyChange])

  const busy = running !== null
  const passwordOk = /^[0-9]{6}$/.test(password)
  const say = (line: string) => mountedRef.current && setLog((l) => [...l.slice(-300), line])

  // Mount/unmount: stop everything on the way out (StrictMode mounts twice in development).
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      abortRef.current?.abort()
      void runTransportRef.current?.stop().catch(() => {})
      void monitorRef.current?.stop().catch(() => {})
      monitorRef.current = null
      liveRef.current = null
      busyRef.current?.(false)
    }
  }, [])
  useEffect(() => {
    busyRef.current?.(busy)
  }, [busy])
  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight })
  }, [log])

  // Input level meter, while monitoring or calibrating.
  useEffect(() => {
    if (!busy && !monitoring) {
      setLevel(null)
      return
    }
    const timer = setInterval(() => {
      const live = liveRef.current
      if (live) setLevel(live.levelDb())
    }, 100)
    return () => clearInterval(timer)
  }, [busy, monitoring])

  async function stopMonitor() {
    const m = monitorRef.current
    monitorRef.current = null
    if (liveRef.current === m) liveRef.current = null
    setMonitoring(false)
    await m?.stop().catch(() => {})
  }

  async function toggleMonitor() {
    if (monitoring) return stopMonitor()
    const t = new AudioTransport({ inputDeviceId: audio.inputDeviceId || undefined, listen: true })
    try {
      await t.start()
    } catch (e) {
      say(`Could not open the microphone: ${e instanceof Error ? e.message : String(e)}`)
      return
    }
    if (!mountedRef.current) return void t.stop()
    monitorRef.current = t
    liveRef.current = t
    setMonitoring(true)
  }

  async function start(which: StageId[]) {
    if (busy) return
    await stopMonitor()
    const rehearsal = rehearse
    setLog([])
    setStages({})
    setTrial(null)
    setResult(null)
    setRunning(which)
    const controller = new AbortController()
    abortRef.current = controller
    try {
      let link: Live
      let masterPassword = password
      if (rehearsal) {
        const sim = new Ae100Simulator()
        sim.unitNumber = project.unitNumber
        masterPassword = sim.masterPassword // the simulated unit's factory password; yours is not needed
        link = new SimulatedCall(SYNTHETIC_UNITS[simUnit], sim, { seed: Date.now() % 100_000, realtime: 0.1 })
        say(`Rehearsal with a simulated unit (${SYNTHETIC_UNIT_TITLES[simUnit]}). Nothing is sent; the beeps are synthetic and the results cannot be saved.`)
      } else {
        const t = new AudioTransport({
          outputDeviceId: audio.outputDeviceId || undefined,
          inputDeviceId: audio.inputDeviceId || undefined,
          level: audio.level,
          listen: true,
        })
        runTransportRef.current = t
        await t.start()
        link = t
      }
      if (controller.signal.aborted) return
      liveRef.current = link
      const outcome = await runCalibration(link, {
        stages: which,
        method: project.method,
        unitNumber: project.unitNumber,
        masterPassword,
        current: { classifier: audio.classifier, detector: audio.detector, toneMs: audio.toneMs, gapMs: audio.gapMs },
        signal: controller.signal,
        onEvent: (e: CalibrationEvent) => {
          if (!mountedRef.current) return
          if (e.type === 'log') say(e.message)
          else if (e.type === 'stage') setStages((s) => ({ ...s, [e.stage]: { state: e.state, detail: e.detail } }))
          else setTrial({ index: e.index, total: e.total, toneMs: e.toneMs })
        },
      })
      if (mountedRef.current) setResult({ outcome, rehearsal, savedAt: null })
    } catch (e) {
      say(`Error: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      await runTransportRef.current?.stop().catch(() => {})
      runTransportRef.current = null
      liveRef.current = null
      abortRef.current = null
      if (mountedRef.current) {
        setRunning(null)
        setTrial(null)
      }
    }
  }

  const stop = () => abortRef.current?.abort()

  const outcome = result?.outcome
  const canSave = !!outcome && !result.rehearsal && calibratedProfile(audio, outcome, new Date()) !== null
  const canSaveAnyway = !!outcome && !result.rehearsal && !!outcome.analysis?.proposed && !outcome.analysis.ok
  const save = (includeUnverified = false) => {
    if (!outcome) return
    if (includeUnverified && !confirm('The proposed detection values did not reproduce every expected pattern. Save them anyway?')) return
    setAudio((a) => calibratedProfile(a, outcome, new Date(), { includeUnverified }) ?? a)
    setResult((r) => r && { ...r, savedAt: new Date().toLocaleTimeString() })
  }

  const needsPassword = (which: StageId[]) => !rehearse && which.some((s) => s !== 'noise') && !passwordOk
  const all: StageId[] = ['noise', 'learn', 'timing']
  const interimCode = command(CALIBRATION_PROBES.interim)[project.method]
  const exitCode = command('exit')[project.method]
  const methodName = project.method === 'standard' ? 'Standard' : 'Alternate'

  return (
    <>
      <h2>Audio setup</h2>
      <AudioSetupFields audio={audio} setAudio={setAudio} listen disabled={busy} />

      <h2>Auto-calibrate</h2>
      <p className="hint">
        Measures your call and sets the beep detection values, tone length and gap for this site. It never changes anything in the unit:
        it logs on, sends step <span className="mono">{interimCode}#</span> and an unused step <span className="mono">{CALIBRATION_PROBES.unknownStep}#</span>, each
        followed by <span className="mono">✱</span> (which clears a partly entered step), and exits with <span className="mono">{exitCode}#</span>. No value is ever sent.
      </p>
      <ol>
        <li>Connect the audio as for programming: tones out to your dialer (speaker or virtual audio cable), the call's sound in to the microphone chosen above. Turn off noise suppression in the dialer.</li>
        <li>Call the unit. Wait for it to answer (third ring) and for its status beeps to finish.</li>
        <li>
          Enter the master password. It is used for this call only and is never stored or logged. Unit {project.unitNumber}, {methodName} method (Options tab).
        </li>
        <li>Press Auto-calibrate and keep quiet until it finishes (about {minutes(estimateCalibrationMs(all, audio))}). Keep this tab in front.</li>
      </ol>

      <fieldset disabled={busy}>
        <legend>Where to calibrate</legend>
        <label>
          <input type="radio" name="cal-source" checked={!rehearse} onChange={() => setRehearse(false)} /> On the call to the unit
        </label>
        <label>
          <input type="radio" name="cal-source" checked={rehearse} onChange={() => setRehearse(true)} /> Rehearse with a simulated unit (no call). <strong>Synthetic beeps</strong>: shows how
          calibration works; its results describe the simulation, not your unit, and cannot be saved.
        </label>
        {rehearse && (
          <select aria-label="Simulated unit" value={simUnit} onChange={(e) => setSimUnit(e.target.value as SimUnit)}>
            {(Object.keys(SYNTHETIC_UNITS) as SimUnit[]).map((k) => (
              <option key={k} value={k}>{SYNTHETIC_UNIT_TITLES[k]}</option>
            ))}
          </select>
        )}
      </fieldset>

      <div className="row">
        {!rehearse && (
          <label>
            Master password{' '}
            <input className="mono" type="password" inputMode="numeric" autoComplete="off" maxLength={6} style={{ width: '7em' }} value={password} disabled={busy} onChange={(e) => setPassword(e.target.value.replace(/\D/g, ''))} />
          </label>
        )}
        <button className="primary" disabled={busy || needsPassword(all)} onClick={() => void start(all)}>
          Auto-calibrate
        </button>
        {busy && <button onClick={stop}>Stop</button>}
        {!rehearse && (
          <button disabled={busy} onClick={() => void toggleMonitor()}>
            {monitoring ? 'Stop input meter' : 'Show input level'}
          </button>
        )}
      </div>
      <div className="row meter" aria-live="off">
        Input level{' '}
        <meter min={-100} max={0} low={-70} high={-10} optimum={-30} value={level ?? -100} aria-label="Input level in dBFS" />
        <span className="mono">{level === null ? '—' : `${Math.round(level)} dBFS`}</span>
        {level === null && <span className="hint">Shown while calibrating, or press "Show input level".</span>}
      </div>

      <details>
        <summary>Run one stage</summary>
        <div className="row">
          {STAGE_ORDER.map((s, i) => (
            <button key={s} disabled={busy || needsPassword([s])} onClick={() => void start([s])} title={STAGE_DETAIL[s]}>
              {i + 1}. {STAGE_TITLES[s]}
            </button>
          ))}
        </div>
        <p className="hint">
          Each stage that logs on ends with the exit step, after which the unit may hang up: call again before the next one. Stage 3 alone judges the unit's answers with the saved
          detection values, so run stage 2 first on a new site.
        </p>
      </details>

      {(running || Object.keys(stages).length > 0) && (
        <ol className="stages" aria-label="Calibration progress">
          {STAGE_ORDER.filter((s) => (running ?? result?.outcome.stages ?? []).includes(s)).map((s) => {
            const st = stages[s]
            return (
              <li key={s}>
                <strong>{STAGE_TITLES[s]}</strong>{' '}
                {st ? <span className={`badge ${STATE_BADGE[st.state]}`}>{st.state}</span> : <span className="badge">waiting</span>}
                {s === 'timing' && st?.state === 'running' && trial && (
                  <span>
                    {' '}
                    <progress value={trial.index} max={trial.total} /> trial {trial.index} ({trial.toneMs} ms)
                  </span>
                )}
                {st?.detail && <div className="hint">{st.detail}</div>}
              </li>
            )
          })}
        </ol>
      )}
      {log.length > 0 && <pre ref={logRef} className="log" aria-label="Calibration log">{log.join('\n')}</pre>}

      {outcome && (
        <>
          <h2>Results{result.rehearsal ? ' (rehearsal: synthetic unit)' : ''}</h2>
          {outcome.error && <p className="notice error">{outcome.error}</p>}
          {outcome.aborted && <p className="notice warning">Stopped before the end. Values measured so far are shown; run again for a complete calibration.</p>}
          <CalibrationResults outcome={outcome} audio={audio} />
          <p className="hint">
            Longest pause between keys while logged on: {(outcome.longestKeyPauseMs / 1000).toFixed(1)} s (the unit leaves programming mode after{' '}
            {inactivityLimitMs(outcome.method) / 60_000} minutes without input).
          </p>
          {result.rehearsal ? (
            <p className="notice">Rehearsal results describe the simulated unit and cannot be saved.</p>
          ) : (
            <div className="row">
              <button className="primary" disabled={!canSave} onClick={() => save()}>
                Save for this site
              </button>
              {canSaveAnyway && <button onClick={() => save(true)}>Save anyway</button>}
              {result.savedAt && <span className="badge yes">Saved {result.savedAt}</span>}
              {!canSave && !canSaveAnyway && <span className="hint">Nothing verified to save.</span>}
            </div>
          )}
        </>
      )}

      <CalibrationAdvanced key={JSON.stringify([audio.detector, audio.classifier])} audio={audio} setAudio={setAudio} disabled={busy} />
    </>
  )
}

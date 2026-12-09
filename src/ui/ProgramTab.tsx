import { useEffect, useMemo, useRef, useState } from 'react'
import { AudioTransport, listAudioDevices } from '../audio/audioTransport'
import { type Step, isKey, keys, renderSteps } from '../core/keys'
import type { Issue } from '../core/model/validate'
import { hasErrors } from '../core/model/validate'
import { type Project, type SyncState, emptySnapshot } from '../core/model/types'
import { describePattern } from '../core/protocol/beeps'
import { type Dialect, build } from '../core/protocol/builders'
import { type Decision, type Problem, type RunnableOperation, type Transport, runOperations } from '../core/session/runner'
import { Ae100Simulator, SimulatorTransport } from '../core/session/simulator'
import { type Change, DEFAULT_TIMING, applyChange, buildPlan, estimateMs } from '../core/sync/plan'

interface Props {
  project: Project
  sync: SyncState
  issues: Issue[]
  setSync: (update: (s: SyncState) => SyncState) => void
}

type Mode = 'verify' | 'blind' | 'guided' | 'simulator'
type SessionOp = RunnableOperation & { change?: Change }

const MODES: { id: Mode; title: string; detail: string }[] = [
  { id: 'verify', title: 'Speaker + microphone', detail: 'Plays the tones and listens for the unit\'s beeps after every field. Stops and asks if the unit objects.' },
  { id: 'blind', title: 'Speaker only', detail: 'Plays the tones with fixed pauses. Nothing is confirmed; use when beep detection is unreliable on your call.' },
  { id: 'guided', title: 'Guided (I press the keys)', detail: 'Shows the keys to press on your dialer\'s keypad. Works on any call, however the audio is processed.' },
  { id: 'simulator', title: 'Simulator (no call)', detail: 'Runs against a built-in virtual AE-100 so you can rehearse. Nothing is sent anywhere.' },
]

const formatDuration = (ms: number) => {
  const s = Math.round(ms / 1000)
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`
}

export function ProgramTab({ project, sync, issues, setSync }: Props) {
  const d: Dialect = useMemo(() => ({ method: project.method, nameCase: project.nameCase }), [project.method, project.nameCase])
  const [mode, setMode] = useState<Mode>('verify')
  const [password, setPassword] = useState('')
  const [toneMs, setToneMs] = useState(DEFAULT_TIMING.toneMs)
  const [gapMs, setGapMs] = useState(DEFAULT_TIMING.gapMs)
  const [level, setLevel] = useState(0.3)
  const [devices, setDevices] = useState<{ inputs: MediaDeviceInfo[]; outputs: MediaDeviceInfo[] }>({ inputs: [], outputs: [] })
  const [inputId, setInputId] = useState('')
  const [outputId, setOutputId] = useState('')
  const [running, setRunning] = useState(false)
  const [log, setLog] = useState<string[]>([])
  const [progress, setProgress] = useState<{ index: number; total: number; title: string } | null>(null)
  const [problem, setProblem] = useState<{ problem: Problem; resolve: (d: Decision) => void } | null>(null)
  const [guided, setGuided] = useState<{ ops: SessionOp[]; index: number; fullSync: boolean; skipped: number } | null>(null)
  const [rawKeys, setRawKeys] = useState('')
  const [utility, setUtility] = useState('relayRelease')
  const [utilityValue, setUtilityValue] = useState('')
  const abortRef = useRef<AbortController | null>(null)
  const simRef = useRef(new Ae100Simulator())
  const logRef = useRef<HTMLPreElement>(null)
  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight })
  }, [log])

  const timing = useMemo(() => ({ ...DEFAULT_TIMING, toneMs, gapMs }), [toneMs, gapMs])
  const blocked = hasErrors(issues)
  const plan = useMemo(() => (blocked ? null : buildPlan(project, sync.snapshot, sync.baseline)), [blocked, project, sync])
  const say = (line: string) => setLog((l) => [...l.slice(-400), line])

  const refreshDevices = async () => {
    try {
      setDevices(await listAudioDevices())
    } catch {
      // No media devices API (insecure origin or unsupported browser).
    }
  }
  useEffect(() => {
    void refreshDevices()
  }, [])

  const passwordOk = /^[0-9]{6}$/.test(password)

  const wrap = (ops: SessionOp[], opts: { exit?: boolean; password?: string } = {}): SessionOp[] => [
    { id: 'login', title: `Log on to unit ${project.unitNumber} (${project.method} method)`, steps: build.login(d, project.unitNumber, opts.password ?? password) },
    ...ops,
    ...(opts.exit === false ? [] : [{ id: 'exit', title: 'Exit programming mode', steps: build.exit(d) }]),
  ]

  const record = (op: SessionOp) => {
    // Rehearsals against the simulator must not change the record of the real unit.
    if (op.change && mode !== 'simulator') {
      const change = op.change
      setSync((s) => ({ ...s, snapshot: applyChange(s.snapshot, change), lastSyncedAt: new Date().toISOString() }))
    }
  }

  async function run(ops: SessionOp[], fullSync: boolean) {
    setLog([])
    if (mode === 'guided') {
      setGuided({ ops, index: 0, fullSync, skipped: 0 })
      return
    }
    setRunning(true)
    const controller = new AbortController()
    abortRef.current = controller
    let audio: AudioTransport | null = null
    try {
      let transport: Transport
      if (mode === 'simulator') {
        simRef.current = new Ae100Simulator()
        transport = new SimulatorTransport(simRef.current, 0.1)
        say('Simulator: virtual AE-100 answered. This rehearsal does not change the record of the real unit.')
      } else {
        audio = new AudioTransport({ outputDeviceId: outputId || undefined, inputDeviceId: inputId || undefined, level, listen: mode === 'verify' })
        await audio.start()
        void refreshDevices()
        transport = audio
      }
      const result = await runOperations(transport, ops, {
        method: project.method,
        mode: mode === 'blind' ? 'blind' : 'verify',
        timing,
        signal: controller.signal,
        decide: (p) => new Promise<Decision>((resolve) => setProblem({ problem: p, resolve })),
        onEvent: (e) => {
          if (e.type === 'operation-start') {
            setProgress({ index: e.index, total: e.total, title: e.operation.title })
            say(`▶ ${e.operation.title}`)
          } else if (e.type === 'heard') say(`   heard ${describePattern(e.heard)} → ${e.verdict}`)
          else if (e.type === 'retry') say(`   retrying (attempt ${e.attempt})`)
          else if (e.type === 'log') say(`   ${e.message}`)
          else if (e.type === 'operation-end') {
            say(`   ${e.outcome}`)
            if (e.outcome === 'ok' || e.outcome === 'ok-unconfirmed') record(e.operation as SessionOp)
          }
        },
      })
      const done = result.outcomes.filter((o) => o.outcome === 'ok' || o.outcome === 'ok-unconfirmed').length
      say(result.aborted ? `Stopped. ${done} of ${ops.length} steps completed.` : `Finished. ${done} of ${ops.length} steps completed.`)
      if (fullSync && mode !== 'simulator' && !result.aborted && done === ops.length) setSync((s) => ({ ...s, baseline: 'factory' }))
    } catch (e) {
      say(`Error: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      await audio?.stop()
      setRunning(false)
      setProgress(null)
      setProblem(null)
      abortRef.current = null
    }
  }

  const stop = () => {
    abortRef.current?.abort()
    problem?.resolve('abort')
  }

  const utilityOp = (): SessionOp | { error: string } => {
    try {
      const n = Number(utilityValue)
      switch (utility) {
        case 'relayRelease': return { id: 'u', title: 'Release access relay', steps: build.relay(d, { type: 'release' }) }
        case 'relayLatch': return { id: 'u', title: 'Latch access relay (holds the door open)', steps: build.relay(d, { type: 'latch' }) }
        case 'relayTimed': return { id: 'u', title: `Latch access relay for ${n} hours`, steps: build.relay(d, { type: 'timed', hours: n }) }
        case 'masterPassword': return { id: 'u', title: 'Change master password', steps: build.masterPassword(d, utilityValue) }
        case 'pollSubUnits': return { id: 'u', title: 'Poll sub-units', steps: build.pollSubUnits(d) }
        case 'copyAccess': return { id: 'u', title: `Copy access data to sub-units ${utilityValue}`, steps: build.copyToSubUnits(d, 'access', [...utilityValue].map(Number)) }
        case 'copyAll': return { id: 'u', title: `Copy all data to sub-units ${utilityValue}`, steps: build.copyToSubUnits(d, 'all', [...utilityValue].map(Number)) }
        case 'autoAnswerOn': return { id: 'u', title: 'Automatic telephone answer: on', steps: build.autoAnswer(d, true) }
        case 'autoAnswerOff': return { id: 'u', title: 'Automatic telephone answer: OFF', steps: build.autoAnswer(d, false) }
        default: return { error: 'Choose an action' }
      }
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) }
    }
  }
  const UTILITY_INPUT: Record<string, string> = { relayTimed: 'Hours (1-98)', masterPassword: 'New 6-digit password', copyAccess: 'Sub-units, e.g. 23', copyAll: 'Sub-units, e.g. 23' }
  const UTILITY_CONFIRM: Record<string, string> = {
    relayLatch: 'This holds the door or gate open until it is released.',
    relayTimed: 'This holds the door or gate open for the chosen time.',
    masterPassword: 'If the new password is lost, the unit can only be recovered at its keypad. Write it down first.',
    copyAccess: 'This overwrites the access data in the chosen sub-units. The unit hangs up to do it.',
    copyAll: 'This overwrites ALL data in the chosen sub-units. The unit hangs up to do it.',
    autoAnswerOff: 'With automatic answer off the unit will no longer pick up: remote programming stops working until it is turned back on at the keypad.',
  }
  const runUtility = () => {
    const op = utilityOp()
    if ('error' in op) return say(op.error)
    const warning = UTILITY_CONFIRM[utility]
    if (warning && !confirm(`${op.title}\n\n${warning}\n\nContinue?`)) return
    void run(wrap([op], { exit: !utility.startsWith('copy') }), false)
  }

  const rawSteps = (): Step[] | null => {
    const cleaned = rawKeys.replace(/\s/g, '')
    return cleaned && [...cleaned].every(isKey) ? keys(cleaned) : null
  }

  const total = plan ? estimateMs(wrap(plan.operations, { password: '000000' }).flatMap((o) => o.steps), timing) : 0
  const g = guided ? guided.ops[guided.index] : undefined

  return (
    <>
      <h2>1. How the tones reach the unit</h2>
      <div className="modes">
        {MODES.map((m) => (
          <label key={m.id} className={`mode ${mode === m.id ? 'selected' : ''}`}>
            <input type="radio" name="mode" checked={mode === m.id} onChange={() => setMode(m.id)} disabled={running} />
            <strong>{m.title}</strong>
            <span>{m.detail}</span>
          </label>
        ))}
      </div>

      {(mode === 'verify' || mode === 'blind') && (
        <div className="form">
          <label>
            Play tones through
            <select value={outputId} onChange={(e) => setOutputId(e.target.value)} disabled={!AudioTransport.outputSelectionSupported}>
              <option value="">System default output</option>
              {devices.outputs.map((o) => (
                <option key={o.deviceId} value={o.deviceId}>{o.label || 'Output device'}</option>
              ))}
            </select>
          </label>
          {mode === 'verify' && (
            <label>
              Listen for beeps on
              <select value={inputId} onChange={(e) => setInputId(e.target.value)}>
                <option value="">System default microphone</option>
                {devices.inputs.map((o) => (
                  <option key={o.deviceId} value={o.deviceId}>{o.label || 'Input device'}</option>
                ))}
              </select>
            </label>
          )}
          <label>
            Tone length (ms)
            <input type="number" min={60} max={500} value={toneMs} onChange={(e) => setToneMs(Number(e.target.value))} />
          </label>
          <label>
            Gap between tones (ms)
            <input type="number" min={60} max={1000} value={gapMs} onChange={(e) => setGapMs(Number(e.target.value))} />
          </label>
          <label>
            Tone volume
            <input type="range" min={0.05} max={1} step={0.05} value={level} onChange={(e) => setLevel(Number(e.target.value))} />
          </label>
          {!AudioTransport.outputSelectionSupported && <p className="hint">This browser cannot choose an output device; tones play on the system default.</p>}
        </div>
      )}

      <h2>2. What will be sent</h2>
      <fieldset disabled={running}>
        <legend>Record of what is in the unit</legend>
        <p className="hint">
          The AE-100 cannot be read over the telephone, so this app keeps a record of what it has programmed and sends only the differences.
          {sync.lastSyncedAt ? ` Last change recorded ${new Date(sync.lastSyncedAt).toLocaleString()}.` : ' Nothing has been programmed from this browser yet.'}
        </p>
        <label>
          <input type="radio" checked={sync.baseline === 'factory'} onChange={() => setSync((s) => ({ ...s, baseline: 'factory' }))} /> Trust the record ({Object.keys(sync.snapshot.residents).length}{' '}
          residents, {sync.snapshot.codes.length} codes). Choose this for a new or factory-reset unit, or after a full sync.
        </label>
        <label>
          <input type="radio" checked={sync.baseline === 'unknown'} onChange={() => setSync((s) => ({ ...s, baseline: 'unknown' }))} /> The unit's contents are unknown. Every setting is sent and each
          directory code and entry code is cleared before it is added.
        </label>
        <button
          className="link"
          onClick={() => confirm('Forget everything this browser has recorded about the unit? The roster itself is kept.') && setSync(() => ({ baseline: 'unknown', snapshot: emptySnapshot(), lastSyncedAt: null }))}
        >
          Clear the record
        </button>
      </fieldset>

      {blocked && <p className="notice error">Fix the {issues.filter((i) => i.severity === 'error').length} errors on the Roster and Options tabs before programming.</p>}
      {plan && (
        <>
          {plan.warnings.map((w) => (
            <p key={w} className="notice warning">{w}</p>
          ))}
          {plan.manualTasks.length > 0 && (
            <div className="notice warning">
              Must be done at the unit's keypad:
              <ul>{plan.manualTasks.map((t) => <li key={t}>{t}</li>)}</ul>
            </div>
          )}
          {plan.operations.length === 0 ? (
            <p className="notice">The unit is up to date with the roster. Nothing to send.</p>
          ) : (
            <details open={plan.operations.length <= 12}>
              <summary>
                {plan.operations.length} changes, about {formatDuration(total)} on the call
              </summary>
              <ol className="plan">
                {plan.operations.map((op) => (
                  <li key={op.id}>
                    {op.title} {op.unverified && <span className="badge unverified">Unverified by telephone</span>}
                    <div className="mono muted">{renderSteps(op.steps)}</div>
                  </li>
                ))}
              </ol>
            </details>
          )}
        </>
      )}

      <h2>3. Call the unit and send</h2>
      <ol className="hint">
        <li>Call the AE-100's telephone line from your dialer. It answers on the third ring and sounds its status beeps (two short beeps = door closed).</li>
        <li>Enter the master password below, then press Send. Keep the call connected until the log says Finished.</li>
      </ol>
      <div className="row">
        <label>
          Master password{' '}
          <input className="mono" type="password" inputMode="numeric" autoComplete="off" maxLength={6} style={{ width: '7em' }} value={password} onChange={(e) => setPassword(e.target.value.replace(/\D/g, ''))} />
        </label>
        <button className="primary" disabled={running || !!guided || !plan || plan.operations.length === 0 || !passwordOk} onClick={() => plan && void run(wrap(plan.operations), true)}>
          Send {plan?.operations.length ?? 0} changes
        </button>
        {running && <button onClick={stop}>Stop</button>}
      </div>
      <p className="hint">The password is used for this session only and is never stored. Factory default: 123456.</p>

      {progress && (
        <p role="status">
          <progress value={progress.index} max={progress.total} /> Step {progress.index + 1} of {progress.total}: {progress.title}
        </p>
      )}

      {problem && (
        <div className="panel problem" role="alertdialog" aria-label="The unit did not respond as expected">
          <h3>{problem.problem.verdict === 'error' ? 'The unit rejected this step' : problem.problem.verdict === 'silence' ? 'No beeps heard' : 'Unexpected beeps'}</h3>
          <p>
            During “{problem.problem.operation.title}” the app heard <strong>{describePattern(problem.problem.heard)}</strong> (attempt {problem.problem.attempt}).
          </p>
          <div className="row">
            {(['retry', 'continue', 'skip', 'abort'] as const).map((choice) => (
              <button key={choice} onClick={() => { setProblem(null); problem.resolve(choice) }}>
                {{ retry: 'Clear and retry this step', continue: 'It was accepted, continue', skip: 'Skip this step', abort: 'Stop the session' }[choice]}
              </button>
            ))}
          </div>
        </div>
      )}

      {guided && g && (
        <div className="panel" aria-label="Guided step">
          <h3>
            Step {guided.index + 1} of {guided.ops.length}: {g.title}
          </h3>
          <p>Press these keys on your dialer's keypad:</p>
          <p className="keys mono">{renderSteps(g.steps)}</p>
          <p className="hint">
            {project.method === 'standard' ? 'Accepted: two short beeps after each #, three after the last. Rejected: one long beep.' : 'Accepted: one short beep after each field, two after the last. Rejected: two long beeps.'}{' '}
            If rejected, press ✱ and enter the step again.
          </p>
          <div className="row">
            <button
              className="primary"
              onClick={() => {
                record(g)
                say(`✔ ${g.title}`)
                if (guided.index + 1 >= guided.ops.length) {
                  if (guided.fullSync && guided.skipped === 0) setSync((s) => ({ ...s, baseline: 'factory' }))
                  setGuided(null)
                  say('Finished.')
                } else setGuided({ ...guided, index: guided.index + 1 })
              }}
            >
              The unit accepted it
            </button>
            <button onClick={() => { say(`⏭ skipped: ${g.title}`); guided.index + 1 >= guided.ops.length ? setGuided(null) : setGuided({ ...guided, index: guided.index + 1, skipped: guided.skipped + 1 }) }}>Skip</button>
            <button onClick={() => { setGuided(null); say('Stopped.') }}>Stop</button>
          </div>
        </div>
      )}

      {log.length > 0 && <pre ref={logRef} className="log" aria-label="Session log">{log.join('\n')}</pre>}

      <h2>Tools</h2>
      <p className="hint">One-off commands. Each one logs on, sends the command and exits. Call the unit first, as above.</p>
      <div className="row">
        <select aria-label="Tool" value={utility} onChange={(e) => { setUtility(e.target.value); setUtilityValue('') }}>
          <option value="relayRelease">Release access relay</option>
          <option value="relayLatch">Latch access relay (hold open)</option>
          <option value="relayTimed">Latch access relay for a number of hours</option>
          <option value="masterPassword">Change master password</option>
          <option value="pollSubUnits">Poll sub-units</option>
          <option value="copyAccess">Copy access data to sub-units</option>
          <option value="copyAll">Copy all data to sub-units</option>
          <option value="autoAnswerOn">Automatic telephone answer: on</option>
          <option value="autoAnswerOff">Automatic telephone answer: off</option>
        </select>
        {UTILITY_INPUT[utility] && <input aria-label={UTILITY_INPUT[utility]} placeholder={UTILITY_INPUT[utility]} className="mono" value={utilityValue} onChange={(e) => setUtilityValue(e.target.value.replace(/\D/g, ''))} />}
        <button disabled={running || !!guided || !passwordOk} onClick={runUtility}>Run</button>
      </div>
      <div className="row">
        <input aria-label="Keys to send" className="mono" placeholder="Raw keys, e.g. 99#" value={rawKeys} onChange={(e) => setRawKeys(e.target.value)} />
        <button
          disabled={running || !!guided || !rawSteps() || mode === 'guided'}
          onClick={() => {
            const steps = rawSteps()
            if (steps) void run([{ id: 'raw', title: `Send keys ${rawKeys}`, steps }], false)
          }}
        >
          Send keys as tones
        </button>
        <span className="hint">Sends exactly these keys with no log-on. Also useful to test that your dialer passes tones.</span>
      </div>
    </>
  )
}

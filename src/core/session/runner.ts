/**
 * Session runner: plays operations through a Transport and (optionally) checks
 * the unit's beeps after every field.
 *
 * The runner knows nothing about audio. Transports:
 *   - AudioTransport (src/audio)       speaker + microphone, for real calls
 *   - SimulatorTransport (./simulator) a virtual AE-100, for tests and demo mode
 */
import type { Key, ProgrammingMethod, Signal, Step } from '../keys'
import { type BeepPattern, type Verdict, acceptedPatterns, describePattern, judge } from '../protocol/beeps'
import { DEFAULT_TIMING, type Timing } from '../sync/plan'

export interface Transport {
  /** Sound one key for `durationMs`; resolves when the tone has ended. */
  sendKey(key: Key, durationMs: number): Promise<void>
  /** Listen for the unit's beeps. Resolves with what was heard, or null after `timeoutMs` of silence. */
  listen(timeoutMs: number): Promise<BeepPattern | null>
  sleep(ms: number): Promise<void>
}

export interface RunnableOperation {
  id: string
  title: string
  steps: Step[]
  errorIsOk?: boolean
}

/** verify = listen for beeps after each field; blind = fixed pauses, no checking. */
export type RunMode = 'verify' | 'blind'

export type Decision = 'retry' | 'continue' | 'skip' | 'abort'

export interface Problem {
  operation: RunnableOperation
  signal: Signal
  verdict: Exclude<Verdict, 'ok'>
  heard: BeepPattern | null
  attempt: number
}

export type RunnerEvent =
  | { type: 'operation-start'; operation: RunnableOperation; index: number; total: number }
  | { type: 'key'; key: Key; held: boolean }
  | { type: 'heard'; signal: Signal; heard: BeepPattern | null; verdict: Verdict }
  | { type: 'retry'; operation: RunnableOperation; attempt: number }
  | { type: 'operation-end'; operation: RunnableOperation; outcome: Outcome }
  | { type: 'log'; message: string }

export type Outcome = 'ok' | 'ok-unconfirmed' | 'skipped' | 'aborted'

export interface RunnerOptions {
  method: ProgrammingMethod
  mode: RunMode
  timing?: Timing
  /** How long to wait for beeps in verify mode. */
  listenTimeoutMs?: number
  /** Automatic retries after the unit sounds its error beeps, before asking. */
  autoRetries?: number
  onEvent?: (event: RunnerEvent) => void
  /** Asked when the unit did not respond as expected. Defaults to aborting. */
  decide?: (problem: Problem) => Promise<Decision>
  signal?: AbortSignal
}

export interface RunResult {
  outcomes: { operation: RunnableOperation; outcome: Outcome }[]
  aborted: boolean
}

class Aborted extends Error {}

export async function runOperations(transport: Transport, operations: readonly RunnableOperation[], options: RunnerOptions): Promise<RunResult> {
  const timing = options.timing ?? DEFAULT_TIMING
  const listenTimeoutMs = options.listenTimeoutMs ?? 4000
  const autoRetries = options.autoRetries ?? 1
  const emit = options.onEvent ?? (() => {})
  const decide = options.decide ?? (async () => 'abort' as const)
  const check = () => {
    if (options.signal?.aborted) throw new Aborted()
  }

  /** Returns the outcome of one attempt, or a problem to resolve. */
  async function attempt(op: RunnableOperation, attemptNo: number): Promise<Outcome | Problem> {
    let unconfirmed = false
    for (const step of op.steps) {
      check()
      if (step.kind === 'key') {
        emit({ type: 'key', key: step.key, held: step.holdMs !== undefined })
        await transport.sendKey(step.key, step.holdMs ?? timing.toneMs)
        await transport.sleep(timing.gapMs)
      } else if (step.kind === 'wait') {
        await transport.sleep(step.ms)
      } else if (options.mode === 'blind') {
        await transport.sleep(timing.beepAllowanceMs)
        unconfirmed = true
      } else {
        const silentOk = acceptedPatterns(options.method, step.signal) === 'silent'
        const heard = await transport.listen(silentOk ? Math.min(listenTimeoutMs, 1500) : listenTimeoutMs)
        let verdict = judge(options.method, step.signal, heard)
        // "Not found" style answers always start with a long beep (p.25).
        if (op.errorIsOk && heard?.[0] === 'long') verdict = 'ok'
        emit({ type: 'heard', signal: step.signal, heard, verdict })
        if (verdict !== 'ok') return { operation: op, signal: step.signal, verdict, heard, attempt: attemptNo }
        if (op.errorIsOk && heard?.[0] === 'long') return 'ok' // the unit has dropped the command; nothing more to send
      }
    }
    return unconfirmed ? 'ok-unconfirmed' : 'ok'
  }

  async function runOne(op: RunnableOperation): Promise<Outcome> {
    for (let attemptNo = 1; ; attemptNo++) {
      const result = await attempt(op, attemptNo)
      if (typeof result === 'string') return result
      let decision: Decision
      if (result.verdict === 'error' && attemptNo <= autoRetries) decision = 'retry'
      else decision = await decide(result)
      check()
      if (decision === 'abort') return 'aborted'
      if (decision === 'skip') {
        await transport.sendKey('*', timing.toneMs) // clear whatever the unit has buffered
        await transport.sleep(timing.gapMs + 500)
        return 'skipped'
      }
      if (decision === 'continue') {
        emit({ type: 'log', message: `Continuing after ${result.verdict} (heard ${describePattern(result.heard)}); treated as unconfirmed` })
        return 'ok-unconfirmed'
      }
      emit({ type: 'retry', operation: op, attempt: attemptNo + 1 })
      await transport.sendKey('*', timing.toneMs)
      await transport.sleep(timing.gapMs + 500)
    }
  }

  const outcomes: RunResult['outcomes'] = []
  try {
    for (const [index, operation] of operations.entries()) {
      check()
      emit({ type: 'operation-start', operation, index, total: operations.length })
      const outcome = await runOne(operation)
      outcomes.push({ operation, outcome })
      emit({ type: 'operation-end', operation, outcome })
      if (outcome === 'aborted') return { outcomes, aborted: true }
    }
  } catch (e) {
    if (e instanceof Aborted) return { outcomes, aborted: true }
    throw e
  }
  return { outcomes, aborted: false }
}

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
import { LIMITS } from '../protocol/commands'
import { DEFAULT_TIMING, type Timing } from '../sync/plan'

export interface Transport {
  /** Sound one key for `durationMs`; resolves when the tone has ended. */
  sendKey(key: Key, durationMs: number): Promise<void>
  /** Listen for the unit's beeps. Resolves with what was heard, or null after `timeoutMs` of silence. */
  listen(timeoutMs: number): Promise<BeepPattern | null>
  sleep(ms: number): Promise<void>
  /**
   * The transport's clock in ms, the clock `sleep` runs on (virtual for the simulator).
   * When absent the runner uses `performance.now()`, which is right for transports that run in real time.
   */
  now?(): number
}

export interface RunnableOperation {
  id: string
  title: string
  steps: Step[]
  errorIsOk?: boolean
}

/** verify = listen for beeps after each field; blind = fixed pauses, no checking. */
export type RunMode = 'verify' | 'blind'

/**
 * - retry: press ✱ and send the whole operation again.
 * - continue: the user says the unit did accept. The operation's remaining keys are sent (later beeps
 *   are still checked) and the outcome is at best `ok-unconfirmed`. If a keep-alive ✱ has cleared a
 *   partly entered operation (`Problem.midOperation`), there is nothing left to continue from, so the
 *   operation is sent again from its first step, as with retry.
 * - skip: press ✱ and move on to the next operation.
 * - abort: stop the session.
 */
export type Decision = 'retry' | 'continue' | 'skip' | 'abort'

export interface Problem {
  operation: RunnableOperation
  signal: Signal
  verdict: Exclude<Verdict, 'ok'>
  heard: BeepPattern | null
  attempt: number
  /** Index in `operation.steps` of the expect step that failed. */
  stepIndex: number
  /**
   * Keys of this operation remain after the failed step, so the unit may be holding a partly entered
   * command. A keep-alive ✱ clears it; "continue" then restarts the operation (see `Decision`).
   */
  midOperation: boolean
}

export type RunnerEvent =
  | { type: 'operation-start'; operation: RunnableOperation; index: number; total: number }
  | { type: 'key'; key: Key; held: boolean }
  | { type: 'heard'; signal: Signal; heard: BeepPattern | null; verdict: Verdict }
  | { type: 'retry'; operation: RunnableOperation; attempt: number }
  | { type: 'operation-end'; operation: RunnableOperation; outcome: Outcome }
  | { type: 'log'; message: string }
  /**
   * Waiting for a decision while the unit is in programming mode. Sent when the wait starts and after
   * every keep-alive. Times are on the transport's clock; `now` is the time of the event, so
   * `deadline - now` is what is left before the unit leaves programming mode by itself.
   * `keepAliveAt` is when the next ✱ will be pressed, or null when keep-alive is off.
   */
  | { type: 'idle-countdown'; problem: Problem; now: number; lastKeyAt: number; deadline: number; keepAliveAt: number | null }
  /**
   * ✱ is being pressed to keep programming mode open during a decision. `count` counts keep-alives for
   * this problem. `partialEntryCleared`: the problem was mid-operation, so the ✱ clears the partly
   * entered command and "continue" now restarts the operation.
   */
  | { type: 'keep-alive'; problem: Problem; at: number; count: number; partialEntryCleared: boolean }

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
  /**
   * While waiting for `decide`, press ✱ before the inactivity limit so the unit stays in programming
   * mode (default true). Applies after a log-on step has been passed and until an exit step has.
   */
  keepAlive?: boolean
  /** Programming mode ends after this long without a key. Default `LIMITS.inactivityTimeoutMs[method]`. */
  inactivityLimitMs?: number
  /** Press the keep-alive ✱ this long before the limit. Default 30 s; at most half the limit. */
  keepAliveLeadMs?: number
}

export interface RunResult {
  outcomes: { operation: RunnableOperation; outcome: Outcome }[]
  aborted: boolean
}

class Aborted extends Error {}

/** How often a keep-alive wait wakes up to look for a decision or an abort. */
const KEEP_ALIVE_POLL_MS = 1000

export async function runOperations(transport: Transport, operations: readonly RunnableOperation[], options: RunnerOptions): Promise<RunResult> {
  const timing = options.timing ?? DEFAULT_TIMING
  const listenTimeoutMs = options.listenTimeoutMs ?? 4000
  const autoRetries = options.autoRetries ?? 1
  const emit = options.onEvent ?? (() => {})
  const decide = options.decide ?? (async () => 'abort' as const)
  const keepAlive = options.keepAlive ?? true
  const limitMs = options.inactivityLimitMs ?? LIMITS.inactivityTimeoutMs[options.method]
  const leadMs = Math.min(Math.max(options.keepAliveLeadMs ?? 30_000, 0), limitMs / 2)
  const check = () => {
    if (options.signal?.aborted) throw new Aborted()
  }
  const now = () => transport.now?.() ?? performance.now()

  /** Transport time of the last key sent; the unit's inactivity limit runs from here. */
  let lastKeyAt = now()
  /** Between a passed log-on and a passed exit, the unit is taken to be in programming mode. */
  let programming = false

  async function press(key: Key, durationMs: number) {
    lastKeyAt = now()
    await transport.sendKey(key, durationMs)
  }

  /** The session has moved past an expect step (heard as expected, blind, or continued past). */
  function passed(signal: Signal) {
    if (signal === 'login') programming = true
    else if (signal === 'exit') programming = false
  }

  /** Plays `op.steps` from index `from`; returns the outcome, or a problem to resolve. */
  async function play(op: RunnableOperation, attemptNo: number, from: number): Promise<'ok' | 'ok-unconfirmed' | Problem> {
    let unconfirmed = false
    for (let i = from; i < op.steps.length; i++) {
      const step = op.steps[i]!
      check()
      if (step.kind === 'key') {
        emit({ type: 'key', key: step.key, held: step.holdMs !== undefined })
        await press(step.key, step.holdMs ?? timing.toneMs)
        await transport.sleep(timing.gapMs)
      } else if (step.kind === 'wait') {
        await transport.sleep(step.ms)
      } else if (options.mode === 'blind') {
        await transport.sleep(timing.beepAllowanceMs)
        unconfirmed = true
        passed(step.signal)
      } else {
        const silentOk = acceptedPatterns(options.method, step.signal) === 'silent'
        const heard = await transport.listen(silentOk ? Math.min(listenTimeoutMs, 1500) : listenTimeoutMs)
        let verdict = judge(options.method, step.signal, heard)
        // "Not found" style answers always start with a long beep (p.25).
        if (op.errorIsOk && heard?.[0] === 'long') verdict = 'ok'
        emit({ type: 'heard', signal: step.signal, heard, verdict })
        if (verdict !== 'ok') {
          const midOperation = op.steps.slice(i + 1).some((s) => s.kind === 'key')
          return { operation: op, signal: step.signal, verdict, heard, attempt: attemptNo, stepIndex: i, midOperation }
        }
        passed(step.signal)
        if (op.errorIsOk && heard?.[0] === 'long') return 'ok' // the unit has dropped the command; nothing more to send
      }
    }
    return unconfirmed ? 'ok-unconfirmed' : 'ok'
  }

  /**
   * Waits for `decide`. Meanwhile, if the unit is in programming mode, presses ✱ shortly before the
   * inactivity limit, so the unit does not leave programming mode while the user reads the problem.
   *
   * UNVERIFIED: the manual (p.15) says ✱ "clears a partly entered step". That it also counts as input
   * for the 2-minute (Standard) / 5-minute (Alternate) inactivity limit is an assumption, as is that
   * it does nothing between steps. Mid-operation it clears the partial command (`Problem.midOperation`).
   */
  async function awaitDecision(problem: Problem): Promise<{ decision: Decision; keepAlives: number }> {
    let settled = false
    const pending = decide(problem).then((d) => ((settled = true), d))
    let keepAlives = 0
    if (!programming) return { decision: await pending, keepAlives }
    const countdown = () =>
      emit({ type: 'idle-countdown', problem, now: now(), lastKeyAt, deadline: lastKeyAt + limitMs, keepAliveAt: keepAlive ? lastKeyAt + limitMs - leadMs : null })
    countdown()
    if (!keepAlive) return { decision: await pending, keepAlives }
    while (!settled) {
      check()
      const wait = lastKeyAt + limitMs - leadMs - now()
      if (wait > 0) {
        await Promise.race([pending, transport.sleep(Math.min(wait, KEEP_ALIVE_POLL_MS))])
        continue
      }
      if (now() - lastKeyAt >= limitMs) {
        emit({ type: 'log', message: 'The inactivity limit had already passed since the last key; the unit has probably left programming mode' })
        break
      }
      keepAlives++
      emit({ type: 'keep-alive', problem, at: now(), count: keepAlives, partialEntryCleared: problem.midOperation })
      await press('*', timing.toneMs)
      await transport.sleep(timing.gapMs)
      countdown()
    }
    return { decision: await pending, keepAlives }
  }

  async function runOne(op: RunnableOperation): Promise<Outcome> {
    let attemptNo = 1
    let from = 0
    /** The user continued past a problem in this attempt: the outcome can be no better than unconfirmed. */
    let continued = false
    for (;;) {
      const result = await play(op, attemptNo, from)
      if (typeof result === 'string') return continued ? 'ok-unconfirmed' : result
      let decision: Decision
      let keepAlives = 0
      if (result.verdict === 'error' && attemptNo <= autoRetries) decision = 'retry'
      else ({ decision, keepAlives } = await awaitDecision(result))
      check()
      if (decision === 'abort') return 'aborted'
      if (decision === 'skip') {
        await press('*', timing.toneMs) // clear whatever the unit has buffered
        await transport.sleep(timing.gapMs + 500)
        return 'skipped'
      }
      if (decision === 'continue') {
        if (keepAlives > 0 && result.midOperation) {
          emit({ type: 'log', message: 'Cannot continue: the ✱ pressed to keep programming mode open cleared the partly entered step. Sending it again from the start.' })
        } else {
          const rest = result.midOperation ? 'sending the rest of this step, ' : ''
          emit({ type: 'log', message: `Continuing after ${result.verdict} (heard ${describePattern(result.heard)}); ${rest}treated as unconfirmed` })
          passed(result.signal)
          continued = true
          from = result.stepIndex + 1
          continue
        }
      }
      attemptNo++
      from = 0
      continued = false
      emit({ type: 'retry', operation: op, attempt: attemptNo })
      await press('*', timing.toneMs)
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

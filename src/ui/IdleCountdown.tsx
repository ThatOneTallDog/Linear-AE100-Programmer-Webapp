/**
 * The AE-100 leaves programming mode after 2 minutes (Standard) or 5 minutes (Alternate) without a key
 * press (p.14, p.23). These show how long is left:
 *   - ProblemIdleNotice: in the problem dialog, from the runner's `idle-countdown` and `keep-alive` events.
 *   - GuidedIdleCountdown: in guided mode, counted from the user's last click (the app cannot hear the keypad).
 * That ✱ restarts the unit's timer is an assumption, not yet checked on a real unit.
 */
import { useEffect, useState } from 'react'
import type { ProgrammingMethod } from '../core/keys'
import { LIMITS } from '../core/protocol/commands'
import type { Problem, RunnerEvent } from '../core/session/runner'

/** Guided mode warns when less than this is left. */
const GUIDED_WARN_MS = 30_000

export interface ProblemIdle {
  problem: Problem
  limitMs: number
  /** `performance.now()` time at which the unit leaves programming mode if no key is sent. */
  deadline: number
  /** `performance.now()` time of the next automatic ✱, or null when keep-alive is off. */
  keepAliveAt: number | null
  keepAlives: number
  /** Wall-clock time of the last automatic ✱, for display. */
  lastKeepAlive: string | null
  /** A keep-alive ✱ cleared the partly entered step, so "continue" is no longer possible. */
  partialEntryCleared: boolean
}

/** m:ss, rounded up so 0:00 means the time is over. */
export const formatClock = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

function useNow(active: boolean, intervalMs = 250): number {
  const [now, setNow] = useState(() => performance.now())
  useEffect(() => {
    if (!active) return
    setNow(performance.now())
    const id = setInterval(() => setNow(performance.now()), intervalMs)
    return () => clearInterval(id)
  }, [active, intervalMs])
  return now
}

/** Idle state of the current problem. Call the returned handler from the runner's `onEvent`. */
export function useProblemIdle(): [ProblemIdle | null, (e: RunnerEvent, say: (line: string) => void) => void] {
  const [idle, setIdle] = useState<ProblemIdle | null>(null)
  const onEvent = (e: RunnerEvent, say: (line: string) => void) => {
    if (e.type === 'idle-countdown') {
      // Transport clocks differ (the simulator's is virtual): keep only the offsets from `now`.
      const local = performance.now()
      setIdle((s) => {
        const same = s?.problem === e.problem ? s : null
        return {
          problem: e.problem,
          limitMs: e.deadline - e.lastKeyAt,
          deadline: local + (e.deadline - e.now),
          keepAliveAt: e.keepAliveAt === null ? null : local + (e.keepAliveAt - e.now),
          keepAlives: same?.keepAlives ?? 0,
          lastKeepAlive: same?.lastKeepAlive ?? null,
          partialEntryCleared: same?.partialEntryCleared ?? false,
        }
      })
    } else if (e.type === 'keep-alive') {
      const at = new Date().toLocaleTimeString()
      setIdle((s) => (s?.problem === e.problem ? { ...s, keepAlives: e.count, lastKeepAlive: at, partialEntryCleared: s.partialEntryCleared || e.partialEntryCleared } : s))
      say(`   ✱ pressed to keep programming mode open${e.partialEntryCleared ? '; this cleared the partly entered step' : ''}`)
    }
  }
  return [idle, onEvent]
}

/** "It was accepted, continue" is no longer possible for this problem. */
export const continueUnavailable = (idle: ProblemIdle | null, problem: Problem) => idle?.problem === problem && idle.partialEntryCleared

export function ProblemIdleNotice({ idle, problem, simulated }: { idle: ProblemIdle | null; problem: Problem; simulated: boolean }) {
  const current = idle?.problem === problem ? idle : null
  const now = useNow(current !== null && !simulated)
  if (!current) return null
  const left = current.deadline - now
  const minutes = current.limitMs / 60_000
  let countdown: string
  if (simulated) {
    countdown = `Simulated unit: its clock runs faster than real time, so no countdown is shown. ${
      current.keepAliveAt === null ? 'Automatic ✱ is off.' : `The app presses ✱ before its ${minutes}-minute limit.`
    }`
  } else if (left <= 0) {
    countdown = `No key has been sent for ${minutes} minutes: the unit has probably left programming mode.`
  } else if (current.keepAliveAt === null) {
    countdown = `The unit leaves programming mode in ${formatClock(left)} without a key press. Automatic ✱ is off, so decide before then.`
  } else {
    countdown = `The unit leaves programming mode in ${formatClock(left)} without a key press; the app presses ✱ automatically at ${formatClock(current.deadline - current.keepAliveAt)}.`
  }
  return (
    <>
      <p role="timer">{countdown}</p>
      {current.keepAlives > 0 && (
        <p className="hint">
          ✱ pressed {current.keepAlives === 1 ? 'once' : `${current.keepAlives} times`} to keep programming mode open, last at {current.lastKeepAlive}.
        </p>
      )}
      {current.partialEntryCleared ? (
        <p className="hint">“It was accepted, continue” is not available: the ✱ cleared the partly entered step. “Clear and retry” sends it again from the start.</p>
      ) : (
        problem.midOperation && current.keepAliveAt !== null && (simulated || left > 0) && <p className="hint">That ✱ also clears the partly entered step; after it, “It was accepted, continue” is no longer possible.</p>
      )}
    </>
  )
}

/**
 * Guided mode: time left from the user's last click. Mount it with a `key` that changes on every
 * click that moves the session on, so it restarts then. Approximate: key presses are not heard.
 */
export function GuidedIdleCountdown({ method }: { method: ProgrammingMethod }) {
  const limit = LIMITS.inactivityTimeoutMs[method]
  const [since, setSince] = useState(() => performance.now())
  const now = useNow(true)
  const left = since + limit - now
  const reset = () => setSince(performance.now())
  if (left > GUIDED_WARN_MS) {
    return (
      <p className="hint" role="timer">
        About {formatClock(left)} before the unit leaves programming mode without a key press. Approximate: counted from your last click here, as the app cannot hear
        your keypad.
      </p>
    )
  }
  if (left > 0) {
    return (
      <div className="notice warning">
        <p role="alert">Press ✱ on your keypad now to keep programming mode open. Between steps it clears nothing.</p>
        <p className="hint" role="timer">
          About {formatClock(left)} left (approximate). If you are partway through this step, finish it instead: ✱ would clear it.
        </p>
        <button onClick={reset}>I pressed ✱</button>
      </div>
    )
  }
  return (
    <div className="notice error">
      <p role="alert">
        By the app's count no key has been pressed for {limit / 60_000} minutes, so the unit may have left programming mode. If the next step gets no beeps, hang up, call
        again and start a new session; the steps you confirmed are kept.
      </p>
      <button onClick={reset}>I was pressing keys; restart the count</button>
    </div>
  )
}

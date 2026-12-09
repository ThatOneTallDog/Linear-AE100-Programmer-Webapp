/**
 * Bookkeeping for a session as it runs, shared by the Program tab and the
 * end-to-end tests. Every function is pure: SyncState in, SyncState out.
 *
 * The order matters for interruptions the app never hears about (page closed,
 * browser crashed): the target of an operation is marked uncertain *before* its
 * keys are sent, and only an acknowledgement (applyChange) clears it again. So
 * whatever is stored when the page dies is safe to plan from.
 *
 * Simulator rehearsals must not call any of these.
 */
import type { SessionRecord, SessionStatus, SyncState } from '../model/types'
import { type Change, applyChange, markUncertain, uncertainTargets } from './plan'

/** Same values as the runner's Outcome; guided mode produces 'ok' and 'skipped'. */
export type OperationOutcome = 'ok' | 'ok-unconfirmed' | 'skipped' | 'aborted'

export interface TrackedOperation {
  title: string
  change?: Change
  /** Counts toward the session's total. Defaults to "has a change"; log-on and exit do not count. */
  counts?: boolean
}

export const succeeded = (outcome: OperationOutcome): boolean => outcome === 'ok' || outcome === 'ok-unconfirmed'
const counts = (op: TrackedOperation) => op.counts ?? op.change !== undefined

/** A stored session that did not finish: stopped, failed, or still 'running' (the page was closed). */
export const isInterrupted = (session: SessionRecord | null | undefined): session is SessionRecord => !!session && session.status !== 'finished'

export function beginSession(state: SyncState, info: Pick<SessionRecord, 'mode' | 'kind' | 'title' | 'total'>, now: string): SyncState {
  return { ...state, lastSession: { ...info, startedAt: now, endedAt: null, completed: 0, status: 'running', inFlight: null, dismissed: false } }
}

/** Call before the operation's first key is sent (guided mode: when the step is shown). */
export function operationStarted(state: SyncState, op: TrackedOperation): SyncState {
  return {
    ...state,
    snapshot: op.change ? markUncertain(state.snapshot, op.change) : state.snapshot,
    lastSession: state.lastSession && { ...state.lastSession, inFlight: op.title },
  }
}

/**
 * Call when the operation has ended. A success advances the snapshot (and clears
 * the uncertainty); anything else leaves the target uncertain. After 'aborted'
 * the operation stays recorded as in flight: it is the one that was interrupted.
 */
export function operationEnded(state: SyncState, op: TrackedOperation, outcome: OperationOutcome, now: string): SyncState {
  const ok = succeeded(outcome)
  let next = state
  if (op.change) {
    next = ok
      ? { ...next, snapshot: applyChange(next.snapshot, op.change), lastSyncedAt: now }
      : { ...next, snapshot: markUncertain(next.snapshot, op.change) }
  }
  const session = next.lastSession
  if (session) {
    next = {
      ...next,
      lastSession: { ...session, completed: session.completed + (ok && counts(op) ? 1 : 0), inFlight: outcome === 'aborted' ? op.title : null },
    }
  }
  return next
}

/**
 * Close the session record. A tool that finishes cleanly does not hide an
 * interrupted sync: pass the record that was there before the tool started as
 * `previous`, and if it was an interrupted sync the user has not dismissed, it is put back.
 */
export function endSession(state: SyncState, status: Exclude<SessionStatus, 'running'>, now: string, previous?: SessionRecord | null): SyncState {
  const session = state.lastSession
  if (!session) return state
  if (session.kind === 'tool' && status === 'finished' && isInterrupted(previous) && previous.kind === 'sync' && !previous.dismissed) {
    return { ...state, lastSession: previous }
  }
  return { ...state, lastSession: { ...session, status, endedAt: now, inFlight: status === 'finished' ? null : session.inFlight } }
}

export function dismissSession(state: SyncState): SyncState {
  return state.lastSession ? { ...state, lastSession: { ...state.lastSession, dismissed: true } } : state
}

/** How many entries (directory codes and entry codes) and settings are uncertain. */
export function uncertainCount(state: SyncState): { entries: number; settings: number } {
  const u = uncertainTargets(state.snapshot)
  return { entries: u.residents.length + u.codes.length, settings: u.settings.length }
}

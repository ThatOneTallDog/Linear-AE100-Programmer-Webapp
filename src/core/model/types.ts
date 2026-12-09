import type { ProgrammingMethod } from '../keys'
import type { NameCase } from '../protocol/text'

/** A directory entry. Fields marked "local" exist only in this app, never in the unit. */
export interface Resident {
  id: string
  directoryCode: string
  name: string
  /** Digits and pauses (","), already normalized. */
  phone: string
  entryCode: string
  /** local: apartment / suite label */
  unit: string
  /** local */
  notes: string
}

export interface StandaloneCode {
  id: string
  code: string
  /** local: who or what the code is for */
  label: string
  /** local */
  notes: string
}

/** Options that can be set over the telephone (see protocol/commands.ts). */
export interface UnitSettings {
  directoryCodeLength: 2 | 3
  lockoutCount: number
  relaySeconds: number
  talkTimeSeconds: number
  keyChirp: boolean
  relayTone: boolean
  residentControl: boolean
  callBack: boolean
}

export const FACTORY_SETTINGS: UnitSettings = {
  directoryCodeLength: 3,
  lockoutCount: 3,
  relaySeconds: 4,
  talkTimeSeconds: 60,
  keyChirp: true,
  relayTone: true,
  residentControl: true,
  callBack: false,
}

export interface Project {
  schemaVersion: 1
  siteName: string
  /** Which AE-100 on the line to log on to (1 for single-unit installations). */
  unitNumber: number
  method: ProgrammingMethod
  /** Standard method only: how names are capitalized on the display. */
  nameCase: NameCase
  settings: UnitSettings
  residents: Resident[]
  codes: StandaloneCode[]
}

/**
 * What we believe is programmed in the unit. The AE-100 cannot be read back
 * over the telephone, so this record of past successful sessions is the only
 * way to compute a minimal set of changes.
 */
export interface UnitSnapshot {
  settings: UnitSettings
  /** Keyed by directory code. `name` is stored as displayed by the unit. */
  residents: Record<string, { name: string; phone: string; entryCode: string }>
  codes: string[]
  /**
   * Targets an operation started on but the unit never acknowledged (stopped,
   * skipped, call dropped, page closed mid-operation), so the unit may or may not
   * have them. Absent when nothing is uncertain, and in records made before it existed.
   */
  uncertain?: UncertainTargets
}

/** The planner clears and re-sends each of these, as the unknown baseline does for every item. */
export interface UncertainTargets {
  /** Directory codes. */
  residents: string[]
  /** Stand-alone entry codes. */
  codes: string[]
  settings: (keyof UnitSettings)[]
}

/**
 * 'factory'  - unit was empty / reset; the snapshot is trustworthy.
 * 'unknown'  - unit has contents we never recorded; the planner clears each
 *              directory code and entry code before adding it.
 */
export type Baseline = 'factory' | 'unknown'

/** How a real session reached the unit. Simulator rehearsals are never recorded. */
export type SessionMode = 'verify' | 'blind' | 'guided'
export type SessionStatus = 'running' | 'finished' | 'stopped' | 'failed'

/**
 * The most recent real session, written as it progresses (see sync/progress.ts),
 * so that an interruption can be reported and resumed. A stored record still
 * 'running' that is not running in this page means the page was closed mid-session.
 */
export interface SessionRecord {
  startedAt: string
  endedAt: string | null
  mode: SessionMode
  /** 'sync' sends the plan; 'tool' is a one-off command, reported but not resumed. */
  kind: 'sync' | 'tool'
  /** What was run, e.g. "Sync" or the tool's title. */
  title: string
  /** Operations in the session, log-on and exit excluded. */
  total: number
  completed: number
  status: SessionStatus
  /** Title of the operation that was under way when the session ended. */
  inFlight: string | null
  dismissed: boolean
}

export interface SyncState {
  baseline: Baseline
  snapshot: UnitSnapshot
  lastSyncedAt: string | null
  /** Optional: state saved before this existed has none. */
  lastSession?: SessionRecord | null
}

export const emptySnapshot = (): UnitSnapshot => ({ settings: { ...FACTORY_SETTINGS }, residents: {}, codes: [] })

export const newProject = (): Project => ({
  schemaVersion: 1,
  siteName: '',
  unitNumber: 1,
  method: 'standard',
  nameCase: 'title',
  settings: { ...FACTORY_SETTINGS },
  residents: [],
  codes: [],
})

export const newSyncState = (): SyncState => ({ baseline: 'unknown', snapshot: emptySnapshot(), lastSyncedAt: null, lastSession: null })

let counter = 0
export const newId = (): string => `${Date.now().toString(36)}-${(counter++).toString(36)}`

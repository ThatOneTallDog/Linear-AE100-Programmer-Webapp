/**
 * Sync planner: compares the project (desired state) with the snapshot of what
 * we believe is in the unit, and produces an ordered list of operations.
 *
 * Constraints from the manual that shape the plan:
 *  - Entries cannot be modified by telephone (PPN 22) -> delete, then add.
 *  - "Delete all" (PPN 92/93) is keypad-only        -> delete one by one.
 *  - Nothing can be read back                        -> the snapshot is advanced
 *    only by operations the unit acknowledged.
 */
import type { Step } from '../keys'
import { type Dialect, build } from '../protocol/builders'
import { command } from '../protocol/commands'
import { displayName } from '../protocol/text'
import type { Baseline, Project, UnitSettings, UnitSnapshot } from '../model/types'

export type Change =
  | { type: 'setting'; key: keyof UnitSettings; value: UnitSettings[keyof UnitSettings] }
  | { type: 'deleteEntry'; directoryCode: string }
  | { type: 'addEntry'; directoryCode: string; name: string; phone: string; entryCode: string }
  | { type: 'deleteCode'; code: string }
  | { type: 'addCode'; code: string }

export interface Operation {
  id: string
  title: string
  change: Change
  steps: Step[]
  /**
   * The unit may legitimately answer with an error (deleting something that
   * is not there when the baseline is unknown). Treated as success.
   */
  errorIsOk: boolean
  /** The manual does not confirm this step by telephone for the chosen method. */
  unverified: boolean
}

export interface Plan {
  operations: Operation[]
  /** Differences that cannot be programmed by telephone at all. */
  manualTasks: string[]
  warnings: string[]
}

const SETTING_COMMAND: Record<keyof UnitSettings, string> = {
  directoryCodeLength: 'directoryCodeLength',
  lockoutCount: 'lockoutCount',
  relaySeconds: 'relayTime',
  talkTimeSeconds: 'talkTime',
  keyChirp: 'keyChirp',
  relayTone: 'relayTone',
  residentControl: 'residentControl',
  callBack: 'callBack',
}

function settingSteps(d: Dialect, key: keyof UnitSettings, s: UnitSettings): Step[] {
  switch (key) {
    case 'directoryCodeLength': return build.directoryCodeLength(d, s.directoryCodeLength)
    case 'lockoutCount': return build.lockoutCount(d, s.lockoutCount)
    case 'relaySeconds': return build.relayTime(d, s.relaySeconds)
    case 'talkTimeSeconds': return build.talkTime(d, s.talkTimeSeconds)
    case 'keyChirp': return build.keyChirp(d, s.keyChirp)
    case 'relayTone': return build.relayTone(d, s.relayTone)
    case 'residentControl': return build.residentControl(d, s.residentControl)
    case 'callBack': return build.callBack(d, s.callBack)
  }
}

export function buildPlan(project: Project, snapshot: UnitSnapshot, baseline: Baseline): Plan {
  const d: Dialect = { method: project.method, nameCase: project.nameCase }
  const operations: Operation[] = []
  const manualTasks: string[] = []
  const warnings: string[] = []
  let n = 0
  const add = (title: string, change: Change, steps: Step[], opts: { errorIsOk?: boolean; unverified?: boolean } = {}) =>
    operations.push({ id: `op${++n}`, title, change, steps, errorIsOk: opts.errorIsOk ?? false, unverified: opts.unverified ?? false })

  // 1. Settings. With an unknown baseline every setting is sent so the unit matches the project.
  for (const key of Object.keys(SETTING_COMMAND) as (keyof UnitSettings)[]) {
    if (baseline === 'factory' && project.settings[key] === snapshot.settings[key]) continue
    const def = command(SETTING_COMMAND[key])
    const support = def.phone[project.method]
    if (support === 'no') {
      if (project.settings[key] !== snapshot.settings[key] || baseline === 'unknown') {
        manualTasks.push(`${def.title}: set to ${String(project.settings[key])} at the keypad (not available by telephone with the ${project.method} method)`)
      }
      continue
    }
    if (key === 'directoryCodeLength' && Object.keys(snapshot.residents).length > 0 && project.settings[key] !== snapshot.settings[key]) {
      warnings.push('Changing the directory code length while entries exist: the manual does not say what happens to existing entries.')
    }
    add(`${def.title} → ${String(project.settings[key])}`, { type: 'setting', key, value: project.settings[key] }, settingSteps(d, key, project.settings), {
      unverified: support === 'unverified',
    })
  }

  const wanted = new Map(project.residents.map((r) => [r.directoryCode, { name: displayName(r.name, project.method, project.nameCase), phone: r.phone, entryCode: r.entryCode, raw: r }]))

  // 2. Deletes first, to free capacity and directory codes.
  for (const [dir, have] of Object.entries(snapshot.residents)) {
    const want = wanted.get(dir)
    const same = want && want.name === have.name && want.phone === have.phone && want.entryCode === have.entryCode
    if (!same) add(`Delete directory entry ${dir} (${have.name})${want ? ' to replace it' : ''}`, { type: 'deleteEntry', directoryCode: dir }, build.deleteEntry(d, dir))
  }
  const wantedCodes = new Set(project.codes.map((c) => c.code))
  for (const code of snapshot.codes) {
    if (!wantedCodes.has(code)) add(`Delete stand-alone code ${code}`, { type: 'deleteCode', code }, build.deleteCode(d, code))
  }

  // 3. Adds.
  for (const [dir, want] of wanted) {
    const have = snapshot.residents[dir]
    if (have && have.name === want.name && have.phone === want.phone && have.entryCode === want.entryCode) continue
    if (!have && baseline === 'unknown') {
      add(`Clear directory code ${dir} if present`, { type: 'deleteEntry', directoryCode: dir }, build.deleteEntry(d, dir), { errorIsOk: true })
    }
    add(`Add directory entry ${dir} (${want.name})`, { type: 'addEntry', directoryCode: dir, name: want.name, phone: want.phone, entryCode: want.entryCode },
      build.addEntry(d, { directoryCode: dir, name: want.raw.name, phone: want.phone, entryCode: want.entryCode }))
  }
  const haveCodes = new Set(snapshot.codes)
  for (const code of wantedCodes) {
    if (haveCodes.has(code)) continue
    if (baseline === 'unknown') add(`Clear stand-alone code ${code} if present`, { type: 'deleteCode', code }, build.deleteCode(d, code), { errorIsOk: true })
    add(`Add stand-alone code ${code}`, { type: 'addCode', code }, build.addCode(d, code))
  }

  if (baseline === 'unknown') {
    warnings.push('The unit\'s current contents are unknown. Entries already in the unit that are not in this project will stay there; only a keypad "delete all" (PPN 92 / 93) or total reset removes them.')
  }
  return { operations, manualTasks, warnings }
}

/** Advance the snapshot after the unit acknowledged an operation. Pure. */
export function applyChange(snapshot: UnitSnapshot, change: Change): UnitSnapshot {
  const next: UnitSnapshot = { settings: { ...snapshot.settings }, residents: { ...snapshot.residents }, codes: [...snapshot.codes] }
  switch (change.type) {
    case 'setting':
      next.settings = { ...next.settings, [change.key]: change.value }
      break
    case 'deleteEntry':
      delete next.residents[change.directoryCode]
      break
    case 'addEntry':
      next.residents[change.directoryCode] = { name: change.name, phone: change.phone, entryCode: change.entryCode }
      break
    case 'deleteCode':
      next.codes = next.codes.filter((c) => c !== change.code)
      break
    case 'addCode':
      if (!next.codes.includes(change.code)) next.codes.push(change.code)
      break
  }
  return next
}

export interface Timing {
  toneMs: number
  gapMs: number
  /** Blind mode: fixed pause wherever the unit is expected to beep. */
  beepAllowanceMs: number
}

export const DEFAULT_TIMING: Timing = { toneMs: 120, gapMs: 120, beepAllowanceMs: 1500 }

export function estimateMs(steps: readonly Step[], t: Timing = DEFAULT_TIMING): number {
  let ms = 0
  for (const s of steps) {
    if (s.kind === 'key') ms += (s.holdMs ?? t.toneMs) + t.gapMs
    else if (s.kind === 'wait') ms += s.ms
    else ms += t.beepAllowanceMs
  }
  return ms
}

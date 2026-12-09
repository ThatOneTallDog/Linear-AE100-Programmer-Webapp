/**
 * Sync planner: compares the project (desired state) with the snapshot of what
 * we believe is in the unit, and produces an ordered list of operations.
 *
 * Constraints from the manual that shape the plan:
 *  - Entries cannot be modified by telephone (PPN 22) -> delete, then add.
 *  - "Delete all" (PPN 92/93) is keypad-only        -> delete one by one.
 *  - Nothing can be read back                        -> the snapshot is advanced
 *    only by operations the unit acknowledged.
 *  - An operation that started but was never acknowledged leaves its target
 *    uncertain (snapshot.uncertain)                  -> that one item is handled
 *    like the unknown baseline: delete tolerating "not found", then add.
 */
import type { Step } from '../keys'
import { type Dialect, build } from '../protocol/builders'
import { command } from '../protocol/commands'
import { displayName } from '../protocol/text'
import type { Baseline, Project, UncertainTargets, UnitSettings, UnitSnapshot } from '../model/types'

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

const INTERRUPTED = ' (interrupted earlier)'

export function buildPlan(project: Project, snapshot: UnitSnapshot, baseline: Baseline): Plan {
  const d: Dialect = { method: project.method, nameCase: project.nameCase }
  const operations: Operation[] = []
  const manualTasks: string[] = []
  const warnings: string[] = []
  let n = 0
  const add = (title: string, change: Change, steps: Step[], opts: { errorIsOk?: boolean; unverified?: boolean } = {}) =>
    operations.push({ id: `op${++n}`, title, change, steps, errorIsOk: opts.errorIsOk ?? false, unverified: opts.unverified ?? false })
  const uncertain = uncertainTargets(snapshot)
  const unsureResidents = new Set(uncertain.residents)
  const unsureCodes = new Set(uncertain.codes)
  const unsureSettings = new Set<string>(uncertain.settings)

  // 1. Settings. With an unknown baseline every setting is sent so the unit matches the project.
  for (const key of Object.keys(SETTING_COMMAND) as (keyof UnitSettings)[]) {
    const unsure = unsureSettings.has(key)
    if (baseline === 'factory' && !unsure && project.settings[key] === snapshot.settings[key]) continue
    const def = command(SETTING_COMMAND[key])
    const support = def.phone[project.method]
    if (support === 'no') {
      if (project.settings[key] !== snapshot.settings[key] || baseline === 'unknown' || unsure) {
        manualTasks.push(`${def.title}: set to ${String(project.settings[key])} at the keypad (not available by telephone with the ${project.method} method)`)
      }
      continue
    }
    if (key === 'directoryCodeLength' && Object.keys(snapshot.residents).length > 0 && project.settings[key] !== snapshot.settings[key]) {
      warnings.push('Changing the directory code length while entries exist: the manual does not say what happens to existing entries.')
    }
    add(`${def.title} → ${String(project.settings[key])}${unsure ? INTERRUPTED : ''}`, { type: 'setting', key, value: project.settings[key] }, settingSteps(d, key, project.settings), {
      unverified: support === 'unverified',
    })
  }

  const wanted = new Map(project.residents.map((r) => [r.directoryCode, { name: displayName(r.name, project.method, project.nameCase), phone: r.phone, entryCode: r.entryCode, raw: r }]))

  // 2. Deletes first, to free capacity and directory codes. An uncertain item is
  //    always deleted, tolerating "not found", because it may or may not be there.
  for (const [dir, have] of Object.entries(snapshot.residents)) {
    const want = wanted.get(dir)
    const unsure = unsureResidents.has(dir)
    const same = want && want.name === have.name && want.phone === have.phone && want.entryCode === have.entryCode
    if (!same || unsure) {
      add(`Delete directory entry ${dir} (${have.name})${unsure ? ' if present' : ''}${want ? ' to replace it' : ''}${unsure ? INTERRUPTED : ''}`,
        { type: 'deleteEntry', directoryCode: dir }, build.deleteEntry(d, dir), { errorIsOk: unsure })
    }
  }
  for (const dir of unsureResidents) {
    if (!snapshot.residents[dir] && !wanted.has(dir)) {
      add(`Clear directory code ${dir} if present${INTERRUPTED}`, { type: 'deleteEntry', directoryCode: dir }, build.deleteEntry(d, dir), { errorIsOk: true })
    }
  }
  const wantedCodes = new Set(project.codes.map((c) => c.code))
  const haveCodes = new Set(snapshot.codes)
  for (const code of snapshot.codes) {
    const unsure = unsureCodes.has(code)
    if (!wantedCodes.has(code) || unsure) {
      add(`Delete stand-alone code ${code}${unsure ? ` if present${INTERRUPTED}` : ''}`, { type: 'deleteCode', code }, build.deleteCode(d, code), { errorIsOk: unsure })
    }
  }
  for (const code of unsureCodes) {
    if (!haveCodes.has(code) && !wantedCodes.has(code)) {
      add(`Clear stand-alone code ${code} if present${INTERRUPTED}`, { type: 'deleteCode', code }, build.deleteCode(d, code), { errorIsOk: true })
    }
  }

  // 3. Adds. Where the snapshot has no entry but the unit might (unknown baseline,
  //    or an interrupted operation), the directory code or entry code is cleared first.
  for (const [dir, want] of wanted) {
    const have = snapshot.residents[dir]
    const unsure = unsureResidents.has(dir)
    if (!unsure && have && have.name === want.name && have.phone === want.phone && have.entryCode === want.entryCode) continue
    if (!have && (baseline === 'unknown' || unsure)) {
      add(`Clear directory code ${dir} if present${unsure ? INTERRUPTED : ''}`, { type: 'deleteEntry', directoryCode: dir }, build.deleteEntry(d, dir), { errorIsOk: true })
    }
    add(`Add directory entry ${dir} (${want.name})`, { type: 'addEntry', directoryCode: dir, name: want.name, phone: want.phone, entryCode: want.entryCode },
      build.addEntry(d, { directoryCode: dir, name: want.raw.name, phone: want.phone, entryCode: want.entryCode }))
  }
  for (const code of wantedCodes) {
    const unsure = unsureCodes.has(code)
    if (haveCodes.has(code) && !unsure) continue
    if (!haveCodes.has(code) && (baseline === 'unknown' || unsure)) {
      add(`Clear stand-alone code ${code} if present${unsure ? INTERRUPTED : ''}`, { type: 'deleteCode', code }, build.deleteCode(d, code), { errorIsOk: true })
    }
    add(`Add stand-alone code ${code}`, { type: 'addCode', code }, build.addCode(d, code))
  }

  if (baseline === 'unknown') {
    warnings.push('The unit\'s current contents are unknown. Entries already in the unit that are not in this project will stay there; only a keypad "delete all" (PPN 92 / 93) or total reset removes them.')
  }
  return { operations, manualTasks, warnings }
}

/** Advance the snapshot after the unit acknowledged an operation. Pure. Clears the target's uncertainty. */
export function applyChange(snapshot: UnitSnapshot, change: Change): UnitSnapshot {
  const next: UnitSnapshot = { settings: { ...snapshot.settings }, residents: { ...snapshot.residents }, codes: [...snapshot.codes] }
  const uncertain = withUncertainty(snapshot.uncertain, change, false)
  if (uncertain) next.uncertain = uncertain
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

/** The snapshot's uncertain targets, every list present (stored records may lack some). */
export const uncertainTargets = (snapshot: UnitSnapshot): UncertainTargets => copyTargets(snapshot.uncertain)

const copyTargets = (u: UncertainTargets | undefined): UncertainTargets => ({
  residents: [...(u?.residents ?? [])],
  codes: [...(u?.codes ?? [])],
  settings: [...(u?.settings ?? [])],
})

/**
 * Record that an operation carrying `change` has started: until the unit
 * acknowledges it (applyChange), its target may or may not have changed. Pure.
 */
export function markUncertain(snapshot: UnitSnapshot, change: Change): UnitSnapshot {
  const { uncertain: current, ...rest } = snapshot
  const uncertain = withUncertainty(current, change, true)
  return uncertain ? { ...rest, uncertain } : rest
}

/** Add or remove the change's target. Undefined when nothing is left uncertain. */
function withUncertainty(current: UncertainTargets | undefined, change: Change, uncertain: boolean): UncertainTargets | undefined {
  const next = copyTargets(current)
  let list: string[]
  let id: string
  switch (change.type) {
    case 'setting': list = next.settings; id = change.key; break
    case 'deleteEntry': case 'addEntry': list = next.residents; id = change.directoryCode; break
    case 'deleteCode': case 'addCode': list = next.codes; id = change.code; break
  }
  const at = list.indexOf(id)
  if (uncertain && at < 0) list.push(id)
  if (!uncertain && at >= 0) list.splice(at, 1)
  return next.residents.length + next.codes.length + next.settings.length > 0 ? next : undefined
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

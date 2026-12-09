/**
 * Compiles programming commands into key scripts for telephone programming.
 * One function per command; each handles both programming methods.
 *
 * Standard method: fields are separated by `#`; the unit sounds two short beeps
 * after each interim field and three after a complete command (p.15).
 * Alternate method: the step-by-step tables on p.24-31 say where beeps occur.
 */
import { type ProgrammingMethod, type Step, expect, keys } from '../keys'
import { CALIBRATION_PROBES, COMMANDS, LIMITS, command } from './commands'
import { type NameCase, encodeName, encodePhone } from './text'

export interface Dialect {
  method: ProgrammingMethod
  nameCase: NameCase
}

const digits = (value: string, length: number | [number, number], what: string): string => {
  const [min, max] = typeof length === 'number' ? [length, length] : length
  if (!/^[0-9]+$/.test(value) || value.length < min || value.length > max) {
    throw new Error(`${what} must be ${min === max ? min : `${min}-${max}`} digits, got ${JSON.stringify(value)}`)
  }
  return value
}

const ranged = (n: number, [min, max]: readonly [number, number], width: number, what: string): string => {
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${what} must be ${min}-${max}, got ${n}`)
  return String(n).padStart(width, '0')
}

const code = (id: string, method: ProgrammingMethod): string => command(id)[method]

/** Assert the manual documents (or at least does not rule out) this step by telephone. */
function assertPhone(id: string, method: ProgrammingMethod): void {
  if (command(id).phone[method] === 'no') {
    throw new Error(`"${command(id).title}" cannot be programmed over the telephone with the ${method} method`)
  }
}

/** A simple one-value command: CODE#VALUE# */
function simple(id: string, d: Dialect, value: string): Step[] {
  assertPhone(id, d.method)
  return [...keys(`${code(id, d.method)}#`), expect('interim'), ...keys(`${value}#`), expect('complete')]
}

/** Same value entered twice for verification: CODE#V#V# (both methods for 31/33; Standard for 01/23). */
function confirmed(id: string, d: Dialect, value: string): Step[] {
  assertPhone(id, d.method)
  return [
    ...keys(`${code(id, d.method)}#`),
    expect('interim'),
    ...keys(`${value}#`),
    expect('interim'),
    ...keys(`${value}#`),
    expect('complete'),
  ]
}

export const build = {
  /**
   * Log on after the unit has answered (p.15): unit number + #, master password,
   * then # for Standard or * for Alternate. Two short beeps = accepted.
   */
  login(d: Dialect, unitNumber: number, masterPassword: string): Step[] {
    const unit = ranged(unitNumber, LIMITS.unitNumbers, 1, 'Unit number')
    const pass = digits(masterPassword, LIMITS.masterPasswordLength, 'Master password')
    return [...keys(`${unit}#${pass}${d.method === 'standard' ? '#' : '*'}`), expect('login')]
  },

  exit(d: Dialect): Step[] {
    return [...keys(`${code('exit', d.method)}#`), expect('exit')]
  },

  /** `*` clears a partly entered command so it can be started over (p.15). */
  clearEntry(): Step[] {
    return keys('*')
  },

  /**
   * Calibration: a harmless step number + `#`, the interim beeps, then `*` to clear the partly
   * entered step (p.15). No value is sent, so no setting can change. See CALIBRATION_PROBES.
   * Standard: the interim beeps after a step number are an assumption (PROTOCOL.md question 1).
   */
  probeInterim(d: Dialect): Step[] {
    assertPhone(CALIBRATION_PROBES.interim, d.method)
    return [...keys(`${code(CALIBRATION_PROBES.interim, d.method)}#`), expect('interim'), ...keys('*')]
  },

  /**
   * Calibration: a step number in neither code set + `#`, then `*`. UNVERIFIED: the manual does not
   * document the answer to an unknown step; its general table says an incorrect entry sounds the
   * error beeps (one long / two long), so that is what is listened for. The `*` clears the step in
   * case the unit took the number after all.
   */
  probeUnknownStep(): Step[] {
    return [...keys(`${CALIBRATION_PROBES.unknownStep}#`), expect('error'), ...keys('*')]
  },

  masterPassword(d: Dialect, newPassword: string): Step[] {
    const pass = digits(newPassword, LIMITS.masterPasswordLength, 'Master password')
    return d.method === 'standard' ? confirmed('masterPassword', d, pass) : simple('masterPassword', d, pass)
  },

  directoryCodeLength(d: Dialect, length: number): Step[] {
    if (length !== 2 && length !== 3) throw new Error('Directory code length must be 2 or 3')
    return simple('directoryCodeLength', d, String(length))
  },

  lockoutCount: (d: Dialect, count: number) => simple('lockoutCount', d, ranged(count, LIMITS.lockoutCount, 1, 'Lockout count')),
  relayTime: (d: Dialect, seconds: number) => simple('relayTime', d, ranged(seconds, LIMITS.relaySeconds, 2, 'Relay time')),
  talkTime: (d: Dialect, seconds: number) => simple('talkTime', d, ranged(seconds, LIMITS.talkTimeSeconds, 3, 'Talk time')),
  autoAnswer: (d: Dialect, on: boolean) => simple('autoAnswer', d, on ? '1' : '0'),
  keyChirp: (d: Dialect, on: boolean) => simple('keyChirp', d, on ? '1' : '0'),
  relayTone: (d: Dialect, on: boolean) => simple('relayTone', d, on ? '1' : '0'),
  residentControl: (d: Dialect, on: boolean) => simple('residentControl', d, on ? '1' : '0'),
  callBack: (d: Dialect, on: boolean) => simple('callBack', d, on ? '1' : '0'),

  /**
   * Standard:  21#DIR#NAME#PHONE#CODE#CODE#
   * Alternate: 01#DIR# name(c# c# ... #) phone(d# d# ... #) CODE#   (no code confirmation)
   */
  addEntry(d: Dialect, entry: { directoryCode: string; name: string; phone: string; entryCode: string }): Step[] {
    assertPhone('addEntry', d.method)
    const dir = digits(entry.directoryCode, [2, 3], 'Directory code')
    const pin = digits(entry.entryCode, LIMITS.entryCodeLength, 'Entry code')
    const steps: Step[] = [
      ...keys(`${code('addEntry', d.method)}#`),
      expect('interim'),
      ...keys(`${dir}#`),
      expect('interim'),
      ...encodeName(entry.name, d.method, d.nameCase),
      ...keys('#'),
      expect('interim'),
      ...encodePhone(entry.phone, d.method),
      ...keys('#'),
      expect('interim'),
      ...keys(`${pin}#`),
    ]
    if (d.method === 'standard') steps.push(expect('interim'), ...keys(`${pin}#`))
    steps.push(expect('complete'))
    return steps
  },

  /** Standard: 23#DIR#DIR#   Alternate: 03#DIR# */
  deleteEntry(d: Dialect, directoryCode: string): Step[] {
    const dir = digits(directoryCode, [2, 3], 'Directory code')
    return d.method === 'standard' ? confirmed('deleteEntry', d, dir) : simple('deleteEntry', d, dir)
  },

  addCode: (d: Dialect, entryCode: string) => confirmed('addCode', d, digits(entryCode, LIMITS.entryCodeLength, 'Stand-alone entry code')),
  deleteCode: (d: Dialect, entryCode: string) => confirmed('deleteCode', d, digits(entryCode, LIMITS.entryCodeLength, 'Stand-alone entry code')),

  /** 30#SUB-UNITS#5# / 34#SUB-UNITS#5# - the unit then hangs up and copies. */
  copyToSubUnits(d: Dialect, what: 'access' | 'all', subUnits: number[]): Step[] {
    const id = what === 'access' ? 'copyAccessData' : 'copyAllData'
    assertPhone(id, d.method)
    const units = [...new Set(subUnits)].sort()
    if (units.length === 0 || units.some((u) => u < 2 || u > 4)) throw new Error('Sub-units must be chosen from 2, 3 and 4')
    return [...keys(`${code(id, d.method)}#`), expect('interim'), ...keys(`${units.join('')}#`), expect('interim'), ...keys('5#'), expect('complete')]
  },

  pollSubUnits(d: Dialect): Step[] {
    assertPhone('pollSubUnits', d.method)
    return [...keys(`${code('pollSubUnits', d.method)}#`), expect('complete')]
  },

  /**
   * Manual relay control. Standard: 80#HH#, 81#, 83#.
   * Alternate: one function (05) with hours 01-98, 99 = indefinitely, 00 = release.
   */
  relay(d: Dialect, action: { type: 'timed'; hours: number } | { type: 'latch' } | { type: 'release' }): Step[] {
    const hours = action.type === 'timed' ? ranged(action.hours, LIMITS.latchHours, 2, 'Latch hours') : ''
    if (d.method === 'alternate') {
      const value = action.type === 'timed' ? hours : action.type === 'latch' ? '99' : '00'
      return [...keys('05#'), expect('interim'), ...keys(`${value}#`), expect('complete')]
    }
    if (action.type === 'timed') return simple('relayTimedLatch', d, hours)
    return [...keys(`${code(action.type === 'latch' ? 'relayLatch' : 'relayRelease', d.method)}#`), expect('complete')]
  },
}

/** Every command id that has a telephone builder above (used by the parity test). */
export const BUILT_COMMAND_IDS = [
  'exit', 'masterPassword', 'directoryCodeLength', 'lockoutCount', 'relayTime', 'autoAnswer', 'keyChirp', 'relayTone',
  'talkTime', 'residentControl', 'callBack', 'addEntry', 'deleteEntry', 'addCode', 'deleteCode', 'copyAccessData',
  'copyAllData', 'pollSubUnits', 'relayTimedLatch', 'relayLatch', 'relayRelease',
] as const

/** Commands the manual rules out by telephone in both methods: surfaced as keypad tasks. */
export const KEYPAD_ONLY_IDS = COMMANDS.filter((c) => c.phone.standard === 'no' && c.phone.alternate === 'no').map((c) => c.id)

import { describe, expect, test } from 'vitest'
import { keysOnly } from '../keys'
import { BUILT_COMMAND_IDS, KEYPAD_ONLY_IDS, build, type Dialect } from './builders'
import { ASSIGNED_STEP_NUMBERS, CALIBRATION_PROBES, COMMANDS, command } from './commands'

const std: Dialect = { method: 'standard', nameCase: 'title' }
const alt: Dialect = { method: 'alternate', nameCase: 'title' }

describe('parity with the manual reference table (p.13)', () => {
  test('all 31 programming steps are catalogued', () => {
    expect(COMMANDS).toHaveLength(31)
    expect(new Set(COMMANDS.map((c) => c.id)).size).toBe(31)
  })
  test('every step is either built for the telephone or declared keypad-only', () => {
    const covered = new Set<string>([...BUILT_COMMAND_IDS, ...KEYPAD_ONLY_IDS])
    expect(COMMANDS.filter((c) => !covered.has(c.id)).map((c) => c.id)).toEqual([])
    expect(KEYPAD_ONLY_IDS.sort()).toEqual(
      ['deleteAllCodes', 'deleteAllEntries', 'language', 'modifyEntry', 'subUnits', 'systemErrors', 'systemInfo', 'totalReset', 'unitNumber', 'welcomeText'].sort(),
    )
  })
})

describe('standard method keystrokes match the manual syntax', () => {
  test('log on and exit', () => {
    expect(keysOnly(build.login(std, 1, '123456'))).toBe('1#123456#')
    expect(keysOnly(build.exit(std))).toBe('99#')
  })
  test('01#PASS#PASS#', () => expect(keysOnly(build.masterPassword(std, '654321'))).toBe('01#654321#654321#'))
  test('02#LENGTH#', () => expect(keysOnly(build.directoryCodeLength(std, 2))).toBe('02#2#'))
  test('21#DIR#NAME#PHONE#CODE#CODE#', () => {
    const k = keysOnly(build.addEntry(std, { directoryCode: '012', name: 'al', phone: '5551234', entryCode: '4321' }))
    expect(k).toBe('21#012#1444#5551234#4321#4321#')
  })
  test('23#DIR#DIR#', () => expect(keysOnly(build.deleteEntry(std, '012'))).toBe('23#012#012#'))
  test('31#CODE#CODE# and 33#CODE#CODE#', () => {
    expect(keysOnly(build.addCode(std, '0042'))).toBe('31#0042#0042#')
    expect(keysOnly(build.deleteCode(std, '0042'))).toBe('33#0042#0042#')
  })
  test('options are zero padded as printed', () => {
    expect(keysOnly(build.relayTime(std, 4))).toBe('52#04#')
    expect(keysOnly(build.talkTime(std, 60))).toBe('64#060#')
    expect(keysOnly(build.lockoutCount(std, 3))).toBe('51#3#')
    expect(keysOnly(build.keyChirp(std, false))).toBe('62#0#')
    expect(keysOnly(build.relayTone(std, true))).toBe('63#1#')
    expect(keysOnly(build.callBack(std, true))).toBe('95#1#')
  })
  test('utilities', () => {
    expect(keysOnly(build.copyToSubUnits(std, 'access', [3, 2]))).toBe('30#23#5#')
    expect(keysOnly(build.copyToSubUnits(std, 'all', [4]))).toBe('34#4#5#')
    expect(keysOnly(build.relay(std, { type: 'timed', hours: 8 }))).toBe('80#08#')
    expect(keysOnly(build.relay(std, { type: 'latch' }))).toBe('81#')
    expect(keysOnly(build.relay(std, { type: 'release' }))).toBe('83#')
  })
})

describe('alternate method', () => {
  test('log on with * and exit with 91#', () => {
    expect(keysOnly(build.login(alt, 2, '123456'))).toBe('2#123456*')
    expect(keysOnly(build.exit(alt))).toBe('91#')
  })
  test('function codes differ from the standard numbers', () => {
    expect(keysOnly(build.masterPassword(alt, '654321'))).toBe('00#654321#')
    expect(keysOnly(build.deleteEntry(alt, '12'))).toBe('03#12#')
    expect(keysOnly(build.relayTime(alt, 10))).toBe('71#10#')
    expect(keysOnly(build.talkTime(alt, 120))).toBe('70#120#')
    expect(keysOnly(build.lockoutCount(alt, 5))).toBe('72#5#')
  })
  test('new tenant: # after each character and digit, single access code', () => {
    const k = keysOnly(build.addEntry(alt, { directoryCode: '12', name: 'Al', phone: '55', entryCode: '4321' }))
    expect(k).toBe('01#12#' + '2#' + '555555#' + '#' + '5#5#' + '#' + '4321#')
  })
  test('relay control is one function', () => {
    expect(keysOnly(build.relay(alt, { type: 'latch' }))).toBe('05#99#')
    expect(keysOnly(build.relay(alt, { type: 'release' }))).toBe('05#00#')
  })
  test('refuses steps the manual marks NOT AVAILABLE by telephone', () => {
    expect(() => build.directoryCodeLength(alt, 2)).toThrow(/cannot be programmed over the telephone/)
    expect(() => build.autoAnswer(alt, true)).toThrow()
    expect(() => build.residentControl(alt, false)).toThrow()
  })
})

test('validates field formats', () => {
  expect(() => build.login(std, 5, '123456')).toThrow()
  expect(() => build.login(std, 1, '12345')).toThrow()
  expect(() => build.addCode(std, '123')).toThrow()
  expect(() => build.relayTime(std, 3)).toThrow()
  expect(() => build.talkTime(std, 181)).toThrow()
  expect(() => build.copyToSubUnits(std, 'all', [1])).toThrow()
})

describe('calibration probes', () => {
  test('a step number, #, then * - never a value field', () => {
    expect(keysOnly(build.probeInterim(std))).toBe('63#*')
    expect(keysOnly(build.probeInterim(alt))).toBe('76#*')
    expect(keysOnly(build.probeUnknownStep())).toBe('68#*')
    expect(build.probeInterim(alt).filter((s) => s.kind === 'expect')).toEqual([{ kind: 'expect', signal: 'interim' }])
    expect(build.probeUnknownStep().filter((s) => s.kind === 'expect')).toEqual([{ kind: 'expect', signal: 'error' }])
  })

  test('the interim probe is a harmless option, by telephone in both methods, whose value is 0 or 1', () => {
    const def = command(CALIBRATION_PROBES.interim)
    expect(def.danger).toBe('none')
    expect(def.phone).toEqual({ standard: 'yes', alternate: 'yes' })
    expect(keysOnly(build.relayTone(std, true))).toBe('63#1#')
    // So if a `*` were lost, the next probe's digits would be rejected as its value.
    expect(['0', '1']).not.toContain(def.standard)
    expect(['0', '1']).not.toContain(def.alternate)
  })

  test('the unknown step is in neither code set and does not start any step number', () => {
    expect(ASSIGNED_STEP_NUMBERS.has(CALIBRATION_PROBES.unknownStep)).toBe(false)
    expect([...ASSIGNED_STEP_NUMBERS].some((n) => n.startsWith(CALIBRATION_PROBES.unknownStep))).toBe(false)
  })

  test('a dropped digit (too-short tone) only lands on unassigned steps or ones ruled out by telephone', () => {
    for (const method of ['standard', 'alternate'] as const) {
      for (const probe of [command(CALIBRATION_PROBES.interim)[method], CALIBRATION_PROBES.unknownStep]) {
        for (const left of [probe.slice(1), probe.slice(0, -1)]) {
          const hit = COMMANDS.find((c) => c[method] === left || c[method] === left.padStart(2, '0'))
          expect(hit === undefined || hit.phone[method] === 'no', `${method}: ${probe} without a digit is ${left} (${hit?.id})`).toBe(true)
        }
      }
    }
  })
})

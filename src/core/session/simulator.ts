/**
 * A virtual AE-100 that understands telephone programming in both methods.
 *
 * It is built from the same reading of the manual as the builders, so it proves
 * the app is self-consistent (plans, encoders, runner, snapshot bookkeeping) -
 * not that a real unit behaves this way. Real-unit findings should be folded
 * back into both this file and protocol/.
 */
import type { Key, ProgrammingMethod } from '../keys'
import { type BeepPattern, STATUS_PATTERNS } from '../protocol/beeps'
import { LIMITS } from '../protocol/commands'
import { ALTERNATE_TAPS, STANDARD_TAPS } from '../protocol/text'
import type { Transport } from './runner'

type FieldKind = 'digits' | 'text' | 'phone'
interface CommandSpec {
  fields: FieldKind[]
  /** Runs after field `index` is entered; return false to reject it. */
  check?: (sim: Ae100Simulator, values: string[], index: number) => boolean
  /** Runs after the last field. Return false for an error, or a pattern to override the "complete" beeps. */
  run: (sim: Ae100Simulator, values: string[]) => boolean | BeepPattern
}

const S = 'short' as const
const L = 'long' as const
const isDigits = (v: string, len: number) => new RegExp(`^[0-9]{${len}}$`).test(v)
const flag = (apply: (sim: Ae100Simulator, on: boolean) => void): CommandSpec => ({
  fields: ['digits'],
  run: (sim, [v]) => (v === '0' || v === '1' ? (apply(sim, v === '1'), true) : false),
})
const range = (width: number, [min, max]: readonly [number, number], apply: (sim: Ae100Simulator, n: number) => void): CommandSpec => ({
  fields: ['digits'],
  run: (sim, [v]) => {
    const n = Number(v)
    if (!isDigits(v!, width) || n < min || n > max) return false
    apply(sim, n)
    return true
  },
})
const twice = (len: number, apply: (sim: Ae100Simulator, v: string) => boolean | BeepPattern): CommandSpec => ({
  fields: ['digits', 'digits'],
  run: (sim, [a, b]) => (a === b && isDigits(a!, len) ? apply(sim, a!) : false),
})
const copy: CommandSpec = { fields: ['digits', 'digits'], run: (sim, [units, confirm]) => (/^[2-4]{1,3}$/.test(units!) && confirm === '5' ? ((sim.phase = 'disconnected'), true) : false) }

const addEntry = (confirmCode: boolean): CommandSpec => ({
  fields: confirmCode ? ['digits', 'text', 'phone', 'digits', 'digits'] : ['digits', 'text', 'phone', 'digits'],
  check: (sim, values, index) => {
    if (index === 0) return isDigits(values[0]!, sim.settings.directoryCodeLength) && !sim.residents.has(values[0]!)
    if (index === 1) return values[1]!.length >= 1 && values[1]!.length <= LIMITS.nameLength
    if (index === 2) return values[2]!.length >= 1 && values[2]!.length <= LIMITS.phoneLength
    return true
  },
  run: (sim, [dir, name, phone, code, again]) => {
    if (!isDigits(code!, 4) || (confirmCode && code !== again)) return false
    if (sim.residents.size + sim.codes.size >= LIMITS.totalEntries) return false
    sim.residents.set(dir!, { name: name!, phone: phone!, entryCode: code! })
    return true
  },
})
const addCode = twice(4, (sim, v) => (sim.codes.has(v) || sim.residents.size + sim.codes.size >= LIMITS.totalEntries ? false : (sim.codes.add(v), true)))
const deleteCode = twice(4, (sim, v) => sim.codes.delete(v))
const none = (run: (sim: Ae100Simulator) => boolean | BeepPattern): CommandSpec => ({ fields: [], run })

const lockout = range(1, LIMITS.lockoutCount, (sim, n) => (sim.settings.lockoutCount = n))
const relayTime = range(2, LIMITS.relaySeconds, (sim, n) => (sim.settings.relaySeconds = n))
const talkTime = range(3, LIMITS.talkTimeSeconds, (sim, n) => (sim.settings.talkTimeSeconds = n))
const chirp = flag((sim, on) => (sim.settings.keyChirp = on))
const tone = flag((sim, on) => (sim.settings.relayTone = on))
const callBack = flag((sim, on) => (sim.settings.callBack = on))

/** Telephone-available commands only; anything else sounds the error beeps. */
const SPECS: Record<ProgrammingMethod, Record<string, CommandSpec>> = {
  standard: {
    '01': twice(6, (sim, v) => ((sim.masterPassword = v), true)),
    '02': { fields: ['digits'], run: (sim, [v]) => (v === '2' || v === '3' ? ((sim.settings.directoryCodeLength = Number(v) as 2 | 3), true) : false) },
    '51': lockout, '52': relayTime, '64': talkTime, '62': chirp, '63': tone, '95': callBack,
    '61': flag((sim, on) => (sim.autoAnswer = on)),
    '77': flag((sim, on) => (sim.settings.residentControl = on)),
    '21': addEntry(true),
    '23': twice(0, () => false), // replaced below (directory code length varies)
    '31': addCode, '33': deleteCode, '30': copy, '34': copy,
    '37': none(() => true),
    '80': range(2, LIMITS.latchHours, (sim) => (sim.relayLatched = true)),
    '81': none((sim) => ((sim.relayLatched = true), true)),
    '83': none((sim) => ((sim.relayLatched = false), true)),
    '99': none((sim) => ((sim.phase = 'disconnected'), [])),
  },
  alternate: {
    '00': { fields: ['digits'], run: (sim, [v]) => (isDigits(v!, 6) ? ((sim.masterPassword = v!), true) : false) },
    '01': addEntry(false),
    '03': { fields: ['digits'], run: (sim, [v]) => (sim.residents.delete(v!) ? true : [L, S, S]) },
    '05': { fields: ['digits'], run: (sim, [v]) => (isDigits(v!, 2) ? ((sim.relayLatched = v !== '00'), true) : false) },
    '30': copy, '34': copy, '31': addCode, '33': deleteCode,
    '37': none(() => [S, S, S]),
    '70': talkTime, '71': relayTime, '72': lockout, '75': chirp, '76': tone, '95': callBack,
    '91': none((sim) => ((sim.phase = 'disconnected'), [S, S, S])),
  },
}
SPECS.standard['23'] = { fields: ['digits', 'digits'], run: (sim, [a, b]) => a === b && sim.residents.delete(a!) }

const PROMPTS = {
  standard: { error: [L], interim: [S, S], complete: [S, S, S] },
  alternate: { error: [L, L], interim: [S], complete: [S, S] },
} as const satisfies Record<ProgrammingMethod, Record<string, BeepPattern>>

const HOLD_MS = 1500
const CHAR_COMMIT_MS = 3000

export class Ae100Simulator {
  unitNumber = 1
  masterPassword = '123456'
  autoAnswer = true
  relayLatched = false
  settings = { directoryCodeLength: 3 as 2 | 3, lockoutCount: 3, relaySeconds: 4, talkTimeSeconds: 60, keyChirp: true, relayTone: true, residentControl: true, callBack: false }
  residents = new Map<string, { name: string; phone: string; entryCode: string }>()
  codes = new Set<string>()

  phase: 'unit' | 'password' | 'command' | 'disconnected' = 'unit'
  method: ProgrammingMethod = 'standard'
  private buffer = ''
  private spec: CommandSpec | null = null
  private values: string[] = []
  private upper = false
  private tap: { key: Key; count: number; at: number } | null = null

  /** Call when the unit picks up; returns the status beeps (p.15). */
  answer(): BeepPattern {
    this.phase = 'unit'
    this.resetCommand()
    return this.relayLatched ? STATUS_PATTERNS.allRelaysOn : STATUS_PATTERNS.allRelaysOff
  }

  private resetCommand() {
    this.buffer = ''
    this.spec = null
    this.values = []
    this.upper = false
    this.tap = null
  }

  private fail(): BeepPattern {
    this.resetCommand()
    return PROMPTS[this.method].error
  }

  private commitTap() {
    if (!this.tap) return
    const table = this.method === 'standard' ? STANDARD_TAPS : ALTERNATE_TAPS
    const chars = table[this.tap.key] ?? ''
    this.buffer += chars[(this.tap.count - 1) % chars.length] ?? ''
    this.tap = null
  }

  private finishText(): string {
    if (this.method === 'alternate') return this.buffer
    if (this.upper) return this.buffer.toUpperCase()
    return this.buffer.replace(/(^|[ ])([a-z])/g, (_, sp: string, ch: string) => sp + ch.toUpperCase())
  }

  /** Virtual time of the latest key press, for the inactivity limit. */
  private lastPressAt = 0
  /** Virtual time at which programming mode last ended for lack of input, or null. */
  idleExitAt: number | null = null

  /**
   * Programming mode ends after `LIMITS.inactivityTimeoutMs` without input: 2 minutes Standard,
   * 5 minutes Alternate (p.14, p.23). Here any key counts as input, ✱ included.
   * UNVERIFIED: that ✱ restarts the timer; whether it runs from the start or the end of a tone; and
   * what the unit does then. Modelled as: no beeps, stays on the line, and treats the next keys as a
   * new log-on (unit number first), so programming keys sent after the limit program nothing.
   */
  private leaveIfIdle(at: number) {
    const since = at - this.lastPressAt
    this.lastPressAt = at
    const limit = LIMITS.inactivityTimeoutMs[this.method]
    if (this.phase !== 'command' || since < limit) return
    this.idleExitAt = at - since + limit
    this.phase = 'unit'
    this.resetCommand()
  }

  /** Press a key at virtual time `at` (ms). Returns the beeps the unit sounds in response, if any. */
  press(key: Key, holdMs: number, at: number): BeepPattern | null {
    this.leaveIfIdle(at)
    if (this.phase === 'disconnected') return null
    if (this.phase === 'unit') {
      if (key !== '#') { this.buffer += key; return null }
      const ok = this.buffer === String(this.unitNumber)
      this.buffer = ''
      if (ok) this.phase = 'password'
      else this.phase = 'disconnected'
      return null
    }
    if (this.phase === 'password') {
      if (this.buffer.length < 6 && key !== '#' && key !== '*') { this.buffer += key; return null }
      const ok = this.buffer === this.masterPassword && (key === '#' || key === '*')
      this.buffer = ''
      if (!ok) { this.phase = 'disconnected'; return [L, L] }
      this.method = key === '#' ? 'standard' : 'alternate'
      this.phase = 'command'
      return [S, S]
    }
    // `*` clears a partly entered step (p.15), including one where only the step number has been
    // entered (the calibration probes rely on this). With nothing entered it does nothing here;
    // what a real unit sounds then is not documented (unverified).
    if (key === '*') { this.resetCommand(); return null }

    // Choosing a command.
    if (!this.spec) {
      if (key !== '#') { this.buffer += key; return null }
      const spec = SPECS[this.method][this.buffer]
      this.buffer = ''
      // A step number this method does not take by telephone, or one the manual never assigns
      // (the calibration's unknown-step probe), gets the method's error beeps. UNVERIFIED for
      // unknown numbers: the manual only says an incorrect entry sounds one long / two long.
      if (!spec) return this.fail()
      this.spec = spec
      return spec.fields.length === 0 ? this.finish() : PROMPTS[this.method].interim
    }

    const kind = this.spec.fields[this.values.length]!
    const ended = this.feed(kind, key, holdMs, at)
    if (ended === null) return null
    this.values.push(ended)
    this.buffer = ''
    this.upper = false
    if (this.spec.check && !this.spec.check(this, this.values, this.values.length - 1)) return this.fail()
    return this.values.length === this.spec.fields.length ? this.finish() : PROMPTS[this.method].interim
  }

  /** Feed one key into the current field. Returns the field's value when it ends, else null. */
  private feed(kind: FieldKind, key: Key, holdMs: number, at: number): string | null {
    if (kind === 'digits') {
      if (key === '#') return this.buffer
      this.buffer += key
      return null
    }
    if (this.method === 'alternate') {
      // Text and phone: value, then # after each one; an empty # ends the field.
      if (key !== '#') {
        if (kind === 'phone') this.buffer += holdMs >= HOLD_MS && '1234'.includes(key) ? ','.repeat(Number(key)) : key
        else if (this.tap && this.tap.key === key) this.tap.count++
        else { this.commitTap(); this.tap = { key, count: 1, at } }
        this.pendingAlt = true
        return null
      }
      if (this.pendingAlt) { this.commitTap(); this.pendingAlt = false; return null }
      return this.buffer
    }
    if (kind === 'phone') {
      if (key === '#') return this.buffer
      this.buffer += holdMs >= HOLD_MS && '1234'.includes(key) ? ','.repeat(Number(key)) : key
      return null
    }
    // Standard text entry: multi-tap with a commit timeout.
    if (key === '#') {
      if (this.buffer === '' && !this.tap && !this.upper) { this.upper = true; return null }
      this.commitTap()
      return this.finishText()
    }
    if (this.tap && this.tap.key === key && at - this.tap.at < CHAR_COMMIT_MS) { this.tap.count++; this.tap.at = at }
    else { this.commitTap(); this.tap = { key, count: 1, at } }
    return null
  }
  private pendingAlt = false

  private finish(): BeepPattern {
    const spec = this.spec!
    const values = this.values
    const method = this.method
    this.resetCommand()
    const result = spec.run(this, values)
    if (result === false) return PROMPTS[method].error
    return result === true ? PROMPTS[method].complete : result
  }
}

/**
 * Transport over a simulator. Time is virtual, so tests run instantly;
 * pass `realtime` (0-1 scale) to slow it down for the in-app demo.
 */
export class SimulatorTransport implements Transport {
  readonly sim: Ae100Simulator
  private clock = 0
  private pending: BeepPattern | null
  private readonly realtime: number

  constructor(sim: Ae100Simulator = new Ae100Simulator(), realtime = 0) {
    this.sim = sim
    this.realtime = realtime
    this.pending = sim.answer()
  }

  /** Virtual time in ms; the unit's inactivity limit is measured on this clock. */
  now(): number {
    return this.clock
  }

  async sendKey(key: Key, durationMs: number): Promise<void> {
    const beeps = this.sim.press(key, durationMs, this.clock)
    if (beeps) this.pending = beeps
    await this.sleep(durationMs)
  }

  async listen(): Promise<BeepPattern | null> {
    const heard = this.pending && this.pending.length > 0 ? this.pending : null
    this.pending = null
    await this.sleep(300)
    return heard
  }

  async sleep(ms: number): Promise<void> {
    this.clock += ms
    if (this.realtime > 0) await new Promise((r) => setTimeout(r, ms * this.realtime))
  }
}

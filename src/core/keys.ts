/**
 * Key scripts: the lowest-level description of what is sent to the AE-100.
 * Everything above this layer (commands, sync plans) compiles down to Step[].
 */
export const KEYS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '*', '#'] as const
export type Key = (typeof KEYS)[number]

export type ProgrammingMethod = 'standard' | 'alternate'

/** What the unit is expected to sound at a given point (resolved to beeps per method). */
export type Signal =
  | 'status' // on answer: relay status beeps
  | 'login' // after unit number + password + method key
  | 'interim' // correct entry of an interim field
  | 'complete' // complete command accepted
  | 'exit' // leaving programming mode
  | 'poll' // result of polling sub-units (37): all responded
  | 'error' // incorrect entry (p.15 table); expected only by the calibration probe for an unknown step number

export type Step =
  | { kind: 'key'; key: Key; /** Long press, used for dial pauses. */ holdMs?: number }
  | { kind: 'wait'; ms: number; why: string }
  | { kind: 'expect'; signal: Signal }

export function isKey(c: string): c is Key {
  return (KEYS as readonly string[]).includes(c)
}

/** Turn a literal key string such as "21#" into key steps. */
export function keys(literal: string): Step[] {
  return [...literal].map((c) => {
    if (!isKey(c)) throw new Error(`Not a keypad key: ${JSON.stringify(c)}`)
    return { kind: 'key', key: c }
  })
}

export const expect = (signal: Signal): Step => ({ kind: 'expect', signal })
export const wait = (ms: number, why: string): Step => ({ kind: 'wait', ms, why })

/** Human-readable rendering, e.g. `2 1 # … (hold 1) ⏱3.5s`. Used by guided mode and logs. */
export function renderSteps(steps: readonly Step[]): string {
  const out: string[] = []
  for (const s of steps) {
    if (s.kind === 'key') out.push(s.holdMs ? `[hold ${s.key}]` : s.key)
    else if (s.kind === 'wait') out.push(`[wait ${(s.ms / 1000).toFixed(1)}s]`)
  }
  return out.join(' ')
}

/** Only the key presses, as a compact string (holds are rendered as the key itself). */
export function keysOnly(steps: readonly Step[]): string {
  return steps.map((s) => (s.kind === 'key' ? s.key : '')).join('')
}

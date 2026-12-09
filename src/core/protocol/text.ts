/**
 * Alphanumeric entry for names (manual p.14 for Standard, p.23 for Alternate).
 *
 * The two programming methods use completely different text-entry schemes:
 *
 * Standard  - multi-tap with a timeout. The Nth press of a key selects its Nth
 *             character; pressing a different key (or waiting ~3 s) commits it.
 *             Case is automatic: first letter of each word is upper case, or the
 *             whole entry is upper case if `#` is pressed before the first letter.
 * Alternate - multi-tap with an explicit `#` after every character, so there is
 *             no timing dependency, and case/digits are chosen explicitly.
 */
import { type Key, type ProgrammingMethod, type Step, wait } from '../keys'

export const NAME_MAX = 16

/** Standard method: characters per key, in press order (4th press is the key's own digit). */
export const STANDARD_TAPS: Readonly<Record<string, string>> = {
  '1': 'abc1',
  '2': 'def2',
  '3': 'ghi3',
  '4': 'jkl4',
  '5': 'mno5',
  '6': 'pqr6',
  '7': 'stu7',
  '8': 'vwx8',
  '9': 'yz,9',
  '0': ' -.0',
}

/**
 * Alternate method: characters per key, in press order.
 * NOTE: the manual's figure prints key 4 as "GHIhgi"; we assume that is a typo
 * for "GHIghi". If lowercase g/h come out swapped on a real unit, fix it here.
 */
export const ALTERNATE_TAPS: Readonly<Record<string, string>> = {
  '1': "QZ-,.'*qz0123456789",
  '2': 'ABCabc',
  '3': 'DEFdef',
  '4': 'GHIghi',
  '5': 'JKLjkl',
  '6': 'MNOmno',
  '7': 'PRSprs',
  '8': 'TUVtuv',
  '9': 'WXYwxy',
  '0': ' ',
}

/** Time to wait for the unit to commit a character before re-using the same key (Standard). */
export const STANDARD_CHAR_COMMIT_MS = 3500

export type NameCase = 'title' | 'upper'

function invert(table: Readonly<Record<string, string>>, fold: boolean): Map<string, { key: Key; presses: number }> {
  const map = new Map<string, { key: Key; presses: number }>()
  for (const [key, chars] of Object.entries(table)) {
    ;[...chars].forEach((ch, i) => {
      const k = fold ? ch.toLowerCase() : ch
      if (!map.has(k)) map.set(k, { key: key as Key, presses: i + 1 })
    })
  }
  return map
}

const STANDARD_LOOKUP = invert(STANDARD_TAPS, true)
const ALTERNATE_LOOKUP = invert(ALTERNATE_TAPS, false)

/** Characters that cannot be entered with the given method. Empty array = name is fine. */
export function unsupportedCharacters(name: string, method: ProgrammingMethod): string[] {
  const bad = new Set<string>()
  for (const ch of name) {
    const ok = method === 'standard' ? STANDARD_LOOKUP.has(ch.toLowerCase()) : ALTERNATE_LOOKUP.has(ch)
    if (!ok) bad.add(ch)
  }
  return [...bad]
}

/**
 * What the unit's display will show for a name. Standard mode cannot preserve
 * arbitrary case, so "mcDonald" becomes "Mcdonald" (or "MCDONALD").
 */
export function displayName(name: string, method: ProgrammingMethod, nameCase: NameCase): string {
  if (method === 'alternate') return name
  if (nameCase === 'upper') return name.toUpperCase()
  return name.toLowerCase().replace(/(^|[ ])([a-z])/g, (_, sp: string, ch: string) => sp + ch.toUpperCase())
}

function press(key: Key, times: number): Step[] {
  return Array.from({ length: times }, () => ({ kind: 'key', key }) as Step)
}

/** Key steps for a name field, NOT including the terminating `#`. */
export function encodeName(name: string, method: ProgrammingMethod, nameCase: NameCase = 'title'): Step[] {
  if (name.length === 0 || name.length > NAME_MAX) throw new Error(`Name must be 1-${NAME_MAX} characters`)
  const bad = unsupportedCharacters(name, method)
  if (bad.length) throw new Error(`Name contains characters the ${method} method cannot enter: ${bad.join(' ')}`)

  const steps: Step[] = []
  if (method === 'standard') {
    if (nameCase === 'upper') steps.push({ kind: 'key', key: '#' })
    let previous: Key | undefined
    for (const ch of name) {
      const { key, presses } = STANDARD_LOOKUP.get(ch.toLowerCase())!
      if (key === previous) steps.push(wait(STANDARD_CHAR_COMMIT_MS, 'let the unit commit the previous character'))
      steps.push(...press(key, presses))
      previous = key
    }
    return steps
  }
  for (const ch of name) {
    const { key, presses } = ALTERNATE_LOOKUP.get(ch)!
    steps.push(...press(key, presses), { kind: 'key', key: '#' })
  }
  return steps
}

/* ---------- telephone numbers ---------- */

export const PHONE_MAX = 14
/** Our notation for a two-second dial pause inside a stored telephone number. */
export const PAUSE = ','
/** How long to hold a key so the unit reads it as "press and hold" (manual: about two seconds). */
export const PAUSE_HOLD_MS = 2200

/** Strip formatting from user input; keeps digits and pauses ("," or "p"). */
export function normalizePhone(input: string): string {
  return input
    .replace(/[pP]/g, PAUSE)
    .replace(/[\s().\-+]/g, '')
}

export function phoneProblems(phone: string): string[] {
  const problems: string[] = []
  if (phone.length === 0) problems.push('Telephone number is required')
  if (!/^[0-9,]*$/.test(phone)) problems.push('Telephone number may contain only digits and pauses (,)')
  if (phone.length > PHONE_MAX) problems.push(`Telephone number is limited to ${PHONE_MAX} digits (each pause counts as one)`)
  if (/,{5,}/.test(phone)) problems.push('At most 4 pauses in a row')
  return problems
}

/**
 * Key steps for a telephone number field, NOT including the field terminator.
 * A run of 1-4 pauses is entered by holding the key 1-4 for about two seconds.
 */
export function encodePhone(phone: string, method: ProgrammingMethod): Step[] {
  const problems = phoneProblems(phone)
  if (problems.length) throw new Error(problems.join('; '))
  const steps: Step[] = []
  for (const token of phone.match(/,+|[0-9]/g) ?? []) {
    if (token.startsWith(PAUSE)) steps.push({ kind: 'key', key: String(token.length) as Key, holdMs: PAUSE_HOLD_MS })
    else steps.push({ kind: 'key', key: token as Key })
    // Alternate method: "press # after each number" (manual p.24).
    if (method === 'alternate') steps.push({ kind: 'key', key: '#' })
  }
  return steps
}

import type { ProgrammingMethod, Signal } from '../keys'

export type Beep = 'short' | 'long'
export type BeepPattern = readonly Beep[]

const S: Beep = 'short'
const L: Beep = 'long'

/** Status sounded when the unit answers (manual p.15). */
export const STATUS_PATTERNS = {
  allRelaysOn: [S],
  allRelaysOff: [S, S],
  relaysMixed: [L],
} as const satisfies Record<string, BeepPattern>

/**
 * Audio prompts per programming method (manual p.15 / p.23).
 * `null` means the unit stays silent.
 */
const PROMPTS: Record<ProgrammingMethod, Record<'error' | 'interim' | 'complete' | 'exit', BeepPattern | null>> = {
  standard: { error: [L], interim: [S, S], complete: [S, S, S], exit: null },
  alternate: { error: [L, L], interim: [S], complete: [S, S], exit: [S, S, S] },
}

export function errorPattern(method: ProgrammingMethod): BeepPattern {
  return PROMPTS[method].error!
}

/** Patterns that count as success for a signal. Empty array = any/none accepted. */
export function acceptedPatterns(method: ProgrammingMethod, signal: Signal): BeepPattern[] | 'silent' {
  switch (signal) {
    case 'status':
      return Object.values(STATUS_PATTERNS)
    case 'login':
      return [[S, S]] // "If the password is correct, the system will sound two short beeps." (p.15)
    case 'interim':
      return [PROMPTS[method].interim!]
    case 'complete':
      return [PROMPTS[method].complete!]
    case 'exit': {
      const p = PROMPTS[method].exit
      return p ? [p] : 'silent'
    }
    case 'error':
      return [PROMPTS[method].error!]
    case 'poll':
      // Alternate (p.28): three short beeps if every sub-unit responds, two long if not; two long is
      // that method's error pattern, so a failed poll is reported as an error. Standard: unverified by
      // telephone; three short is its ordinary "complete" answer.
      return [[S, S, S]]
  }
}

export function samePattern(a: BeepPattern, b: BeepPattern): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i])
}

export function describePattern(p: BeepPattern | null): string {
  if (!p || p.length === 0) return 'silence'
  return p.join(' + ')
}

export type Verdict = 'ok' | 'error' | 'unexpected' | 'silence'

/** Judge what was heard against what a step expects. */
export function judge(method: ProgrammingMethod, signal: Signal, heard: BeepPattern | null): Verdict {
  const accepted = acceptedPatterns(method, signal)
  if (accepted === 'silent') return heard && samePattern(heard, errorPattern(method)) ? 'error' : 'ok'
  if (!heard || heard.length === 0) return 'silence'
  if (accepted.some((p) => samePattern(p, heard))) return 'ok'
  if (signal !== 'status' && samePattern(heard, errorPattern(method))) return 'error'
  return 'unexpected'
}

import { LIMITS } from '../protocol/commands'
import { phoneProblems, unsupportedCharacters } from '../protocol/text'
import type { Project } from './types'

export interface Issue {
  severity: 'error' | 'warning'
  /** Row the issue belongs to (resident or code id), or undefined for project-level issues. */
  rowId?: string
  field?: string
  message: string
}

const WEAK_CODES = new Set(['0000', '1111', '1234', '4321', '9999'])

export function validateProject(p: Project): Issue[] {
  const issues: Issue[] = []
  const err = (message: string, rowId?: string, field?: string) => issues.push({ severity: 'error', rowId, field, message })
  const warn = (message: string, rowId?: string, field?: string) => issues.push({ severity: 'warning', rowId, field, message })
  const s = p.settings

  if (p.unitNumber < 1 || p.unitNumber > 4) err('Unit number must be 1-4')
  const inRange = (n: number, [min, max]: readonly [number, number]) => Number.isInteger(n) && n >= min && n <= max
  if (!inRange(s.lockoutCount, LIMITS.lockoutCount)) err('Keypad lockout count must be 1-9', undefined, 'lockoutCount')
  if (!inRange(s.relaySeconds, LIMITS.relaySeconds)) err('Access relay activation time must be 4-99 seconds', undefined, 'relaySeconds')
  if (!inRange(s.talkTimeSeconds, LIMITS.talkTimeSeconds)) err('Maximum talk time must be 10-180 seconds', undefined, 'talkTimeSeconds')
  if (s.callBack && p.unitNumber !== 1) warn('Resident call-back only works in single-unit installations')

  const total = p.residents.length + p.codes.length
  if (total > LIMITS.totalEntries) {
    err(`The unit holds ${LIMITS.totalEntries} directory entries and stand-alone codes combined; this project has ${total}`)
  }

  const dirSeen = new Map<string, string>()
  const residentCodes = new Map<string, string>()
  for (const r of p.residents) {
    if (!new RegExp(`^[0-9]{${s.directoryCodeLength}}$`).test(r.directoryCode)) {
      err(`Directory code must be exactly ${s.directoryCodeLength} digits`, r.id, 'directoryCode')
    } else if (dirSeen.has(r.directoryCode)) {
      err(`Directory code ${r.directoryCode} is used more than once`, r.id, 'directoryCode')
    } else dirSeen.set(r.directoryCode, r.id)

    if (r.name.length === 0) err('Name is required', r.id, 'name')
    else if (r.name.length > LIMITS.nameLength) err(`Name is limited to ${LIMITS.nameLength} characters`, r.id, 'name')
    const bad = unsupportedCharacters(r.name, p.method)
    if (bad.length) err(`The ${p.method} method cannot enter: ${bad.map((c) => JSON.stringify(c)).join(' ')}`, r.id, 'name')

    for (const m of phoneProblems(r.phone)) err(m, r.id, 'phone')
    if (r.phone.includes(',')) warn('Dial pauses are entered by holding a key; this is not confirmed to work over the telephone', r.id, 'phone')

    if (!/^[0-9]{4}$/.test(r.entryCode)) err('Entry code must be exactly 4 digits', r.id, 'entryCode')
    else {
      if (residentCodes.has(r.entryCode)) warn(`Entry code ${r.entryCode} is shared with another resident`, r.id, 'entryCode')
      residentCodes.set(r.entryCode, r.id)
      if (WEAK_CODES.has(r.entryCode)) warn('This entry code is easy to guess', r.id, 'entryCode')
    }
  }

  const codeSeen = new Set<string>()
  for (const c of p.codes) {
    if (!/^[0-9]{4}$/.test(c.code)) err('Stand-alone entry code must be exactly 4 digits', c.id, 'code')
    else {
      if (codeSeen.has(c.code)) err(`Stand-alone entry code ${c.code} is listed more than once`, c.id, 'code')
      codeSeen.add(c.code)
      if (residentCodes.has(c.code)) warn(`Code ${c.code} is also a resident's entry code`, c.id, 'code')
      if (WEAK_CODES.has(c.code)) warn('This entry code is easy to guess', c.id, 'code')
    }
  }
  return issues
}

export const hasErrors = (issues: readonly Issue[]): boolean => issues.some((i) => i.severity === 'error')

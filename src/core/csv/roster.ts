/**
 * Roster CSV: one file holds both directory entries and stand-alone codes.
 *
 *   type,directory_code,name,phone,entry_code,unit,notes
 *   resident,101,Ada Li,555-0101,2468,1A,
 *   code,,Courier,,8642,,
 *
 * Spreadsheets strip leading zeros from codes ("007" -> 7), so the importer
 * pads directory codes and entry codes back to their fixed length.
 */
import { type Project, type Resident, type StandaloneCode, newId } from '../model/types'
import { normalizePhone } from '../protocol/text'
import { csvCell, parseCsv, writeCsv } from './csv'

export const ROSTER_COLUMNS = ['type', 'directory_code', 'name', 'phone', 'entry_code', 'unit', 'notes'] as const
type Column = (typeof ROSTER_COLUMNS)[number]

const ALIASES: Record<string, Column> = {
  type: 'type', kind: 'type',
  directory_code: 'directory_code', directory: 'directory_code', dir: 'directory_code', dir_code: 'directory_code',
  name: 'name', resident: 'name', label: 'name',
  phone: 'phone', telephone: 'phone', phone_number: 'phone', telephone_number: 'phone',
  entry_code: 'entry_code', code: 'entry_code', access_code: 'entry_code', door_code: 'entry_code', pin: 'entry_code',
  unit: 'unit', apartment: 'unit', apt: 'unit', suite: 'unit',
  notes: 'notes', note: 'notes', comment: 'notes', comments: 'notes',
}

const TEMPLATE_HELP = [
  '# Linear AE-100 roster template. Lines starting with # are ignored on import.',
  '#',
  '# type            resident = directory entry (name + telephone + entry code)',
  '#                 code     = stand-alone entry code (opens the door; no directory listing)',
  '# directory_code  residents only: the 2 or 3 digit number visitors dial. All the same length.',
  '# name            residents: shown on the display, up to 16 characters.',
  '#                 codes: a label for your own records (not stored in the unit).',
  '# phone           residents only: up to 14 digits. Use a comma for a 2-second dial pause (counts as a digit).',
  '# entry_code      exactly 4 digits. Leading zeros are restored on import if your spreadsheet drops them.',
  '# unit, notes     for your own records (not stored in the unit).',
  '#',
  '# The unit holds 125 residents and stand-alone codes combined.',
  '#',
  '# Examples (remove the leading "# " to use them):',
  '# resident,101,Ada Li,555-0101,2468,1A,',
  '# code,,Courier,,8642,,Weekdays only',
]

export function rosterTemplate(): string {
  return writeCsv([...TEMPLATE_HELP, [...ROSTER_COLUMNS]])
}

export function exportRoster(project: Pick<Project, 'residents' | 'codes'>): string {
  const t = (v: string) => csvCell(v, { text: true })
  return writeCsv([
    [...ROSTER_COLUMNS],
    ...project.residents.map((r) => ['resident', csvCell(r.directoryCode), t(r.name), csvCell(r.phone), csvCell(r.entryCode), t(r.unit), t(r.notes)]),
    ...project.codes.map((c) => ['code', '', t(c.label), '', csvCell(c.code), '', t(c.notes)]),
  ])
}

export interface ImportMessage {
  severity: 'error' | 'warning'
  line: number
  message: string
}

export interface ImportResult {
  residents: Resident[]
  codes: StandaloneCode[]
  messages: ImportMessage[]
}

const padDigits = (value: string, width: number) => (/^[0-9]+$/.test(value) && value.length < width ? value.padStart(width, '0') : value)

/**
 * Parse a roster file. Structural problems (unknown type, missing columns) are
 * reported here; field rules (lengths, duplicates, capacity) are checked by
 * validateProject once the rows are in a project, so there is one source of truth.
 */
export function importRoster(text: string, directoryCodeLength: 2 | 3): ImportResult {
  const rows = parseCsv(text)
  const result: ImportResult = { residents: [], codes: [], messages: [] }
  const header = rows.shift()
  if (!header) {
    result.messages.push({ severity: 'error', line: 1, message: 'The file has no header row' })
    return result
  }
  const columns = header.cells.map((h) => ALIASES[h.trim().toLowerCase().replace(/[\s-]+/g, '_')])
  const has = (c: Column) => columns.includes(c)
  if (!has('entry_code')) result.messages.push({ severity: 'error', line: header.line, message: 'Missing required column: entry_code' })
  header.cells.forEach((h, i) => {
    if (!columns[i] && h.trim() !== '') result.messages.push({ severity: 'warning', line: header.line, message: `Ignoring unknown column "${h.trim()}"` })
  })
  if (result.messages.some((m) => m.severity === 'error')) return result

  for (const row of rows) {
    const get = (c: Column) => (row.cells[columns.indexOf(c)] ?? '').trim()
    const warn = (message: string) => result.messages.push({ severity: 'warning', line: row.line, message })
    const rawType = get('type').toLowerCase()
    // Without a type column, a row with a directory code or phone is a resident.
    const type = rawType || (get('directory_code') || get('phone') ? 'resident' : 'code')
    const rawCode = get('entry_code').replace(/^'/, '')
    const entryCode = padDigits(rawCode, 4)
    if (entryCode !== rawCode) warn(`Entry code "${rawCode}" padded to ${entryCode}`)

    if (type === 'resident' || type === 'r') {
      const rawDir = get('directory_code').replace(/^'/, '')
      const directoryCode = padDigits(rawDir, directoryCodeLength)
      if (directoryCode !== rawDir) warn(`Directory code "${rawDir}" padded to ${directoryCode}`)
      result.residents.push({ id: newId(), directoryCode, name: get('name'), phone: normalizePhone(get('phone')), entryCode, unit: get('unit'), notes: get('notes') })
    } else if (type === 'code' || type === 'c' || type === 'standalone' || type === 'stand-alone') {
      if (get('directory_code') || get('phone')) warn('Directory code and phone are ignored for stand-alone codes')
      result.codes.push({ id: newId(), code: entryCode, label: get('name'), notes: get('notes') })
    } else {
      result.messages.push({ severity: 'error', line: row.line, message: `Unknown type "${get('type')}" (use "resident" or "code")` })
    }
  }
  return result
}

export type ImportMode = 'replace' | 'merge'

/** Merge = update rows that match by directory code / stand-alone code, append the rest. */
export function applyImport<P extends Pick<Project, 'residents' | 'codes'>>(project: P, imported: ImportResult, mode: ImportMode): P {
  if (mode === 'replace') return { ...project, residents: imported.residents, codes: imported.codes }
  const residents = [...project.residents]
  for (const r of imported.residents) {
    const i = residents.findIndex((x) => x.directoryCode === r.directoryCode)
    if (i >= 0) residents[i] = { ...r, id: residents[i]!.id }
    else residents.push(r)
  }
  const codes = [...project.codes]
  for (const c of imported.codes) {
    const i = codes.findIndex((x) => x.code === c.code)
    if (i >= 0) codes[i] = { ...c, id: codes[i]!.id }
    else codes.push(c)
  }
  return { ...project, residents, codes }
}

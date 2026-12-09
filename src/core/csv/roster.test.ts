import { describe, expect, test } from 'vitest'
import { parseCsv } from './csv'
import { applyImport, exportRoster, importRoster, rosterTemplate } from './roster'

describe('parseCsv', () => {
  test('quotes, escaped quotes, embedded newlines, CRLF and BOM', () => {
    const rows = parseCsv('﻿a,b\r\n"x, ""y""","line1\nline2"\r\n')
    expect(rows.map((r) => r.cells)).toEqual([['a', 'b'], ['x, "y"', 'line1\nline2']])
    expect(rows[1]!.line).toBe(2)
  })
  test('skips comments and blank lines, detects ; and tab delimiters', () => {
    expect(parseCsv('# note\n\na;b\n1;2\n').map((r) => r.cells)).toEqual([['a', 'b'], ['1', '2']])
    expect(parseCsv('a\tb\n1\t2').map((r) => r.cells)).toEqual([['a', 'b'], ['1', '2']])
  })
})

describe('roster', () => {
  test('the template imports cleanly as an empty roster', () => {
    const r = importRoster(rosterTemplate(), 3)
    expect(r).toMatchObject({ residents: [], codes: [], messages: [] })
  })

  test('imports residents and codes, restoring leading zeros and cleaning phones', () => {
    const r = importRoster('type,directory_code,name,phone,entry_code,unit,notes\nresident,7,Ada Li,(555) 010-1,42,1A,hi\ncode,,Courier,,8642,,\n', 3)
    expect(r.residents[0]).toMatchObject({ directoryCode: '007', name: 'Ada Li', phone: '5550101', entryCode: '0042', unit: '1A', notes: 'hi' })
    expect(r.codes[0]).toMatchObject({ code: '8642', label: 'Courier' })
    expect(r.messages.filter((m) => m.severity === 'warning')).toHaveLength(2)
  })

  test('accepts header aliases and infers the type when the column is absent', () => {
    const r = importRoster('Dir Code,Resident,Telephone,Door Code\n12,Bo,5550102,1357\n,,,2222\n', 2)
    expect(r.residents).toHaveLength(1)
    expect(r.codes.map((c) => c.code)).toEqual(['2222'])
  })

  test('reports unknown types and a missing entry_code column with line numbers', () => {
    expect(importRoster('type,name,entry_code\nvisitor,X,1234\n', 3).messages).toEqual([{ severity: 'error', line: 2, message: 'Unknown type "visitor" (use "resident" or "code")' }])
    expect(importRoster('type,name\nresident,X\n', 3).messages[0]!.message).toMatch(/entry_code/)
  })

  test('export then import round-trips, including awkward text', () => {
    const project = {
      residents: [{ id: '1', directoryCode: '012', name: 'Li, "Ada"', phone: '9,5550101', entryCode: '0042', unit: '=1A', notes: '' }],
      codes: [{ id: '2', code: '0007', label: 'Courier', notes: 'a\nb' }],
    }
    const back = importRoster(exportRoster(project), 3)
    expect(back.messages).toEqual([])
    expect(back.residents[0]).toMatchObject({ directoryCode: '012', name: 'Li, "Ada"', phone: '9,5550101', entryCode: '0042', unit: "'=1A" })
    expect(back.codes[0]).toMatchObject({ code: '0007', label: 'Courier', notes: 'a\nb' })
  })

  test('merge updates by directory code and appends new rows', () => {
    const project = { residents: [{ id: 'keep', directoryCode: '101', name: 'Old', phone: '1', entryCode: '1111', unit: '', notes: '' }], codes: [] }
    const imported = importRoster('type,directory_code,name,phone,entry_code\nresident,101,New,2,2222\nresident,102,Bo,3,3333\n', 3)
    const merged = applyImport(project, imported, 'merge')
    expect(merged.residents.map((r) => [r.id === 'keep', r.name])).toEqual([[true, 'New'], [false, 'Bo']])
    expect(applyImport(project, imported, 'replace').residents).toHaveLength(2)
  })
})

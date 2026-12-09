/** Minimal RFC 4180 reader/writer. No dependencies; handles quotes, CRLF, BOM. */

export function detectDelimiter(text: string): ',' | ';' | '\t' {
  const firstLine = text.split(/\r?\n/).find((l) => l.trim() !== '' && !l.startsWith('#')) ?? ''
  const count = (d: string) => firstLine.split(d).length - 1
  const tabs = count('\t')
  const semis = count(';')
  const commas = count(',')
  if (tabs > commas && tabs >= semis) return '\t'
  if (semis > commas) return ';'
  return ','
}

export interface CsvRow {
  /** 1-based line number in the source file, for error messages. */
  line: number
  cells: string[]
}

/** Parse CSV text into rows. Lines starting with `#` (outside quotes) are comments. */
export function parseCsv(input: string, delimiter: string = detectDelimiter(input)): CsvRow[] {
  const text = input.replace(/^﻿/, '')
  const rows: CsvRow[] = []
  let cells: string[] = []
  let cell = ''
  let quoted = false
  let line = 1
  let rowLine = 1
  let rowStart = true
  let comment = false

  const endRow = () => {
    cells.push(cell)
    if (!comment && cells.some((c) => c.trim() !== '')) rows.push({ line: rowLine, cells })
    cells = []
    cell = ''
    comment = false
    rowStart = true
  }

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++ } else quoted = false
      } else {
        if (ch === '\n') line++
        cell += ch
      }
      continue
    }
    if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++
      endRow()
      line++
      rowLine = line
      continue
    }
    if (comment) continue
    if (rowStart) {
      rowStart = false
      if (ch === '#') { comment = true; continue }
    }
    if (ch === '"' && cell === '') quoted = true
    else if (ch === delimiter) { cells.push(cell); cell = '' }
    else cell += ch
  }
  if (cell !== '' || cells.length > 0) endRow()
  return rows
}

/**
 * Quote a cell when needed. Text cells that a spreadsheet would run as a formula
 * (leading = + - @) are prefixed with an apostrophe.
 */
export function csvCell(value: string, opts: { text?: boolean } = {}): string {
  let v = value
  if (opts.text && /^[=+\-@\t\r]/.test(v)) v = `'${v}`
  return /[",\r\n]/.test(v) || /^\s|\s$/.test(v) ? `"${v.replace(/"/g, '""')}"` : v
}

export function writeCsv(lines: (string | string[])[]): string {
  // BOM so Excel opens the file as UTF-8; CRLF per RFC 4180.
  return '﻿' + lines.map((l) => (typeof l === 'string' ? l : l.join(','))).join('\r\n') + '\r\n'
}

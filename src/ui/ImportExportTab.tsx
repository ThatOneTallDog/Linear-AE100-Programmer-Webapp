import { useMemo, useState } from 'react'
import { type ImportMode, type ImportResult, applyImport, exportRoster, importRoster, rosterTemplate } from '../core/csv/roster'
import { hasErrors, validateProject } from '../core/model/validate'
import { type AppState, download, fileStamp, parseState } from './store'

interface Props {
  state: AppState
  setState: (s: AppState) => void
}

export function ImportExportTab({ state, setState }: Props) {
  const { project } = state
  const [pending, setPending] = useState<{ file: string; result: ImportResult } | null>(null)
  const [mode, setMode] = useState<ImportMode>('replace')
  const [notice, setNotice] = useState('')

  const preview = useMemo(() => {
    if (!pending) return null
    const merged = applyImport(project, pending.result, mode)
    const issues = validateProject(merged)
    const ids = new Set([...pending.result.residents.map((r) => r.id), ...pending.result.codes.map((c) => c.id)])
    return { merged, issues: issues.filter((i) => !i.rowId || ids.has(i.rowId) || mode === 'merge') }
  }, [pending, mode, project])

  const onCsv = async (file: File | undefined) => {
    if (!file) return
    setNotice('')
    setPending({ file: file.name, result: importRoster(await file.text(), project.settings.directoryCodeLength) })
  }

  const onBackup = async (file: File | undefined) => {
    if (!file) return
    try {
      const restored = parseState(await file.text())
      if (confirm(`Replace everything in this browser with the backup "${file.name}"?`)) {
        setState(restored)
        setNotice('Backup restored.')
      }
    } catch (e) {
      setNotice(e instanceof Error ? e.message : String(e))
    }
  }

  const fileErrors = pending?.result.messages.filter((m) => m.severity === 'error') ?? []
  const slug = (project.siteName || 'ae100').replace(/[^a-z0-9]+/gi, '-').toLowerCase()

  return (
    <>
      <h2>CSV roster</h2>
      <p className="hint">
        One file holds residents and stand-alone codes. Columns: <span className="mono">type, directory_code, name, phone, entry_code, unit, notes</span>. Fill in
        the template in any spreadsheet and import it here. Leading zeros that a spreadsheet drops are restored.
      </p>
      <div className="row">
        <button onClick={() => download('ae100-roster-template.csv', rosterTemplate(), 'text/csv')}>Download CSV template</button>
        <button onClick={() => download(`${slug}-roster-${fileStamp()}.csv`, exportRoster(project), 'text/csv')} disabled={project.residents.length + project.codes.length === 0}>
          Export current roster as CSV
        </button>
        <label className="file">
          Import CSV…
          <input type="file" accept=".csv,text/csv,text/plain" onChange={(e) => { void onCsv(e.target.files?.[0]); e.target.value = '' }} />
        </label>
      </div>

      {pending && preview && (
        <section className="panel" aria-label="Import preview">
          <h3>Preview: {pending.file}</h3>
          <p>
            {pending.result.residents.length} residents and {pending.result.codes.length} stand-alone codes found.
          </p>
          <fieldset>
            <legend>How to import</legend>
            <label>
              <input type="radio" checked={mode === 'replace'} onChange={() => setMode('replace')} /> Replace the current roster ({project.residents.length} residents,{' '}
              {project.codes.length} codes)
            </label>
            <label>
              <input type="radio" checked={mode === 'merge'} onChange={() => setMode('merge')} /> Merge: update matching directory codes / codes, add the rest
            </label>
          </fieldset>
          {pending.result.messages.length > 0 && (
            <ul className="messages">
              {pending.result.messages.map((m, i) => (
                <li key={i} className={m.severity}>Line {m.line}: {m.message}</li>
              ))}
            </ul>
          )}
          {preview.issues.length > 0 && (
            <>
              <p>
                After import the roster would have {preview.issues.filter((i) => i.severity === 'error').length} errors and{' '}
                {preview.issues.filter((i) => i.severity === 'warning').length} warnings. You can import anyway and fix them on the Roster tab; programming is blocked
                until errors are fixed.
              </p>
              <ul className="messages">
                {preview.issues.slice(0, 25).map((issue, i) => {
                  const row = preview.merged.residents.find((r) => r.id === issue.rowId)
                  const code = preview.merged.codes.find((c) => c.id === issue.rowId)
                  const where = row ? `Resident ${row.directoryCode || '(no code)'} ${row.name}` : code ? `Code ${code.code}` : 'Roster'
                  return <li key={i} className={issue.severity}>{where}: {issue.message}</li>
                })}
                {preview.issues.length > 25 && <li>…and {preview.issues.length - 25} more</li>}
              </ul>
            </>
          )}
          <div className="row">
            <button
              className="primary"
              disabled={fileErrors.length > 0}
              onClick={() => {
                setState({ ...state, project: preview.merged })
                setPending(null)
                setNotice(`Imported ${pending.file}${hasErrors(preview.issues) ? ' (with errors to fix on the Roster tab)' : ''}.`)
              }}
            >
              Import
            </button>
            <button onClick={() => setPending(null)}>Cancel</button>
          </div>
        </section>
      )}

      <h2>Full backup</h2>
      <p className="hint">
        A backup file holds the roster, options and the record of what has been programmed into the unit. Keep it somewhere safe: it contains names, telephone
        numbers and door codes. The master password is never saved.
      </p>
      <div className="row">
        <button onClick={() => download(`${slug}-backup-${fileStamp()}.json`, JSON.stringify(state, null, 2), 'application/json')}>Download backup</button>
        <label className="file">
          Restore backup…
          <input type="file" accept=".json,application/json" onChange={(e) => { void onBackup(e.target.files?.[0]); e.target.value = '' }} />
        </label>
      </div>
      {notice && <p role="status" className="notice">{notice}</p>}
    </>
  )
}

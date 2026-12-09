import { useMemo, useState } from 'react'
import { type ImportMode, type ImportResult, applyImport, exportRoster, importRoster, rosterTemplate } from '../core/csv/roster'
import { hasErrors, validateProject } from '../core/model/validate'
import { decodeBackup, encodeBackup, restoreInto, siteName } from './sites'
import { type AppState, download, fileStamp } from './store'

interface Props {
  /** The active site. */
  siteId: string
  state: AppState
  setState: (s: AppState) => void
  /** Adds the backup as another site, makes it active and returns its id. */
  importSiteAsNew: (s: AppState) => string
  /** A programming or calibration session is running: restoring a backup is not allowed. */
  busy?: boolean
}

export function ImportExportTab({ siteId, state, setState, importSiteAsNew, busy = false }: Props) {
  const { project } = state
  // Pending work and messages belong to the site they were started on; switching site hides them.
  const [pendingCsv, setPending] = useState<{ siteId: string; file: string; result: ImportResult } | null>(null)
  const [pendingBackupFile, setPendingBackup] = useState<{ siteId: string; file: string; restored: AppState } | null>(null)
  const [mode, setMode] = useState<ImportMode>('replace')
  const [siteNotice, setSiteNotice] = useState<{ siteId: string; text: string } | null>(null)
  const pending = pendingCsv?.siteId === siteId ? pendingCsv : null
  const pendingBackup = pendingBackupFile?.siteId === siteId ? pendingBackupFile : null
  const notice = siteNotice?.siteId === siteId ? siteNotice.text : ''
  const setNotice = (text: string, forSite = siteId) => setSiteNotice({ siteId: forSite, text })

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
    setPending({ siteId, file: file.name, result: importRoster(await file.text(), project.settings.directoryCodeLength) })
  }

  const onBackup = async (file: File | undefined) => {
    if (!file) return
    setNotice('')
    setPendingBackup(null)
    try {
      setPendingBackup({ siteId, file: file.name, restored: decodeBackup(await file.text()) })
    } catch (e) {
      setNotice(e instanceof Error ? e.message : String(e))
    }
  }

  const replaceSite = (restored: AppState, file: string) => {
    if (!confirm(`Replace the roster, options and programming record of "${siteName(state)}" with the backup "${file}"?`)) return
    setState(restoreInto(state, restored))
    setPendingBackup(null)
    setNotice('Backup restored into this site.')
  }

  const addAsNewSite = (restored: AppState) => {
    setPendingBackup(null)
    const id = importSiteAsNew(restored)
    setNotice(`Backup added as a new site, "${siteName(restored)}". It is now the active site.`, id)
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

      <h2>Site backup</h2>
      <p className="hint">
        A backup file holds one site: its roster, options, audio setup and the record of what has been programmed into the unit. Keep it somewhere safe: it
        contains names, telephone numbers and door codes. The master password is never saved, and neither are the audio devices chosen in this browser.
      </p>
      <div className="row">
        <button onClick={() => download(`${slug}-backup-${fileStamp()}.json`, encodeBackup(state), 'application/json')}>Download backup of this site</button>
        <label className={`file${busy ? ' disabled' : ''}`}>
          Restore backup…
          <input type="file" accept=".json,application/json" disabled={busy} onChange={(e) => { void onBackup(e.target.files?.[0]); e.target.value = '' }} />
        </label>
      </div>
      {busy && <p className="hint">A session is running. Finish or stop it before restoring a backup.</p>}
      {pendingBackup && (
        <section className="panel" aria-label="Restore backup">
          <h3>Restore {pendingBackup.file}</h3>
          <p>
            Site &ldquo;{siteName(pendingBackup.restored)}&rdquo;: {pendingBackup.restored.project.residents.length} residents and{' '}
            {pendingBackup.restored.project.codes.length} stand-alone codes
            {pendingBackup.restored.sync.lastSyncedAt ? `, last programmed ${new Date(pendingBackup.restored.sync.lastSyncedAt).toLocaleString()}` : ''}.
          </p>
          <div className="row">
            <button disabled={busy} onClick={() => replaceSite(pendingBackup.restored, pendingBackup.file)}>
              Replace this site (&ldquo;{siteName(state)}&rdquo;)
            </button>
            <button disabled={busy} onClick={() => addAsNewSite(pendingBackup.restored)}>Add as a new site</button>
            <button onClick={() => setPendingBackup(null)}>Cancel</button>
          </div>
        </section>
      )}
      {notice && <p role="status" className="notice">{notice}</p>}
    </>
  )
}

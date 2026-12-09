import { useMemo, useState } from 'react'
import { validateProject } from '../core/model/validate'
import { CalibrationTab } from './CalibrationTab'
import { ImportExportTab } from './ImportExportTab'
import { ProgramTab } from './ProgramTab'
import { ReferenceTab } from './ReferenceTab'
import { RosterTab } from './RosterTab'
import { SettingsTab } from './SettingsTab'
import { siteLabels, siteName } from './sites'
import { StatusBanners } from './StatusBanners'
import { useAppState } from './store'
import { TabBanner } from './TabBanner'

const TABS = ['Roster', 'Options', 'Import / Export', 'Calibrate', 'Program', 'Help & reference'] as const
type Tab = (typeof TABS)[number]

export function App() {
  // Program and Calibrate stay mounted (hidden) so a call in progress survives a tab change; while one
  // is running the site cannot change, because a site change remounts them, and no other browser tab
  // can take over editing.
  const [programBusy, setProgramBusy] = useState(false)
  const [calibrationBusy, setCalibrationBusy] = useState(false)
  const busy = programBusy || calibrationBusy
  const { state, setState, setProject, setSync, setAudio, sites, activeSiteId, switchSite, addSite, deleteSite, importSiteAsNew, tab: browserTab } = useAppState(busy)
  // Another browser tab edits: everything below the banner is disabled and the setters do nothing.
  const readOnly = !browserTab.active
  const [tab, setTab] = useState<Tab>('Roster')
  const labels = useMemo(() => siteLabels(sites), [sites])
  const issues = useMemo(() => validateProject(state.project), [state.project])
  const errors = issues.filter((i) => i.severity === 'error').length
  const warnings = issues.length - errors
  const projectIssues = issues.filter((i) => !i.rowId && !i.field)

  const onDeleteSite = () => {
    const last = sites.length === 1 ? ' It is the only site, so an empty one takes its place.' : ''
    if (confirm(`Delete the site "${siteName(state)}" from this browser? Its roster, options and record of what has been programmed are removed. Download a backup first if you may need them.${last}`)) {
      deleteSite(activeSiteId)
    }
  }

  return (
    <>
      <header>
        {/* Outside the read-only fieldset: browser checks and the microphone button work in any tab. */}
        <StatusBanners audio={state.audio} busy={busy} />
        <h1>AE-100 Programmer{state.project.siteName ? `: ${state.project.siteName}` : ''}</h1>
        <p className="muted">
          Program a Linear AE-100 telephone entry system over a phone call. Your data stays in this browser.
          {errors > 0 && <span className="badge no"> {errors} {errors === 1 ? 'error' : 'errors'}</span>}
          {warnings > 0 && <span className="badge unverified"> {warnings} {warnings === 1 ? 'warning' : 'warnings'}</span>}
        </p>
        <TabBanner tab={browserTab} />
        <fieldset className="plain" disabled={readOnly}>
          <div className="row sites">
            <label>
              Site{' '}
              <select value={activeSiteId} onChange={(e) => switchSite(e.target.value)} disabled={busy}>
                {sites.map((s, i) => (
                  <option key={s.id} value={s.id}>{labels[i]}</option>
                ))}
              </select>
            </label>
            <button onClick={() => addSite()} disabled={busy}>New site</button>
            <button onClick={onDeleteSite} disabled={busy}>Delete this site</button>
            {busy && <span className="hint">A session is running on this site. Finish or stop it to change site.</span>}
          </div>
        </fieldset>
        <nav role="tablist">
          {TABS.map((t) => (
            <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'selected' : ''} onClick={() => setTab(t)}>
              {t}
            </button>
          ))}
        </nav>
      </header>
      <main>
        <fieldset className="plain" disabled={readOnly}>
          {projectIssues.map((i) => (
            <p key={i.message} className={`notice ${i.severity}`}>{i.message}</p>
          ))}
          {tab === 'Roster' && <RosterTab project={state.project} issues={issues} setProject={setProject} />}
          {tab === 'Options' && <SettingsTab project={state.project} issues={issues} setProject={setProject} />}
          {tab === 'Import / Export' && (
            <ImportExportTab siteId={activeSiteId} state={state} setState={setState} importSiteAsNew={importSiteAsNew} busy={busy} />
          )}
          <div hidden={tab !== 'Calibrate'}>
            <CalibrationTab key={activeSiteId} project={state.project} audio={state.audio} setAudio={setAudio} onBusyChange={setCalibrationBusy} />
          </div>
          <div hidden={tab !== 'Program'}>
            <ProgramTab
              key={activeSiteId}
              project={state.project}
              sync={state.sync}
              issues={issues}
              setSync={setSync}
              audio={state.audio}
              setAudio={setAudio}
              onBusyChange={setProgramBusy}
              readOnly={readOnly}
            />
          </div>
          {tab === 'Help & reference' && <ReferenceTab />}
        </fieldset>
      </main>
    </>
  )
}

import { useMemo, useState } from 'react'
import { validateProject } from '../core/model/validate'
import { CalibrationTab } from './CalibrationTab'
import { ImportExportTab } from './ImportExportTab'
import { ProgramTab } from './ProgramTab'
import { ReferenceTab } from './ReferenceTab'
import { RosterTab } from './RosterTab'
import { SettingsTab } from './SettingsTab'
import { useAppState } from './store'

const TABS = ['Roster', 'Options', 'Import / Export', 'Calibrate', 'Program', 'Help & reference'] as const
type Tab = (typeof TABS)[number]

export function App() {
  const { state, setState, setProject, setSync, setAudio } = useAppState()
  const [tab, setTab] = useState<Tab>('Roster')
  const issues = useMemo(() => validateProject(state.project), [state.project])
  const errors = issues.filter((i) => i.severity === 'error').length
  const warnings = issues.length - errors
  const projectIssues = issues.filter((i) => !i.rowId && !i.field)

  return (
    <>
      <header>
        <h1>AE-100 Programmer{state.project.siteName ? `: ${state.project.siteName}` : ''}</h1>
        <p className="muted">
          Program a Linear AE-100 telephone entry system over a phone call. Your data stays in this browser.
          {errors > 0 && <span className="badge no"> {errors} {errors === 1 ? 'error' : 'errors'}</span>}
          {warnings > 0 && <span className="badge unverified"> {warnings} {warnings === 1 ? 'warning' : 'warnings'}</span>}
        </p>
        <nav role="tablist">
          {TABS.map((t) => (
            <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'selected' : ''} onClick={() => setTab(t)}>
              {t}
            </button>
          ))}
        </nav>
      </header>
      <main>
        {projectIssues.map((i) => (
          <p key={i.message} className={`notice ${i.severity}`}>{i.message}</p>
        ))}
        {tab === 'Roster' && <RosterTab project={state.project} issues={issues} setProject={setProject} />}
        {tab === 'Options' && <SettingsTab project={state.project} issues={issues} setProject={setProject} />}
        {tab === 'Import / Export' && <ImportExportTab state={state} setState={setState} />}
        {tab === 'Calibrate' && <CalibrationTab project={state.project} audio={state.audio} setAudio={setAudio} />}
        {tab === 'Program' && <ProgramTab project={state.project} sync={state.sync} issues={issues} setSync={setSync} audio={state.audio} setAudio={setAudio} />}
        {tab === 'Help & reference' && <ReferenceTab />}
      </main>
    </>
  )
}

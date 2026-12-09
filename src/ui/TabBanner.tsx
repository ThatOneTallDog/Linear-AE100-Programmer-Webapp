import type { TabStatus } from './store'

/** Shown in a read-only tab: another tab of the app is the one that edits. */
export function TabBanner({ tab }: { tab: TabStatus }) {
  if (tab.mode === 'changed') {
    return (
      <div className="notice warning row" role="status">
        This app was changed in another tab. This tab is read-only.
        <button className="primary" onClick={() => location.reload()}>Reload</button>
      </div>
    )
  }
  if (tab.mode !== 'passive') return null
  return (
    <div className="notice warning row" role="status">
      This app is open in another tab. This tab is read-only.
      <button className="primary" onClick={tab.takeOver} disabled={tab.otherBusy || tab.takingOver}>
        Use here
      </button>
      {tab.otherBusy && <span className="hint">A programming or calibration session is running in the other tab.</span>}
    </div>
  )
}

import type { Issue } from '../core/model/validate'
import type { Project, UnitSettings } from '../core/model/types'
import { COMMANDS, command } from '../core/protocol/commands'

interface Props {
  project: Project
  issues: Issue[]
  setProject: (update: (p: Project) => Project) => void
}

const SETTING_COMMANDS: [keyof UnitSettings, string][] = [
  ['directoryCodeLength', 'directoryCodeLength'],
  ['lockoutCount', 'lockoutCount'],
  ['relaySeconds', 'relayTime'],
  ['talkTimeSeconds', 'talkTime'],
  ['keyChirp', 'keyChirp'],
  ['relayTone', 'relayTone'],
  ['residentControl', 'residentControl'],
  ['callBack', 'callBack'],
]

export function SettingsTab({ project, issues, setProject }: Props) {
  const set = <K extends keyof UnitSettings>(key: K, value: UnitSettings[K]) => setProject((p) => ({ ...p, settings: { ...p.settings, [key]: value } }))
  const s = project.settings

  const control = (key: keyof UnitSettings) => {
    const value = s[key]
    if (typeof value === 'boolean') {
      return (
        <select aria-label={key} value={value ? '1' : '0'} onChange={(e) => set(key, (e.target.value === '1') as never)}>
          <option value="1">On</option>
          <option value="0">Off</option>
        </select>
      )
    }
    if (key === 'directoryCodeLength') {
      return (
        <select aria-label={key} value={value} onChange={(e) => set('directoryCodeLength', Number(e.target.value) as 2 | 3)}>
          <option value={2}>2 digits</option>
          <option value={3}>3 digits</option>
        </select>
      )
    }
    return <input aria-label={key} type="number" style={{ width: '6em' }} value={value} onChange={(e) => set(key, Number(e.target.value) as never)} />
  }

  return (
    <>
      <h2>Site</h2>
      <div className="form">
        <label>
          Site name
          <input value={project.siteName} onChange={(e) => setProject((p) => ({ ...p, siteName: e.target.value }))} placeholder="e.g. 12 Elm Street" />
        </label>
        <label>
          Unit number to log on to
          <select value={project.unitNumber} onChange={(e) => setProject((p) => ({ ...p, unitNumber: Number(e.target.value) }))}>
            {[1, 2, 3, 4].map((n) => (
              <option key={n} value={n}>
                {n}
                {n === 1 ? ' (single unit / master)' : ' (sub-unit)'}
              </option>
            ))}
          </select>
        </label>
        <label>
          Programming method
          <select value={project.method} onChange={(e) => setProject((p) => ({ ...p, method: e.target.value as Project['method'] }))}>
            <option value="standard">Standard (log on with #)</option>
            <option value="alternate">Alternate (log on with ✱)</option>
          </select>
        </label>
        {project.method === 'standard' && (
          <label>
            Name capitalization
            <select value={project.nameCase} onChange={(e) => setProject((p) => ({ ...p, nameCase: e.target.value as Project['nameCase'] }))}>
              <option value="title">First Letter Of Each Word</option>
              <option value="upper">ALL CAPITALS</option>
            </select>
          </label>
        )}
      </div>
      <p className="hint">
        <strong>Standard</strong> enters names by multi-tap with a 3-second pause between letters on the same key, and the unit chooses the capitalization.{' '}
        <strong>Alternate</strong> confirms every letter with #, so it has no timing dependency and keeps your exact capitalization, but three options below can
        then only be set at the keypad.
      </p>

      <h2>Unit options</h2>
      <table>
        <thead>
          <tr>
            <th>Option</th>
            <th>Value</th>
            <th>Factory</th>
            <th>By telephone ({project.method})</th>
            <th>Notes</th>
          </tr>
        </thead>
        <tbody>
          {SETTING_COMMANDS.map(([key, id]) => {
            const def = command(id)
            const support = def.phone[project.method]
            const mine = issues.filter((i) => i.field === key)
            return (
              <tr key={key}>
                <td>{def.title}</td>
                <td>
                  {control(key)}
                  {mine.map((i) => (
                    <div key={i.message} className="row-issues error">{i.message}</div>
                  ))}
                </td>
                <td className="muted">{def.factoryDefault}</td>
                <td>
                  <span className={`badge ${support}`}>{support === 'yes' ? 'Yes' : support === 'no' ? 'Keypad only' : 'Unverified'}</span>
                </td>
                <td className="muted">{def.notes}</td>
              </tr>
            )
          })}
        </tbody>
      </table>

      <h2>Keypad-only steps</h2>
      <p className="hint">The manual rules these out over the telephone. They are listed so nothing is forgotten on a site visit.</p>
      <ul>
        {COMMANDS.filter((c) => c.phone.standard === 'no' && c.phone.alternate === 'no').map((c) => (
          <li key={c.id}>
            {c.title} <span className="mono muted">({c.syntax})</span>
          </li>
        ))}
      </ul>
    </>
  )
}

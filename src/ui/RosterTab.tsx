import type { Issue } from '../core/model/validate'
import { type Project, type Resident, type StandaloneCode, newId } from '../core/model/types'
import { LIMITS } from '../core/protocol/commands'
import { displayName, normalizePhone } from '../core/protocol/text'

interface Props {
  project: Project
  issues: Issue[]
  setProject: (update: (p: Project) => Project) => void
}

function Cell(props: { value: string; onChange: (v: string) => void; issues: Issue[]; field: string; width: string; label: string; mono?: boolean; maxLength?: number }) {
  const mine = props.issues.filter((i) => i.field === props.field)
  const worst = mine.some((i) => i.severity === 'error') ? 'error' : mine.length ? 'warning' : ''
  return (
    <td>
      <input
        aria-label={props.label}
        className={`${worst} ${props.mono ? 'mono' : ''}`}
        style={{ width: props.width }}
        value={props.value}
        maxLength={props.maxLength}
        title={mine.map((i) => i.message).join('\n')}
        onChange={(e) => props.onChange(e.target.value)}
      />
    </td>
  )
}

export function RosterTab({ project, issues, setProject }: Props) {
  const used = project.residents.length + project.codes.length
  const rowIssues = (id: string) => issues.filter((i) => i.rowId === id)
  const patchResident = (id: string, patch: Partial<Resident>) =>
    setProject((p) => ({ ...p, residents: p.residents.map((r) => (r.id === id ? { ...r, ...patch } : r)) }))
  const patchCode = (id: string, patch: Partial<StandaloneCode>) =>
    setProject((p) => ({ ...p, codes: p.codes.map((c) => (c.id === id ? { ...c, ...patch } : c)) }))

  const nextDirectoryCode = () => {
    const taken = new Set(project.residents.map((r) => r.directoryCode))
    const width = project.settings.directoryCodeLength
    for (let n = 1; n < 10 ** width; n++) {
      const code = String(n).padStart(width, '0')
      if (!taken.has(code)) return code
    }
    return ''
  }

  return (
    <>
      <p className="capacity">
        <strong>{used}</strong> of {LIMITS.totalEntries} slots used ({project.residents.length} residents, {project.codes.length} stand-alone codes). Residents and
        codes share the unit's memory.
      </p>

      <h2>Residents</h2>
      <p className="hint">
        Visitors dial the directory code; the unit calls the telephone number. Use a comma for a 2-second dial pause. Unit and notes are for your records and are
        not sent to the AE-100.
      </p>
      <table>
        <thead>
          <tr>
            <th>Dir. code</th>
            <th>Name (16 max)</th>
            <th>Shown on display as</th>
            <th>Telephone</th>
            <th>Entry code</th>
            <th>Unit</th>
            <th>Notes</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {project.residents.map((r) => {
            const ri = rowIssues(r.id)
            return (
              <tr key={r.id}>
                <Cell label="Directory code" field="directoryCode" issues={ri} width="4.5em" mono value={r.directoryCode} maxLength={3} onChange={(v) => patchResident(r.id, { directoryCode: v.trim() })} />
                <Cell label="Name" field="name" issues={ri} width="12em" value={r.name} onChange={(v) => patchResident(r.id, { name: v })} />
                <td className="mono muted">{displayName(r.name, project.method, project.nameCase)}</td>
                <Cell label="Telephone" field="phone" issues={ri} width="10em" mono value={r.phone} onChange={(v) => patchResident(r.id, { phone: normalizePhone(v) })} />
                <Cell label="Entry code" field="entryCode" issues={ri} width="4.5em" mono value={r.entryCode} maxLength={4} onChange={(v) => patchResident(r.id, { entryCode: v.trim() })} />
                <Cell label="Unit" field="unit" issues={ri} width="5em" value={r.unit} onChange={(v) => patchResident(r.id, { unit: v })} />
                <Cell label="Notes" field="notes" issues={ri} width="10em" value={r.notes} onChange={(v) => patchResident(r.id, { notes: v })} />
                <td>
                  <button className="link" aria-label={`Remove ${r.name || 'resident'}`} onClick={() => setProject((p) => ({ ...p, residents: p.residents.filter((x) => x.id !== r.id) }))}>
                    Remove
                  </button>
                  {ri.length > 0 && <div className={`row-issues ${ri.some((i) => i.severity === 'error') ? 'error' : 'warning'}`}>{ri.map((i) => i.message).join(' · ')}</div>}
                </td>
              </tr>
            )
          })}
          {project.residents.length === 0 && (
            <tr>
              <td colSpan={8} className="muted">No residents yet. Add one here or import a CSV on the Import / Export tab.</td>
            </tr>
          )}
        </tbody>
      </table>
      <button
        onClick={() =>
          setProject((p) => ({ ...p, residents: [...p.residents, { id: newId(), directoryCode: nextDirectoryCode(), name: '', phone: '', entryCode: '', unit: '', notes: '' }] }))
        }
      >
        Add resident
      </button>

      <h2>Stand-alone entry codes</h2>
      <p className="hint">Four-digit codes that open the door without a directory listing (staff, deliveries). The label is for your records only.</p>
      <table>
        <thead>
          <tr>
            <th>Code</th>
            <th>Label</th>
            <th>Notes</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {project.codes.map((c) => {
            const ri = rowIssues(c.id)
            return (
              <tr key={c.id}>
                <Cell label="Code" field="code" issues={ri} width="4.5em" mono value={c.code} maxLength={4} onChange={(v) => patchCode(c.id, { code: v.trim() })} />
                <Cell label="Label" field="label" issues={ri} width="14em" value={c.label} onChange={(v) => patchCode(c.id, { label: v })} />
                <Cell label="Notes" field="notes" issues={ri} width="16em" value={c.notes} onChange={(v) => patchCode(c.id, { notes: v })} />
                <td>
                  <button className="link" aria-label={`Remove code ${c.code}`} onClick={() => setProject((p) => ({ ...p, codes: p.codes.filter((x) => x.id !== c.id) }))}>
                    Remove
                  </button>
                  {ri.length > 0 && <div className={`row-issues ${ri.some((i) => i.severity === 'error') ? 'error' : 'warning'}`}>{ri.map((i) => i.message).join(' · ')}</div>}
                </td>
              </tr>
            )
          })}
          {project.codes.length === 0 && (
            <tr>
              <td colSpan={4} className="muted">No stand-alone codes.</td>
            </tr>
          )}
        </tbody>
      </table>
      <button onClick={() => setProject((p) => ({ ...p, codes: [...p.codes, { id: newId(), code: '', label: '', notes: '' }] }))}>Add code</button>
    </>
  )
}

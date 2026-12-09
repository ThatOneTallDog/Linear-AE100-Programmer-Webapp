import type { CalibrationOutcome } from '../audio/autoCalibrate'
import { type StimulusCheck, formatHz } from '../audio/calibration'
import type { AudioProfile } from '../audio/profile'
import { describePattern } from '../core/protocol/beeps'

interface Props {
  outcome: CalibrationOutcome
  /** The values in use now (for the "current" column). */
  audio: AudioProfile
}

const db = (x: number | null | undefined) => (x === null || x === undefined || !Number.isFinite(x) ? '—' : `${Math.round(x)}`)
const heardText = (heard: StimulusCheck['heard']) => (heard.length === 0 ? 'silence' : heard.map(describePattern).join(', then '))
const STATUS: Record<StimulusCheck['status'], { cls: string; text: string }> = {
  pass: { cls: 'yes', text: 'As expected' },
  fail: { cls: 'no', text: 'Mismatch' },
  unverified: { cls: 'unverified', text: 'Not as assumed (manual silent)' },
}

/** Measured vs current vs proposed, the replay check, and tone-timing trials. */
export function CalibrationResults({ outcome, audio }: Props) {
  const a = outcome.analysis
  const m = a?.measurements
  const p = a?.proposed
  const t = outcome.timing
  const n = outcome.noise
  const rows: { name: string; measured: string; current: string; proposed: string }[] = []
  if (n || a) {
    rows.push(
      { name: 'Beep frequency', measured: m?.beepHz.length ? m.beepHz.map(formatHz).join(', ') : '—', current: '—', proposed: '—' },
      { name: 'Detector band (Hz)', measured: '—', current: audio.detector.bandHz.join('–'), proposed: p ? p.detector.bandHz.join('–') : '—' },
      {
        name: 'Minimum peak level (dBFS)',
        measured: `noise ${db(m?.noisePeakDb ?? n?.peakDb.p99)}${m?.beepPeakDb != null ? `, beeps ${db(m.beepPeakDb)}` : ''}`,
        current: db(audio.detector.minPeakDb),
        proposed: p ? db(p.detector.minPeakDb) : '—',
      },
      {
        name: 'Minimum prominence (dB)',
        measured: `noise ${db(m?.noiseProminenceDb ?? n?.prominenceDb.p99)}${m?.beepProminenceDb != null ? `, beeps ${db(m.beepProminenceDb)}` : ''}`,
        current: db(audio.detector.minProminenceDb),
        proposed: p ? db(p.detector.minProminenceDb) : '—',
      },
    )
  }
  if (a) {
    rows.push(
      { name: 'Shortest beep counted (ms)', measured: m?.shortMs ? `shortest beep ${m.shortMs.min}` : '—', current: `${audio.classifier.minBeepMs}`, proposed: p ? `${p.classifier.minBeepMs}` : '—' },
      {
        name: 'Long beep from (ms)',
        measured: m?.shortMs ? `short ${m.shortMs.max}, long ${m.longMs ? m.longMs.min : 'not heard'}` : '—',
        current: `${audio.classifier.longBeepMs}`,
        proposed: p ? `${p.classifier.longBeepMs}${a.longEstimated ? ' (estimate)' : ''}` : '—',
      },
      { name: 'Pattern ends after (ms)', measured: m?.maxGapMs != null ? `longest gap ${m.maxGapMs}` : '—', current: `${audio.classifier.patternEndMs}`, proposed: p ? `${p.classifier.patternEndMs}` : '—' },
    )
  }
  if (t) {
    rows.push(
      { name: 'Tone length (ms)', measured: t.shortestReliableMs ? `shortest reliable ${t.shortestReliableMs}` : '—', current: `${audio.toneMs}`, proposed: t.toneMs ? `${t.toneMs}` : '—' },
      { name: 'Gap between tones (ms)', measured: '—', current: `${audio.gapMs}`, proposed: t.gapMs ? `${t.gapMs}` : '—' },
    )
  }
  const checks = a?.verification.length ? a.verification : (a?.currentVerification ?? [])

  return (
    <>
      {a?.refusal && <p className="notice error">{a.refusal}</p>}
      {rows.length > 0 && (
        <table aria-label="Calibration results">
          <thead>
            <tr>
              <th>Setting</th>
              <th>Measured</th>
              <th>Current</th>
              <th>Proposed</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.name}>
                <td>{r.name}</td>
                <td>{r.measured}</td>
                <td className="mono">{r.current}</td>
                <td className={`mono ${r.proposed !== '—' && r.proposed !== r.current ? 'changed' : ''}`}>{r.proposed}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {checks.length > 0 && (
        <>
          <h3>Check: replaying the recording through the detector</h3>
          <table aria-label="Verification">
            <thead>
              <tr>
                <th>What was sent</th>
                <th>Unit should sound</th>
                <th>Heard with current values</th>
                {a?.verification.length ? <th>Heard with proposed values</th> : null}
                <th>Result</th>
              </tr>
            </thead>
            <tbody>
              {checks.map((c) => {
                const before = a?.currentVerification.find((x) => x.id === c.id)
                return (
                  <tr key={c.id}>
                    <td>{c.label}</td>
                    <td>{c.expected ? describePattern(c.expected) : 'silence'}{c.documented ? '' : ' (assumed)'}</td>
                    <td>{before ? heardText(before.heard) : '—'}</td>
                    {a?.verification.length ? <td>{heardText(c.heard)}</td> : null}
                    <td><span className={`badge ${STATUS[c.status].cls}`}>{STATUS[c.status].text}</span></td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </>
      )}

      {t && t.lengths.length > 0 && (
        <>
          <h3>Tone timing trials</h3>
          <table aria-label="Tone timing">
            <thead>
              <tr>
                <th>Tone and gap (ms)</th>
                <th>Acknowledged</th>
              </tr>
            </thead>
            <tbody>
              {t.lengths.map((l) => (
                <tr key={l.toneMs}>
                  <td className="mono">{l.toneMs}</td>
                  <td><span className={`badge ${l.passed === l.total ? 'yes' : l.passed === 0 ? 'no' : 'unverified'}`}>{l.passed} of {l.total}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      {t && <p className={`notice ${t.ok ? '' : 'warning'}`}>{t.message}</p>}

      {[...(n?.warnings ?? []), ...(a?.warnings ?? [])].map((w) => (
        <p key={w} className="notice warning">{w}</p>
      ))}
      {a && a.notes.length > 0 && (
        <details>
          <summary>Findings ({a.notes.length})</summary>
          <ul>{a.notes.map((x) => <li key={x}>{x}</li>)}</ul>
        </details>
      )}
    </>
  )
}

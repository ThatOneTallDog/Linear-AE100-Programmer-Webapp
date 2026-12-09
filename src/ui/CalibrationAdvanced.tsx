import { useState } from 'react'
import { DEFAULT_CLASSIFIER, DEFAULT_TONE_DETECTOR } from '../audio/beepClassifier'
import { type AudioProfile, DEFAULT_AUDIO_PROFILE, normalizeAudioProfile } from '../audio/profile'

interface Props {
  audio: AudioProfile
  setAudio: (update: (a: AudioProfile) => AudioProfile) => void
  disabled?: boolean
}

type Draft = Record<'bandLo' | 'bandHi' | 'minPeakDb' | 'minProminenceDb' | 'minBeepMs' | 'longBeepMs' | 'patternEndMs', number>

const FIELDS: { key: keyof Draft; label: string; min: number; max: number; hint: string }[] = [
  { key: 'bandLo', label: 'Band from (Hz)', min: 100, max: 3900, hint: 'Lowest frequency inspected for a beep.' },
  { key: 'bandHi', label: 'Band to (Hz)', min: 200, max: 4000, hint: 'Highest frequency inspected for a beep.' },
  { key: 'minPeakDb', label: 'Minimum peak level (dBFS)', min: -120, max: 0, hint: 'Quieter peaks are not a beep.' },
  { key: 'minProminenceDb', label: 'Minimum prominence (dB)', min: 1, max: 80, hint: 'How far the peak must stand above the band average.' },
  { key: 'minBeepMs', label: 'Shortest beep counted (ms)', min: 10, max: 500, hint: 'Shorter bursts are ignored as clicks.' },
  { key: 'longBeepMs', label: 'Long beep from (ms)', min: 50, max: 5000, hint: 'Beeps at least this long are "long".' },
  { key: 'patternEndMs', label: 'Pattern ends after (ms)', min: 100, max: 5000, hint: 'Silence that ends a pattern of beeps.' },
]

const draftOf = (a: AudioProfile): Draft => ({
  bandLo: a.detector.bandHz[0],
  bandHi: a.detector.bandHz[1],
  minPeakDb: a.detector.minPeakDb,
  minProminenceDb: a.detector.minProminenceDb,
  minBeepMs: a.classifier.minBeepMs,
  longBeepMs: a.classifier.longBeepMs,
  patternEndMs: a.classifier.patternEndMs,
})

/**
 * Hand-edit the beep detection values (saved with `source: 'manual'`) or go back to the defaults.
 * Remount it (key) when the saved values change so the form shows them.
 */
export function CalibrationAdvanced({ audio, setAudio, disabled }: Props) {
  const [draft, setDraft] = useState<Draft>(() => draftOf(audio))
  const changed = JSON.stringify(draft) !== JSON.stringify(draftOf(audio))
  const invalid = draft.bandLo >= draft.bandHi || draft.longBeepMs <= draft.minBeepMs || Object.values(draft).some((v) => !Number.isFinite(v))

  const save = () =>
    setAudio((a) =>
      normalizeAudioProfile({
        ...a,
        detector: { bandHz: [draft.bandLo, draft.bandHi], minPeakDb: draft.minPeakDb, minProminenceDb: draft.minProminenceDb },
        classifier: { minBeepMs: draft.minBeepMs, longBeepMs: draft.longBeepMs, patternEndMs: draft.patternEndMs },
        calibration: { at: new Date().toISOString(), source: 'manual', notes: ['Beep detection values edited by hand'] },
      }),
    )
  const reset = () => {
    if (!confirm('Reset beep detection, tone length and gap to the built-in defaults? Devices and volume are kept.')) return
    setAudio((a) => ({
      ...a,
      toneMs: DEFAULT_AUDIO_PROFILE.toneMs,
      gapMs: DEFAULT_AUDIO_PROFILE.gapMs,
      classifier: { ...DEFAULT_CLASSIFIER },
      detector: { ...DEFAULT_TONE_DETECTOR, bandHz: [...DEFAULT_TONE_DETECTOR.bandHz] },
      calibration: null,
    }))
  }

  return (
    <details className="panel">
      <summary>Advanced: edit the detection values by hand</summary>
      <p className="hint">
        For use when auto-calibration cannot run. Tone length and gap are under Audio setup above.
        {audio.calibration && ` Saved values: ${audio.calibration.source === 'auto' ? 'auto-calibrated' : 'edited by hand'} ${new Date(audio.calibration.at).toLocaleString()}.`}
      </p>
      <fieldset disabled={disabled} className="form">
        {FIELDS.map((f) => (
          <label key={f.key} title={f.hint}>
            {f.label}
            <input type="number" min={f.min} max={f.max} value={draft[f.key]} onChange={(e) => setDraft((d) => ({ ...d, [f.key]: Number(e.target.value) }))} />
          </label>
        ))}
      </fieldset>
      {invalid && <p className="notice error">The band must run from low to high, and a long beep must be longer than the shortest beep counted.</p>}
      <div className="row">
        <button disabled={disabled || !changed || invalid} onClick={save}>Save these values for this site</button>
        <button disabled={disabled || !changed} onClick={() => setDraft(draftOf(audio))}>Undo edits</button>
        <button className="link" disabled={disabled} onClick={reset}>Reset to defaults</button>
      </div>
      {audio.calibration && audio.calibration.notes.length > 0 && (
        <>
          <p className="hint">Notes saved with these values:</p>
          <ul className="hint">{audio.calibration.notes.map((x) => <li key={x}>{x}</li>)}</ul>
        </>
      )}
    </details>
  )
}

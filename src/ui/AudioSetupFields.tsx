import { useEffect, useState } from 'react'
import { AudioTransport, listAudioDevices } from '../audio/audioTransport'
import type { AudioProfile } from '../audio/profile'

interface Props {
  audio: AudioProfile
  setAudio: (update: (a: AudioProfile) => AudioProfile) => void
  /** Show the microphone picker (verify mode, calibration). */
  listen: boolean
  disabled?: boolean
}

/** Output/input device, tone timing and volume. Bound to the active site's saved audio profile. */
export function AudioSetupFields({ audio, setAudio, listen, disabled }: Props) {
  const [devices, setDevices] = useState<{ inputs: MediaDeviceInfo[]; outputs: MediaDeviceInfo[] }>({ inputs: [], outputs: [] })

  const refresh = async () => {
    try {
      setDevices(await listAudioDevices())
    } catch {
      // No media devices API (insecure origin or unsupported browser).
    }
  }
  useEffect(() => {
    void refresh()
    const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined
    md?.addEventListener?.('devicechange', refresh)
    return () => md?.removeEventListener?.('devicechange', refresh)
  }, [])

  const set = <K extends keyof AudioProfile>(key: K, value: AudioProfile[K]) => setAudio((a) => ({ ...a, [key]: value }))
  // Labels are only visible once the page has microphone permission; until then a saved id may look missing.
  const labelled = (list: MediaDeviceInfo[]) => list.some((d) => d.label)
  const missing = (id: string, list: MediaDeviceInfo[]) => id !== '' && labelled(list) && !list.some((d) => d.deviceId === id)

  return (
    <div className="form">
      <label>
        Play tones through
        <select value={audio.outputDeviceId} onChange={(e) => set('outputDeviceId', e.target.value)} disabled={disabled || !AudioTransport.outputSelectionSupported}>
          <option value="">System default output</option>
          {missing(audio.outputDeviceId, devices.outputs) && <option value={audio.outputDeviceId}>Saved device (not connected)</option>}
          {devices.outputs.map((o) => (
            <option key={o.deviceId} value={o.deviceId}>{o.label || 'Output device'}</option>
          ))}
        </select>
      </label>
      {listen && (
        <label>
          Listen for beeps on
          <select value={audio.inputDeviceId} onChange={(e) => set('inputDeviceId', e.target.value)} disabled={disabled}>
            <option value="">System default microphone</option>
            {missing(audio.inputDeviceId, devices.inputs) && <option value={audio.inputDeviceId}>Saved device (not connected)</option>}
            {devices.inputs.map((o) => (
              <option key={o.deviceId} value={o.deviceId}>{o.label || 'Input device'}</option>
            ))}
          </select>
        </label>
      )}
      <label>
        Tone length (ms)
        <input type="number" min={40} max={1000} value={audio.toneMs} disabled={disabled} onChange={(e) => set('toneMs', Number(e.target.value))} />
      </label>
      <label>
        Gap between tones (ms)
        <input type="number" min={40} max={2000} value={audio.gapMs} disabled={disabled} onChange={(e) => set('gapMs', Number(e.target.value))} />
      </label>
      <label>
        Tone volume
        <input type="range" min={0.05} max={1} step={0.05} value={audio.level} disabled={disabled} onChange={(e) => set('level', Number(e.target.value))} />
      </label>
      <button className="link" type="button" onClick={() => void refresh()}>Refresh device list</button>
      {(missing(audio.outputDeviceId, devices.outputs) || (listen && missing(audio.inputDeviceId, devices.inputs))) && (
        <p className="hint">A saved device is not connected. Connect it, or choose another device.</p>
      )}
      {!AudioTransport.outputSelectionSupported && <p className="hint">This browser cannot choose an output device; tones play on the system default.</p>}
      <p className="hint">These settings are saved for this site{audio.calibration ? `; calibrated ${new Date(audio.calibration.at).toLocaleString()}` : '; beep detection is not calibrated yet (Calibrate tab)'}.</p>
    </div>
  )
}

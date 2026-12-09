import { useState } from 'react'
import { playTestTone } from '../audio/audioTransport'
import type { AudioProfile } from '../audio/profile'
import { pageCapabilities, useMediaAccess } from './useMediaAccess'

/**
 * Plays a short plain tone through the site's chosen output at the site's level, so the user can
 * confirm by ear where the tones go. Browsers have no speaker permission to check; this is the check.
 */
export function TestToneButton({ audio, disabled }: { audio: Pick<AudioProfile, 'outputDeviceId' | 'level'>; disabled?: boolean }) {
  const caps = pageCapabilities()
  const media = useMediaAccess()
  const [playing, setPlaying] = useState(false)
  const [result, setResult] = useState<string | null>(null)

  const chosen = caps.setSinkId ? audio.outputDeviceId : ''
  const where = chosen
    ? `“${media.state.devices?.outputs.find((o) => o.deviceId === chosen)?.label || 'the output saved for this site'}”`
    : 'the system default output'

  const play = async () => {
    setPlaying(true)
    setResult(null)
    try {
      await playTestTone({ outputDeviceId: chosen || undefined, level: audio.level })
      setResult(`Played a short tone on ${where}. Heard nothing? Check the volume and the output device.`)
    } catch (e) {
      const name = e instanceof Error || e instanceof DOMException ? e.name : ''
      setResult(
        name === 'NotFoundError'
          ? 'Could not play the test tone: the output saved for this site is not connected.'
          : `Could not play the test tone: ${e instanceof Error ? e.message : String(e)}`,
      )
    } finally {
      setPlaying(false)
    }
  }

  return (
    <>
      <button type="button" onClick={() => void play()} disabled={disabled || playing || !caps.webAudio}>
        {playing ? 'Playing…' : 'Play test tone'}
      </button>
      {result && <span className="hint" role="status">{result}</span>}
    </>
  )
}

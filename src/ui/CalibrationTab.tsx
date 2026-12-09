import type { AudioProfile } from '../audio/profile'
import type { Project } from '../core/model/types'
import { AudioSetupFields } from './AudioSetupFields'

interface Props {
  project: Project
  audio: AudioProfile
  setAudio: (update: (a: AudioProfile) => AudioProfile) => void
  /** Told whether a calibration run is in progress. */
  onBusyChange?: (busy: boolean) => void
}

/** Placeholder: auto-calibration of beep detection and tone timing is built here. */
export function CalibrationTab({ audio, setAudio }: Props) {
  return (
    <>
      <h2>Audio setup</h2>
      <AudioSetupFields audio={audio} setAudio={setAudio} listen />
    </>
  )
}

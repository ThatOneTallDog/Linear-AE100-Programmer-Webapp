import { useSyncExternalStore } from 'react'
import { type Capabilities, detectCapabilities } from './compat'
import { MediaAccess, type MediaAccessState, type MicStatus, type PermissionsLike, micStatus } from './mediaAccess'

/**
 * Browser wiring for compat.ts and mediaAccess.ts. One monitor per page, shared by the status banners,
 * the audio setup fields and the Program tab, so a grant anywhere refreshes the device lists everywhere.
 */

let pageCaps: Capabilities | null = null

/** What this browser and page can do. Detected once per page load. */
export function pageCapabilities(): Capabilities {
  pageCaps ??= detectCapabilities(window)
  return pageCaps
}

let pageMedia: { monitor: MediaAccess; stop: () => void } | null = null

function mediaAccess(): MediaAccess {
  if (!pageMedia) {
    // mediaDevices is undefined on an insecure page.
    const md = navigator.mediaDevices ?? null
    const permissions = typeof navigator.permissions?.query === 'function' ? (navigator.permissions as PermissionsLike) : null
    const monitor = new MediaAccess({ mediaDevices: md, permissions })
    monitor.start()
    // Back from the browser's site settings: not every browser fires the permission's change event.
    const onVisible = () => {
      if (document.visibilityState === 'visible') void monitor.recheck()
    }
    document.addEventListener('visibilitychange', onVisible)
    pageMedia = {
      monitor,
      stop: () => {
        document.removeEventListener('visibilitychange', onVisible)
        monitor.dispose()
      },
    }
  }
  return pageMedia.monitor
}

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    pageMedia?.stop()
    pageMedia = null
  })
}

export interface MediaAccessView {
  state: MediaAccessState
  mic: MicStatus
  /** List the devices again. */
  refresh: () => Promise<void>
  /** Ask for the microphone (from a click only) and release it at once. */
  requestMic: () => Promise<void>
}

export function useMediaAccess(): MediaAccessView {
  const monitor = mediaAccess()
  const state = useSyncExternalStore(monitor.subscribe, monitor.getState)
  return { state, mic: micStatus(state), refresh: monitor.refresh, requestMic: monitor.requestMic }
}

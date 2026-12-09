import { useEffect, useMemo, useState } from 'react'
import type { AudioProfile } from '../audio/profile'
import { type Finding, type Severity, assessCompatibility, sortFindings } from './compat'
import { type KeyValueStore, canDismiss, loadDismissed, pruneDismissed, saveDismissed, visibleFindings } from './dismissals'
import { assessMedia } from './mediaAccess'
import { TestToneButton } from './TestToneButton'
import { type MediaAccessView, pageCapabilities, useMediaAccess } from './useMediaAccess'

const LABEL: Record<Severity, string> = { blocking: 'Blocking', limited: 'Limited', info: 'Info' }
const NOTICE: Record<Severity, string> = { blocking: 'error', limited: 'warning', info: 'info' }
const BADGE: Record<Severity, string> = { blocking: 'no', limited: 'unverified', info: 'info' }

/** Dismissals go to their own key (dismissals.ts), never the app's store, so read-only tabs may write it. */
function dismissalStorage(): KeyValueStore | null {
  try {
    return pageCapabilities().localStorage ? localStorage : null
  } catch {
    return null
  }
}

interface Props {
  /** The active site's audio setup: its saved devices and tone level. */
  audio: AudioProfile
  /** A session is running: no test tone into the call. */
  busy: boolean
}

/**
 * What this browser cannot do and which permissions or devices are missing, at the top of the page.
 * Blocking first, then limited, then info. Blocking findings cannot be dismissed.
 */
export function StatusBanners({ audio, busy }: Props) {
  const caps = pageCapabilities()
  const media = useMediaAccess()
  const { outputDeviceId, inputDeviceId } = audio
  const findings = useMemo(
    () => sortFindings([...assessCompatibility(caps), ...assessMedia(media.state, caps, { outputDeviceId, inputDeviceId })]),
    [caps, media.state, outputDeviceId, inputDeviceId],
  )
  const [storage] = useState(dismissalStorage)
  const [dismissed, setDismissed] = useState(() => loadDismissed(storage))

  // Once the checks have settled, forget dismissals of findings that went away, so they show if they come back.
  useEffect(() => {
    if (!media.state.settled) return
    const next = pruneDismissed(dismissed, findings.map((f) => f.id))
    if (next === dismissed) return
    setDismissed(next)
    saveDismissed(storage, next)
  }, [media.state.settled, findings, dismissed, storage])

  const dismiss = (id: string) => {
    const next = new Set(dismissed).add(id)
    setDismissed(next)
    saveDismissed(storage, next)
  }

  const shown = visibleFindings(findings, dismissed)
  if (shown.length === 0) return null
  return (
    <section className="banners" aria-label="Browser and device checks">
      {shown.map((f) => (
        <Banner key={f.id} finding={f} media={media} audio={audio} busy={busy} onDismiss={() => dismiss(f.id)} />
      ))}
    </section>
  )
}

function Banner({ finding: f, media, audio, busy, onDismiss }: { finding: Finding; media: MediaAccessView; audio: AudioProfile; busy: boolean; onDismiss: () => void }) {
  const [open, setOpen] = useState(false)
  const detailsId = `banner-${f.id}-details`
  const requesting = media.state.requesting
  return (
    <div className={`notice ${NOTICE[f.severity]} banner`} role={f.severity === 'blocking' ? 'alert' : 'status'} data-finding={f.id}>
      <div className="banner-line">
        <span className={`badge ${BADGE[f.severity]}`}>{LABEL[f.severity]}</span>
        <span className="banner-message">{f.message}</span>
        {f.action === 'allow-mic' && (
          <button type="button" className="primary" onClick={() => void media.requestMic()} disabled={requesting}>
            {requesting ? 'Waiting for the browser…' : 'Allow microphone'}
          </button>
        )}
        {f.action === 'retry-mic' && (
          <button type="button" onClick={() => void media.requestMic()} disabled={requesting}>
            {requesting ? 'Waiting for the browser…' : 'Try again'}
          </button>
        )}
        {f.action === 'test-tone' && <TestToneButton audio={audio} disabled={busy} />}
        <button type="button" className="link" aria-expanded={open} aria-controls={detailsId} onClick={() => setOpen((o) => !o)}>
          Details
        </button>
        {canDismiss(f) && (
          <button type="button" className="link" aria-label={`Dismiss: ${f.message}`} onClick={onDismiss}>
            Dismiss
          </button>
        )}
      </div>
      {open && (
        <div id={detailsId} className="banner-details">
          <p>{f.fix}</p>
          <p>
            <strong>Still works:</strong> {f.stillWorks}
          </p>
        </div>
      )}
    </div>
  )
}

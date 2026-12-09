import type { SessionMode, SessionRecord } from '../core/model/types'

interface Props {
  session: SessionRecord
  /** Operations in the current plan, or null when roster errors block planning. */
  remaining: number | null
  uncertain: { entries: number; settings: number }
  /** Runs the current plan in the session's mode, or points at the empty password field. */
  onResume: () => void
  onDismiss: () => void
}

const MODE: Record<SessionMode, string> = { verify: 'speaker + microphone', blind: 'speaker only', guided: 'guided' }

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** Reports a session that did not finish (stopped, failed, or cut short by closing the page) and offers to resume it. */
export function ResumeBanner({ session, remaining, uncertain, onResume, onDismiss }: Props) {
  const started = `started ${new Date(session.startedAt).toLocaleString()}, ${MODE[session.mode] ?? session.mode}`
  const ended = session.status === 'running' ? 'was cut short (the page was closed or reloaded)' : session.status === 'failed' ? 'failed' : 'stopped'

  if (session.kind === 'tool') {
    const fate =
      session.completed >= session.total
        ? 'The command itself was acknowledged.'
        : session.inFlight === session.title
          ? 'It may or may not have reached the unit; check the unit before running it again.'
          : 'The command itself was not sent.'
    return (
      <div className="notice warning" role="region" aria-label="Interrupted session">
        <p>
          The last command, “{session.title}” ({started}), {ended}
          {session.inFlight && session.inFlight !== session.title ? ` during “${session.inFlight}”` : ''}. {fate}
        </p>
        <div className="row">
          <button onClick={onDismiss}>Dismiss</button>
        </div>
      </div>
    )
  }

  const clearing = [
    uncertain.entries > 0 && `${plural(uncertain.entries, 'entry whose state is uncertain', 'entries whose state is uncertain')} will be cleared and, where the roster still has ${uncertain.entries === 1 ? 'it' : 'them'}, re-sent`,
    uncertain.settings > 0 && `${plural(uncertain.settings, 'uncertain setting', 'uncertain settings')} will be re-sent`,
  ].filter(Boolean)
  const resumable = remaining !== null && remaining > 0

  return (
    <div className="notice warning" role="region" aria-label="Interrupted session">
      <p>
        The last session ({started}) {ended} after {session.completed} of {plural(session.total, 'change', 'changes')}.
        {session.inFlight && ` It was interrupted during “${session.inFlight}”, which may or may not have reached the unit.`}{' '}
        {remaining === null
          ? 'Fix the errors on the Roster and Options tabs, then resume.'
          : remaining === 0
            ? 'Nothing remains to be sent.'
            : `${plural(remaining, 'change remains', 'changes remain')}${clearing.length ? `; ${clearing.join('; ')}` : ''}.`}
      </p>
      {resumable && <p>Call the unit again (hang up first if the call is still open), enter the master password and press Resume.</p>}
      <div className="row">
        {resumable && (
          <button className="primary" onClick={onResume}>
            Resume ({MODE[session.mode] ?? session.mode})
          </button>
        )}
        <button onClick={onDismiss}>Dismiss</button>
      </div>
    </div>
  )
}

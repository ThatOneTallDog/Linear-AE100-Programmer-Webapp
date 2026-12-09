/**
 * Microphone permission and audio devices, watched for the page's lifetime.
 *
 * Browsers have no speaker permission, so for output this only reports what can actually go wrong:
 * the saved output device is not connected, the browser does not name outputs until the microphone is
 * allowed (Chromium), or no output is listed at all.
 *
 * The microphone is never requested on load: `requestMic` runs only from the user's click, and stops
 * the tracks at once. On load the permission is queried (where the Permissions API knows
 * "microphone") and devices are listed; both are re-read on `devicechange`, on the permission's
 * `change` event, and after a request.
 *
 * No React and no browser globals: the media devices and permissions are injected, so this is unit
 * tested in node with fakes. `useMediaAccess.ts` wires it to the browser.
 */
import type { Capabilities, Finding } from './compat'

/** From the Permissions API. 'unknown': the browser cannot say (no API, or it does not know "microphone"). */
export type PermissionValue = 'granted' | 'prompt' | 'denied' | 'unknown'

/** What went wrong when the microphone was last requested. */
export type MicProblemKind = 'denied' | 'not-found' | 'in-use' | 'other'

/** What the banners and the Program tab act on. */
export type MicStatus = 'granted' | 'prompt' | 'unknown' | 'denied' | 'not-found' | 'in-use' | 'error'

export interface DeviceSummary {
  deviceId: string
  /** Empty until the page may see device names (microphone permission, in most browsers). */
  label: string
}

export interface MediaAccessState {
  /** The permission has been queried (or cannot be) and the devices listed once. Until then, show nothing. */
  settled: boolean
  permission: PermissionValue
  /** A request in this page succeeded (browsers that cannot report the permission). */
  grantedHere: boolean
  /** The last request failed. Cleared by a successful request; see `micStatus` for when it still counts. */
  problem: { kind: MicProblemKind; message: string } | null
  /** null: not listed yet, or this browser cannot list devices. */
  devices: { inputs: DeviceSummary[]; outputs: DeviceSummary[] } | null
  /** The user pressed Allow and the browser has not answered yet. */
  requesting: boolean
}

// The parts of the browser APIs used here.
export interface MediaDevicesLike {
  enumerateDevices?(): Promise<ArrayLike<{ kind: string; deviceId: string; label: string }>>
  getUserMedia?(constraints: { audio: true }): Promise<{ getTracks(): ArrayLike<{ stop(): void }> }>
  addEventListener?(type: 'devicechange', listener: () => void): void
  removeEventListener?(type: 'devicechange', listener: () => void): void
}
export interface PermissionStatusLike {
  readonly state: string
  addEventListener?(type: 'change', listener: () => void): void
  removeEventListener?(type: 'change', listener: () => void): void
}
export interface PermissionsLike {
  query(descriptor: { name: string }): Promise<PermissionStatusLike>
}

export interface MediaAccessDeps {
  /** null: no mediaDevices (insecure page, old browser). */
  mediaDevices: MediaDevicesLike | null
  /** null: no Permissions API. */
  permissions: PermissionsLike | null
}

const errorName = (e: unknown): string => (typeof e === 'object' && e !== null && typeof (e as { name?: unknown }).name === 'string' ? (e as { name: string }).name : '')
const errorMessage = (e: unknown): string => (e instanceof Error || (typeof e === 'object' && e !== null && 'message' in e) ? String((e as { message: unknown }).message) : String(e))

/** getUserMedia's error names, including the older Chromium and Firefox ones. */
export function classifyMediaError(e: unknown): MicProblemKind {
  switch (errorName(e)) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
    case 'SecurityError':
      return 'denied'
    case 'NotFoundError':
    case 'DevicesNotFoundError':
    case 'OverconstrainedError':
      return 'not-found'
    case 'NotReadableError':
    case 'TrackStartError':
    case 'AbortError':
      return 'in-use'
    default:
      return 'other'
  }
}

const normalizePermission = (state: string): PermissionValue => (state === 'granted' || state === 'prompt' || state === 'denied' ? state : 'unknown')

export const initialMediaState = (): MediaAccessState => ({
  settled: false,
  permission: 'unknown',
  grantedHere: false,
  problem: null,
  devices: null,
  requesting: false,
})

/**
 * Where it matters, the worst first: a blocked permission; no microphone (the request said so, or the
 * device list has none while the browser is listing devices); a refused or failed request; granted
 * (by the permission, by a request in this page, or because device names are visible, which browsers
 * allow only after a grant); otherwise the permission as the browser reports it.
 */
export function micStatus(s: MediaAccessState): MicStatus {
  if (s.permission === 'denied') return 'denied'
  const d = s.devices
  // Before permission a browser may list nothing at all; an empty list then proves nothing.
  const noneListed = d !== null && d.inputs.length === 0 && (s.permission === 'granted' || s.grantedHere || d.outputs.length > 0)
  if (s.problem?.kind === 'not-found' || noneListed) return 'not-found'
  if (s.problem?.kind === 'denied' && s.permission !== 'granted') return 'denied'
  if (s.problem?.kind === 'in-use') return 'in-use'
  if (s.problem?.kind === 'other') return 'error'
  if (s.permission === 'granted' || s.grantedHere || (d?.inputs.some((i) => i.label) ?? false)) return 'granted'
  return s.permission
}

/** The site's saved device choices (AudioProfile). '' = system default. */
export interface SavedDevices {
  outputDeviceId: string
  inputDeviceId: string
}

const missing = (id: string, list: DeviceSummary[]): boolean => id !== '' && list.some((d) => d.label) && !list.some((d) => d.deviceId === id)

/** Microphone and speaker findings. Gaps that `assessCompatibility` reports (insecure page, no Web Audio) are not repeated. */
export function assessMedia(s: MediaAccessState, c: Capabilities, saved: SavedDevices): Finding[] {
  if (!s.settled || !c.secureContext || !c.webAudio) return []
  const findings: Finding[] = []
  const d = s.devices
  const mic = micStatus(s)
  // Chromium lists outputs without names (and only the default) until the microphone is allowed.
  const outputsUnnamed = c.setSinkId && d !== null && d.outputs.length > 0 && !d.outputs.some((o) => o.label) && mic !== 'granted'
  const outputNote = outputsUnnamed
    ? ' Until then this browser does not name your speakers and virtual cables, so the tones can only go to the system default output: allow the microphone to choose a speaker or virtual cable.'
    : ''
  const withoutMic = 'Speaker only and guided modes, and the simulator.'

  if (c.getUserMedia) {
    if (mic === 'prompt' || mic === 'unknown') {
      findings.push({
        id: 'mic-prompt',
        severity: 'info',
        message: outputsUnnamed
          ? "Allow microphone access so the app can hear the unit's beeps and you can choose a speaker or virtual cable."
          : "Allow microphone access so the app can hear the unit's beeps.",
        fix: `Press Allow microphone, then choose Allow when the browser asks. Speaker + microphone mode and Calibrate listen to the call through the microphone (or a virtual audio cable); the app asks only when you press the button.${outputNote}`,
        stillWorks: withoutMic,
        action: 'allow-mic',
      })
    } else if (mic === 'denied') {
      findings.push({
        id: 'mic-denied',
        severity: 'limited',
        message: 'Microphone access is blocked for this site, so Speaker + microphone mode and Calibrate cannot listen.',
        fix: `Click the icon at the left of the address bar (or open this site's settings in the browser), set Microphone to Allow, then press Try again; reload if the browser asks. If the browser asked and the question was closed, Try again asks once more.${outputNote}`,
        stillWorks: withoutMic,
        action: 'retry-mic',
      })
    } else if (mic === 'not-found') {
      findings.push({
        id: 'mic-not-found',
        severity: 'limited',
        message: 'No microphone found, so Speaker + microphone mode and Calibrate cannot listen.',
        fix: "Connect a microphone, or the virtual audio cable that carries the call's sound, then press Try again. If one is connected, check that your computer's privacy settings let the browser use it.",
        stillWorks: withoutMic,
        action: 'retry-mic',
      })
    } else if (mic === 'in-use') {
      findings.push({
        id: 'mic-in-use',
        severity: 'limited',
        message: 'The microphone is in use by another app or could not be started.',
        fix: 'Close other apps or tabs that hold the microphone (some dialers take it exclusively), or choose another input under Audio setup on the Calibrate tab, then press Try again.',
        stillWorks: withoutMic,
        action: 'retry-mic',
      })
    } else if (mic === 'error') {
      findings.push({
        id: 'mic-error',
        severity: 'limited',
        message: `The microphone could not be opened${s.problem?.message ? `: ${s.problem.message}` : '.'}`,
        fix: 'Check the microphone in your computer\'s sound settings, then press Try again.',
        stillWorks: withoutMic,
        action: 'retry-mic',
      })
    }
  }

  // Outputs: only where the browser lists them (it can choose one, i.e. Chromium today).
  if (c.setSinkId && d !== null && d.outputs.length === 0) {
    findings.push({
      id: 'no-output',
      severity: 'limited',
      message: 'No speaker or audio output found, so the tones cannot be played.',
      fix: 'Connect speakers, headphones or a virtual audio cable, or check the computer\'s sound settings. The list updates when a device is connected.',
      stillWorks: 'Guided mode and the simulator.',
    })
  }
  const outMissing = c.setSinkId && d !== null && missing(saved.outputDeviceId, d.outputs)
  const inMissing = c.getUserMedia && d !== null && missing(saved.inputDeviceId, d.inputs)
  if (outMissing || inMissing) {
    findings.push({
      id: 'saved-device-missing',
      severity: 'limited',
      message: outMissing && inMissing
        ? 'The speaker and microphone saved for this site are not connected.'
        : outMissing
          ? 'The speaker or virtual cable saved for this site is not connected.'
          : 'The microphone saved for this site is not connected.',
      fix: 'Connect it, or choose another device under Audio setup on the Program or Calibrate tab. Until then, a session that needs it stops with an error.',
      stillWorks: outMissing ? 'Guided mode and the simulator; other devices once chosen.' : 'Speaker only and guided modes, and the simulator; other devices once chosen.',
    })
  }
  return findings
}

/**
 * The live state, shaped for `useSyncExternalStore` like `TabSync`: `subscribe` and `getState` are
 * bound, and the state keeps its identity until it changes.
 */
export class MediaAccess {
  private state: MediaAccessState = initialMediaState()
  private readonly listeners = new Set<() => void>()
  private readonly deps: MediaAccessDeps
  private status: PermissionStatusLike | null = null
  private queried = false
  private listed = false
  /** Only the latest device listing is applied. */
  private listSeq = 0
  private started = false
  private disposed = false

  constructor(deps: MediaAccessDeps) {
    this.deps = deps
  }

  readonly getState = (): MediaAccessState => this.state

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Query the permission and list devices, and watch both. Never asks for the microphone. */
  start(): void {
    if (this.started || this.disposed) return
    this.started = true
    this.deps.mediaDevices?.addEventListener?.('devicechange', this.onDeviceChange)
    void this.recheck()
  }

  /** Read the permission and the devices again (e.g. the page became visible after a visit to site settings). */
  readonly recheck = async (): Promise<void> => {
    await Promise.all([this.queryPermission(), this.refresh()])
  }

  /** List the devices again. */
  readonly refresh = async (): Promise<void> => {
    const md = this.deps.mediaDevices
    if (this.disposed) return
    if (!md || typeof md.enumerateDevices !== 'function') {
      this.listed = true
      this.set({})
      return
    }
    const seq = ++this.listSeq
    let devices: MediaAccessState['devices'] | undefined
    try {
      const list = Array.from(await md.enumerateDevices())
      const pick = (kind: string): DeviceSummary[] => list.filter((x) => x.kind === kind).map((x) => ({ deviceId: x.deviceId, label: x.label }))
      devices = { inputs: pick('audioinput'), outputs: pick('audiooutput') }
    } catch {
      // Keep what was listed before.
    }
    if (this.disposed || seq !== this.listSeq) return
    this.listed = true
    if (!devices) return this.set({})
    // A microphone was connected since a request found none.
    const problem = this.state.problem?.kind === 'not-found' && devices.inputs.length > 0 ? null : this.state.problem
    this.set({ devices: sameDevices(this.state.devices, devices) ? this.state.devices : devices, problem })
  }

  /** The Allow / Try again button: ask for the microphone, release it at once, then check again. */
  readonly requestMic = async (): Promise<void> => {
    const md = this.deps.mediaDevices
    if (this.disposed || this.state.requesting || !md || typeof md.getUserMedia !== 'function') return
    this.set({ requesting: true })
    try {
      const stream = await md.getUserMedia({ audio: true })
      for (const track of Array.from(stream.getTracks())) track.stop()
      this.set({ requesting: false, grantedHere: true, problem: null })
    } catch (e) {
      this.set({ requesting: false, grantedHere: false, problem: { kind: classifyMediaError(e), message: errorMessage(e) } })
    }
    // Device names appear after a grant, and not every browser fires the permission's change event.
    await this.recheck()
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.deps.mediaDevices?.removeEventListener?.('devicechange', this.onDeviceChange)
    this.status?.removeEventListener?.('change', this.onPermissionChange)
    this.status = null
    this.listeners.clear()
  }

  // -------------------------------------------------------------------------

  private async queryPermission(): Promise<void> {
    const permissions = this.deps.permissions
    let value: PermissionValue = 'unknown'
    if (permissions) {
      try {
        const status = await permissions.query({ name: 'microphone' })
        if (this.disposed) return
        if (status !== this.status) {
          this.status?.removeEventListener?.('change', this.onPermissionChange)
          status.addEventListener?.('change', this.onPermissionChange)
          this.status = status
        }
        value = normalizePermission(status.state)
      } catch {
        // The browser's Permissions API does not know "microphone".
      }
    }
    if (this.disposed) return
    this.queried = true
    this.applyPermission(value)
  }

  private readonly onPermissionChange = (): void => {
    if (this.disposed || !this.status) return
    this.applyPermission(normalizePermission(this.status.state))
    // Device names appear (or disappear) with the permission.
    void this.refresh()
  }

  private applyPermission(permission: PermissionValue): void {
    const changed = permission !== this.state.permission
    this.set({
      permission,
      // A grant from this page's request no longer holds once the permission is reset or blocked. A
      // one-time grant leaves the permission at "prompt" (Firefox without "Remember"): that is no change.
      grantedHere: changed && (permission === 'prompt' || permission === 'denied') ? false : this.state.grantedHere,
      // A refusal is about the previous permission; other problems (no device, in use) are not.
      problem: changed && this.state.problem?.kind === 'denied' ? null : this.state.problem,
    })
  }

  private readonly onDeviceChange = (): void => {
    void this.refresh()
  }

  private set(patch: Partial<MediaAccessState>): void {
    const next: MediaAccessState = { ...this.state, ...patch, settled: this.queried && this.listed }
    const s = this.state
    const keys = Object.keys(next) as (keyof MediaAccessState)[]
    if (keys.every((k) => next[k] === s[k])) return
    this.state = next
    for (const listener of [...this.listeners]) listener()
  }
}

function sameDevices(a: MediaAccessState['devices'], b: MediaAccessState['devices']): boolean {
  if (!a || !b) return a === b
  const same = (x: DeviceSummary[], y: DeviceSummary[]) => x.length === y.length && x.every((d, i) => d.deviceId === y[i]!.deviceId && d.label === y[i]!.label)
  return same(a.inputs, b.inputs) && same(a.outputs, b.outputs)
}

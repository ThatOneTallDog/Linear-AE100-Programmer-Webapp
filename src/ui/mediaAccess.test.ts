import { describe, expect, test } from 'vitest'
import type { Capabilities } from './compat'
import {
  MediaAccess,
  type MediaAccessState,
  type MediaDevicesLike,
  type PermissionStatusLike,
  type PermissionsLike,
  assessMedia,
  classifyMediaError,
  initialMediaState,
  micStatus,
} from './mediaAccess'

// ---------------------------------------------------------------------------
// Fakes: a microphone permission and the media devices of one page.

class FakePermissionStatus implements PermissionStatusLike {
  state: string
  private readonly listeners = new Set<() => void>()
  constructor(state: string) {
    this.state = state
  }
  addEventListener(_type: 'change', l: () => void) {
    this.listeners.add(l)
  }
  removeEventListener(_type: 'change', l: () => void) {
    this.listeners.delete(l)
  }
  get listening() {
    return this.listeners.size
  }
  /** The user changed it in the browser's site settings, or answered a prompt. */
  change(state: string) {
    this.state = state
    for (const l of [...this.listeners]) l()
  }
}

class FakePermissions implements PermissionsLike {
  queries = 0
  readonly status: FakePermissionStatus
  private readonly knowsMicrophone: boolean
  constructor(status: FakePermissionStatus, knowsMicrophone = true) {
    this.status = status
    this.knowsMicrophone = knowsMicrophone
  }
  async query(d: { name: string }) {
    this.queries++
    if (!this.knowsMicrophone || d.name !== 'microphone') throw new TypeError(`'${d.name}' is not a valid value for enumeration PermissionName.`)
    return this.status
  }
}

type Dev = { kind: string; deviceId: string; label: string }

class FakeMediaDevices implements MediaDevicesLike {
  devices: Dev[]
  /** What the next getUserMedia does: grant (and reveal labels), or throw an error of this name. */
  next: 'grant' | string = 'grant'
  requests = 0
  stopped = 0
  private readonly listeners = new Set<() => void>()
  /** Revealed after a grant; until then every label is ''. */
  private named: boolean
  constructor(devices: Dev[], named = false) {
    this.devices = devices
    this.named = named
  }
  async enumerateDevices() {
    return this.devices.map((d) => ({ ...d, label: this.named ? d.label : '' }))
  }
  async getUserMedia(_c: { audio: true }) {
    this.requests++
    if (this.next !== 'grant') throw new DOMException(`fake ${this.next}`, this.next)
    this.named = true
    return { getTracks: () => [{ stop: () => void this.stopped++ }] }
  }
  addEventListener(_type: 'devicechange', l: () => void) {
    this.listeners.add(l)
  }
  removeEventListener(_type: 'devicechange', l: () => void) {
    this.listeners.delete(l)
  }
  get listening() {
    return this.listeners.size
  }
  plug(devices: Dev[]) {
    this.devices = devices
    for (const l of [...this.listeners]) l()
  }
}

const MIC: Dev = { kind: 'audioinput', deviceId: 'mic1', label: 'USB microphone' }
const SPEAKER: Dev = { kind: 'audiooutput', deviceId: 'spk1', label: 'Speakers' }
const CABLE: Dev = { kind: 'audiooutput', deviceId: 'cable', label: 'Virtual cable' }

const flush = () => new Promise<void>((r) => setTimeout(r, 0))

async function setup(opts: { permission?: string | null; knowsMicrophone?: boolean; devices?: Dev[]; named?: boolean; noMediaDevices?: boolean } = {}) {
  const status = new FakePermissionStatus(opts.permission ?? 'prompt')
  const permissions = opts.permission === null ? null : new FakePermissions(status, opts.knowsMicrophone ?? true)
  const media = new FakeMediaDevices(opts.devices ?? [MIC, SPEAKER, CABLE], opts.named ?? false)
  const monitor = new MediaAccess({ mediaDevices: opts.noMediaDevices ? null : media, permissions })
  monitor.start()
  await flush()
  return { monitor, status, permissions, media }
}

const caps = (patch: Partial<Capabilities> = {}): Capabilities => ({
  secureContext: true,
  localStorage: true,
  webAudio: true,
  getUserMedia: true,
  enumerateDevices: true,
  setSinkId: true,
  permissionsQuery: true,
  webLocks: true,
  broadcastChannel: true,
  browser: null,
  ...patch,
})
const NONE = { outputDeviceId: '', inputDeviceId: '' }
const ids = (s: MediaAccessState, c = caps(), saved = NONE) => assessMedia(s, c, saved).map((f) => f.id)

// ---------------------------------------------------------------------------

describe('MediaAccess: on load', () => {
  test('queries the permission and lists devices, never asks for the microphone, then is settled', async () => {
    const status = new FakePermissionStatus('prompt')
    const media = new FakeMediaDevices([MIC, SPEAKER])
    const monitor = new MediaAccess({ mediaDevices: media, permissions: new FakePermissions(status) })
    expect(monitor.getState().settled).toBe(false)
    monitor.start()
    await flush()
    const s = monitor.getState()
    expect(s).toMatchObject({ settled: true, permission: 'prompt', grantedHere: false, problem: null })
    expect(s.devices).toEqual({ inputs: [{ deviceId: 'mic1', label: '' }], outputs: [{ deviceId: 'spk1', label: '' }] })
    expect(media.requests).toBe(0)
    expect(status.listening).toBe(1)
    expect(media.listening).toBe(1)
  })

  test('nothing is reported before the checks settle', () => {
    expect(assessMedia(initialMediaState(), caps(), NONE)).toEqual([])
  })

  test('granted: no microphone banner', async () => {
    const { monitor } = await setup({ permission: 'granted', named: true })
    expect(micStatus(monitor.getState())).toBe('granted')
    expect(ids(monitor.getState())).toEqual([])
  })

  test('prompt: an info banner with Allow microphone, which also unlocks the choice of speaker in Chromium', async () => {
    const { monitor } = await setup()
    const [f] = assessMedia(monitor.getState(), caps(), NONE)
    expect(f).toMatchObject({ id: 'mic-prompt', severity: 'info', action: 'allow-mic' })
    expect(f!.message).toMatch(/hear the unit's beeps and you can choose a speaker or virtual cable/)
    expect(f!.fix).toMatch(/allow the microphone to choose a speaker or virtual cable/)
    // Without setSinkId the speaker cannot be chosen anyway, so the message does not promise it.
    expect(assessMedia(monitor.getState(), caps({ setSinkId: false }), NONE)[0]!.message).toBe("Allow microphone access so the app can hear the unit's beeps.")
  })

  test('no Permissions API, or one that does not know "microphone": unknown, shown like prompt', async () => {
    for (const opts of [{ permission: null }, { knowsMicrophone: false }]) {
      const { monitor } = await setup(opts)
      expect(monitor.getState().permission).toBe('unknown')
      expect(micStatus(monitor.getState())).toBe('unknown')
      expect(ids(monitor.getState())).toEqual(['mic-prompt'])
    }
  })

  test('device names visible without a permission answer (e.g. Firefox after a one-time grant) count as granted', async () => {
    const { monitor } = await setup({ permission: null, named: true })
    expect(micStatus(monitor.getState())).toBe('granted')
  })

  test('no mediaDevices (insecure page): settled with no devices, and the Allow button does nothing', async () => {
    const { monitor, media } = await setup({ noMediaDevices: true, permission: null })
    expect(monitor.getState()).toMatchObject({ settled: true, devices: null })
    await monitor.requestMic()
    expect(media.requests).toBe(0)
    // compat.ts reports the insecure page; nothing is repeated here.
    expect(assessMedia(monitor.getState(), caps({ secureContext: false, getUserMedia: false, setSinkId: false }), NONE)).toEqual([])
    expect(assessMedia(monitor.getState(), caps({ webAudio: false }), NONE)).toEqual([])
  })
})

describe('MediaAccess: the Allow button', () => {
  test('a grant stops the tracks at once, lists named devices and clears the banner', async () => {
    const { monitor, media, status } = await setup()
    const asked = monitor.requestMic()
    expect(monitor.getState().requesting).toBe(true)
    // A second click while the browser asks does not ask twice.
    await monitor.requestMic()
    status.change('granted')
    await asked
    await flush()
    expect(media.requests).toBe(1)
    expect(media.stopped).toBe(1)
    const s = monitor.getState()
    expect(s).toMatchObject({ requesting: false, grantedHere: true, permission: 'granted', problem: null })
    expect(s.devices!.outputs.map((o) => o.label)).toEqual(['Speakers', 'Virtual cable'])
    expect(ids(s)).toEqual([])
  })

  test('a grant in a browser without the permission query still counts', async () => {
    const { monitor } = await setup({ permission: null })
    await monitor.requestMic()
    expect(micStatus(monitor.getState())).toBe('granted')
  })

  test('a one-time grant that leaves the permission at "prompt" still counts after the recheck, until the permission changes', async () => {
    const { monitor, status } = await setup()
    await monitor.requestMic()
    expect(monitor.getState()).toMatchObject({ permission: 'prompt', grantedHere: true })
    await monitor.recheck()
    expect(monitor.getState().grantedHere).toBe(true)
    expect(micStatus(monitor.getState())).toBe('granted')
    // Blocked later: the earlier grant no longer counts.
    status.change('denied')
    await flush()
    expect(monitor.getState().grantedHere).toBe(false)
    expect(micStatus(monitor.getState())).toBe('denied')
  })

  test('blocked in site settings: denied, with Try again; the permission change is picked up without a reload', async () => {
    const { monitor, media, status } = await setup()
    media.next = 'NotAllowedError'
    status.change('denied')
    await flush()
    const [f] = assessMedia(monitor.getState(), caps(), NONE)
    expect(f).toMatchObject({ id: 'mic-denied', severity: 'limited', action: 'retry-mic' })
    expect(f!.fix).toMatch(/address bar/)
    expect(f!.stillWorks).toMatch(/Speaker only and guided/)
    // The user unblocks it: the browser fires change, devices are listed again with names.
    media.next = 'grant'
    await media.getUserMedia({ audio: true })
    status.change('granted')
    await flush()
    expect(micStatus(monitor.getState())).toBe('granted')
    expect(monitor.getState().devices!.inputs[0]!.label).toBe('USB microphone')
  })

  test('a dismissed prompt (refused, permission still "prompt") is shown as denied until a retry or a change', async () => {
    const { monitor, media, status } = await setup()
    media.next = 'NotAllowedError'
    await monitor.requestMic()
    expect(monitor.getState()).toMatchObject({ permission: 'prompt', problem: { kind: 'denied' } })
    expect(micStatus(monitor.getState())).toBe('denied')
    // The permission is reset in the browser: the refusal no longer applies.
    status.change('denied')
    status.change('prompt')
    await flush()
    expect(monitor.getState().problem).toBeNull()
    expect(micStatus(monitor.getState())).toBe('prompt')
  })

  test('no microphone: not-found, cleared when one is plugged in', async () => {
    const { monitor, media } = await setup({ devices: [SPEAKER] })
    // The list already shows outputs but no input: the browser is listing devices, so none is connected.
    expect(micStatus(monitor.getState())).toBe('not-found')
    media.next = 'NotFoundError'
    await monitor.requestMic()
    expect(ids(monitor.getState())).toEqual(['mic-not-found'])
    media.plug([MIC, SPEAKER])
    await flush()
    expect(monitor.getState().problem).toBeNull()
    expect(micStatus(monitor.getState())).toBe('prompt')
  })

  test('an empty list before permission proves nothing (Safari lists nothing until a grant)', async () => {
    const { monitor } = await setup({ devices: [] })
    expect(micStatus(monitor.getState())).toBe('prompt')
    expect(ids(monitor.getState(), caps({ setSinkId: false }))).toEqual(['mic-prompt'])
  })

  test('in use by another app: in-use, which a permission change to granted does not clear', async () => {
    const { monitor, media, status } = await setup()
    media.next = 'NotReadableError'
    await monitor.requestMic()
    status.change('granted')
    await flush()
    expect(micStatus(monitor.getState())).toBe('in-use')
    expect(ids(monitor.getState())).toEqual(['mic-in-use'])
    media.next = 'grant'
    await monitor.requestMic()
    expect(micStatus(monitor.getState())).toBe('granted')
  })

  test('any other failure is reported with the browser message', async () => {
    const { monitor, media } = await setup()
    media.next = 'WeirdError'
    await monitor.requestMic()
    const [f] = assessMedia(monitor.getState(), caps(), NONE)
    expect(f).toMatchObject({ id: 'mic-error', action: 'retry-mic' })
    expect(f!.message).toMatch(/fake WeirdError/)
  })
})

describe('classifyMediaError', () => {
  test('maps current and legacy error names', () => {
    const kind = (name: string) => classifyMediaError(new DOMException('x', name))
    expect(['NotAllowedError', 'PermissionDeniedError', 'SecurityError'].map(kind)).toEqual(['denied', 'denied', 'denied'])
    expect(['NotFoundError', 'DevicesNotFoundError', 'OverconstrainedError'].map(kind)).toEqual(['not-found', 'not-found', 'not-found'])
    expect(['NotReadableError', 'TrackStartError', 'AbortError'].map(kind)).toEqual(['in-use', 'in-use', 'in-use'])
    expect(kind('TypeError')).toBe('other')
    expect(classifyMediaError('string')).toBe('other')
  })
})

describe('speaker findings', () => {
  test('no output listed, where the browser lists outputs', async () => {
    const { monitor } = await setup({ devices: [MIC], permission: 'granted', named: true })
    expect(ids(monitor.getState())).toEqual(['no-output'])
    // Firefox and Safari do not list outputs for this page: an empty list means nothing there.
    expect(ids(monitor.getState(), caps({ setSinkId: false }))).toEqual([])
  })

  test('the saved output is not connected, once names are visible', async () => {
    const saved = { outputDeviceId: 'gone', inputDeviceId: '' }
    const { monitor } = await setup({ permission: 'granted', named: true })
    const [f] = assessMedia(monitor.getState(), caps(), saved)
    expect(f).toMatchObject({ id: 'saved-device-missing', severity: 'limited' })
    expect(f!.message).toMatch(/speaker or virtual cable saved for this site is not connected/)
    expect(f!.fix).toMatch(/stops with an error/)
    // Connected: nothing to say.
    expect(ids(monitor.getState(), caps(), { outputDeviceId: 'cable', inputDeviceId: '' })).toEqual([])
    // No setSinkId: the saved output is never used, so it cannot be missing.
    expect(ids(monitor.getState(), caps({ setSinkId: false }), saved)).toEqual([])
  })

  test('without names (no microphone permission yet) a saved id cannot be judged', async () => {
    const { monitor } = await setup()
    expect(ids(monitor.getState(), caps(), { outputDeviceId: 'gone', inputDeviceId: 'gone' })).toEqual(['mic-prompt'])
  })

  test('the saved microphone, or both, not connected', async () => {
    const { monitor } = await setup({ permission: 'granted', named: true })
    const one = assessMedia(monitor.getState(), caps(), { outputDeviceId: '', inputDeviceId: 'gone' })
    expect(one[0]!.message).toMatch(/microphone saved for this site/)
    const both = assessMedia(monitor.getState(), caps(), { outputDeviceId: 'gone', inputDeviceId: 'gone' })
    expect(both.map((f) => f.id)).toEqual(['saved-device-missing'])
    expect(both[0]!.message).toMatch(/speaker and microphone/)
  })
})

describe('MediaAccess: watching', () => {
  test('devicechange lists again; an unchanged list keeps the state object', async () => {
    const { monitor, media } = await setup({ permission: 'granted', named: true })
    const before = monitor.getState()
    let renders = 0
    monitor.subscribe(() => renders++)
    await monitor.refresh()
    expect(monitor.getState()).toBe(before)
    expect(renders).toBe(0)
    media.plug([MIC, SPEAKER])
    await flush()
    expect(monitor.getState().devices!.outputs.map((o) => o.deviceId)).toEqual(['spk1'])
    expect(renders).toBe(1)
  })

  test('recheck picks up a permission change the browser did not announce', async () => {
    const { monitor, status, permissions } = await setup()
    status.state = 'denied'
    await monitor.recheck()
    expect(permissions!.queries).toBe(2)
    expect(micStatus(monitor.getState())).toBe('denied')
  })

  test('dispose stops listening', async () => {
    const { monitor, media, status } = await setup()
    monitor.dispose()
    expect(media.listening).toBe(0)
    expect(status.listening).toBe(0)
    status.change('granted')
    expect(monitor.getState().permission).toBe('prompt')
  })
})

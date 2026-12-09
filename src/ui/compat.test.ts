import { describe, expect, test } from 'vitest'
import { type Capabilities, type Finding, STORAGE_PROBE_KEY, assessCompatibility, browserName, detectCapabilities, modeUnavailability, sortFindings } from './compat'

// ---------------------------------------------------------------------------
// Fakes: the parts of `window` that are feature-detected.

class FakeStorage {
  readonly data = new Map<string, string>()
  getItem(k: string) {
    return this.data.get(k) ?? null
  }
  setItem(k: string, v: string) {
    this.data.set(k, v)
  }
  removeItem(k: string) {
    this.data.delete(k)
  }
}

const CHROME_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const FIREFOX_UA = 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0'
const SAFARI_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15'

function audioClasses(opts: { setSinkId?: boolean; floatSpectrum?: boolean } = {}) {
  class AudioContext {}
  class AnalyserNode {}
  if (opts.setSinkId ?? true) Object.assign(AudioContext.prototype, { setSinkId() {} })
  if (opts.floatSpectrum ?? true) Object.assign(AnalyserNode.prototype, { getFloatFrequencyData() {} })
  return { AudioContext, AnalyserNode }
}

/** A current Chromium on a secure page: everything present. */
function fullWindow(): Record<string, unknown> {
  return {
    isSecureContext: true,
    localStorage: new FakeStorage(),
    ...audioClasses(),
    BroadcastChannel: class {},
    navigator: {
      mediaDevices: { getUserMedia() {}, enumerateDevices() {} },
      permissions: { query() {} },
      locks: { request() {} },
      userAgent: CHROME_UA,
    },
  }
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
  browser: 'Chrome 131',
  ...patch,
})

const ids = (findings: Finding[]) => findings.map((f) => f.id)

// ---------------------------------------------------------------------------

describe('detectCapabilities', () => {
  test('a current Chromium on a secure page has everything', () => {
    expect(detectCapabilities(fullWindow())).toEqual(caps())
  })

  test('the storage probe is written and removed, and the app store key is never touched', () => {
    const storage = new FakeStorage()
    const writes: string[] = []
    const spy = Object.assign(storage, {
      setItem(k: string, v: string) {
        writes.push(k)
        storage.data.set(k, v)
      },
    })
    expect(detectCapabilities({ ...fullWindow(), localStorage: spy }).localStorage).toBe(true)
    expect(writes).toEqual([STORAGE_PROBE_KEY])
    expect(storage.data.size).toBe(0)
  })

  test('storage is unusable when the getter throws (site data blocked) or a write throws (full, private mode)', () => {
    const blocked = fullWindow()
    Object.defineProperty(blocked, 'localStorage', {
      get() {
        throw new DOMException('The operation is insecure.', 'SecurityError')
      },
    })
    expect(detectCapabilities(blocked).localStorage).toBe(false)
    const full = { ...fullWindow(), localStorage: { setItem() { throw new DOMException('Quota exceeded', 'QuotaExceededError') }, removeItem() {} } }
    expect(detectCapabilities(full).localStorage).toBe(false)
    expect(detectCapabilities({ ...fullWindow(), localStorage: undefined }).localStorage).toBe(false)
  })

  test('an insecure page: the browser withholds mediaDevices, Web Locks and setSinkId', () => {
    const w = { ...fullWindow(), isSecureContext: false, ...audioClasses({ setSinkId: false }), navigator: { userAgent: CHROME_UA } }
    const c = detectCapabilities(w)
    expect(c).toMatchObject({ secureContext: false, webAudio: true, getUserMedia: false, enumerateDevices: false, setSinkId: false, webLocks: false, permissionsQuery: false })
  })

  test('Web Audio needs an AudioContext (prefixed is fine) and float spectra', () => {
    const { AudioContext: _drop, ...noCtx } = fullWindow()
    expect(detectCapabilities(noCtx).webAudio).toBe(false)
    const prefixed = { ...noCtx, webkitAudioContext: class {} }
    expect(detectCapabilities(prefixed)).toMatchObject({ webAudio: true, setSinkId: false })
    expect(detectCapabilities({ ...fullWindow(), ...audioClasses({ floatSpectrum: false }) }).webAudio).toBe(false)
  })

  test('setSinkId, Web Locks and BroadcastChannel are detected separately', () => {
    expect(detectCapabilities({ ...fullWindow(), ...audioClasses({ setSinkId: false }) }).setSinkId).toBe(false)
    const w = fullWindow()
    const nav = { ...(w.navigator as object), locks: undefined }
    expect(detectCapabilities({ ...w, navigator: nav, BroadcastChannel: undefined })).toMatchObject({ webLocks: false, broadcastChannel: false })
  })

  test('an old browser that does not report isSecureContext is judged by its features', () => {
    const { isSecureContext: _drop, ...w } = fullWindow()
    expect(detectCapabilities(w).secureContext).toBe(true)
  })

  test('throwing getters and missing navigator do not break detection', () => {
    const w = { isSecureContext: true }
    Object.defineProperty(w, 'navigator', {
      get() {
        throw new Error('nope')
      },
    })
    expect(detectCapabilities(w)).toMatchObject({ getUserMedia: false, webLocks: false, browser: null, webAudio: false })
  })
})

describe('browserName (display only)', () => {
  test('from the user agent string', () => {
    expect(browserName({ userAgent: CHROME_UA })).toBe('Chrome 131')
    expect(browserName({ userAgent: `${CHROME_UA} Edg/131.0.0.0` })).toBe('Edge 131')
    expect(browserName({ userAgent: FIREFOX_UA })).toBe('Firefox 140')
    expect(browserName({ userAgent: SAFARI_UA })).toBe('Safari 18.2')
    expect(browserName({ userAgent: 'Something else' })).toBeNull()
    expect(browserName(undefined)).toBeNull()
  })

  test('from client hints, skipping the GREASE and Chromium brands', () => {
    const brands = [
      { brand: 'Not_A Brand', version: '24' },
      { brand: 'Chromium', version: '131' },
      { brand: 'Microsoft Edge', version: '131' },
    ]
    expect(browserName({ userAgentData: { brands }, userAgent: CHROME_UA })).toBe('Edge 131')
    expect(browserName({ userAgentData: { brands: brands.slice(0, 2) } })).toBe('Chromium 131')
  })

  test('decisions never depend on it', () => {
    for (const browser of ['Chrome 131', 'Firefox 140', 'Safari 18.2', null]) {
      expect(ids(assessCompatibility(caps({ browser, setSinkId: false })))).toEqual(['no-output-choice'])
    }
  })
})

describe('assessCompatibility', () => {
  test('nothing to report in a fully capable browser', () => {
    expect(assessCompatibility(caps())).toEqual([])
  })

  test('storage that cannot be written is blocking and says data will not be kept', () => {
    const [f] = assessCompatibility(caps({ localStorage: false }))
    expect(f).toMatchObject({ id: 'storage', severity: 'blocking' })
    expect(f!.message).toMatch(/lost when the page closes/)
    expect(f!.stillWorks).toMatch(/backup/)
  })

  test('an insecure page is reported once, with "HTTPS or localhost", not as missing microphone, output choice and locks', () => {
    const findings = assessCompatibility(caps({ secureContext: false, getUserMedia: false, enumerateDevices: false, setSinkId: false, webLocks: false, permissionsQuery: false }))
    expect(ids(findings)).toEqual(['insecure-context'])
    expect(findings[0]!.severity).toBe('limited')
    expect(findings[0]!.message).toMatch(/HTTPS or from localhost/)
    expect(findings[0]!.stillWorks).toMatch(/Guided and Speaker only/)
  })

  test('without Web Audio only guided mode works, and the microphone and output gaps are not repeated', () => {
    const findings = assessCompatibility(caps({ webAudio: false, setSinkId: false }))
    expect(ids(findings)).toEqual(['no-web-audio'])
    expect(findings[0]!.message).toMatch(/only guided mode works/)
    // Insecure as well: the insecure notice no longer promises Speaker only.
    const both = assessCompatibility(caps({ webAudio: false, secureContext: false, getUserMedia: false, setSinkId: false, webLocks: false }))
    expect(ids(both)).toEqual(['insecure-context', 'no-web-audio'])
    expect(both[0]!.stillWorks).not.toMatch(/Speaker only/)
  })

  test('no getUserMedia on a secure page: speaker + microphone and Calibrate cannot listen', () => {
    const findings = assessCompatibility(caps({ getUserMedia: false }))
    expect(ids(findings)).toEqual(['no-microphone-api'])
    expect(findings[0]!.stillWorks).toMatch(/Speaker only and guided/)
  })

  test('no setSinkId: tones on the system default, with a test tone button', () => {
    const [f] = assessCompatibility(caps({ setSinkId: false }))
    expect(f).toMatchObject({ id: 'no-output-choice', severity: 'limited', action: 'test-tone' })
    expect(f!.fix).toMatch(/Detected browser: Chrome 131/)
  })

  test('no Web Locks, or no BroadcastChannel beside them, limits the tab protection', () => {
    expect(ids(assessCompatibility(caps({ webLocks: false })))).toEqual(['no-web-locks'])
    expect(ids(assessCompatibility(caps({ broadcastChannel: false })))).toEqual(['no-broadcast-channel'])
    // Without locks the channel is not used at all.
    expect(ids(assessCompatibility(caps({ webLocks: false, broadcastChannel: false })))).toEqual(['no-web-locks'])
  })

  test('every finding says how to fix it and what still works', () => {
    const all = assessCompatibility(caps({ localStorage: false, getUserMedia: false, setSinkId: false, webLocks: false }))
    expect(all.length).toBe(4)
    for (const f of all) {
      expect(f.fix.length).toBeGreaterThan(20)
      expect(f.stillWorks.length).toBeGreaterThan(5)
    }
  })
})

describe('sortFindings', () => {
  test('blocking, then limited, then info, keeping the order within each', () => {
    const f = (id: string, severity: Finding['severity']): Finding => ({ id, severity, message: id, fix: '', stillWorks: '' })
    const sorted = sortFindings([f('i1', 'info'), f('l1', 'limited'), f('b1', 'blocking'), f('l2', 'limited'), f('i2', 'info')])
    expect(ids(sorted)).toEqual(['b1', 'l1', 'l2', 'i1', 'i2'])
  })
})

describe('modeUnavailability', () => {
  test('nothing is marked when everything works, or before the microphone has been checked', () => {
    expect(modeUnavailability(caps(), 'granted')).toEqual({})
    expect(modeUnavailability(caps(), 'prompt')).toEqual({})
    expect(modeUnavailability(caps(), null)).toEqual({})
  })

  test('a blocked or missing microphone marks Speaker + microphone only', () => {
    expect(Object.keys(modeUnavailability(caps(), 'denied'))).toEqual(['verify'])
    expect(modeUnavailability(caps(), 'not-found').verify).toMatch(/No microphone/)
    expect(Object.keys(modeUnavailability(caps({ getUserMedia: false }), null))).toEqual(['verify'])
    expect(modeUnavailability(caps({ secureContext: false, getUserMedia: false }), null).verify).toMatch(/HTTPS or from localhost/)
  })

  test('without Web Audio both speaker modes are marked; guided and simulator never are', () => {
    const marked = modeUnavailability(caps({ webAudio: false }), 'granted')
    expect(Object.keys(marked).sort()).toEqual(['blind', 'verify'])
    expect(marked.guided).toBeUndefined()
    expect(marked.simulator).toBeUndefined()
  })
})

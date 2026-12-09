/**
 * Browser compatibility: what this browser and page can do, and what each gap means for the app.
 *
 * Feature detection only. The browser's name is read for display in the banner details, never to
 * decide anything. No React and no browser globals: `detectCapabilities` takes the window, so this is
 * unit tested in node with fakes. Microphone permission and devices are in `mediaAccess.ts`.
 */
import type { MicStatus } from './mediaAccess'

/**
 * blocking: the app cannot do its job (here: nothing can be kept). limited: some modes or features are
 * unavailable. info: something the user can do to get more out of the app.
 */
export type Severity = 'blocking' | 'limited' | 'info'

/** A button on the banner. */
export type FindingAction = 'allow-mic' | 'retry-mic' | 'test-tone'

export interface Finding {
  /** One id per situation: a dismissal is remembered by id, and a worse situation has a different id. */
  id: string
  severity: Severity
  /** One line: what is wrong and what it means. */
  message: string
  /** How to fix it. */
  fix: string
  /** What still works meanwhile. */
  stillWorks: string
  action?: FindingAction
}

export interface Capabilities {
  /** HTTPS or localhost. Without it browsers withhold the microphone, output choice and Web Locks. */
  secureContext: boolean
  /** localStorage can be written (not blocked, not private-mode-disabled, not full). */
  localStorage: boolean
  /** An AudioContext and an AnalyserNode that reads float spectra: tones out and beep detection. */
  webAudio: boolean
  getUserMedia: boolean
  enumerateDevices: boolean
  /** AudioContext.setSinkId: tones can go to a chosen output (speaker or virtual cable). */
  setSinkId: boolean
  permissionsQuery: boolean
  webLocks: boolean
  broadcastChannel: boolean
  /** For display only, e.g. "Firefox 140". Never used to decide anything. */
  browser: string | null
}

/** The parts of `window` read here. Everything is optional and read defensively. */
export interface WindowLike {
  isSecureContext?: boolean
  /** A getter that may throw (site data blocked). */
  readonly localStorage?: unknown
  AudioContext?: unknown
  webkitAudioContext?: unknown
  AnalyserNode?: unknown
  BroadcastChannel?: unknown
  navigator?: unknown
}

/** Written and removed once per page load to see whether storage works. Not the app's store key. */
export const STORAGE_PROBE_KEY = 'ae100-programmer.probe'

/** Read a property; a throwing getter or a missing object gives undefined. */
const get = (o: unknown, key: string): unknown => {
  if (o === null || (typeof o !== 'object' && typeof o !== 'function')) return undefined
  try {
    return (o as Record<string, unknown>)[key]
  } catch {
    return undefined
  }
}
const isFn = (v: unknown): boolean => typeof v === 'function'

function storageUsable(w: WindowLike): boolean {
  try {
    const s = get(w, 'localStorage') as Storage | undefined
    if (!s) return false
    s.setItem(STORAGE_PROBE_KEY, '1')
    s.removeItem(STORAGE_PROBE_KEY)
    return true
  } catch {
    return false
  }
}

export function detectCapabilities(w: WindowLike): Capabilities {
  const nav = get(w, 'navigator')
  const media = get(nav, 'mediaDevices')
  const Ctx = get(w, 'AudioContext') ?? get(w, 'webkitAudioContext')
  const locks = get(nav, 'locks')
  return {
    // Browsers too old to say are judged by the features below instead.
    secureContext: get(w, 'isSecureContext') !== false,
    localStorage: storageUsable(w),
    webAudio: isFn(Ctx) && isFn(get(get(get(w, 'AnalyserNode'), 'prototype'), 'getFloatFrequencyData')),
    getUserMedia: isFn(get(media, 'getUserMedia')),
    enumerateDevices: isFn(get(media, 'enumerateDevices')),
    setSinkId: isFn(get(get(get(w, 'AudioContext'), 'prototype'), 'setSinkId')),
    permissionsQuery: isFn(get(get(nav, 'permissions'), 'query')),
    webLocks: isFn(get(locks, 'request')),
    broadcastChannel: isFn(get(w, 'BroadcastChannel')),
    browser: browserName(nav),
  }
}

/** "Edge 131", "Firefox 140", "Safari 18.2"... For display only. */
export function browserName(nav: unknown): string | null {
  const brands = get(get(nav, 'userAgentData'), 'brands')
  if (Array.isArray(brands)) {
    const named = brands.filter(
      (b): b is { brand: string; version: string } => typeof get(b, 'brand') === 'string' && !/not.?a.?brand/i.test(get(b, 'brand') as string),
    )
    const pick = named.find((b) => b.brand !== 'Chromium') ?? named[0]
    if (pick) return `${pick.brand.replace(/^Google /, '').replace(/^Microsoft /, '')} ${pick.version}`
  }
  const ua = get(nav, 'userAgent')
  if (typeof ua !== 'string') return null
  const patterns: [RegExp, string][] = [
    [/Edg(?:e|A|iOS)?\/(\d+)/, 'Edge'],
    [/OPR\/(\d+)/, 'Opera'],
    [/(?:Firefox|FxiOS)\/(\d+)/, 'Firefox'],
    [/(?:Chrome|CriOS)\/(\d+)/, 'Chrome'],
    [/Version\/(\d+(?:\.\d+)?).*Safari/, 'Safari'],
  ]
  for (const [re, name] of patterns) {
    const m = re.exec(ua)
    if (m) return `${name} ${m[1]}`
  }
  return null
}

const CURRENT_BROWSERS = 'a current version of Chrome, Edge, Firefox or Safari'

/** What this browser and page cannot do, worst first. */
export function assessCompatibility(c: Capabilities): Finding[] {
  const findings: Finding[] = []
  const seen = c.browser ? ` (Detected browser: ${c.browser}.)` : ''

  if (!c.localStorage) {
    findings.push({
      id: 'storage',
      severity: 'blocking',
      message: 'This browser does not let the app save. The roster, settings and record of what was programmed will be lost when the page closes.',
      fix: `Private browsing, blocked site data or full storage stops the app saving. Leave private browsing, or allow cookies and site data for this site in the browser's settings, then reload.${seen}`,
      stillWorks: 'Everything during this visit. Download a backup on Import / Export before closing the page.',
    })
  }
  if (!c.secureContext) {
    findings.push({
      id: 'insecure-context',
      severity: 'limited',
      message: 'Open the app over HTTPS or from localhost: on this insecure page the browser blocks the microphone and the choice of speaker.',
      fix: 'Open the app from its https:// address, or from http://localhost when you run it yourself. On a plain http:// address browsers turn off the microphone, the choice of output device and the lock that keeps a second tab of the app read-only.',
      stillWorks: c.webAudio
        ? 'Guided and Speaker only modes (tones play on the system default output) and the simulator. Use the app in one tab at a time.'
        : 'Guided mode and the simulator. Use the app in one tab at a time.',
    })
  }
  if (!c.webAudio) {
    findings.push({
      id: 'no-web-audio',
      severity: 'limited',
      message: 'This browser cannot play or hear tones (no Web Audio), so only guided mode works.',
      fix: `For Speaker + microphone and Speaker only modes and for Calibrate, use ${CURRENT_BROWSERS}.${seen}`,
      stillWorks: 'Guided mode (the page shows the keys and you press them on your dialer), the simulator, the roster, import and export.',
    })
  }
  // On an insecure page the browser withholds these too; HTTPS is the one fix, so say it once.
  if (c.secureContext && c.webAudio && !c.getUserMedia) {
    findings.push({
      id: 'no-microphone-api',
      severity: 'limited',
      message: 'This browser cannot use a microphone here, so Speaker + microphone mode and Calibrate cannot listen.',
      fix: `Use ${CURRENT_BROWSERS}. If the app is shown inside another page, open it directly.${seen}`,
      stillWorks: 'Speaker only and guided modes, and the simulator.',
    })
  }
  if (c.secureContext && c.webAudio && !c.setSinkId) {
    findings.push({
      id: 'no-output-choice',
      severity: 'limited',
      message: 'This browser cannot choose a speaker or virtual cable for the tones: they play on the system default output.',
      fix: `To send the tones into a virtual audio cable, make it the default output in your computer's sound settings while you program, or use Chrome or Edge, which can choose an output for this page. Play a test tone to hear where tones go.${seen}`,
      stillWorks: 'Every mode, with tones on the system default output.',
      action: 'test-tone',
    })
  }
  if (c.secureContext && !c.webLocks) {
    findings.push({
      id: 'no-web-locks',
      severity: 'limited',
      message: 'This browser cannot keep a second tab of the app read-only. Use the app in one tab at a time.',
      fix: `Without Web Locks each tab saves until it sees another tab's change, then stops saving and asks you to reload. Close other tabs of the app, or use ${CURRENT_BROWSERS}.${seen}`,
      stillWorks: 'Everything, in one tab.',
    })
  }
  if (c.webLocks && !c.broadcastChannel) {
    findings.push({
      id: 'no-broadcast-channel',
      severity: 'limited',
      message: '"Use here" cannot check whether another tab of the app is running a session.',
      fix: `"Use here" takes over at once, and a session running in the other tab then stops being recorded. Stop it there first, or use ${CURRENT_BROWSERS}.${seen}`,
      stillWorks: 'Everything; other tabs of the app stay read-only.',
    })
  }
  return findings
}

const RANK: Record<Severity, number> = { blocking: 0, limited: 1, info: 2 }

/** Blocking first, then limited, then info; otherwise in the order given. */
export const sortFindings = (findings: Finding[]): Finding[] =>
  findings.map((f, i) => ({ f, i })).sort((a, b) => RANK[a.f.severity] - RANK[b.f.severity] || a.i - b.i).map((x) => x.f)

export type SendModeId = 'verify' | 'blind' | 'guided' | 'simulator'

/**
 * Why a send mode cannot work in this browser, if it certainly cannot. Guided and simulator always work.
 * `mic` null: the microphone has not been checked yet (nothing is marked).
 */
export function modeUnavailability(c: Capabilities, mic: MicStatus | null): Partial<Record<SendModeId, string>> {
  if (!c.webAudio) {
    const reason = 'This browser cannot play tones (no Web Audio).'
    return { verify: reason, blind: reason }
  }
  if (!c.secureContext) return { verify: 'The microphone needs a secure page: open the app over HTTPS or from localhost.' }
  if (!c.getUserMedia) return { verify: 'This browser cannot use a microphone.' }
  if (mic === 'denied') return { verify: "Microphone access is blocked for this site; allow it in the browser's site settings." }
  if (mic === 'not-found') return { verify: 'No microphone found.' }
  return {}
}

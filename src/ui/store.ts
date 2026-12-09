import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'
import {
  type AppState,
  type SitesStore,
  activeSite,
  addSite as addSiteTo,
  encodeStore,
  listSites,
  loadSites,
  newSiteId,
  removeSite,
  selectSite,
  siteSetters,
} from './sites'
import { CHANNEL_NAME, type StoredValue, type TabChannel, type TabMode, TabSync } from './tabLock'

export { type AppState, freshState, parseState } from './sites'

/**
 * Everything lives in this browser's localStorage. Nothing is uploaded.
 * The master password is deliberately NOT part of this state.
 *
 * v2 holds several sites; v1 (one site) is read once to migrate and then left untouched.
 * Only one tab writes it at a time (tabLock.ts); the others are read-only and follow its changes.
 */
const STORAGE_KEY = 'ae100-programmer.v2'
const LEGACY_STORAGE_KEY = 'ae100-programmer.v1'
/** A copy of v2 data that could not be read, kept before it is overwritten. */
const UNREADABLE_KEY = 'ae100-programmer.v2.unreadable'

function local(): Storage | null {
  try {
    return localStorage
  } catch {
    return null
  }
}

function read(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

/** The sites in localStorage. Reading never writes, so a read-only tab can read as often as it likes. */
function sitesInLocalStorage(): StoredValue<SitesStore> {
  // The last text read or written and what it decoded to: reading unchanged text returns the same
  // object, so a re-read (another tab saved, this tab became active) re-renders only on a real change,
  // and a fresh or migrated store keeps its new site id.
  let last: { v2: string | null; v1: string | null; store: SitesStore } | null = null
  // Unreadable v2 text from the last read, copied aside before the first save overwrites it.
  let discarded: string | null = null
  return {
    load() {
      const v2 = read(STORAGE_KEY)
      const v1 = v2 === null ? read(LEGACY_STORAGE_KEY) : null
      if (last && last.v2 === v2 && last.v1 === v1) return last.store
      const loaded = loadSites(v2, v1)
      discarded = loaded.discarded
      last = { v2, v1, store: loaded.store }
      return loaded.store
    },
    save(store) {
      if (discarded !== null) {
        try {
          localStorage.setItem(UNREADABLE_KEY, discarded)
        } catch {
          // Storage full or unavailable: nothing more can be done.
        }
        discarded = null
      }
      try {
        const raw = encodeStore(store)
        localStorage.setItem(STORAGE_KEY, raw)
        last = { v2: raw, v1: null, store }
      } catch (e) {
        console.error('Could not save to localStorage', e)
      }
    },
    watch(onChange) {
      if (typeof window === 'undefined') return () => {}
      const listener = (e: StorageEvent) => {
        // key null: storage was cleared.
        if (e.storageArea === local() && (e.key === STORAGE_KEY || e.key === null)) onChange()
      }
      window.addEventListener('storage', listener)
      return () => window.removeEventListener('storage', listener)
    },
  }
}

function broadcastChannel(): TabChannel | null {
  if (typeof BroadcastChannel !== 'function') return null
  const channel = new BroadcastChannel(CHANNEL_NAME)
  return {
    post: (message) => channel.postMessage(message),
    listen: (handler) => {
      const listener = (e: MessageEvent) => handler(e.data)
      channel.addEventListener('message', listener)
      return () => channel.removeEventListener('message', listener)
    },
    close: () => channel.close(),
  }
}

/** One per page, for the page's lifetime: it holds the editor lock while this tab is the active one. */
let pageSync: TabSync<SitesStore> | null = null

function tabSync(): TabSync<SitesStore> {
  if (!pageSync) {
    // Web Locks need a secure context (HTTPS or localhost); without them the fallback applies.
    const locks = typeof navigator !== 'undefined' && navigator.locks ? navigator.locks : null
    pageSync = new TabSync({ store: sitesInLocalStorage(), locks, channel: locks ? broadcastChannel() : null })
    pageSync.start()
    // Restored from the back/forward cache: the lock, the queue and storage may all have moved on while
    // the page was frozen. Start again rather than trust what it held.
    window.addEventListener('pageshow', (e) => {
      if (e.persisted) location.reload()
    })
  }
  return pageSync
}

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    pageSync?.dispose()
    pageSync = null
  })
}

export interface TabStatus {
  mode: TabMode
  /** This tab edits and saves. Otherwise the UI is read-only and the setters do nothing. */
  active: boolean
  /** The active tab is running a programming or calibration session, so "Use here" must wait. */
  otherBusy: boolean
  /** "Use here" was pressed and is being negotiated. */
  takingOver: boolean
  /** Without Web Locks there is no "Use here", only a reload. */
  locksSupported: boolean
  /** "Use here": make this tab the active one, unless the active tab is busy. */
  takeOver(): void
}

/**
 * The active site's state and setters, plus the list of sites. The setters are bound to the site that
 * was active when they were created, never to whichever site is active when they are called. They do
 * nothing while this tab is read-only.
 *
 * `busy`: this tab is running a programming or calibration session. Other tabs cannot take over then.
 */
export function useAppState(busy = false) {
  const sync = tabSync()
  const store = useSyncExternalStore(sync.subscribe, sync.getValue)
  const tabState = useSyncExternalStore(sync.subscribe, sync.getState)
  useEffect(() => sync.setBusy(busy), [sync, busy])

  const site = activeSite(store)
  const state: AppState = site
  const activeSiteId = site.id
  const { setState, setProject, setSync, setAudio } = useMemo(() => siteSetters(activeSiteId, sync.update), [activeSiteId, sync])
  const sites = useMemo(() => listSites(store), [store])

  const switchSite = useCallback((id: string) => sync.update((s) => selectSite(s, id)), [sync])
  const addSite = useCallback(() => sync.update((s) => addSiteTo(s)), [sync])
  const deleteSite = useCallback((id: string) => sync.update((s) => removeSite(s, id)), [sync])
  /** Adds the site, makes it active and returns its id. */
  const importSiteAsNew = useCallback(
    (imported: AppState): string => {
      const id = newSiteId(sync.getValue().sites.map((s) => s.id))
      sync.update((s) => addSiteTo(s, imported, id))
      return id
    },
    [sync],
  )
  const tab: TabStatus = useMemo(
    () => ({ ...tabState, active: tabState.mode === 'active', takeOver: () => void sync.takeOver() }),
    [tabState, sync],
  )

  return { state, setState, setProject, setSync, setAudio, sites, activeSiteId, switchSite, addSite, deleteSite, importSiteAsNew, tab }
}

export function download(filename: string, content: string, type: string): void {
  const url = URL.createObjectURL(new Blob([content], { type }))
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

export const fileStamp = (): string => new Date().toISOString().slice(0, 10)

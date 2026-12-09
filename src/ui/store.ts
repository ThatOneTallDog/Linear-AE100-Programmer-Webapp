import { useCallback, useEffect, useMemo, useState } from 'react'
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

export { type AppState, freshState, parseState } from './sites'

/**
 * Everything lives in this browser's localStorage. Nothing is uploaded.
 * The master password is deliberately NOT part of this state.
 *
 * v2 holds several sites; v1 (one site) is read once to migrate and then left untouched.
 */
const STORAGE_KEY = 'ae100-programmer.v2'
const LEGACY_STORAGE_KEY = 'ae100-programmer.v1'
/** A copy of v2 data that could not be read, kept before it is overwritten. */
const UNREADABLE_KEY = 'ae100-programmer.v2.unreadable'

function read(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function load(): SitesStore {
  const { store, discarded } = loadSites(read(STORAGE_KEY), read(LEGACY_STORAGE_KEY))
  if (discarded !== null) {
    try {
      localStorage.setItem(UNREADABLE_KEY, discarded)
    } catch {
      // Storage full or unavailable: nothing more can be done.
    }
  }
  return store
}

/**
 * The active site's state and setters, plus the list of sites. The setters are bound to the site that
 * was active when they were created, never to whichever site is active when they are called.
 */
export function useAppState() {
  const [store, setStore] = useState<SitesStore>(load)
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, encodeStore(store))
    } catch (e) {
      console.error('Could not save to localStorage', e)
    }
  }, [store])

  const site = activeSite(store)
  const state: AppState = site
  const activeSiteId = site.id
  const { setState, setProject, setSync, setAudio } = useMemo(() => siteSetters(activeSiteId, setStore), [activeSiteId])
  const sites = useMemo(() => listSites(store), [store])

  const switchSite = useCallback((id: string) => setStore((s) => selectSite(s, id)), [])
  const addSite = useCallback(() => setStore((s) => addSiteTo(s)), [])
  const deleteSite = useCallback((id: string) => setStore((s) => removeSite(s, id)), [])
  /** Adds the site, makes it active and returns its id. */
  const importSiteAsNew = useCallback(
    (imported: AppState): string => {
      const id = newSiteId(store.sites.map((s) => s.id))
      setStore((s) => addSiteTo(s, imported, id))
      return id
    },
    [store.sites],
  )

  return { state, setState, setProject, setSync, setAudio, sites, activeSiteId, switchSite, addSite, deleteSite, importSiteAsNew }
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

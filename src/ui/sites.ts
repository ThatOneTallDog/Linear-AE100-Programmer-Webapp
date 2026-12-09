/**
 * Several sites (one AE-100 installation each) in one browser, and per-site backup files.
 *
 * Pure: no React and no localStorage, so it is unit tested in node. `store.ts` reads and writes
 * localStorage and wraps these functions in a hook. The master password is never part of any of this.
 */
import { type AudioProfile, DEFAULT_AUDIO_PROFILE, normalizeAudioProfile } from '../audio/profile'
import { type Project, type SyncState, newProject, newSyncState } from '../core/model/types'

/** One site: what the user wants in the unit, what we believe is in it, and how to reach it. */
export interface AppState {
  project: Project
  sync: SyncState
  /** How tones are sent and beeps recognised for this site. */
  audio: AudioProfile
}

export interface SiteRecord extends AppState {
  id: string
}

/** What is stored under the v2 localStorage key. */
export interface SitesStore {
  schemaVersion: 2
  activeSiteId: string
  /** Never empty. */
  sites: SiteRecord[]
}

export interface SiteSummary {
  id: string
  name: string
}

export const UNNAMED_SITE = 'Unnamed site'
const NOT_A_BACKUP = 'This file is not an AE-100 Programmer backup'

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

export const freshState = (): AppState => ({ project: newProject(), sync: newSyncState(), audio: normalizeAudioProfile(DEFAULT_AUDIO_PROFILE) })

/** Check and fill gaps in one site's state from storage or a file. Throws if it is not a site at all. */
export function normalizeState(raw: unknown): AppState {
  const data = isObject(raw) ? raw : {}
  const p = data.project
  const s = data.sync
  if (!isObject(p) || p.schemaVersion !== 1 || !Array.isArray(p.residents) || !Array.isArray(p.codes) || !isObject(s) || !isObject(s.snapshot)) {
    throw new Error(NOT_A_BACKUP)
  }
  const fresh = freshState()
  const project = p as unknown as Project
  const sync = s as unknown as SyncState
  const snap = s.snapshot
  return {
    project: {
      ...fresh.project,
      ...project,
      siteName: typeof p.siteName === 'string' ? p.siteName : '',
      settings: { ...fresh.project.settings, ...(isObject(p.settings) ? project.settings : {}) },
    },
    sync: {
      ...fresh.sync,
      ...sync,
      snapshot: {
        settings: { ...fresh.sync.snapshot.settings, ...(isObject(snap.settings) ? sync.snapshot.settings : {}) },
        residents: isObject(snap.residents) ? sync.snapshot.residents : {},
        codes: Array.isArray(snap.codes) ? sync.snapshot.codes : [],
      },
    },
    audio: normalizeAudioProfile(data.audio),
  }
}

/** One site's state from JSON (the v1 storage format and the backup file format). Throws on anything else. */
export function parseState(json: string): AppState {
  let data: unknown
  try {
    data = JSON.parse(json)
  } catch {
    throw new Error(NOT_A_BACKUP)
  }
  return normalizeState(data)
}

const stateOf = ({ project, sync, audio }: AppState): AppState => ({ project, sync, audio })

// ---------------------------------------------------------------------------
// Sites

export function newSiteId(taken: Iterable<string> = []): string {
  const used = new Set(taken)
  for (;;) {
    const id = `site-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
    if (!used.has(id)) return id
  }
}

export function freshStore(id: string = newSiteId()): SitesStore {
  return { schemaVersion: 2, activeSiteId: id, sites: [{ id, ...freshState() }] }
}

export const siteName = (state: AppState): string => state.project.siteName.trim() || UNNAMED_SITE

export const listSites = (store: SitesStore): SiteSummary[] => store.sites.map((s) => ({ id: s.id, name: siteName(s) }))

/** Labels for a site picker: a repeated name gets " (2)", " (3)" so every entry can be told apart. */
export function siteLabels(sites: SiteSummary[]): string[] {
  const seen = new Map<string, number>()
  return sites.map(({ name }) => {
    const n = (seen.get(name) ?? 0) + 1
    seen.set(name, n)
    return n === 1 ? name : `${name} (${n})`
  })
}

export const activeSite = (store: SitesStore): SiteRecord => store.sites.find((s) => s.id === store.activeSiteId) ?? store.sites[0]!

/** Add a site (empty, or with the given contents) and make it the active one. */
export function addSite(store: SitesStore, state: AppState = freshState(), id?: string): SitesStore {
  const ids = store.sites.map((s) => s.id)
  const newId = id && !ids.includes(id) ? id : newSiteId(ids)
  return { ...store, activeSiteId: newId, sites: [...store.sites, { id: newId, ...stateOf(state) }] }
}

/** Remove a site. The previous one becomes active; removing the last site leaves one empty site. */
export function removeSite(store: SitesStore, id: string): SitesStore {
  const index = store.sites.findIndex((s) => s.id === id)
  if (index < 0) return store
  const sites = store.sites.filter((s) => s.id !== id)
  if (sites.length === 0) return freshStore(newSiteId([id]))
  const activeSiteId = store.activeSiteId === id ? sites[Math.max(0, index - 1)]!.id : store.activeSiteId
  return { ...store, activeSiteId, sites }
}

export function selectSite(store: SitesStore, id: string): SitesStore {
  return store.activeSiteId !== id && store.sites.some((s) => s.id === id) ? { ...store, activeSiteId: id } : store
}

/**
 * Change one site, found by id, whichever site is active. If the site no longer exists the change is
 * dropped: it must never land on a different site.
 */
export function updateSite(store: SitesStore, id: string, update: (state: AppState) => AppState): SitesStore {
  const index = store.sites.findIndex((s) => s.id === id)
  if (index < 0) return store
  const site = store.sites[index]!
  const next = update(site)
  if (next === site) return store
  const sites = store.sites.slice()
  sites[index] = { id, ...stateOf(next) }
  return { ...store, sites }
}

export const renameSite = (store: SitesStore, id: string, name: string): SitesStore =>
  updateSite(store, id, (s) => ({ ...s, project: { ...s.project, siteName: name } }))

export type StoreDispatch = (update: (store: SitesStore) => SitesStore) => void

/**
 * The setters a screen uses, bound to one site id. A programming session started on site A keeps
 * recording its progress on site A even if another site becomes active meanwhile.
 */
export function siteSetters(siteId: string, dispatch: StoreDispatch) {
  const setState = (value: AppState | ((state: AppState) => AppState)) =>
    dispatch((store) => updateSite(store, siteId, typeof value === 'function' ? value : () => value))
  return {
    setState,
    setProject: (update: (p: Project) => Project) => setState((s) => ({ ...s, project: update(s.project) })),
    setSync: (update: (s: SyncState) => SyncState) => setState((s) => ({ ...s, sync: update(s.sync) })),
    setAudio: (update: (a: AudioProfile) => AudioProfile) => setState((s) => ({ ...s, audio: update(s.audio) })),
  }
}

// ---------------------------------------------------------------------------
// Storage

export interface LoadResult {
  store: SitesStore
  /** Where the sites came from. */
  source: 'v2' | 'v1' | 'fresh'
  /** v2 data that could not be read in full and is about to be overwritten; the caller may keep a copy. */
  discarded: string | null
}

function decodeStore(raw: string): { store: SitesStore; dropped: number } | null {
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch {
    return null
  }
  if (!isObject(data) || data.schemaVersion !== 2 || !Array.isArray(data.sites)) return null
  const sites: SiteRecord[] = []
  let dropped = 0
  for (const entry of data.sites) {
    let state: AppState
    try {
      state = normalizeState(entry)
    } catch {
      dropped++
      continue
    }
    const wanted = isObject(entry) && typeof entry.id === 'string' ? entry.id : ''
    const id = wanted && !sites.some((s) => s.id === wanted) ? wanted : newSiteId(sites.map((s) => s.id))
    sites.push({ id, ...state })
  }
  if (sites.length === 0) return null
  const active = data.activeSiteId
  const activeSiteId = typeof active === 'string' && sites.some((s) => s.id === active) ? active : sites[0]!.id
  return { store: { schemaVersion: 2, activeSiteId, sites }, dropped }
}

/**
 * Read the stored sites. Never throws. v2 wins; without v2, a readable v1 state becomes the only site
 * (the v1 data itself is left alone); otherwise one empty site.
 */
export function loadSites(v2Raw: string | null, v1Raw: string | null): LoadResult {
  if (v2Raw !== null) {
    const decoded = decodeStore(v2Raw)
    if (decoded) return { store: decoded.store, source: 'v2', discarded: decoded.dropped > 0 ? v2Raw : null }
    return { store: freshStore(), source: 'fresh', discarded: v2Raw }
  }
  if (v1Raw !== null) {
    try {
      const id = newSiteId()
      return { store: { schemaVersion: 2, activeSiteId: id, sites: [{ id, ...parseState(v1Raw) }] }, source: 'v1', discarded: null }
    } catch {
      // Unreadable v1 data: start clean. It stays under its own key.
    }
  }
  return { store: freshStore(), source: 'fresh', discarded: null }
}

export const encodeStore = (store: SitesStore): string => JSON.stringify(store)

// ---------------------------------------------------------------------------
// Backup files: one site each, the same shape as the single-site backups of earlier versions.

/** Device ids only mean something in the browser that chose them. */
export const withoutDevices = (audio: AudioProfile): AudioProfile => ({ ...audio, outputDeviceId: '', inputDeviceId: '' })

export function encodeBackup(state: AppState): string {
  return JSON.stringify({ project: state.project, sync: state.sync, audio: withoutDevices(state.audio) }, null, 2)
}

/** Read a backup file (any version). Throws a readable message if it is not one. */
export function decodeBackup(text: string): AppState {
  const state = parseState(text)
  return { ...state, audio: withoutDevices(state.audio) }
}

/** A site's new contents after restoring a backup over it: everything from the file, this browser's devices kept. */
export function restoreInto(current: AppState, backup: AppState): AppState {
  return {
    project: backup.project,
    sync: backup.sync,
    audio: { ...backup.audio, outputDeviceId: current.audio.outputDeviceId, inputDeviceId: current.audio.inputDeviceId },
  }
}

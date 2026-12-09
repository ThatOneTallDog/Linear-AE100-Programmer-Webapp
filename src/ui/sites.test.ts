import { describe, expect, test } from 'vitest'
import { DEFAULT_AUDIO_PROFILE } from '../audio/profile'
import { applyChange } from '../core/sync/plan'
import {
  type AppState,
  type SitesStore,
  UNNAMED_SITE,
  activeSite,
  addSite,
  decodeBackup,
  encodeBackup,
  encodeStore,
  freshState,
  freshStore,
  listSites,
  loadSites,
  removeSite,
  renameSite,
  restoreInto,
  selectSite,
  siteLabels,
  siteSetters,
  updateSite,
} from './sites'

function site(name: string, residents = 0): AppState {
  const s = freshState()
  s.project.siteName = name
  for (let i = 0; i < residents; i++) {
    s.project.residents.push({ id: `${name}-${i}`, directoryCode: String(100 + i), name: `Resident ${i}`, phone: '5551234', entryCode: '', unit: '', notes: '' })
  }
  return s
}

/** A store with sites A, B, C (ids a, b, c), A active. */
function threeSites(): SitesStore {
  return {
    schemaVersion: 2,
    activeSiteId: 'a',
    sites: [
      { id: 'a', ...site('Alpha') },
      { id: 'b', ...site('Bravo') },
      { id: 'c', ...site('Charlie') },
    ],
  }
}

/** What an earlier single-site version saved under ae100-programmer.v1 (before audio profiles existed). */
function v1Json(name: string): string {
  const { project, sync } = site(name, 2)
  return JSON.stringify({ project, sync })
}

describe('loading and migration', () => {
  test('nothing stored: one fresh site', () => {
    const { store, source, discarded } = loadSites(null, null)
    expect(source).toBe('fresh')
    expect(discarded).toBeNull()
    expect(store.schemaVersion).toBe(2)
    expect(store.sites).toHaveLength(1)
    expect(store.activeSiteId).toBe(store.sites[0]!.id)
    expect(listSites(store)).toEqual([{ id: store.activeSiteId, name: UNNAMED_SITE }])
  })

  test('v1 only: wrapped as the single active site, with audio defaults filled in', () => {
    const { store, source } = loadSites(null, v1Json('Elm Street'))
    expect(source).toBe('v1')
    expect(store.sites).toHaveLength(1)
    const only = activeSite(store)
    expect(only.project.siteName).toBe('Elm Street')
    expect(only.project.residents).toHaveLength(2)
    expect(only.audio).toEqual(DEFAULT_AUDIO_PROFILE)
  })

  test('v1 with an audio profile keeps it, including this browser\'s devices', () => {
    const v1 = { ...site('Elm'), audio: { ...DEFAULT_AUDIO_PROFILE, outputDeviceId: 'out-1', toneMs: 150 } }
    const only = activeSite(loadSites(null, JSON.stringify(v1)).store)
    expect(only.audio.outputDeviceId).toBe('out-1')
    expect(only.audio.toneMs).toBe(150)
  })

  test('v2 wins over v1', () => {
    const { store, source } = loadSites(encodeStore(threeSites()), v1Json('Old'))
    expect(source).toBe('v2')
    expect(listSites(store).map((s) => s.name)).toEqual(['Alpha', 'Bravo', 'Charlie'])
  })

  test('v2 round-trips', () => {
    const original = selectSite(threeSites(), 'b')
    const { store, discarded } = loadSites(encodeStore(original), null)
    expect(store).toEqual(original)
    expect(discarded).toBeNull()
  })

  test.each([
    ['not JSON', '{oops'],
    ['JSON null', 'null'],
    ['an array', '[]'],
    ['the wrong schema version', JSON.stringify({ ...threeSites(), schemaVersion: 3 })],
    ['no sites', JSON.stringify({ schemaVersion: 2, activeSiteId: 'a', sites: [] })],
    ['sites that are not sites', JSON.stringify({ schemaVersion: 2, activeSiteId: 'a', sites: [1, null, { id: 'x' }] })],
  ])('corrupt v2 (%s): one fresh site, raw data handed back to keep', (_, raw) => {
    const { store, source, discarded } = loadSites(raw, v1Json('Old'))
    expect(source).toBe('fresh')
    expect(discarded).toBe(raw)
    expect(store.sites).toHaveLength(1)
    expect(activeSite(store).project.residents).toEqual([])
  })

  test('corrupt v1 without v2: one fresh site, nothing to keep (v1 stays under its own key)', () => {
    const { store, source, discarded } = loadSites(null, '{"project": 7}')
    expect(source).toBe('fresh')
    expect(discarded).toBeNull()
    expect(store.sites).toHaveLength(1)
  })

  test('v2 with some bad sites keeps the good ones and hands back the raw data', () => {
    const good = threeSites()
    const raw = JSON.stringify({ ...good, sites: [good.sites[0], { id: 'bad', project: {} }, good.sites[2]] })
    const { store, source, discarded } = loadSites(raw, null)
    expect(source).toBe('v2')
    expect(discarded).toBe(raw)
    expect(store.sites.map((s) => s.id)).toEqual(['a', 'c'])
  })

  test('v2 repairs a missing active site, missing or duplicate ids, and gaps in a site', () => {
    const { project, sync } = site('Partial')
    const raw = JSON.stringify({
      schemaVersion: 2,
      activeSiteId: 'gone',
      sites: [
        { id: 'a', project, sync },
        { id: 'a', project, sync },
        { project, sync: { ...sync, snapshot: { codes: 'x' } } },
      ],
    })
    const { store } = loadSites(raw, null)
    expect(store.activeSiteId).toBe('a')
    expect(new Set(store.sites.map((s) => s.id)).size).toBe(3)
    expect(store.sites[0]!.audio).toEqual(DEFAULT_AUDIO_PROFILE)
    expect(store.sites[2]!.sync.snapshot.codes).toEqual([])
    expect(store.sites[2]!.sync.snapshot.residents).toEqual({})
  })
})

describe('sites', () => {
  test('add: appends a fresh site and makes it active', () => {
    const store = addSite(threeSites())
    expect(store.sites).toHaveLength(4)
    expect(store.activeSiteId).toBe(store.sites[3]!.id)
    expect(activeSite(store).project.siteName).toBe('')
    expect(new Set(store.sites.map((s) => s.id)).size).toBe(4)
  })

  test('add with contents (import as new site) does not share or keep a foreign id', () => {
    const imported = { id: 'b', ...site('Imported', 3) }
    const store = addSite(threeSites(), imported)
    const added = activeSite(store)
    expect(added.id).not.toBe('b')
    expect(added.project.residents).toHaveLength(3)
    expect(store.sites.find((s) => s.id === 'b')!.project.siteName).toBe('Bravo')
  })

  test('add with a chosen id uses it when free', () => {
    expect(addSite(threeSites(), site('D'), 'd').activeSiteId).toBe('d')
    expect(addSite(threeSites(), site('D'), 'a').activeSiteId).not.toBe('a')
  })

  test('select: only existing sites', () => {
    expect(selectSite(threeSites(), 'c').activeSiteId).toBe('c')
    const store = threeSites()
    expect(selectSite(store, 'nope')).toBe(store)
  })

  test('remove the active site: the previous one becomes active', () => {
    const store = removeSite(selectSite(threeSites(), 'b'), 'b')
    expect(store.sites.map((s) => s.id)).toEqual(['a', 'c'])
    expect(store.activeSiteId).toBe('a')
    expect(removeSite(threeSites(), 'a').activeSiteId).toBe('b')
  })

  test('remove another site: the active site stays', () => {
    const store = removeSite(selectSite(threeSites(), 'c'), 'a')
    expect(store.activeSiteId).toBe('c')
    expect(store.sites).toHaveLength(2)
  })

  test('remove the last site: one fresh site with a new id', () => {
    const store = removeSite(freshStore('only'), 'only')
    expect(store.sites).toHaveLength(1)
    expect(store.activeSiteId).not.toBe('only')
    expect(activeSite(store).project.residents).toEqual([])
  })

  test('remove an unknown site: unchanged', () => {
    const store = threeSites()
    expect(removeSite(store, 'nope')).toBe(store)
  })

  test('names: site name, or "Unnamed site"; repeated names are told apart in labels', () => {
    let store = addSite(addSite(threeSites()))
    store = renameSite(store, 'b', '  ')
    const sites = listSites(store)
    expect(sites.map((s) => s.name)).toEqual(['Alpha', UNNAMED_SITE, 'Charlie', UNNAMED_SITE, UNNAMED_SITE])
    expect(siteLabels(sites)).toEqual(['Alpha', UNNAMED_SITE, 'Charlie', `${UNNAMED_SITE} (2)`, `${UNNAMED_SITE} (3)`])
    expect(listSites(renameSite(store, 'a', 'Oak Court'))[0]!.name).toBe('Oak Court')
  })

  test('update by id changes only that site, whichever is active', () => {
    const store = updateSite(selectSite(threeSites(), 'c'), 'a', (s) => ({ ...s, project: { ...s.project, unitNumber: 3 } }))
    expect(store.sites.map((s) => s.project.unitNumber)).toEqual([3, 1, 1])
    expect(store.activeSiteId).toBe('c')
    expect(store.sites[0]!.id).toBe('a')
  })

  test('update cannot change a site\'s id, and a deleted site\'s update is dropped', () => {
    const renamedId = updateSite(threeSites(), 'a', (s) => ({ ...s, id: 'z' }) as AppState)
    expect(renamedId.sites.map((s) => s.id)).toEqual(['a', 'b', 'c'])
    const store = removeSite(threeSites(), 'a')
    expect(updateSite(store, 'a', () => site('Ghost'))).toBe(store)
  })
})

describe('setters bound to a site', () => {
  /** A minimal stand-in for React's setState over the whole store. */
  function harness(initial: SitesStore) {
    let store = initial
    return { dispatch: (update: (s: SitesStore) => SitesStore) => (store = update(store)), get: () => store }
  }

  test('a session started on site A keeps writing to A after the user switches to B', () => {
    const h = harness(threeSites())
    const forA = siteSetters('a', h.dispatch)
    h.dispatch((s) => selectSite(s, 'b'))
    forA.setSync((s) => ({ ...s, snapshot: applyChange(s.snapshot, { type: 'addCode', code: '1234' }), lastSyncedAt: '2026-01-01T00:00:00Z' }))
    forA.setProject((p) => ({ ...p, unitNumber: 2 }))
    forA.setAudio((a) => ({ ...a, toneMs: 200 }))
    const [a, b] = h.get().sites
    expect(a!.sync.snapshot.codes).toEqual(['1234'])
    expect(a!.sync.lastSyncedAt).toBe('2026-01-01T00:00:00Z')
    expect(a!.project.unitNumber).toBe(2)
    expect(a!.audio.toneMs).toBe(200)
    expect(b!.sync.snapshot.codes).toEqual([])
    expect(b!.project.unitNumber).toBe(1)
    expect(h.get().activeSiteId).toBe('b')
  })

  test('setState replaces the bound site only; writes to a deleted site go nowhere', () => {
    const h = harness(threeSites())
    const forB = siteSetters('b', h.dispatch)
    forB.setState(site('Replaced', 1))
    expect(listSites(h.get()).map((s) => s.name)).toEqual(['Alpha', 'Replaced', 'Charlie'])
    h.dispatch((s) => removeSite(s, 'b'))
    const before = h.get()
    forB.setProject((p) => ({ ...p, siteName: 'Ghost' }))
    expect(h.get()).toBe(before)
  })
})

describe('backup files', () => {
  const withDevices = (s: AppState): AppState => ({ ...s, audio: { ...s.audio, outputDeviceId: 'out-1', inputDeviceId: 'in-1', toneMs: 180 } })

  test('round trip: one site, no id, no devices', () => {
    const original = { id: 'a', ...withDevices(site('Elm', 2)) }
    const text = encodeBackup(original)
    const json = JSON.parse(text) as Record<string, unknown>
    expect(Object.keys(json).sort()).toEqual(['audio', 'project', 'sync'])
    expect(text).not.toContain('out-1')
    expect(text).not.toContain('in-1')
    const back = decodeBackup(text)
    expect(back.project).toEqual(original.project)
    expect(back.sync).toEqual(original.sync)
    expect(back.audio).toEqual({ ...original.audio, outputDeviceId: '', inputDeviceId: '' })
  })

  test('an old single-site backup (before audio profiles) still imports', () => {
    const { project, sync } = site('Old', 3)
    const back = decodeBackup(JSON.stringify({ project, sync }, null, 2))
    expect(back.project).toEqual(project)
    expect(back.sync).toEqual(sync)
    expect(back.audio).toEqual(DEFAULT_AUDIO_PROFILE)
  })

  test('a backup that still carries device ids has them removed on import', () => {
    const back = decodeBackup(JSON.stringify(withDevices(site('Elm'))))
    expect(back.audio.outputDeviceId).toBe('')
    expect(back.audio.inputDeviceId).toBe('')
    expect(back.audio.toneMs).toBe(180)
  })

  test.each(['', 'not json', 'null', '[]', '{"project":{"schemaVersion":2,"residents":[],"codes":[]},"sync":{"snapshot":{}}}', JSON.stringify(threeSites())])(
    'rejects what is not a site backup: %s',
    (text) => {
      expect(() => decodeBackup(text)).toThrow('not an AE-100 Programmer backup')
    },
  )

  test('replace this site: contents from the file, devices chosen in this browser kept', () => {
    const current = withDevices(site('Current', 5))
    const restored = restoreInto(current, decodeBackup(encodeBackup(withDevices(site('From file', 1)))))
    expect(restored.project.siteName).toBe('From file')
    expect(restored.project.residents).toHaveLength(1)
    expect(restored.audio.outputDeviceId).toBe('out-1')
    expect(restored.audio.inputDeviceId).toBe('in-1')
    expect(Object.keys(restored).sort()).toEqual(['audio', 'project', 'sync'])
  })

  test('add as a new site: lands as its own active site with default devices', () => {
    const store = addSite(threeSites(), decodeBackup(encodeBackup(withDevices(site('From file', 1)))))
    const added = activeSite(store)
    expect(listSites(store).map((s) => s.name)).toEqual(['Alpha', 'Bravo', 'Charlie', 'From file'])
    expect(added.audio.outputDeviceId).toBe('')
    expect(added.audio.toneMs).toBe(180)
  })
})

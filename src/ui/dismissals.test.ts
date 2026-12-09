import { describe, expect, test } from 'vitest'
import type { Finding } from './compat'
import { DISMISSED_KEY, type KeyValueStore, loadDismissed, pruneDismissed, saveDismissed, visibleFindings } from './dismissals'

const memory = (initial: Record<string, string> = {}): KeyValueStore & { data: Record<string, string> } => {
  const data = { ...initial }
  return { data, getItem: (k) => data[k] ?? null, setItem: (k, v) => void (data[k] = v) }
}
const f = (id: string, severity: Finding['severity']): Finding => ({ id, severity, message: id, fix: '', stillWorks: '' })

describe('dismissed banners', () => {
  test('saved under their own key, not the app store, and read back', () => {
    const storage = memory()
    saveDismissed(storage, new Set(['mic-prompt', 'no-output-choice']))
    expect(Object.keys(storage.data)).toEqual([DISMISSED_KEY])
    expect(DISMISSED_KEY).not.toBe('ae100-programmer.v2')
    expect([...loadDismissed(storage)].sort()).toEqual(['mic-prompt', 'no-output-choice'])
  })

  test('unreadable, wrong-shaped or missing data, and broken storage, mean nothing is dismissed', () => {
    expect(loadDismissed(memory({ [DISMISSED_KEY]: '{not json' })).size).toBe(0)
    expect(loadDismissed(memory({ [DISMISSED_KEY]: '{"a":1}' })).size).toBe(0)
    expect([...loadDismissed(memory({ [DISMISSED_KEY]: '["a", 2, null]' }))]).toEqual(['a'])
    expect(loadDismissed(null).size).toBe(0)
    const broken: KeyValueStore = {
      getItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('full')
      },
    }
    expect(loadDismissed(broken).size).toBe(0)
    expect(() => saveDismissed(broken, new Set(['a']))).not.toThrow()
  })

  test('blocking findings are never hidden; a worse situation has its own id, so it shows', () => {
    const dismissed = new Set(['storage', 'mic-prompt'])
    expect(visibleFindings([f('storage', 'blocking'), f('mic-prompt', 'info')], dismissed).map((x) => x.id)).toEqual(['storage'])
    // The microphone went from "not asked yet" to "blocked".
    expect(visibleFindings([f('storage', 'blocking'), f('mic-denied', 'limited')], dismissed).map((x) => x.id)).toEqual(['storage', 'mic-denied'])
  })

  test('pruning forgets findings that went away and keeps the same set when nothing did', () => {
    const ids = new Set(['mic-prompt', 'no-output-choice'])
    expect(pruneDismissed(ids, ['mic-prompt', 'no-output-choice', 'other'])).toBe(ids)
    expect([...pruneDismissed(ids, ['no-output-choice'])]).toEqual(['no-output-choice'])
  })
})

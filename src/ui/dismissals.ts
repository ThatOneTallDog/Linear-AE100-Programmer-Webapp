/**
 * Which status banners the user has dismissed, by finding id.
 *
 * Kept under its own small localStorage key, never in the app's store (`ae100-programmer.v2`), so a
 * read-only tab (tabLock.ts) may write it too: two tabs writing it at once can at worst bring back a
 * dismissed banner. A worse situation has a different finding id, so it shows even if a milder one was
 * dismissed. Once the checks have settled, dismissals of findings that are no longer present are
 * forgotten, so a problem that was fixed and comes back shows again. Blocking findings are never
 * hidden. Pure: the storage is injected; without storage, dismissals last for the page's lifetime.
 */
import type { Finding } from './compat'

export const DISMISSED_KEY = 'ae100-programmer.dismissed-notices'

export interface KeyValueStore {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

export function loadDismissed(storage: KeyValueStore | null): ReadonlySet<string> {
  try {
    const raw = storage?.getItem(DISMISSED_KEY)
    const ids: unknown = raw ? JSON.parse(raw) : []
    return new Set(Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string') : [])
  } catch {
    return new Set()
  }
}

export function saveDismissed(storage: KeyValueStore | null, ids: ReadonlySet<string>): void {
  try {
    storage?.setItem(DISMISSED_KEY, JSON.stringify([...ids].sort()))
  } catch {
    // Storage full or blocked: the dismissal lasts for this page only.
  }
}

/** The ids still present; the same set if nothing was dropped. */
export function pruneDismissed(ids: ReadonlySet<string>, present: Iterable<string>): ReadonlySet<string> {
  const keep = new Set(present)
  const next = new Set([...ids].filter((id) => keep.has(id)))
  return next.size === ids.size ? ids : next
}

export const canDismiss = (f: Finding): boolean => f.severity !== 'blocking'

/** The findings to show. */
export const visibleFindings = (findings: Finding[], dismissed: ReadonlySet<string>): Finding[] =>
  findings.filter((f) => !canDismiss(f) || !dismissed.has(f.id))

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { BUSY_RECHECK_MS, type LockManagerLike, REPLY_TIMEOUT_MS, type StoredValue, type TabChannel, TabSync } from './tabLock'

// ---------------------------------------------------------------------------
// Fakes: one exclusive Web Lock, a BroadcastChannel and localStorage, shared by several "tabs".

const abortError = () => new DOMException('The lock request was aborted.', 'AbortError')

type Callback = Parameters<LockManagerLike['request']>[2]

/** Web Locks semantics for one lock name: queue, ifAvailable, steal, signal, release on close. */
class FakeLocks {
  private holder: { tab: number; stolen: boolean; reject: (e: unknown) => void } | null = null
  private queue: { tab: number; grant: () => void }[] = []

  manager(tab: number): LockManagerLike {
    return { request: (_name, options, callback) => this.request(tab, options, callback) }
  }

  heldBy = (): number | null => this.holder?.tab ?? null
  queued = (): number[] => this.queue.map((e) => e.tab)

  /** The page is gone: the browser drops its requests and releases its lock. */
  close(tab: number): void {
    this.queue = this.queue.filter((e) => e.tab !== tab)
    if (this.holder?.tab === tab) {
      this.holder = null
      this.next()
    }
  }

  private request(tab: number, options: Parameters<LockManagerLike['request']>[1], callback: Callback): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const grant = () => {
        const entry = { tab, stolen: false, reject }
        this.holder = entry
        void Promise.resolve()
          .then(() => callback({ name: 'lock' }))
          .then(
            (v) => {
              this.release(entry)
              if (!entry.stolen) resolve(v)
            },
            (e: unknown) => {
              this.release(entry)
              if (!entry.stolen) reject(e)
            },
          )
      }
      if (options.steal) {
        const held = this.holder
        if (held) {
          held.stolen = true
          this.holder = null
          held.reject(abortError())
        }
        grant()
        return
      }
      const free = this.holder === null && this.queue.length === 0
      if (options.ifAvailable) {
        if (free) grant()
        else void Promise.resolve().then(() => callback(null)).then(resolve, reject)
        return
      }
      if (free) {
        grant()
        return
      }
      const entry = { tab, grant }
      options.signal?.addEventListener('abort', () => {
        const i = this.queue.indexOf(entry)
        if (i >= 0) {
          this.queue.splice(i, 1)
          reject(abortError())
        }
      })
      this.queue.push(entry)
    })
  }

  private release(entry: unknown): void {
    if (this.holder !== entry) return
    this.holder = null
    this.next()
  }

  private next(): void {
    if (this.holder === null) this.queue.shift()?.grant()
  }
}

/** BroadcastChannel: delivers a copy to every other open tab, asynchronously. A muted tab is hung. */
class FakeBus {
  private readonly handlers = new Map<number, Set<(m: unknown) => void>>()
  private readonly muted = new Set<number>()

  channel(tab: number): TabChannel {
    this.handlers.set(tab, new Set())
    return {
      post: (message) => {
        for (const [other, handlers] of this.handlers) {
          if (other === tab || this.muted.has(other)) continue
          const copy = structuredClone(message)
          queueMicrotask(() => handlers.forEach((h) => h(copy)))
        }
      },
      listen: (handler) => {
        this.handlers.get(tab)?.add(handler)
        return () => this.handlers.get(tab)?.delete(handler)
      },
      close: () => this.handlers.delete(tab),
    }
  }

  hang(tab: number): void {
    this.muted.add(tab)
  }

  close(tab: number): void {
    this.handlers.delete(tab)
  }
}

interface Doc {
  notes: string[]
}

/** localStorage with `storage` events: a write is announced to every other tab, asynchronously. */
class FakeStorage {
  raw: string | null = null
  /** Which tab saved, in order. */
  readonly saves: number[] = []
  private readonly watchers = new Map<number, Set<() => void>>()

  forTab(tab: number): StoredValue<Doc> {
    return {
      load: () => (this.raw === null ? { notes: [] } : (JSON.parse(this.raw) as Doc)),
      save: (value) => {
        this.saves.push(tab)
        this.write(JSON.stringify(value), tab)
      },
      watch: (onChange) => {
        const set = this.watchers.get(tab) ?? new Set()
        this.watchers.set(tab, set)
        set.add(onChange)
        return () => set.delete(onChange)
      },
    }
  }

  /** A write by `from` (another tab of the app), or by something else when `from` is omitted. */
  write(raw: string, from?: number): void {
    if (raw === this.raw) return
    this.raw = raw
    for (const [tab, set] of this.watchers) {
      if (tab !== from) set.forEach((cb) => queueMicrotask(cb))
    }
  }

  close(tab: number): void {
    this.watchers.delete(tab)
  }
}

function world() {
  const locks = new FakeLocks()
  const bus = new FakeBus()
  const storage = new FakeStorage()
  let nextId = 1
  const open = ({ withLocks = true } = {}) => {
    const id = nextId++
    const sync = new TabSync<Doc>({ store: storage.forTab(id), locks: withLocks ? locks.manager(id) : null, channel: withLocks ? bus.channel(id) : null })
    sync.start()
    /** Closed or crashed: the browser releases its lock; it hears nothing more. */
    const close = () => {
      locks.close(id)
      bus.close(id)
      storage.close(id)
    }
    return { id, sync, close, mode: () => sync.getState().mode }
  }
  return { locks, bus, storage, open }
}

const add = (note: string) => (d: Doc): Doc => ({ notes: [...d.notes, note] })

/** Let every pending promise, lock grant and message run (timers are fake and stay put). */
async function settle(): Promise<void> {
  for (let i = 0; i < 50; i++) await Promise.resolve()
}

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

// ---------------------------------------------------------------------------

describe('one active tab', () => {
  test('the first tab is active; a second one is read-only and waits for the lock', async () => {
    const w = world()
    const a = w.open()
    expect(a.mode()).toBe('starting')
    await settle()
    expect(a.sync.getState()).toEqual({ mode: 'active', locksSupported: true, otherBusy: false, takingOver: false })
    const b = w.open()
    await settle()
    expect(b.sync.getState()).toEqual({ mode: 'passive', locksSupported: true, otherBusy: false, takingOver: false })
    expect(w.locks.heldBy()).toBe(a.id)
    expect(w.locks.queued()).toEqual([b.id])
  })

  test('changes in a read-only tab are dropped, never saved', async () => {
    const w = world()
    w.open()
    await settle()
    const b = w.open()
    await settle()
    const before = b.sync.getValue()
    b.sync.update(add('from b'))
    await settle()
    expect(b.sync.getValue()).toBe(before)
    expect(w.storage.saves).toEqual([])
  })

  test('the active tab saves once per burst of changes; the read-only tab follows without saving back', async () => {
    const w = world()
    const a = w.open()
    await settle()
    const b = w.open()
    await settle()
    const seen: string[][] = []
    b.sync.subscribe(() => seen.push(b.sync.getValue().notes))

    a.sync.update(add('x'))
    await settle()
    expect(w.storage.saves).toEqual([a.id])
    expect(b.sync.getValue().notes).toEqual(['x'])

    a.sync.update(add('y'))
    a.sync.update(add('z'))
    await settle()
    expect(w.storage.saves).toEqual([a.id, a.id])
    expect(b.sync.getValue().notes).toEqual(['x', 'y', 'z'])
    expect(seen).toEqual([['x'], ['x', 'y', 'z']])
  })

  test('when the active tab closes, the waiting tab becomes active and reads storage again', async () => {
    const w = world()
    const a = w.open()
    await settle()
    const b = w.open()
    await settle()
    // Changed without a storage event reaching b: only a fresh read on activation can see it.
    w.storage.raw = JSON.stringify({ notes: ['written meanwhile'] })
    a.close()
    await settle()
    expect(b.mode()).toBe('active')
    expect(b.sync.getValue().notes).toEqual(['written meanwhile'])
    b.sync.update(add('b'))
    await settle()
    expect(w.storage.saves).toEqual([b.id])
    expect(JSON.parse(w.storage.raw!)).toEqual({ notes: ['written meanwhile', 'b'] })
  })

  test('dispose saves what is pending and hands the lock on', async () => {
    const w = world()
    const a = w.open()
    await settle()
    const b = w.open()
    await settle()
    a.sync.update(add('last'))
    a.sync.dispose()
    expect(w.storage.saves).toEqual([a.id])
    await settle()
    expect(b.mode()).toBe('active')
    expect(b.sync.getValue().notes).toEqual(['last'])
  })
})

describe('Use here', () => {
  test('takes over from an idle tab; the old tab becomes read-only and queues again', async () => {
    const w = world()
    const a = w.open()
    await settle()
    const b = w.open()
    await settle()

    const pending = b.sync.takeOver()
    expect(b.sync.getState().takingOver).toBe(true)
    expect(await pending).toBe('taken')
    await settle()
    expect(b.sync.getState()).toMatchObject({ mode: 'active', takingOver: false })
    expect(a.mode()).toBe('passive')
    expect(w.locks.heldBy()).toBe(b.id)
    expect(w.locks.queued()).toEqual([a.id])

    // The old tab's late change is dropped; the new tab's is saved and followed.
    a.sync.update(add('a, too late'))
    b.sync.update(add('b'))
    await settle()
    expect(w.storage.saves).toEqual([b.id])
    expect(a.sync.getValue().notes).toEqual(['b'])

    // And the old tab gets the lock back when the new one closes.
    b.close()
    await settle()
    expect(a.mode()).toBe('active')
  })

  test('is refused while the active tab runs a session, and allowed once it ends', async () => {
    const w = world()
    const a = w.open()
    await settle()
    const b = w.open()
    await settle()

    a.sync.setBusy(true)
    await settle()
    expect(b.sync.getState().otherBusy).toBe(true)
    expect(await b.sync.takeOver()).toBe('busy')
    await settle()
    expect(a.mode()).toBe('active')
    expect(b.sync.getState()).toMatchObject({ mode: 'passive', otherBusy: true, takingOver: false })
    expect(w.locks.heldBy()).toBe(a.id)
    expect(w.locks.queued()).toEqual([b.id])

    a.sync.setBusy(false)
    await settle()
    expect(b.sync.getState().otherBusy).toBe(false)
    expect(await b.sync.takeOver()).toBe('taken')
    await settle()
    expect(b.mode()).toBe('active')
  })

  test('a tab opened during a session learns at once that the active tab is busy', async () => {
    const w = world()
    const a = w.open()
    await settle()
    a.sync.setBusy(true)
    const b = w.open()
    await settle()
    expect(b.sync.getState()).toMatchObject({ mode: 'passive', otherBusy: true })
  })

  test('steals from a tab that does not answer within the timeout (hung)', async () => {
    const w = world()
    const a = w.open()
    await settle()
    const b = w.open()
    await settle()
    w.bus.hang(a.id)

    let result: string | null = null
    void b.sync.takeOver().then((r) => (result = r))
    await settle()
    expect(result).toBeNull()
    await vi.advanceTimersByTimeAsync(REPLY_TIMEOUT_MS)
    await settle()
    expect(result).toBe('taken')
    expect(b.mode()).toBe('active')
    expect(w.locks.heldBy()).toBe(b.id)
  })

  test('a tab that hangs during a session stops blocking Use here', async () => {
    const w = world()
    const a = w.open()
    await settle()
    const b = w.open()
    await settle()
    a.sync.setBusy(true)
    await settle()
    expect(b.sync.getState().otherBusy).toBe(true)

    // Still answering: still busy.
    await vi.advanceTimersByTimeAsync(BUSY_RECHECK_MS)
    await settle()
    expect(b.sync.getState().otherBusy).toBe(true)

    w.bus.hang(a.id)
    await vi.advanceTimersByTimeAsync(BUSY_RECHECK_MS + REPLY_TIMEOUT_MS)
    await settle()
    expect(b.sync.getState().otherBusy).toBe(false)
  })

  test('a tab whose wait is granted while asking does not steal from itself', async () => {
    const w = world()
    const a = w.open()
    await settle()
    const b = w.open()
    await settle()
    w.bus.hang(a.id)
    const pending = b.sync.takeOver()
    a.close()
    await settle()
    expect(b.mode()).toBe('active')
    await vi.advanceTimersByTimeAsync(REPLY_TIMEOUT_MS)
    expect(await pending).toBe('active')
    await settle()
    expect(b.mode()).toBe('active')
    expect(w.locks.heldBy()).toBe(b.id)
    expect(w.locks.queued()).toEqual([])
  })
})

describe('without Web Locks', () => {
  test('every tab saves until it sees another tab save; then it is read-only and offers a reload', async () => {
    const w = world()
    const a = w.open({ withLocks: false })
    const b = w.open({ withLocks: false })
    expect(a.sync.getState()).toEqual({ mode: 'active', locksSupported: false, otherBusy: false, takingOver: false })
    expect(b.mode()).toBe('active')

    b.sync.update(add('b'))
    await settle()
    expect(a.mode()).toBe('changed')
    expect(a.sync.getValue().notes).toEqual(['b'])
    expect(b.mode()).toBe('active')

    a.sync.update(add('a'))
    await settle()
    expect(w.storage.saves).toEqual([b.id])
    expect(await a.sync.takeOver()).toBe('unsupported')
  })

  test('a lock manager that refuses the page is treated as no lock manager', async () => {
    const w = world()
    const refusing: LockManagerLike = { request: () => Promise.reject(new DOMException('No locks here', 'SecurityError')) }
    const sync = new TabSync<Doc>({ store: w.storage.forTab(9), locks: refusing, channel: null })
    sync.start()
    await settle()
    expect(sync.getState()).toMatchObject({ mode: 'active', locksSupported: false })
  })
})

describe('reloads from storage', () => {
  test('never trigger a save, in an active, a read-only or a lock-less tab', async () => {
    const w = world()
    const a = w.open()
    await settle()
    const b = w.open()
    await settle()
    const c = w.open({ withLocks: false })
    await settle()

    // Written by something other than these tabs (an older copy of the app, devtools): all three follow.
    w.storage.write(JSON.stringify({ notes: ['outside'] }))
    await settle()
    for (const t of [a, b, c]) expect(t.sync.getValue().notes).toEqual(['outside'])
    expect(w.storage.saves).toEqual([])

    // Becoming active re-reads storage, and that is not saved either.
    await b.sync.takeOver()
    await settle()
    expect(b.mode()).toBe('active')
    await vi.advanceTimersByTimeAsync(BUSY_RECHECK_MS * 2)
    await settle()
    expect(w.storage.saves).toEqual([])
  })

  test('keep the snapshot identity when nothing changed', async () => {
    const w = world()
    const a = w.open()
    await settle()
    const state = a.sync.getState()
    const value = a.sync.getValue()
    a.sync.setBusy(true)
    a.sync.update((d) => d)
    await settle()
    expect(a.sync.getState()).toBe(state)
    expect(a.sync.getValue()).toBe(value)
  })
})

/**
 * One tab edits, the other tabs watch ("Use here", as in WhatsApp Web).
 *
 * Every site lives in one localStorage value and every change rewrites all of it, so two tabs that both
 * wrote would silently undo each other's changes. Only the tab that holds the Web Lock `EDITOR_LOCK`
 * writes. The others are read-only: they follow its changes through the `storage` event and wait in
 * the lock's queue, so the browser hands the lock to one of them when the holder closes or crashes.
 * "Use here" steals the lock, but only after the holder, asked over a BroadcastChannel, says it is not
 * running a session, or does not answer at all (it is hung).
 *
 * Without Web Locks (insecure origin, old browser) every tab starts as the editor and becomes read-only
 * as soon as it sees another tab's write.
 *
 * No React and no browser globals: the lock manager, channel and storage are injected, so this is unit
 * tested in node with fakes. `store.ts` wires it to the browser.
 */

export const EDITOR_LOCK = 'ae100-programmer.editor'
export const CHANNEL_NAME = 'ae100-programmer'
/** How long a tab waits for the active tab to say whether it is busy before treating it as hung. */
export const REPLY_TIMEOUT_MS = 500
/** While the active tab says it is busy, a read-only tab asks again this often, in case it has hung since. */
export const BUSY_RECHECK_MS = 5000

/** The part of `navigator.locks` used here. */
export interface LockManagerLike {
  request(
    name: string,
    options: { ifAvailable?: boolean; steal?: boolean; signal?: AbortSignal },
    callback: (lock: object | null) => Promise<void> | undefined,
  ): Promise<unknown>
}

/** Between tabs of this app. Only the active tab answers or sends `status`. */
export type TabMessage = { type: 'query' } | { type: 'status'; busy: boolean }

/** A BroadcastChannel: delivers to every other tab, never to the sender. */
export interface TabChannel {
  post(message: TabMessage): void
  /** Returns a function that stops listening. */
  listen(handler: (message: unknown) => void): () => void
  close(): void
}

/** The stored value (localStorage in the app). */
export interface StoredValue<T> {
  /** Read what is stored. Never writes. */
  load(): T
  save(value: T): void
  /** Calls back when another tab changed what is stored. Returns a function that stops watching. */
  watch(onChange: () => void): () => void
}

export type TabMode =
  /** Waiting for the lock manager's first answer. Read-only, but nothing to tell the user yet. */
  | 'starting'
  /** This tab edits and saves. */
  | 'active'
  /** Another tab edits. This one follows its changes and is next in line for the lock. */
  | 'passive'
  /** No Web Locks: another tab saved, so this one stopped saving until it is reloaded. */
  | 'changed'

export interface TabState {
  mode: TabMode
  /** Web Locks are available. Without them there is no "Use here", only "Reload". */
  locksSupported: boolean
  /** Read-only tabs: the active tab says it is running a programming or calibration session. */
  otherBusy: boolean
  /** "Use here" was pressed and the active tab is being asked whether it is busy. */
  takingOver: boolean
}

export type TakeOverResult = 'taken' | 'busy' | 'active' | 'unsupported'

export interface TabSyncOptions<T> {
  store: StoredValue<T>
  /** null: no Web Locks in this browser or origin. */
  locks: LockManagerLike | null
  /** null: no BroadcastChannel; a take-over then never waits for an answer. */
  channel: TabChannel | null
  lockName?: string
  replyTimeoutMs?: number
  busyRecheckMs?: number
}

interface Hold {
  release: () => void
}

const isMessage = (data: unknown): data is TabMessage =>
  typeof data === 'object' &&
  data !== null &&
  ((data as TabMessage).type === 'query' || ((data as TabMessage).type === 'status' && typeof (data as { busy?: unknown }).busy === 'boolean'))

/**
 * The stored value and whether this tab may change it. Shaped for `useSyncExternalStore`: `subscribe`,
 * `getValue` and `getState` are bound, and both snapshots keep their identity until they change.
 */
export class TabSync<T> {
  private value: T
  private state: TabState
  private readonly listeners = new Set<() => void>()
  private readonly lockName: string
  private readonly replyTimeoutMs: number
  private readonly busyRecheckMs: number
  private busy = false
  /** A local change waits for the end of the current task to be saved (one write per burst of changes). */
  private dirty = false
  private disposed = false
  /** The lock this tab holds; releasing it resolves the promise its request callback returned. */
  private hold: Hold | null = null
  /** This tab's place in the lock queue, while it is read-only. */
  private waiting: AbortController | null = null
  private readonly replyWaiters = new Set<(busy: boolean | null) => void>()
  private recheckTimer: ReturnType<typeof setTimeout> | null = null
  private stops: (() => void)[] = []
  private readonly options: TabSyncOptions<T>

  constructor(options: TabSyncOptions<T>) {
    this.options = options
    this.lockName = options.lockName ?? EDITOR_LOCK
    this.replyTimeoutMs = options.replyTimeoutMs ?? REPLY_TIMEOUT_MS
    this.busyRecheckMs = options.busyRecheckMs ?? BUSY_RECHECK_MS
    this.value = options.store.load()
    this.state = { mode: 'starting', locksSupported: options.locks !== null, otherBusy: false, takingOver: false }
  }

  readonly getValue = (): T => this.value
  readonly getState = (): TabState => this.state

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  start(): void {
    this.stops.push(this.options.store.watch(this.onStorage))
    if (!this.options.locks) {
      this.set({ mode: 'active' })
      return
    }
    if (this.options.channel) this.stops.push(this.options.channel.listen(this.onMessage))
    this.request('try')
  }

  /** Change the value and save it. Does nothing unless this tab is the active one. */
  readonly update = (change: (value: T) => T): void => {
    if (this.state.mode !== 'active' || this.disposed) return
    const next = change(this.value)
    if (next === this.value) return
    this.value = next
    if (!this.dirty) {
      this.dirty = true
      queueMicrotask(this.flush)
    }
    this.emit()
  }

  /** This tab is running a programming or calibration session; other tabs must not take over. */
  readonly setBusy = (busy: boolean): void => {
    if (busy === this.busy) return
    this.busy = busy
    if (this.state.mode === 'active') this.announce()
  }

  /** "Use here": make this tab the active one, unless the active tab is running a session. */
  readonly takeOver = async (): Promise<TakeOverResult> => {
    if (!this.state.locksSupported || this.disposed) return 'unsupported'
    if (this.state.mode === 'active') return 'active'
    this.set({ takingOver: true })
    const busy = await this.ask()
    if (this.disposed) return 'unsupported'
    // The queued request may have been granted while waiting for the answer.
    if (this.getState().mode === 'active') return 'active'
    if (busy === true) {
      this.set({ takingOver: false, otherBusy: true })
      return 'busy'
    }
    // Idle, or no answer: the holder is hung (or closing, and the lock is about to be ours anyway).
    this.waiting?.abort()
    this.waiting = null
    this.request('steal')
    return 'taken'
  }

  /** Stop: save what is pending, release the lock, leave the queue, stop listening. */
  dispose(): void {
    if (this.disposed) return
    this.flush()
    this.disposed = true
    for (const stop of this.stops) stop()
    this.stops = []
    this.waiting?.abort()
    this.waiting = null
    this.hold?.release()
    this.hold = null
    if (this.recheckTimer !== null) clearTimeout(this.recheckTimer)
    this.recheckTimer = null
    for (const waiter of [...this.replyWaiters]) waiter(null)
    this.options.channel?.close()
    this.listeners.clear()
  }

  // -------------------------------------------------------------------------

  private readonly flush = (): void => {
    if (!this.dirty) return
    this.dirty = false
    if (this.state.mode === 'active' && !this.disposed) this.options.store.save(this.value)
  }

  /** Replace the value with what is stored. Never saves: that would echo the change back. */
  private reload(): void {
    this.dirty = false
    const next = this.options.store.load()
    if (next !== this.value) {
      this.value = next
      this.emit()
    }
  }

  private readonly onStorage = (): void => {
    if (this.disposed) return
    this.reload()
    if (!this.state.locksSupported && this.state.mode === 'active') this.set({ mode: 'changed' })
  }

  /**
   * try: take the lock if it is free (first load). wait: queue for it (read-only tabs). steal: take it
   * from the holder ("Use here").
   */
  private request(kind: 'try' | 'wait' | 'steal'): void {
    const locks = this.options.locks
    if (!locks) return
    let hold: Hold | null = null
    const waiting = kind === 'wait' ? new AbortController() : null
    if (waiting) this.waiting = waiting
    const options = kind === 'try' ? { ifAvailable: true } : kind === 'steal' ? { steal: true } : { signal: waiting!.signal }
    locks
      .request(this.lockName, options, (lock) => {
        if (waiting && this.waiting === waiting) this.waiting = null
        if (this.disposed) return undefined
        if (!lock) {
          this.becomePassive()
          return undefined
        }
        return new Promise<void>((release) => {
          hold = { release }
          this.becomeActive(hold)
        })
      })
      .catch(() => {
        if (this.disposed) return
        if (hold) {
          // Stolen by another tab's "Use here" (AbortError).
          if (this.hold !== hold) return
          this.hold = null
          hold.release()
          this.becomePassive()
        } else if (kind === 'try') {
          // The lock manager refuses this page altogether: behave as if there were none.
          this.set({ mode: 'active', locksSupported: false })
        } else if (kind === 'steal' && this.state.mode !== 'active') {
          this.becomePassive()
        }
        // kind 'wait' without a hold: this tab left the queue to steal, or was disposed.
      })
  }

  private becomeActive(hold: Hold): void {
    if (this.hold && this.hold !== hold) this.hold.release()
    this.hold = hold
    this.waiting?.abort()
    this.waiting = null
    // Another tab may have saved since this one last read: read again before allowing changes.
    this.reload()
    this.set({ mode: 'active', otherBusy: false, takingOver: false })
    this.announce()
  }

  private becomePassive(): void {
    if (this.disposed) return
    this.set({ mode: 'passive', takingOver: false })
    if (!this.waiting) this.request('wait')
    void this.ask()
  }

  private announce(): void {
    this.options.channel?.post({ type: 'status', busy: this.busy })
  }

  /** Ask the active tab whether it is busy. null: no answer in time (hung), or no channel. */
  private ask(): Promise<boolean | null> {
    const channel = this.options.channel
    if (!channel || this.disposed) return Promise.resolve(null)
    return new Promise((resolve) => {
      const done = (busy: boolean | null) => {
        clearTimeout(timer)
        this.replyWaiters.delete(done)
        resolve(busy)
      }
      const timer = setTimeout(() => done(null), this.replyTimeoutMs)
      this.replyWaiters.add(done)
      channel.post({ type: 'query' })
    })
  }

  private readonly onMessage = (data: unknown): void => {
    if (this.disposed || !isMessage(data)) return
    if (data.type === 'query') {
      if (this.state.mode === 'active') this.announce()
      return
    }
    if (this.state.mode !== 'active') this.set({ otherBusy: data.busy })
    for (const waiter of [...this.replyWaiters]) waiter(data.busy)
  }

  /** While the active tab says it is busy, keep asking: if it stops answering, "Use here" is allowed again. */
  private syncRecheck(): void {
    const wanted = !this.disposed && this.state.mode === 'passive' && this.state.otherBusy
    if (wanted && this.recheckTimer === null) {
      this.recheckTimer = setTimeout(() => {
        this.recheckTimer = null
        void this.ask().then((busy) => {
          if (busy === null && this.state.mode === 'passive') this.set({ otherBusy: false })
          this.syncRecheck()
        })
      }, this.busyRecheckMs)
    } else if (!wanted && this.recheckTimer !== null) {
      clearTimeout(this.recheckTimer)
      this.recheckTimer = null
    }
  }

  private set(patch: Partial<TabState>): void {
    const next = { ...this.state, ...patch }
    const s = this.state
    if (next.mode === s.mode && next.locksSupported === s.locksSupported && next.otherBusy === s.otherBusy && next.takingOver === s.takingOver) return
    this.state = next
    this.syncRecheck()
    this.emit()
  }

  private emit(): void {
    for (const listener of [...this.listeners]) listener()
  }
}

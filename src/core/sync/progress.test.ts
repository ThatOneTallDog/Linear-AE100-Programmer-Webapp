import { describe, expect, test } from 'vitest'
import { type SyncState, newSyncState } from '../model/types'
import { beginSession, dismissSession, endSession, isInterrupted, operationEnded, operationStarted, uncertainCount } from './progress'

const T0 = '2026-01-01T00:00:00.000Z'
const T1 = '2026-01-01T00:05:00.000Z'
const add = { title: 'Add 101', change: { type: 'addEntry', directoryCode: '101', name: 'A', phone: '1', entryCode: '1111' } as const }
const code = { title: 'Add code 8642', change: { type: 'addCode', code: '8642' } as const }
const login = { title: 'Log on' }

const started = (): SyncState => beginSession(newSyncState(), { mode: 'verify', kind: 'sync', title: 'Sync', total: 2 }, T0)

describe('session bookkeeping', () => {
  test('a target is uncertain from the moment its operation starts until it is acknowledged', () => {
    let s = operationStarted(started(), add)
    expect(s.snapshot.uncertain?.residents).toEqual(['101'])
    expect(s.lastSession).toMatchObject({ status: 'running', inFlight: 'Add 101', completed: 0 })
    s = operationEnded(s, add, 'ok-unconfirmed', T1)
    expect(s.snapshot.uncertain).toBeUndefined()
    expect(s.snapshot.residents['101']).toBeDefined()
    expect(s.lastSyncedAt).toBe(T1)
    expect(s.lastSession).toMatchObject({ inFlight: null, completed: 1 })
  })

  test('skipped and aborted operations stay uncertain; aborted stays in flight', () => {
    let s = operationEnded(operationStarted(started(), add), add, 'skipped', T1)
    expect(s.lastSession).toMatchObject({ inFlight: null, completed: 0 })
    s = operationEnded(operationStarted(s, code), code, 'aborted', T1)
    expect(uncertainCount(s)).toEqual({ entries: 2, settings: 0 })
    s = endSession(s, 'stopped', T1)
    expect(s.lastSession).toMatchObject({ status: 'stopped', endedAt: T1, inFlight: 'Add code 8642', completed: 0 })
    expect(isInterrupted(s.lastSession)).toBe(true)
    expect(isInterrupted(dismissSession(s).lastSession)).toBe(true)
    expect(dismissSession(s).lastSession?.dismissed).toBe(true)
  })

  test('log-on and exit do not count toward the total', () => {
    const s = operationEnded(operationStarted(started(), login), login, 'ok', T1)
    expect(s.lastSession?.completed).toBe(0)
    expect(s.lastSyncedAt).toBeNull()
    const tool = { title: 'Release relay', counts: true }
    expect(operationEnded(s, tool, 'ok', T1).lastSession?.completed).toBe(1)
  })

  test('a tool that finishes does not hide an interrupted sync, but an interrupted tool replaces it', () => {
    const interrupted = endSession(operationStarted(started(), add), 'stopped', T1)
    const previous = interrupted.lastSession
    const tool = beginSession(interrupted, { mode: 'blind', kind: 'tool', title: 'Release relay', total: 1 }, T1)
    expect(endSession(tool, 'finished', T1, previous).lastSession).toEqual(previous)
    expect(endSession(tool, 'stopped', T1, previous).lastSession).toMatchObject({ kind: 'tool', status: 'stopped' })
    const dismissed = dismissSession(interrupted).lastSession
    expect(endSession(tool, 'finished', T1, dismissed).lastSession).toMatchObject({ kind: 'tool', status: 'finished' })
  })

  test('state without a session record (older storage) is tracked without one', () => {
    const s = operationEnded(operationStarted(newSyncState(), add), add, 'aborted', T1)
    expect(s.lastSession).toBeNull()
    expect(endSession(s, 'stopped', T1)).toBe(s)
    expect(uncertainCount(s).entries).toBe(1)
  })
})

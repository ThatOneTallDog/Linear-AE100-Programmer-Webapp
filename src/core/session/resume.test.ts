/**
 * Interrupted sessions, end to end: plan -> runner -> simulated unit, with the
 * same bookkeeping the Program tab does (sync/progress.ts), then a second call
 * that resumes from what was recorded. The unit must end up exactly as the roster.
 */
import { describe, expect, test } from 'vitest'
import { type Project, type SyncState, newProject, newSyncState } from '../model/types'
import { build } from '../protocol/builders'
import { displayName } from '../protocol/text'
import { type Change, buildPlan, uncertainTargets } from '../sync/plan'
import { type TrackedOperation, beginSession, endSession, operationEnded, operationStarted } from '../sync/progress'
import type { Key } from '../keys'
import { type Decision, type RunnableOperation, type Transport, runOperations } from './runner'
import { Ae100Simulator, SimulatorTransport } from './simulator'

type Op = RunnableOperation & TrackedOperation & { change?: Change }

const NOW = '2026-01-01T00:00:00.000Z'

const roster = (method: Project['method']): Project => ({
  ...newProject(),
  method,
  settings: { ...newProject().settings, relaySeconds: 10, talkTimeSeconds: 90, keyChirp: false },
  residents: [
    { id: 'a', directoryCode: '101', name: 'Ada Li', phone: '5550101', entryCode: '2468', unit: '', notes: '' },
    { id: 'b', directoryCode: '102', name: 'Bo Chen', phone: '5550102', entryCode: '1357', unit: '', notes: '' },
    { id: 'c', directoryCode: '007', name: 'Zoe Q', phone: '18005550199', entryCode: '0042', unit: '', notes: '' },
  ],
  codes: [{ id: 'x', code: '8642', label: '', notes: '' }, { id: 'y', code: '0007', label: '', notes: '' }],
})

interface Interruption {
  /** Which plan operation is interrupted. */
  at: (op: Op) => boolean
  /** After how many of its keys ('all' = the unit has received the whole command). */
  afterKeys: number | 'all'
  /**
   * stop:  the Stop button.
   * close: the page is closed or crashes (no more bookkeeping at all).
   * drop:  the call drops after this key reached the unit; nothing more is heard,
   *        and the user answers the problem dialog with "Stop the session".
   */
  how: 'stop' | 'close' | 'drop'
}

/** The call to the simulated unit, which can drop: after that, keys no longer reach it and nothing is heard. */
class Line implements Transport {
  private readonly inner: SimulatorTransport
  private dropAfterNextKey = false
  private dropped = false
  constructor(sim: Ae100Simulator) {
    this.inner = new SimulatorTransport(sim)
  }
  drop() {
    this.dropAfterNextKey = true
  }
  async sendKey(key: Key, durationMs: number) {
    if (this.dropped) return this.inner.sleep(durationMs)
    await this.inner.sendKey(key, durationMs)
    if (this.dropAfterNextKey) this.dropped = true
  }
  async listen() {
    const heard = await this.inner.listen()
    return this.dropped ? null : heard
  }
  sleep(ms: number) {
    return this.inner.sleep(ms)
  }
}

/** One call to the unit, tracked exactly as ProgramTab tracks a real session. */
async function call(project: Project, sim: Ae100Simulator, state: SyncState, interruption?: Interruption) {
  const d = { method: project.method, nameCase: project.nameCase }
  const plan = buildPlan(project, state.snapshot, state.baseline)
  const ops: Op[] = [
    { id: 'login', title: 'Log on', steps: build.login(d, project.unitNumber, '123456') },
    ...plan.operations,
    { id: 'exit', title: 'Exit programming mode', steps: build.exit(d) },
  ]
  let s = beginSession(state, { mode: 'verify', kind: 'sync', title: 'Sync', total: plan.operations.length }, NOW)
  const controller = new AbortController()
  let pageClosed = false
  let current: Op | null = null
  let keysSent = 0
  let fired = false
  const decisions: Decision[] = []
  const line = new Line(sim)

  const result = await runOperations(line, ops, {
    method: project.method,
    mode: 'verify',
    signal: controller.signal,
    decide: async () => (decisions.push('abort'), 'abort'),
    onEvent: (e) => {
      if (pageClosed) return
      if (e.type === 'operation-start') {
        s = operationStarted(s, e.operation as Op)
        current = e.operation as Op
        keysSent = 0
      } else if (e.type === 'operation-end') {
        s = operationEnded(s, e.operation as Op, e.outcome, NOW)
      } else if (e.type === 'key' && interruption && !fired && current && interruption.at(current)) {
        keysSent++
        const n = interruption.afterKeys === 'all' ? current.steps.filter((st) => st.kind === 'key').length : interruption.afterKeys
        if (keysSent < n) return
        fired = true
        // The runner sends this key after the event, then stops before the next step.
        if (interruption.how === 'drop') line.drop()
        else {
          if (interruption.how === 'close') pageClosed = true
          controller.abort()
        }
      }
    },
  })
  if (!pageClosed) s = endSession(s, result.aborted ? 'stopped' : 'finished', NOW)
  return { state: s, result, plan, decisions }
}

const expectUnitMatchesRoster = (sim: Ae100Simulator, project: Project) => {
  expect(Object.fromEntries(sim.residents)).toEqual(
    Object.fromEntries(project.residents.map((r) => [r.directoryCode, { name: displayName(r.name, project.method, project.nameCase), phone: r.phone, entryCode: r.entryCode }])),
  )
  expect([...sim.codes].sort()).toEqual(project.codes.map((c) => c.code).sort())
  expect(sim.settings).toEqual(project.settings)
}

/** Resume: a new call, planned from what was recorded. It must complete and leave nothing behind. */
async function resume(project: Project, sim: Ae100Simulator, state: SyncState) {
  const second = await call(project, sim, state)
  expect(second.result.aborted).toBe(false)
  expect(second.result.outcomes.map((o) => o.outcome).every((o) => o === 'ok')).toBe(true)
  expect(second.state.lastSession).toMatchObject({ status: 'finished', inFlight: null, completed: second.plan.operations.length })
  expectUnitMatchesRoster(sim, project)
  expect(second.state.snapshot.uncertain).toBeUndefined()
  expect(second.state.snapshot.residents).toEqual(Object.fromEntries(sim.residents))
  expect(buildPlan(project, second.state.snapshot, 'factory').operations).toEqual([])
  return second
}

const factoryState = (): SyncState => ({ ...newSyncState(), baseline: 'factory' })
const isAdd = (dir: string) => (op: Op) => op.change?.type === 'addEntry' && op.change.directoryCode === dir
const isDelete = (dir: string) => (op: Op) => op.change?.type === 'deleteEntry' && op.change.directoryCode === dir

describe.each(['standard', 'alternate'] as const)('resuming an interrupted session (%s method)', (method) => {
  test('factory baseline: Stop after the unit took a whole add, before its beeps were judged', async () => {
    const project = roster(method)
    const sim = new Ae100Simulator()
    const first = await call(project, sim, factoryState(), { at: isAdd('102'), afterKeys: 'all', how: 'stop' })

    expect(first.result.aborted).toBe(true)
    // The unit has the entry, but the record cannot know that: it is uncertain.
    expect(sim.residents.has('102')).toBe(true)
    expect(first.state.snapshot.residents['102']).toBeUndefined()
    expect(uncertainTargets(first.state.snapshot).residents).toEqual(['102'])
    const done = first.plan.operations.findIndex(isAdd('102'))
    expect(first.state.lastSession).toMatchObject({ status: 'stopped', total: first.plan.operations.length, completed: done, inFlight: 'Add directory entry 102 (Bo Chen)' })

    // A blind re-add would be rejected (the code is taken); instead it is cleared first.
    const second = await resume(project, sim, first.state)
    expect(second.plan.operations.slice(0, 2).map((o) => [o.change.type, o.errorIsOk])).toEqual([['deleteEntry', true], ['addEntry', false]])
    expect(second.plan.operations.some(isAdd('101'))).toBe(false)
  })

  test('factory baseline: Stop part-way through an add (the unit never completed it)', async () => {
    const project = roster(method)
    const sim = new Ae100Simulator()
    const first = await call(project, sim, factoryState(), { at: isAdd('101'), afterKeys: 6, how: 'stop' })
    expect(sim.residents.has('101')).toBe(false)
    expect(uncertainTargets(first.state.snapshot).residents).toEqual(['101'])
    // The clearing delete meets "not found", which is tolerated.
    await resume(project, sim, first.state)
  })

  test('factory baseline: the page is closed while an add is in flight', async () => {
    const project = roster(method)
    const sim = new Ae100Simulator()
    const first = await call(project, sim, factoryState(), { at: isAdd('007'), afterKeys: 'all', how: 'close' })
    // Nothing was written after the add started: the stored record still says running.
    expect(first.state.lastSession).toMatchObject({ status: 'running', endedAt: null, inFlight: 'Add directory entry 007 (Zoe Q)' })
    expect(uncertainTargets(first.state.snapshot).residents).toEqual(['007'])
    await resume(project, sim, first.state)
  })

  test('factory baseline: the call drops as an add completes; the roster drops that entry before resuming', async () => {
    const project = roster(method)
    const sim = new Ae100Simulator()
    const first = await call(project, sim, factoryState(), { at: isAdd('007'), afterKeys: 'all', how: 'drop' })
    expect(first.decisions).toEqual(['abort'])
    expect(first.result.outcomes.at(-1)!.outcome).toBe('aborted')
    expect(first.state.lastSession).toMatchObject({ status: 'stopped', inFlight: 'Add directory entry 007 (Zoe Q)' })
    expect(sim.residents.has('007')).toBe(true)
    // Not in the record and no longer in the roster: only the uncertainty gets it deleted.
    project.residents.pop()
    const second = await resume(project, sim, first.state)
    expect(second.plan.operations.filter(isDelete('007')).map((o) => o.errorIsOk)).toEqual([true])
  })

  test('factory baseline: the call drops part-way through an add', async () => {
    const project = roster(method)
    const sim = new Ae100Simulator()
    const first = await call(project, sim, factoryState(), { at: isAdd('102'), afterKeys: 8, how: 'drop' })
    expect(first.state.lastSession).toMatchObject({ status: 'stopped', inFlight: 'Add directory entry 102 (Bo Chen)' })
    expect(sim.residents.has('102')).toBe(false)
    await resume(project, sim, first.state)
  })

  test('factory baseline: a delete-to-replace is in flight when Stop is pressed', async () => {
    const project = roster(method)
    const sim = new Ae100Simulator()
    const synced = await resume(project, sim, factoryState())
    project.residents[0]!.phone = '5559999'
    const first = await call(project, sim, synced.state, { at: isDelete('101'), afterKeys: 'all', how: 'stop' })
    expect(sim.residents.has('101')).toBe(false)
    expect(first.state.snapshot.residents['101']).toBeDefined()
    // Without the uncertainty this delete would meet "not found" and stop the session.
    const second = await resume(project, sim, first.state)
    expect(second.plan.operations.map((o) => [o.change.type, o.errorIsOk])).toEqual([['deleteEntry', true], ['addEntry', false]])
  })

  test('unknown baseline: Stop after the unit took a whole add, then resume', async () => {
    const project = roster(method)
    const sim = new Ae100Simulator()
    sim.residents.set('101', { name: 'Stale', phone: '1', entryCode: '9999' })
    sim.codes.add('0007')
    sim.settings.relaySeconds = 30
    const first = await call(project, sim, newSyncState(), { at: isAdd('102'), afterKeys: 'all', how: 'stop' })
    expect(first.state.lastSession?.status).toBe('stopped')
    expect(uncertainTargets(first.state.snapshot).residents).toEqual(['102'])
    expect(first.state.snapshot.residents['101']).toBeDefined()
    await resume(project, sim, first.state)
  })

  test('unknown baseline: the page is closed part-way through a clearing delete', async () => {
    const project = roster(method)
    const sim = new Ae100Simulator()
    sim.residents.set('007', { name: 'Stale', phone: '1', entryCode: '9999' })
    const first = await call(project, sim, newSyncState(), { at: isDelete('007'), afterKeys: 3, how: 'close' })
    expect(first.state.lastSession?.status).toBe('running')
    await resume(project, sim, first.state)
  })
})

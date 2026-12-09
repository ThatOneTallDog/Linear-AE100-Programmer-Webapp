import { describe, expect, test } from 'vitest'
import { expect as expectSignal, keys } from '../keys'
import { type Project, type UnitSnapshot, emptySnapshot, newProject } from '../model/types'
import { build } from '../protocol/builders'
import { applyChange, buildPlan } from '../sync/plan'
import { type RunnableOperation, runOperations } from './runner'
import { Ae100Simulator, SimulatorTransport } from './simulator'

const roster = (method: Project['method']): Project => ({
  ...newProject(),
  method,
  settings: { ...newProject().settings, relaySeconds: 10, talkTimeSeconds: 90, keyChirp: false },
  residents: [
    { id: 'a', directoryCode: '101', name: method === 'standard' ? 'ada li-wu' : 'Ada Li-Wu', phone: '5550101', entryCode: '2468', unit: '', notes: '' },
    { id: 'b', directoryCode: '102', name: method === 'standard' ? 'abba 22' : 'Abba 22', phone: '9,,5550102', entryCode: '0042', unit: '', notes: '' },
    { id: 'c', directoryCode: '007', name: method === 'standard' ? 'zoe, q.' : "Zoe, Q.", phone: '18005550199', entryCode: '1357', unit: '', notes: '' },
  ],
  codes: [{ id: 'x', code: '8642', label: '', notes: '' }, { id: 'y', code: '0007', label: '', notes: '' }],
})

async function sync(project: Project, sim: Ae100Simulator, snapshot: UnitSnapshot, baseline: 'factory' | 'unknown', password = '123456') {
  const d = { method: project.method, nameCase: project.nameCase }
  const plan = buildPlan(project, snapshot, baseline)
  const ops: RunnableOperation[] = [
    { id: 'status', title: 'Wait for answer', steps: [expectSignal('status')] },
    { id: 'login', title: 'Log on', steps: build.login(d, project.unitNumber, password) },
    ...plan.operations,
    { id: 'exit', title: 'Exit', steps: build.exit(d) },
  ]
  const result = await runOperations(new SimulatorTransport(sim), ops, { method: project.method, mode: 'verify' })
  let next = snapshot
  for (const { operation, outcome } of result.outcomes) {
    const op = plan.operations.find((o) => o.id === operation.id)
    if (op && outcome === 'ok') next = applyChange(next, op.change)
  }
  return { result, snapshot: next, plan }
}

describe.each(['standard', 'alternate'] as const)('end to end against the simulator (%s method)', (method) => {
  test('a full sync programs the unit exactly as the project describes', async () => {
    const project = roster(method)
    const sim = new Ae100Simulator()
    const { result, snapshot } = await sync(project, sim, emptySnapshot(), 'factory')

    expect(result.aborted).toBe(false)
    expect(result.outcomes.every((o) => o.outcome === 'ok')).toBe(true)
    expect(Object.fromEntries(sim.residents)).toEqual({
      '101': { name: method === 'standard' ? 'Ada Li-wu' : 'Ada Li-Wu', phone: '5550101', entryCode: '2468' },
      '102': { name: 'Abba 22', phone: '9,,5550102', entryCode: '0042' },
      '007': { name: 'Zoe, Q.', phone: '18005550199', entryCode: '1357' },
    })
    expect([...sim.codes].sort()).toEqual(['0007', '8642'])
    expect(sim.settings).toMatchObject({ relaySeconds: 10, talkTimeSeconds: 90, keyChirp: false })
    expect(sim.phase).toBe('disconnected')
    // The snapshot we keep matches the unit, so a second sync has nothing to send.
    expect(snapshot.residents).toEqual(Object.fromEntries(sim.residents))
    expect(buildPlan(project, snapshot, 'factory').operations).toEqual([])
  })

  test('edits are applied as delete + add and removals are deleted', async () => {
    const project = roster(method)
    const sim = new Ae100Simulator()
    const first = await sync(project, sim, emptySnapshot(), 'factory')
    project.residents[0]!.phone = '5559999'
    project.residents.splice(2, 1)
    project.codes.pop()
    const second = await sync(project, sim, first.snapshot, 'factory')
    expect(second.result.outcomes.every((o) => o.outcome === 'ok')).toBe(true)
    expect(sim.residents.get('101')!.phone).toBe('5559999')
    expect(sim.residents.has('007')).toBe(false)
    expect([...sim.codes]).toEqual(['8642'])
  })

  test('unknown baseline: "not found" answers to the clearing deletes are tolerated', async () => {
    const sim = new Ae100Simulator()
    sim.residents.set('101', { name: 'Stale', phone: '1', entryCode: '9999' })
    const { result } = await sync(roster(method), sim, emptySnapshot(), 'unknown')
    expect(result.outcomes.every((o) => o.outcome === 'ok')).toBe(true)
    expect(sim.residents.get('101')!.name).toMatch(/^Ada Li-[Ww]u$/)
  })
})

describe('runner behaviour when the unit objects', () => {
  test('a wrong master password stops the session at log on', async () => {
    const { result } = await sync(roster('standard'), new Ae100Simulator(), emptySnapshot(), 'factory', '000000')
    expect(result.aborted).toBe(true)
    expect(result.outcomes.at(-1)).toMatchObject({ operation: { id: 'login' }, outcome: 'aborted' })
  })

  test('error beeps trigger one automatic retry, then ask; "skip" moves on', async () => {
    const sim = new Ae100Simulator()
    sim.codes.add('8642')
    const events: string[] = []
    const ops: RunnableOperation[] = [
      { id: 'status', title: '', steps: [expectSignal('status')] },
      { id: 'login', title: '', steps: build.login({ method: 'standard', nameCase: 'title' }, 1, '123456') },
      { id: 'dup', title: 'duplicate code', steps: build.addCode({ method: 'standard', nameCase: 'title' }, '8642') },
      { id: 'ok', title: 'new code', steps: build.addCode({ method: 'standard', nameCase: 'title' }, '1111') },
    ]
    const result = await runOperations(new SimulatorTransport(sim), ops, {
      method: 'standard',
      mode: 'verify',
      onEvent: (e) => e.type === 'retry' && events.push('retry'),
      decide: async (p) => (events.push(`ask:${p.verdict}`), 'skip'),
    })
    expect(events).toEqual(['retry', 'ask:error'])
    expect(result.outcomes.map((o) => o.outcome)).toEqual(['ok', 'ok', 'skipped', 'ok'])
    expect(sim.codes.has('1111')).toBe(true)
  })

  test('blind mode reports successes as unconfirmed', async () => {
    const ops: RunnableOperation[] = [{ id: 'k', title: '', steps: [...keys('1#123456#'), expectSignal('login')] }]
    const result = await runOperations(new SimulatorTransport(), ops, { method: 'standard', mode: 'blind' })
    expect(result.outcomes[0]!.outcome).toBe('ok-unconfirmed')
  })

  test('an abort signal stops between keys', async () => {
    const controller = new AbortController()
    const ops: RunnableOperation[] = [{ id: 'k', title: '', steps: keys('123456') }]
    const result = await runOperations(new SimulatorTransport(), ops, { method: 'standard', mode: 'blind', signal: controller.signal, onEvent: (e) => e.type === 'key' && e.key === '3' && controller.abort() })
    expect(result.aborted).toBe(true)
  })
})

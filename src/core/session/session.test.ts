import { describe, expect, test } from 'vitest'
import { expect as expectSignal, keys } from '../keys'
import { type Project, type UnitSnapshot, emptySnapshot, newProject } from '../model/types'
import { build } from '../protocol/builders'
import { applyChange, buildPlan } from '../sync/plan'
import { type RunnableOperation, runOperations } from './runner'
import { Ae100Simulator, SimulatorTransport } from './simulator'
import type { ProgrammingMethod } from '../keys'
import type { BeepPattern } from '../protocol/beeps'
import { LIMITS } from '../protocol/commands'
import type { Decision, Problem, RunnerEvent, RunnerOptions } from './runner'

const roster =(method: Project['method']): Project => ({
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

/** A simulated call that loses the unit's beeps at the given listens (0-based), as a noisy line would. */
class LossyTransport extends SimulatorTransport {
  private readonly drop: Set<number>
  private listens = 0
  constructor(sim: Ae100Simulator, drop: number[]) {
    super(sim)
    this.drop = new Set(drop)
  }
  override async listen(): Promise<BeepPattern | null> {
    const heard = await super.listen()
    return this.drop.has(this.listens++) ? null : heard
  }
}

const ofType = <T extends RunnerEvent['type']>(events: RunnerEvent[], type: T) => events.filter((e): e is Extract<RunnerEvent, { type: T }> => e.type === type)

/**
 * Answer, log on, then `op`, losing the beeps at listens `drop` (0 = status, 1 = log-on, 2.. = `op`).
 * Each answer is given after the user has read the problem for `pauseMs` of virtual time.
 */
function rehearse(method: ProgrammingMethod, drop: number[], op: RunnableOperation) {
  const sim = new Ae100Simulator()
  const transport = new LossyTransport(sim, drop)
  const ops: RunnableOperation[] = [
    { id: 'status', title: '', steps: [expectSignal('status')] },
    { id: 'login', title: '', steps: build.login({ method, nameCase: 'title' }, 1, '123456') },
    op,
  ]
  const events: RunnerEvent[] = []
  const problems: Problem[] = []
  const run = (answers: { pauseMs?: number; decision: Decision }[], options: Partial<RunnerOptions> = {}) =>
    runOperations(transport, ops, {
      method,
      mode: 'verify',
      onEvent: (e) => events.push(e),
      decide: async (p) => {
        const answer = answers[problems.push(p) - 1] ?? { decision: 'abort' }
        const until = transport.now() + (answer.pauseMs ?? 0)
        while (transport.now() < until) await transport.sleep(1000)
        return answer.decision
      },
      ...options,
    })
  return { sim, events, problems, run }
}

describe.each(['standard', 'alternate'] as const)('"continue", inactivity limit and keep-alive (%s method)', (method) => {
  const d = { method, nameCase: 'title' } as const
  const limit = LIMITS.inactivityTimeoutMs[method]
  const addCode = (code: string): RunnableOperation => ({ id: 'add', title: `add ${code}`, steps: build.addCode(d, code) })
  // Listens for addCode: 2 = after the step number, 3 = after the code, 4 = after the confirmation (complete).

  test('"continue" sends the rest of the step; the outcome is unconfirmed', async () => {
    const op: RunnableOperation = { id: 'add', title: '', steps: build.addEntry(d, { directoryCode: '101', name: 'Ada', phone: '5550101', entryCode: '2468' }) }
    const { sim, problems, run } = rehearse(method, [3], op) // beeps lost after the directory code
    const result = await run([{ decision: 'continue' }])
    expect(problems).toHaveLength(1)
    expect(problems[0]).toMatchObject({ verdict: 'silence', signal: 'interim', midOperation: true })
    expect(op.steps[problems[0]!.stepIndex]).toEqual(expectSignal('interim'))
    expect(result.outcomes.at(-1)!.outcome).toBe('ok-unconfirmed')
    expect(sim.residents.get('101')).toEqual({ name: 'Ada', phone: '5550101', entryCode: '2468' })
  })

  test('"continue" still checks the beeps of the rest of the step', async () => {
    const { sim, problems, run } = rehearse(method, [2], addCode('8642'))
    sim.codes.add('8642') // the unit rejects the duplicate at the end of the step
    const result = await run([{ decision: 'continue' }, { decision: 'skip' }], { autoRetries: 0 })
    expect(problems.map((p) => [p.signal, p.verdict, p.midOperation])).toEqual([
      ['interim', 'silence', true],
      ['complete', 'error', false],
    ])
    expect(result.outcomes.at(-1)!.outcome).toBe('skipped')
  })

  test('the simulated unit leaves programming mode after the limit without a key', () => {
    const sim = new Ae100Simulator()
    sim.answer()
    const typeAt = (literal: string, at: number) => keys(literal).map((s) => (s.kind === 'key' ? sim.press(s.key, 120, at) : null)).at(-1)
    typeAt(`1#123456${method === 'standard' ? '#' : '*'}`, 0)
    typeAt('*', limit - 1) // a key just in time restarts the timer
    expect(typeAt('31#', 2 * limit - 2)).not.toBeNull()
    expect(sim.phase).toBe('command')
    expect(typeAt('*', 3 * limit - 2)).toBeNull()
    expect(sim.phase).not.toBe('command')
    expect(sim.idleExitAt).toBe(3 * limit - 2)
    expect(typeAt('31#', 3 * limit)).toBeNull()
    expect(sim.phase).not.toBe('command')
  })

  test('a pause past the limit without keep-alive: the unit has left programming mode and the retry fails', async () => {
    const { sim, events, problems, run } = rehearse(method, [2], addCode('1111'))
    const result = await run([{ pauseMs: limit + 60_000, decision: 'retry' }, { decision: 'abort' }], { keepAlive: false })
    expect(ofType(events, 'keep-alive')).toEqual([])
    expect(sim.idleExitAt).not.toBeNull()
    expect(problems.map((p) => p.verdict)).toEqual(['silence', 'silence'])
    expect(result.outcomes.at(-1)!.outcome).toBe('aborted')
    expect(sim.codes.has('1111')).toBe(false)
  })

  test('with keep-alive the same pause is bridged: ✱ before the limit, and the retry succeeds', async () => {
    const { sim, events, run } = rehearse(method, [2], addCode('1111'))
    const result = await run([{ pauseMs: limit + 60_000, decision: 'retry' }])
    const countdowns = ofType(events, 'idle-countdown')
    const keepAlives = ofType(events, 'keep-alive')
    expect(keepAlives.length).toBeGreaterThanOrEqual(1)
    expect(countdowns).toHaveLength(keepAlives.length + 1)
    for (const [i, ka] of keepAlives.entries()) {
      const before = countdowns[i]!
      expect(before.deadline - before.lastKeyAt).toBe(limit)
      expect(before.keepAliveAt).toBe(before.deadline - 30_000)
      expect(ka.at).toBeGreaterThanOrEqual(before.keepAliveAt!)
      expect(ka.at).toBeLessThan(before.deadline)
      expect(ka).toMatchObject({ count: i + 1, partialEntryCleared: true })
    }
    expect(sim.idleExitAt).toBeNull()
    expect(result.outcomes.at(-1)!.outcome).toBe('ok')
    expect(sim.codes.has('1111')).toBe(true)
  })

  test('"continue" after a keep-alive cleared the partly entered step sends the step again from the start', async () => {
    const { sim, events, problems, run } = rehearse(method, [2], addCode('1111'))
    const result = await run([{ pauseMs: limit + 60_000, decision: 'continue' }])
    expect(problems).toHaveLength(1)
    expect(ofType(events, 'keep-alive')[0]).toMatchObject({ partialEntryCleared: true })
    expect(ofType(events, 'log').some((e) => e.message.startsWith('Cannot continue'))).toBe(true)
    expect(ofType(events, 'retry')).toHaveLength(1)
    expect(result.outcomes.at(-1)!.outcome).toBe('ok') // every beep of the resent step was heard
    expect(sim.codes.has('1111')).toBe(true)
  })

  test('"continue" after a keep-alive at the end of a step still continues', async () => {
    const { sim, events, run } = rehearse(method, [4], addCode('1111')) // beeps lost after the last field
    const result = await run([{ pauseMs: limit + 60_000, decision: 'continue' }])
    expect(ofType(events, 'keep-alive')[0]).toMatchObject({ partialEntryCleared: false })
    expect(ofType(events, 'retry')).toEqual([])
    expect(result.outcomes.at(-1)!.outcome).toBe('ok-unconfirmed')
    expect(sim.codes.has('1111')).toBe(true)
  })

  test('no keep-alive before the log-on has been passed', async () => {
    const { events, run } = rehearse(method, [0], addCode('1111')) // status beeps lost
    const result = await run([{ pauseMs: limit + 60_000, decision: 'continue' }])
    expect(ofType(events, 'idle-countdown')).toEqual([])
    expect(ofType(events, 'keep-alive')).toEqual([])
    expect(result.outcomes.at(-1)!.outcome).toBe('ok')
  })
})

test.each([
  ['standard', false],
  ['alternate', true],
] as const)('a 3-minute pause without keep-alive: %s method keeps programming mode open: %s', async (method, survives) => {
  const { sim, run } = rehearse(method, [2], { id: 'add', title: '', steps: build.addCode({ method, nameCase: 'title' }, '1111') })
  const result = await run([{ pauseMs: 180_000, decision: 'retry' }, { decision: 'abort' }], { keepAlive: false })
  expect(result.outcomes.at(-1)!.outcome).toBe(survives ? 'ok' : 'aborted')
  expect(sim.codes.has('1111')).toBe(survives)
  expect(sim.idleExitAt === null).toBe(survives)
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

describe('poll sub-units', () => {
  for (const method of ['standard', 'alternate'] as const) {
    test(`${method}: the simulated unit's answer to 37 is judged a success`, async () => {
      const d = { method, nameCase: 'title' as const }
      const ops: RunnableOperation[] = [
        { id: 'status', title: 'Wait for answer', steps: [expectSignal('status')] },
        { id: 'login', title: 'Log on', steps: build.login(d, 1, '123456') },
        { id: 'poll', title: 'Poll', steps: build.pollSubUnits(d) },
        { id: 'exit', title: 'Exit', steps: build.exit(d) },
      ]
      const result = await runOperations(new SimulatorTransport(new Ae100Simulator()), ops, { method, mode: 'verify' })
      expect(result.aborted).toBe(false)
      expect(result.outcomes.map((o) => o.outcome)).toEqual(['ok', 'ok', 'ok', 'ok'])
    })
  }
})

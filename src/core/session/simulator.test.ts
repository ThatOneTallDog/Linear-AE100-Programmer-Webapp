import { describe, expect, test } from 'vitest'
import { type Key, type Step, keysOnly } from '../keys'
import { errorPattern } from '../protocol/beeps'
import { build } from '../protocol/builders'
import { Ae100Simulator } from './simulator'

/** Log on and return a simulator in programming mode. */
function loggedOn(method: 'standard' | 'alternate'): Ae100Simulator {
  const sim = new Ae100Simulator()
  sim.answer()
  press(sim, keysOnly(build.login({ method, nameCase: 'title' }, 1, '123456')))
  expect(sim.phase).toBe('command')
  return sim
}

/** Press keys; return each non-silent answer. */
function press(sim: Ae100Simulator, keys: string): string[] {
  const out: string[] = []
  for (const k of keys) {
    const a = sim.press(k as Key, 120, 0)
    if (a) out.push(a.join('+'))
  }
  return out
}

const stateOf = (sim: Ae100Simulator) => JSON.stringify({ s: sim.settings, r: [...sim.residents], c: [...sim.codes], p: sim.masterPassword, a: sim.autoAnswer, l: sim.relayLatched })
const run = (sim: Ae100Simulator, steps: Step[]) => press(sim, keysOnly(steps))

describe.each(['standard', 'alternate'] as const)('calibration probes against the simulator (%s)', (method) => {
  const d = { method, nameCase: 'title' } as const

  test('an unknown step number gets the error beeps (unverified on a real unit)', () => {
    const sim = loggedOn(method)
    expect(press(sim, '68#')).toEqual([errorPattern(method).join('+')])
    expect(sim.phase).toBe('command')
  })

  test('* after a step number clears it: the next step starts afresh', () => {
    const sim = loggedOn(method)
    expect(press(sim, keysOnly(build.relayTone(d, false)).slice(0, 3))).toEqual([method === 'standard' ? 'short+short' : 'short'])
    press(sim, '*')
    // Had the step survived, "0" would now be taken as the relay-tone value.
    expect(run(sim, build.relayTone(d, false))).toEqual(method === 'standard' ? ['short+short', 'short+short+short'] : ['short', 'short+short'])
    expect(sim.settings.relayTone).toBe(false)
  })

  test('the whole probe sequence changes nothing in the unit', () => {
    const sim = loggedOn(method)
    const before = stateOf(sim)
    const heard = [...run(sim, build.probeInterim(d)), ...run(sim, build.probeUnknownStep()), ...run(sim, build.probeInterim(d))]
    expect(heard).toEqual(method === 'standard' ? ['short+short', 'long', 'short+short'] : ['short', 'long+long', 'short'])
    expect(stateOf(sim)).toBe(before)
    run(sim, build.exit(d))
    expect(sim.phase).toBe('disconnected')
  })
})

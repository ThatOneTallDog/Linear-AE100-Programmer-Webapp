import { describe, expect, test } from 'vitest'
import { keysOnly } from '../keys'
import { type Project, emptySnapshot, newProject } from '../model/types'
import { hasErrors, validateProject } from '../model/validate'
import { applyChange, buildPlan } from './plan'

const project = (): Project => ({
  ...newProject(),
  residents: [
    { id: 'a', directoryCode: '101', name: 'Ada Li', phone: '5550101', entryCode: '2468', unit: '1A', notes: '' },
    { id: 'b', directoryCode: '102', name: 'Bo', phone: '5550102', entryCode: '1357', unit: '1B', notes: '' },
  ],
  codes: [{ id: 'c', code: '8642', label: 'Courier', notes: '' }],
})

describe('buildPlan', () => {
  test('factory baseline: only adds, nothing for default settings', () => {
    const plan = buildPlan(project(), emptySnapshot(), 'factory')
    expect(plan.operations.map((o) => o.change.type)).toEqual(['addEntry', 'addEntry', 'addCode'])
  })

  test('a fully applied plan leaves nothing to do', () => {
    const p = project()
    let snap = emptySnapshot()
    for (const op of buildPlan(p, snap, 'factory').operations) snap = applyChange(snap, op.change)
    expect(buildPlan(p, snap, 'factory').operations).toEqual([])
  })

  test('modifying an entry is delete then add (no modify by telephone)', () => {
    const p = project()
    let snap = emptySnapshot()
    for (const op of buildPlan(p, snap, 'factory').operations) snap = applyChange(snap, op.change)
    p.residents[1]!.phone = '5559999'
    p.residents.shift()
    p.codes = []
    const ops = buildPlan(p, snap, 'factory').operations
    expect(ops.map((o) => keysOnly(o.steps).slice(0, 7))).toEqual(['23#101#', '23#102#', '33#8642', '21#102#'])
  })

  test('unknown baseline clears each code first and tolerates "not found"', () => {
    const plan = buildPlan(project(), emptySnapshot(), 'unknown')
    const clears = plan.operations.filter((o) => o.errorIsOk)
    expect(clears).toHaveLength(3)
    expect(plan.operations.filter((o) => o.change.type === 'setting').length).toBeGreaterThan(0)
    expect(plan.warnings.join(' ')).toMatch(/unknown/)
  })

  test('alternate method turns telephone-unavailable settings into keypad tasks', () => {
    const p = { ...project(), method: 'alternate' as const, settings: { ...project().settings, directoryCodeLength: 2 as const, residentControl: false } }
    p.residents = []
    const plan = buildPlan(p, emptySnapshot(), 'factory')
    expect(plan.manualTasks).toHaveLength(2)
    expect(plan.operations.some((o) => o.change.type === 'setting')).toBe(false)
  })

  test('the name is recorded as the unit will display it', () => {
    const p = project()
    p.residents = [{ ...p.residents[0]!, name: 'ada LI' }]
    const op = buildPlan(p, emptySnapshot(), 'factory').operations[0]!
    expect(op.change).toMatchObject({ type: 'addEntry', name: 'Ada Li' })
  })
})

describe('validateProject', () => {
  test('a sound project has no errors', () => expect(hasErrors(validateProject(project()))).toBe(false))
  test('catches bad codes, duplicates, unsupported characters and capacity', () => {
    const p = project()
    p.residents[1] = { ...p.residents[1]!, directoryCode: '101', name: 'José', entryCode: '12' }
    p.codes.push({ id: 'd', code: '8642', label: '', notes: '' })
    const messages = validateProject(p).filter((i) => i.severity === 'error').map((i) => i.message).join('\n')
    expect(messages).toMatch(/used more than once/)
    expect(messages).toMatch(/cannot enter/)
    expect(messages).toMatch(/exactly 4 digits/)
    expect(messages).toMatch(/listed more than once/)
    p.codes = Array.from({ length: 124 }, (_, i) => ({ id: `x${i}`, code: String(1000 + i), label: '', notes: '' }))
    expect(validateProject(p).some((i) => /combined/.test(i.message))).toBe(true)
  })
})

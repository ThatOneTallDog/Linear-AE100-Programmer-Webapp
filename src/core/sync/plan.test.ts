import { describe, expect, test } from 'vitest'
import { keysOnly } from '../keys'
import { type Project, type UnitSnapshot, emptySnapshot, newProject } from '../model/types'
import { hasErrors, validateProject } from '../model/validate'
import { type Operation, applyChange, buildPlan, markUncertain } from './plan'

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

describe('uncertain targets (an operation started but was never acknowledged)', () => {
  const synced = (p: Project) => {
    let snap = emptySnapshot()
    for (const op of buildPlan(p, snap, 'factory').operations) snap = applyChange(snap, op.change)
    return snap
  }
  const summary = (ops: Operation[]) => ops.map((o) => `${o.change.type}:${'directoryCode' in o.change ? o.change.directoryCode : 'code' in o.change ? o.change.code : o.change.key}${o.errorIsOk ? '?' : ''}`)

  test('marking is recorded on the snapshot and applyChange clears only its own target', () => {
    let snap = markUncertain(emptySnapshot(), { type: 'addEntry', directoryCode: '101', name: 'A', phone: '1', entryCode: '1111' })
    snap = markUncertain(snap, { type: 'addCode', code: '8642' })
    snap = markUncertain(snap, { type: 'setting', key: 'relaySeconds', value: 9 })
    snap = markUncertain(snap, { type: 'addCode', code: '8642' })
    expect(snap.uncertain).toEqual({ residents: ['101'], codes: ['8642'], settings: ['relaySeconds'] })
    snap = applyChange(snap, { type: 'deleteEntry', directoryCode: '101' })
    snap = applyChange(snap, { type: 'setting', key: 'relaySeconds', value: 9 })
    expect(snap.uncertain).toEqual({ residents: [], codes: ['8642'], settings: [] })
    snap = applyChange(snap, { type: 'addCode', code: '8642' })
    expect(snap).not.toHaveProperty('uncertain')
    expect(snap.codes).toEqual(['8642'])
  })

  test('factory baseline: an uncertain add is cleared tolerating "not found", then sent again', () => {
    const snap = markUncertain(emptySnapshot(), { type: 'addEntry', directoryCode: '101', name: 'Ada Li', phone: '5550101', entryCode: '2468' })
    const ops = buildPlan(project(), snap, 'factory').operations
    expect(summary(ops)).toEqual(['deleteEntry:101?', 'addEntry:101', 'addEntry:102', 'addCode:8642'])
    expect(ops[0]!.title).toMatch(/if present \(interrupted earlier\)/)
  })

  test('an uncertain entry the record already matches is still deleted and re-added', () => {
    const p = project()
    const snap = markUncertain(synced(p), { type: 'deleteEntry', directoryCode: '102' })
    expect(summary(buildPlan(p, snap, 'factory').operations)).toEqual(['deleteEntry:102?', 'addEntry:102'])
  })

  test('an uncertain replacement deletes once, tolerating "not found", then adds', () => {
    const p = project()
    const snap = markUncertain(synced(p), { type: 'deleteEntry', directoryCode: '101' })
    p.residents[0]!.phone = '5559999'
    const ops = buildPlan(p, snap, 'factory').operations
    expect(summary(ops)).toEqual(['deleteEntry:101?', 'addEntry:101'])
    expect(ops[1]!.change).toMatchObject({ phone: '5559999' })
  })

  test('an uncertain item the roster no longer has is still deleted, tolerating "not found"', () => {
    const p = project()
    let snap = markUncertain(emptySnapshot(), { type: 'addEntry', directoryCode: '103', name: 'Cy', phone: '1', entryCode: '1111' })
    snap = markUncertain(snap, { type: 'addCode', code: '1234' })
    const ops = buildPlan(p, snap, 'factory').operations
    expect(summary(ops)).toEqual(['deleteEntry:103?', 'deleteCode:1234?', 'addEntry:101', 'addEntry:102', 'addCode:8642'])
  })

  test('uncertain stand-alone codes: deleted if recorded, cleared if not, then re-added if wanted', () => {
    const p = project()
    p.codes.push({ id: 'd', code: '1357', label: '', notes: '' })
    let snap = synced(p)
    snap = markUncertain(snap, { type: 'deleteCode', code: '8642' })
    snap = applyChange(snap, { type: 'deleteCode', code: '1357' })
    snap = markUncertain(snap, { type: 'addCode', code: '1357' })
    expect(summary(buildPlan(p, snap, 'factory').operations)).toEqual(['deleteCode:8642?', 'addCode:8642', 'deleteCode:1357?', 'addCode:1357'])
  })

  test('an uncertain setting is re-sent even when the record says it already matches', () => {
    const p = project()
    const snap = markUncertain(synced(p), { type: 'setting', key: 'talkTimeSeconds', value: 60 })
    const ops = buildPlan(p, snap, 'factory').operations
    expect(summary(ops)).toEqual(['setting:talkTimeSeconds'])
    expect(ops[0]!.title).toMatch(/interrupted earlier/)
  })

  test('with an unknown baseline, uncertainty adds only the deletes for items the roster dropped', () => {
    const p = project()
    const plain = buildPlan(p, emptySnapshot(), 'unknown').operations
    const snap = markUncertain(markUncertain(emptySnapshot(), { type: 'addEntry', directoryCode: '101', name: 'x', phone: '1', entryCode: '1111' }), { type: 'addCode', code: '1234' })
    const ops = buildPlan(p, snap, 'unknown').operations
    expect(summary(ops).filter((s) => !s.startsWith('setting'))).toEqual(['deleteCode:1234?', ...summary(plain).filter((s) => !s.startsWith('setting'))])
  })

  test('applying a plan made with uncertainty leaves nothing uncertain and nothing to do', () => {
    const p = project()
    let snap = markUncertain(synced(p), { type: 'deleteEntry', directoryCode: '101' })
    snap = markUncertain(snap, { type: 'addCode', code: '1234' })
    snap = markUncertain(snap, { type: 'setting', key: 'keyChirp', value: false })
    for (const op of buildPlan(p, snap, 'factory').operations) snap = applyChange(snap, op.change)
    expect(snap.uncertain).toBeUndefined()
    expect(buildPlan(p, snap, 'factory').operations).toEqual([])
  })

  test('a stored record with partial or no uncertainty lists still plans', () => {
    const snap = { ...emptySnapshot(), uncertain: { residents: ['101'] } } as unknown as UnitSnapshot
    expect(summary(buildPlan(project(), snap, 'factory').operations)[0]).toBe('deleteEntry:101?')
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

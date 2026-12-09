import { describe, expect, test } from 'vitest'
import { keysOnly } from '../keys'
import { displayName, encodeName, encodePhone, normalizePhone, phoneProblems, unsupportedCharacters } from './text'

describe('standard name entry', () => {
  test('multi-tap: nth press selects nth letter', () => {
    // b = key 1 twice, o = key 5 three times
    expect(keysOnly(encodeName('bo', 'standard'))).toBe('11555')
  })
  test('same key twice in a row needs a commit wait', () => {
    const steps = encodeName('ab', 'standard')
    expect(steps.map((s) => s.kind)).toEqual(['key', 'wait', 'key', 'key'])
  })
  test('digits are the 4th press; space, minus, dot are on 0', () => {
    expect(keysOnly(encodeName('4', 'standard'))).toBe('4444')
    expect(keysOnly(encodeName('a-j', 'standard'))).toBe('1004')
  })
  test('upper-case mode prefixes #', () => {
    expect(keysOnly(encodeName('d', 'standard', 'upper'))).toBe('#2')
  })
  test('rejects characters that are not on the keypad', () => {
    expect(unsupportedCharacters("O'Neil & Co", 'standard')).toEqual(["'", '&'])
    expect(() => encodeName('é', 'standard')).toThrow()
  })
  test('display case is automatic', () => {
    expect(displayName('mcDonald, j', 'standard', 'title')).toBe('Mcdonald, J')
    expect(displayName('smith', 'standard', 'upper')).toBe('SMITH')
    expect(displayName('mcDonald', 'alternate', 'title')).toBe('mcDonald')
  })
})

describe('alternate name entry', () => {
  test('each character is followed by #', () => {
    // A = key 2 once, b = key 2 five times
    expect(keysOnly(encodeName('Ab', 'alternate'))).toBe('2#22222#')
  })
  test('digits and punctuation live on key 1', () => {
    expect(keysOnly(encodeName('Q0', 'alternate'))).toBe('1#' + '1'.repeat(10) + '#')
  })
  test('S is on key 7 (PRS), Q and Z on key 1', () => {
    expect(keysOnly(encodeName('S', 'alternate'))).toBe('777#')
    expect(keysOnly(encodeName('Z', 'alternate'))).toBe('11#')
  })
})

describe('telephone numbers', () => {
  test('normalizes formatting and pause notation', () => {
    expect(normalizePhone('(555) 123-4567')).toBe('5551234567')
    expect(normalizePhone('9p5551234')).toBe('9,5551234')
  })
  test('limits and pause runs', () => {
    expect(phoneProblems('123456789012345')).toHaveLength(1)
    expect(phoneProblems('9,,,,,1')).toHaveLength(1)
    expect(phoneProblems('9,5551234')).toEqual([])
  })
  test('a run of pauses becomes one held key', () => {
    const steps = encodePhone('9,,5', 'standard')
    expect(steps).toEqual([
      { kind: 'key', key: '9' },
      { kind: 'key', key: '2', holdMs: 2200 },
      { kind: 'key', key: '5' },
    ])
  })
  test('alternate method presses # after each digit', () => {
    expect(keysOnly(encodePhone('55', 'alternate'))).toBe('5#5#')
  })
})

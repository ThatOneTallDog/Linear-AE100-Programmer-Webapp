/**
 * The complete AE-100 programming reference (manual p.13), with what the manual
 * says about telephone availability for each programming method.
 *
 * This table is the parity checklist: every row is either implemented in
 * builders.ts, or is keypad-only and surfaced to the user as a manual task.
 */
export type PhoneSupport =
  /** The manual documents this step over the telephone. */
  | 'yes'
  /** The manual says it cannot be done over the telephone. */
  | 'no'
  /** The manual does not say either way for this method; needs testing on a real unit. */
  | 'unverified'

export type Danger =
  | 'none'
  | 'caution' // changes behaviour residents will notice
  | 'destructive' // erases or overwrites data
  | 'lockout' // can cut off remote access to the unit

export interface CommandDef {
  id: string
  title: string
  category: 'System options' | 'Access data' | 'System utilities'
  /** Programming Position Number (Standard method). */
  standard: string
  /** Function Code (Alternate method). */
  alternate: string
  /** Keystroke syntax as printed in the manual (Standard method). */
  syntax: string
  factoryDefault?: string
  phone: { standard: PhoneSupport; alternate: PhoneSupport }
  danger: Danger
  /** Manual page (Standard section / Alternate section). */
  pages: [number, number]
  notes?: string
}

const yes = { standard: 'yes', alternate: 'yes' } as const
const no = { standard: 'no', alternate: 'no' } as const
/** Standard section is silent, Alternate section says "NOT AVAILABLE" by telephone. */
const stdUnverified = { standard: 'unverified', alternate: 'no' } as const

export const COMMANDS: readonly CommandDef[] = [
  { id: 'exit', title: 'Exit program mode', category: 'System options', standard: '99', alternate: '91', syntax: '99#', phone: yes, danger: 'none', pages: [15, 31], notes: 'Standard: no beeps. Alternate: three short beeps. Auto-exit after 2 min (Standard) / 5 min (Alternate) of inactivity.' },
  { id: 'masterPassword', title: 'Change master password', category: 'System options', standard: '01', alternate: '00', syntax: '01#PASS#PASS#', factoryDefault: '123456', phone: yes, danger: 'lockout', pages: [16, 24], notes: 'Six digits. The Alternate method has no confirmation entry.' },
  { id: 'directoryCodeLength', title: 'Directory code length', category: 'System options', standard: '02', alternate: '06', syntax: '02#LENGTH#', factoryDefault: '3', phone: stdUnverified, danger: 'caution', pages: [17, 26], notes: '2 or 3 digits; all directory codes share one length.' },
  { id: 'subUnits', title: 'Set sub-unit numbers', category: 'System options', standard: '07', alternate: '07', syntax: '07#SUB-UNITS#', factoryDefault: 'not set', phone: no, danger: 'caution', pages: [16, 26], notes: 'Master unit only. Keypad only.' },
  { id: 'language', title: 'System display language', category: 'System options', standard: '38', alternate: '38', syntax: '38#LANG#', factoryDefault: '1 (English)', phone: no, danger: 'none', pages: [18, 28], notes: '1 English, 2 Spanish, 3 French, 4 Portuguese.' },
  { id: 'lockoutCount', title: 'Keypad lockout count', category: 'System options', standard: '51', alternate: '72', syntax: '51#COUNT#', factoryDefault: '3', phone: yes, danger: 'none', pages: [19, 29], notes: '1-9 invalid entry codes before a 90 second keypad lockout.' },
  { id: 'relayTime', title: 'Access relay activation time', category: 'System options', standard: '52', alternate: '71', syntax: '52#SECONDS#', factoryDefault: '04', phone: yes, danger: 'none', pages: [19, 29], notes: '04-99 seconds.' },
  { id: 'welcomeText', title: 'Welcome display text', category: 'System options', standard: '57', alternate: '10', syntax: '57#LINE 1#LINE 2#', factoryDefault: 'LINEAR ACCESS / TELEPHONE ENTRY', phone: no, danger: 'none', pages: [19, 27], notes: 'Two lines of up to 16 characters.' },
  { id: 'autoAnswer', title: 'Automatic telephone answer', category: 'System options', standard: '61', alternate: '74', syntax: '61#ANSWER#', factoryDefault: '1 (on)', phone: stdUnverified, danger: 'lockout', pages: [19, 30], notes: 'Turning this off disables remote programming, resident relay control and call-back. Never sent by this app automatically.' },
  { id: 'keyChirp', title: 'Speaker chirp on keystrokes', category: 'System options', standard: '62', alternate: '75', syntax: '62#CHIRP#', factoryDefault: '1 (on)', phone: yes, danger: 'none', pages: [19, 30] },
  { id: 'relayTone', title: 'Speaker tone on access relay activation', category: 'System options', standard: '63', alternate: '76', syntax: '63#TONE#', factoryDefault: '1 (on)', phone: yes, danger: 'none', pages: [20, 30] },
  { id: 'talkTime', title: 'Maximum visitor talk time', category: 'System options', standard: '64', alternate: '70', syntax: '64#TIME#', factoryDefault: '060', phone: yes, danger: 'none', pages: [20, 29], notes: '010-180 seconds, three digits.' },
  { id: 'unitNumber', title: 'Assign unit number', category: 'System options', standard: '71', alternate: '08', syntax: '71#UNIT#', factoryDefault: '1', phone: no, danger: 'caution', pages: [16, 26], notes: 'Multi-unit installations. Keypad only.' },
  { id: 'residentControl', title: 'Resident control of access relay', category: 'System options', standard: '77', alternate: '77', syntax: '77#CONTROL#', factoryDefault: '1 (on)', phone: stdUnverified, danger: 'caution', pages: [20, 30], notes: 'Lets a resident press 9 on their telephone to open the door.' },
  { id: 'callBack', title: 'Resident call-back', category: 'System options', standard: '95', alternate: '95', syntax: '95#CALL-BACK#', factoryDefault: '0 (off)', phone: yes, danger: 'none', pages: [20, 31], notes: 'Single-unit installations only; needs automatic answer on.' },

  { id: 'addEntry', title: 'Add a directory entry for a resident', category: 'Access data', standard: '21', alternate: '01', syntax: '21#DIR#NAME#PHONE#CODE#CODE#', phone: yes, danger: 'none', pages: [17, 24], notes: 'Name up to 16 characters, telephone up to 14 digits (pauses count), entry code 4 digits.' },
  { id: 'modifyEntry', title: 'Modify an existing directory entry', category: 'Access data', standard: '22', alternate: '02', syntax: '22#DIR#NAME#PHONE#CODE#', phone: no, danger: 'none', pages: [17, 25], notes: 'Keypad only. Over the telephone this app deletes the entry and adds it again.' },
  { id: 'deleteEntry', title: 'Delete an existing directory entry', category: 'Access data', standard: '23', alternate: '03', syntax: '23#DIR#DIR#', phone: yes, danger: 'destructive', pages: [17, 25], notes: 'Alternate: one long + two short beeps if the directory code did not exist.' },
  { id: 'addCode', title: 'Add a stand-alone entry code', category: 'Access data', standard: '31', alternate: '31', syntax: '31#CODE#CODE#', phone: yes, danger: 'none', pages: [18, 27], notes: 'Four digits. Each one reduces directory capacity by one (125 total).' },
  { id: 'deleteCode', title: 'Delete a stand-alone entry code', category: 'Access data', standard: '33', alternate: '33', syntax: '33#CODE#CODE#', phone: yes, danger: 'destructive', pages: [18, 27] },

  { id: 'copyAccessData', title: 'Copy access data only from master to sub-units', category: 'System utilities', standard: '30', alternate: '30', syntax: '30#SUB-UNITS#5#', phone: yes, danger: 'destructive', pages: [21, 27], notes: 'Overwrites access data in the sub-units. The unit disconnects the call, then copies.' },
  { id: 'copyAllData', title: 'Copy all data from master to sub-units', category: 'System utilities', standard: '34', alternate: '34', syntax: '34#SUB-UNITS#5#', phone: yes, danger: 'destructive', pages: [21, 28], notes: 'Overwrites all data in the sub-units. The unit disconnects the call, then copies.' },
  { id: 'systemErrors', title: 'Display/clear system errors', category: 'System utilities', standard: '35', alternate: '35', syntax: '35#MESSAGE#CLEAR#', phone: no, danger: 'none', pages: [21, 28] },
  { id: 'pollSubUnits', title: 'Poll sub-units', category: 'System utilities', standard: '37', alternate: '37', syntax: '37#', phone: { standard: 'unverified', alternate: 'yes' }, danger: 'none', pages: [22, 28], notes: 'Alternate by telephone: three short beeps if all sub-units respond, two long beeps if not.' },
  { id: 'systemInfo', title: 'Display system information', category: 'System utilities', standard: '73', alternate: '46', syntax: '73#', phone: no, danger: 'none', pages: [22, 29] },
  { id: 'relayTimedLatch', title: 'Timed access relay latch', category: 'System utilities', standard: '80', alternate: '05', syntax: '80#HOURS#', phone: { standard: 'unverified', alternate: 'yes' }, danger: 'caution', pages: [22, 26], notes: '01-98 hours. Holds the door/gate open.' },
  { id: 'relayLatch', title: 'Latch access relay', category: 'System utilities', standard: '81', alternate: '05', syntax: '81#', phone: { standard: 'unverified', alternate: 'yes' }, danger: 'caution', pages: [22, 26], notes: 'Indefinite. Alternate: function 05 with 99.' },
  { id: 'relayRelease', title: 'Release access relay', category: 'System utilities', standard: '83', alternate: '05', syntax: '83#', phone: { standard: 'unverified', alternate: 'yes' }, danger: 'none', pages: [22, 26], notes: 'Alternate: function 05 with 00.' },
  { id: 'deleteAllEntries', title: 'Delete all resident data', category: 'System utilities', standard: '92', alternate: '04', syntax: '92#92#', phone: no, danger: 'destructive', pages: [22, 25] },
  { id: 'deleteAllCodes', title: 'Delete all stand-alone entry codes', category: 'System utilities', standard: '93', alternate: '93', syntax: '93#93#', phone: no, danger: 'destructive', pages: [22, 31] },
  { id: 'totalReset', title: 'Total memory reset', category: 'System utilities', standard: '200', alternate: '50', syntax: '200#000000#000000#', phone: no, danger: 'destructive', pages: [22, 29] },
]

export type CommandId = (typeof COMMANDS)[number]['id']

export function command(id: string): CommandDef {
  const def = COMMANDS.find((c) => c.id === id)
  if (!def) throw new Error(`Unknown command: ${id}`)
  return def
}

/** Limits from the manual. */
export const LIMITS = {
  /** Directory entries and stand-alone entry codes share this capacity (p.17-18). */
  totalEntries: 125,
  nameLength: 16,
  phoneLength: 14,
  entryCodeLength: 4,
  masterPasswordLength: 6,
  directoryCodeLengths: [2, 3] as const,
  lockoutCount: [1, 9] as const,
  relaySeconds: [4, 99] as const,
  talkTimeSeconds: [10, 180] as const,
  latchHours: [1, 98] as const,
  unitNumbers: [1, 4] as const,
  /** Programming mode auto-exits after this much inactivity (p.14, p.23). */
  inactivityTimeoutMs: { standard: 120_000, alternate: 300_000 },
} as const

/** Every Programming Position Number and Function Code the manual assigns, in either method. */
export const ASSIGNED_STEP_NUMBERS: ReadonlySet<string> = new Set(COMMANDS.flatMap((c) => [c.standard, c.alternate]))

/**
 * Calibration probes (Calibrate tab): key sequences that make the unit beep without changing
 * anything. Each is a step number and `#`, then `*`, which "clears a partly entered step" (p.15).
 * No value field is ever sent. The choices, and the reasons below, are pinned by builders.test.ts.
 */
export const CALIBRATION_PROBES = {
  /**
   * Interim probe: Speaker tone on access relay activation (63 Standard / 76 Alternate).
   * - danger 'none' and documented by telephone in both methods;
   * - its value is a single 0 or 1, so if the `*` were ever lost, the next probe's digits
   *   ("63"/"76") would be rejected as a value instead of setting anything;
   * - if a too-short tone drops either digit, what remains ("6", "3" / "7", "6") is unassigned or
   *   not available by telephone, so no step that acts without a value can be reached.
   * Expected answer: the interim beeps. Alternate: one short (p.23). Standard: two short, from the
   * general table only - beeps after the step number are open question 1 in docs/PROTOCOL.md.
   */
  interim: 'relayTone',
  /**
   * Error probe: a step number in neither code set, not a prefix of one, and whose dropped-digit
   * forms ("6", "8") are unassigned or not available by telephone.
   * UNVERIFIED: the manual does not say how the unit answers an unknown step number. Its general
   * table gives "incorrect entry" as one long (Standard) / two long (Alternate) beeps, which is what
   * calibration hopes to capture; it copes with getting something else.
   */
  unknownStep: '68',
} as const

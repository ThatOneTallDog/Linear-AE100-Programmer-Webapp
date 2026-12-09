# Architecture

## Layers

```
src/core/            pure TypeScript, no DOM, fully unit tested
  keys.ts            Step = key | wait | expect(signal). Everything compiles to Step[].
  protocol/
    commands.ts      the manual's reference table: 31 steps, both code sets, phone availability, limits
    text.ts          name and telephone-number entry for both methods
    builders.ts      one function per command -> Step[]
    beeps.ts         what the unit sounds, per method, and how to judge what was heard
  model/
    types.ts         Project (desired state), UnitSnapshot (what we believe is in the unit)
    validate.ts      every field and capacity rule, one source of truth for UI and import
  sync/plan.ts       diff(Project, UnitSnapshot) -> ordered operations; applyChange advances the snapshot
  csv/               RFC 4180 reader/writer; roster template, import, export
  session/
    runner.ts        plays operations through a Transport, judges beeps, retries, asks on problems
    simulator.ts     a virtual AE-100 for tests and the in-app rehearsal mode
src/audio/           Web Audio: DTMF generator, tone detector, beep classifier, AudioTransport
src/ui/              React screens; state in localStorage
```

The dependency direction is one way: `ui -> audio -> core`. `core` never imports from the other two.

## Decisions that shape the design

**The unit cannot be read back.** Telephone programming is write-only; the only feedback is beeps.
So the app keeps a `UnitSnapshot` and the planner sends differences. The snapshot advances one
operation at a time, only when the unit acknowledged that operation, so an interrupted call leaves an
accurate record and the next sync resumes where it stopped.

**Unknown baseline.** A unit the app has never programmed is "unknown": every option is sent, and each
directory code and entry code is deleted before it is added (the "not found" error is expected and
tolerated). Entries already in the unit that are not in the roster cannot be discovered or removed by
telephone; the app says so.

**No modify by telephone.** The manual rules out step 22 remotely, so an edit is delete + add.

**Two programming methods are one abstraction.** Standard and Alternate differ in command numbers,
text entry, confirmations and beeps. `Dialect { method, nameCase }` is passed to every builder; nothing
above `protocol/` knows the difference. Standard is the default because it supports more options by
telephone. Alternate has no timing dependency in name entry and preserves capitalization.

**Transport is an interface.** `runner.ts` knows `sendKey`, `listen`, `sleep` and nothing about audio.
`AudioTransport` is the real one; `SimulatorTransport` runs in virtual time, so the end-to-end tests
(plan -> keys -> simulated unit -> snapshot) take milliseconds.

**Audio is acoustic or virtual-cable, never a telephony API.** The user's own dialer carries the call.
This keeps the app a static site with no accounts or secrets, at the cost of depending on how the
dialer treats tones. Hence four send modes, ending in guided mode, which needs no audio at all.

**Beep detection is frequency-agnostic.** The manual gives no beep frequency or duration. The detector
looks for any narrow spectral peak in the telephone band and classifies bursts as short or long by
duration. Thresholds are constants in `src/audio/beepClassifier.ts`, to be calibrated on a real unit.

**No secrets at rest.** The master password lives in component state for the session. Roster data is
in localStorage and in files the user explicitly downloads.

## Adding or correcting a command

1. Fix the row in `protocol/commands.ts` (codes, phone availability, notes).
2. Fix or add the builder in `protocol/builders.ts`, and its id in `BUILT_COMMAND_IDS`.
3. Mirror the behaviour in `session/simulator.ts`.
4. The parity test in `builders.test.ts` fails if a catalogued step is neither built nor keypad-only.

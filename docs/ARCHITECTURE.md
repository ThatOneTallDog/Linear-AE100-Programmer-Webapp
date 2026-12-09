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
  sync/progress.ts   session record and "uncertain" marks, shared by the Program tab and the tests
  csv/               RFC 4180 reader/writer; roster template, import, export
  session/
    runner.ts        plays operations through a Transport, judges beeps, retries, asks on problems
    simulator.ts     a virtual AE-100 for tests and the in-app rehearsal mode
src/audio/           Web Audio: DTMF generator, tone detector, beep classifier, AudioTransport
  profile.ts         per-site AudioProfile: devices, tone timing, detector and classifier thresholds
  recording.ts       ~10 ms feature frames for calibration (frames while we send are blanked)
  calibration.ts     pure: derive thresholds from a quiet line and known stimuli, verify by replay
  autoCalibrate.ts   the noise / learn-the-beeps / tone-timing stages over a CalibrationLink
  simulatedCall.ts   frame-level fake call around Ae100Simulator, for rehearsal and tests
src/ui/              React screens; state in localStorage
  sites.ts           pure multi-site storage logic (migration, add/remove, backups)
  tabLock.ts         single active tab: Web Lock, BroadcastChannel, storage events (injected, tested in node)
  compat.ts          feature detection and what each gap means (pure, tested in node)
  mediaAccess.ts     microphone permission and audio devices, watched (injected, tested in node)
  StatusBanners.tsx  the notices at the top of the page; dismissals.ts remembers which were dismissed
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

**Keep-alive.** The runner keeps the time of the last key on the transport's clock (`Transport.now`,
virtual in the simulator). While a problem dialog is open in programming mode, it presses ✱ before the
inactivity limit. Once that ✱ has cleared a partly entered command, "continue" sends the operation
again from its start; otherwise "continue" sends the operation's remaining keys.

**Interrupted sessions leave uncertainty, not guesses.** Before an operation's first key is sent, its
target (directory code, entry code or setting) is added to `snapshot.uncertain`; only the unit's
acknowledgement (`applyChange`) removes it. Stop, Skip, a dropped call or a closed page therefore leave
the stored record safe to plan from. The planner treats each uncertain item as the unknown baseline
treats every item: delete it, tolerating "not found", then add it if the roster still has it;
uncertain settings are re-sent. The latest real session (`sync.lastSession`, never a rehearsal) is
written as it runs, so the Program tab can report a session that stopped, failed or was cut short and
resume it in the same mode. Every run starts with log-on.

**Audio is acoustic or virtual-cable, never a telephony API.** The user's own dialer carries the call.
This keeps the app a static site with no accounts or secrets, at the cost of depending on how the
dialer treats tones. Hence four send modes, ending in guided mode, which needs no audio at all.

**Beep detection is frequency-agnostic.** The manual gives no beep frequency or duration. The detector
looks for any narrow spectral peak in the telephone band and classifies bursts as short or long by
duration. The defaults in `src/audio/beepClassifier.ts` are starting points; the Calibrate tab measures each
site and saves its own values in the site's `AudioProfile`.

**Calibration uses known stimuli, never values.** Auto-calibration records a quiet line, then logs on
(documented: two short beeps), sends a harmless step number and clears it with `*` (interim answer),
and sends an unassigned step number and clears it (error answer). No value field is ever entered, so no
setting can change. `calibration.ts` derives the frequency band, level thresholds and short/long/gap
durations, then replays the recording through the live detector to confirm every expected pattern. A
timing stage repeats the harmless probe at shorter tones to find the shortest reliable length. The
probes are protocol (`CALIBRATION_PROBES`, `build.probeInterim`, `build.probeUnknownStep`) and are
mirrored in the simulator like any other command.

**Storage.** localStorage `ae100-programmer.v2` holds `{ schemaVersion: 2, activeSiteId, sites: [{ id,
project, sync, audio }] }`. On first load a v1 state (`ae100-programmer.v1`) becomes the only site; the
v1 key is left alone. Unreadable v2 data falls back to one empty site, and the raw text is kept in
`ae100-programmer.v2.unreadable`. The setters from `useAppState` are bound to the site that was active
when they were created, so a session records to the site it started on. Program and Calibrate stay
mounted while hidden, and the site cannot change while either is busy. A backup file is one site, with
this browser's audio device choices stripped.

**One tab edits at a time.** Every change rewrites the whole value, so two writing tabs would undo each
other. Only the tab holding the Web Lock `ae100-programmer.editor` writes; it holds it for its lifetime.
Other tabs are read-only (UI disabled, setters no-ops), replace their state from the `storage` event
without writing back, and queue for the lock, so the browser hands it on when the holder closes or
crashes. A tab re-reads storage whenever it becomes active. "Use here" steals the lock after asking
the holder over the BroadcastChannel `ae100-programmer` whether a session is running; a busy answer
refuses, no answer within 500 ms counts as hung. Without Web Locks each tab writes until it sees
another tab's write, then turns read-only and offers a reload. Nothing is written on load.

**Browser checks are feature detection, shown as notices.** `compat.ts` reads a capability snapshot of
`window` once per page (secure context, writable localStorage via a probe key, Web Audio, getUserMedia,
`AudioContext.setSinkId`, Web Locks, BroadcastChannel) and turns each gap into a finding that is
blocking (nothing can be kept) or limited, with how to fix it and what still works; the browser's name
is shown for context and never decides anything. `mediaAccess.ts` queries the microphone permission
where the Permissions API knows it, lists devices, and re-checks on `devicechange`, on the permission's
`change` event, when the page becomes visible and after the user's **Allow microphone** click (the only
time the microphone is requested; the tracks are stopped at once). One instance per page
(`useMediaAccess`) feeds the notices, the audio setup device lists and the Program tab's "unavailable"
marks, so a grant anywhere refreshes them all. There is no speaker permission: the checks cover a saved
output that is not connected, outputs left unnamed until the microphone is allowed, and no output at
all, and a plain (non-DTMF) test tone lets the user check by ear. Dismissed notices are kept by finding
id under their own key (`ae100-programmer.dismissed-notices`), never in the app's store, so read-only
tabs may write it; a worse situation has a different id and shows again, and once the checks settle,
dismissals of findings that went away are forgotten.

**No secrets at rest.** The master password lives in component state for the session. Roster data is
in localStorage and in files the user explicitly downloads.

## Adding or correcting a command

1. Fix the row in `protocol/commands.ts` (codes, phone availability, notes).
2. Fix or add the builder in `protocol/builders.ts`, and its id in `BUILT_COMMAND_IDS`.
3. Mirror the behaviour in `session/simulator.ts`.
4. The parity test in `builders.test.ts` fails if a catalogued step is neither built nor keypad-only.

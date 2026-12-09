# Roadmap

## 1. Real-unit validation (do this first)

Nothing here has touched a real AE-100 yet. Work through this list on a test call and record results
in `docs/PROTOCOL.md`; fix `protocol/` and `simulator.ts` together.

Tone path
- [ ] Rehearse first: Calibrate tab → "Rehearse with a simulated unit", then Program tab → Simulator.
- [ ] Guided mode: add one resident and one stand-alone code by pressing the keys shown. Confirms the
      keystroke sequences independent of audio.
- [ ] Calibrate tab → Auto-calibrate on a live call through the intended dialer (Teams with noise
      suppression off; virtual audio cable; speaker to microphone). Expect: log-on heard as two short
      beeps, a plausible beep frequency and levels, every check "As expected". Save for the site.
- [ ] Shortest reliable tone length from the timing stage; confirm with a real "Send" after saving.
- [ ] Does Teams (or the dialer used) add its own sounds that the detector picks up?

Protocol (open questions in PROTOCOL.md)
- [ ] Standard method: beeps after each field by telephone.
- [ ] Standard method by telephone: 02, 61, 77, 80, 81, 83, 37.
- [ ] Dial pause via a long tone.
- [ ] Standard name entry: same-key letters with the 3.5 s wait; capitalization after `-` and `.`.
- [ ] Alternate: key 4 lower case order; telephone-number terminator; talk time `#` count.
- [ ] Deleting a directory code or entry code that does not exist: beeps in each method.
- [ ] Duplicate entry codes across residents: accepted or rejected.
- [ ] Capacity: behaviour at 125 entries.
- [ ] Calibration probes: beeps after `63#` in Standard (question 1); answer to `68#` (unknown step)
      and to `*` with nothing entered, in both methods (questions 12, 13).
- [ ] Does the unit hang up after `99#` / `91#` (question 14)?
- [ ] Inactivity: wait 2 min (Standard) / 5 min (Alternate) with no key, then send a step. Check the
      beeps and whether the call stays up. Repeat, pressing ✱ every 90 s between steps, and confirm the
      unit stays in programming mode (question 15).
- [ ] Poll sub-units (37) by telephone in Standard: which beeps.

## 2. Planned

- "Sweep" tool for unknown units: delete every possible directory code (100 or 1000 steps) to reach a
  known-empty directory without a site visit.
- Printable keypad worksheet for the keypad-only steps.
- Browser end-to-end tests (Playwright) in CI, including fake audio devices.
- ESLint and Prettier.
- Accessibility pass on the roster grid (keyboard navigation, screen-reader row summaries).

## Done

- Auto-calibration of beep detection and tone length (Calibrate tab), saved per site, with a simulated
  unit for rehearsal.
- Multiple sites in one browser; per-site backup files; tone and device settings saved per site.
- Inactivity countdown and automatic ✱ keep-alive while the app waits for a decision; guided-mode
  countdown.
- Resume banner after an interrupted session; the change in flight is marked uncertain and cleared
  before it is sent again.
- Fixed: "It was accepted, continue" now sends the rest of the operation instead of recording a
  half-sent change as done.
- Fixed: Poll sub-units (37) in the Alternate method is judged against its documented answer.
- Single active tab: other tabs of the app are read-only and follow its changes; "Use here" moves
  editing to another tab, but not while a programming or calibration session is running.
- Browser and permission checks: notices at the top for missing features, microphone access and
  audio devices (blocking or limited, with how to fix and what still works), and a test tone.

## 3. Not planned

- Placing the call from the app (telephony API). The app deliberately has no backend or accounts.
- Storing the master password.

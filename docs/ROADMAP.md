# Roadmap

## 1. Real-unit validation (do this first)

Nothing here has touched a real AE-100 yet. Work through this list on a test call and record results
in `docs/PROTOCOL.md`; fix `protocol/` and `simulator.ts` together.

Tone path
- [ ] Guided mode: add one resident and one stand-alone code by pressing the keys shown. Confirms the
      keystroke sequences independent of audio.
- [ ] "Send keys as tones" through the intended dialer (Teams with noise suppression off; virtual
      audio cable; speaker to microphone). Find the shortest tone and gap that are reliable.
- [ ] Record the unit's beeps; set `longBeepMs`, `patternEndMs` and the tone detector thresholds.

Protocol (open questions in PROTOCOL.md)
- [ ] Standard method: beeps after each field by telephone.
- [ ] Standard method by telephone: 02, 61, 77, 80, 81, 83, 37.
- [ ] Dial pause via a long tone.
- [ ] Standard name entry: same-key letters with the 3.5 s wait; capitalization after `-` and `.`.
- [ ] Alternate: key 4 lower case order; telephone-number terminator; talk time `#` count.
- [ ] Deleting a directory code or entry code that does not exist: beeps in each method.
- [ ] Duplicate entry codes across residents: accepted or rejected.
- [ ] Capacity: behaviour at 125 entries.

## 2. Planned

- Beep calibration screen: listen, show what was detected, save thresholds per site.
- Resume banner after an interrupted session; keep-alive when a session is paused near the
  inactivity limit (2 min Standard, 5 min Alternate).
- "Sweep" tool for unknown units: delete every possible directory code (100 or 1000 steps) to reach a
  known-empty directory without a site visit.
- Multiple sites in one browser; per-site backup files.
- Printable keypad worksheet for the keypad-only steps.
- Browser end-to-end tests (Playwright) in CI, including fake audio devices.
- ESLint and Prettier.
- Accessibility pass on the roster grid (keyboard navigation, screen-reader row summaries).

## 3. Not planned

- Placing the call from the app (telephony API). The app deliberately has no backend or accounts.
- Storing the master password.

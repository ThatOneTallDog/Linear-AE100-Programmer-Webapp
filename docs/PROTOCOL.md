# AE-100 telephone programming: what the manual says

Source: *AE-100 Installation and Programming Instructions* (page numbers below refer to it).
The machine-readable version of this document is `src/core/protocol/`.

## Connecting (p.15)

1. Call the line. The unit answers on the third ring.
2. It sounds status beeps: one short = all relays on, two short = all relays off, one long = mixed.
3. Enter the unit number (1-4) and `#`. Single-unit installations use `1#`.
4. Enter the 6-digit master password (factory 123456).
5. Press `#` for the Standard method or `*` for the Alternate method. Two short beeps = accepted.
6. Enter steps. `*` clears a partly entered step.
7. Exit: `99#` (Standard, no beeps) or `91#` (Alternate, three short beeps).
   Programming mode also ends after 2 minutes (Standard) or 5 minutes (Alternate) without input.

## Beeps (p.15, p.23)

| Condition                          | Standard    | Alternate   |
|------------------------------------|-------------|-------------|
| Incorrect entry                    | one long    | two long    |
| Correct entry of an interim step   | two short   | one short   |
| Complete command accepted          | three short | two short   |
| Exiting programming mode           | none        | three short |

## Text entry

**Standard (p.14).** Multi-tap: 1 `abc`, 2 `def`, 3 `ghi`, 4 `jkl`, 5 `mno`, 6 `pqr`, 7 `stu`, 8 `vwx`,
9 `yz,`, 0 `space - .`; the fourth press is the key's digit. A character is committed by pressing a
different key or waiting 3 seconds. The first letter of each word is capitalized automatically; `#`
before the first letter makes the whole entry upper case. `#` finishes the entry.

**Alternate (p.23).** Multi-tap with `#` after every character and `##` to finish:
1 `QZ-,.'*qz0123456789`, 2 `ABCabc`, 3 `DEFdef`, 4 `GHIghi`, 5 `JKLjkl`, 6 `MNOmno`, 7 `PRSprs`,
8 `TUVtuv`, 9 `WXYwxy`, 0 space.

**Telephone numbers (p.17, p.24).** Up to 14 digits. Holding 1, 2, 3 or 4 for about two seconds enters
that many two-second pauses; each pause counts as a digit. Alternate: `#` after each digit.

## Steps and telephone availability

The full table is in the app (Help & reference) and in `commands.ts`. Keypad only in both methods:
07, 71/08, 38, 57/10, 22/02, 35, 73/46, 92/04, 93, 200/50.

## Open questions (to settle on a real unit)

Each of these is an assumption in the code, marked where it is made.

1. **Standard-method beeps by telephone.** The manual documents field-by-field beeps for the Alternate
   method. For Standard it gives only the general table; the code assumes two short beeps after every
   `#`-terminated interim field, including after the step number.
2. **Steps where the manual is silent or inconsistent.** Directory code length (02), automatic answer
   (61) and resident control (77) carry no "keypad only" note in the Standard section, but the
   Alternate section lists them as not available by telephone. Relay latch/release (80/81/83) and poll
   (37) are documented by telephone only for the Alternate method. The app marks these "Unverified".
3. **Dial pauses by telephone.** "Press and hold" is described for the keypad. Whether a long DTMF tone
   is read as a hold over the line is unknown. The app warns on any number containing a pause.
4. **Standard name entry timing.** Whether the unit sounds its 3-second "next character" beep over the
   telephone, and whether a dialer's tone length affects multi-tap counting.
5. **Alternate key 4.** The figure prints `GHIhgi`; the code assumes `GHIghi`.
6. **Alternate telephone-number terminator.** "Press # after each number, then # again after the last
   number and press #" is read as `d# d# ... #`.
7. **Alternate talk time (70).** The telephone column lists "press #" twice; the code sends one.
8. **Word boundaries in Standard capitalization.** The code assumes only a space starts a new word.
9. **Duplicate entry codes.** p.17 says a resident's entry code is unique; p.24 says the same access
   code can exist under different directory codes. The app warns instead of blocking.
10. **Beep frequency and durations.** Not in the manual. Measured per site by the Calibrate tab; record
    what it finds on a real unit here.
11. **Changing directory code length with entries present.** Behaviour not documented.
12. **Unknown step number.** Calibration sends `68#` (in neither code set) then `*` to capture a long
    beep. The manual does not say what the unit sounds; the code assumes that method's error beeps and
    tolerates anything else.
13. **`*` with nothing entered.** Sent after each calibration probe and as the keep-alive between
    steps. Assumed harmless and silent; its beeps, if any, are undocumented.
14. **After exit.** Whether the unit hangs up after `99#` / `91#`. Calibration assumes it may, so each
    calibration stage run on its own may need a new call.
15. **Inactivity limit and `*`.** Does `*` restart the 2/5-minute timer? Does the timer count from the
    start or the end of a tone? What happens at the limit: beeps, hang-up, or a new log-on on the same
    call? The runner presses `*` 30 s before the limit while it waits for the user; the simulator
    assumes "silent, stays on the line, waits for a new log-on".
16. **Poll sub-units (37).** Alternate (p.28): three short beeps if every sub-unit responds, two long if
    not. Standard by telephone is undocumented; the code expects three short beeps (its ordinary
    "complete" answer).

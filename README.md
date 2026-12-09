# Linear AE-100 Programmer (web app)

Program a Linear AE-100 telephone entry system from a browser, over an ordinary phone call.

You keep a roster of residents and door codes in the page (or import it from a CSV), call the unit with
any dialer (Microsoft Teams, a softphone, a desk phone on speaker), and the page plays the telephone
keypad tones that program the unit and listens for the unit's confirmation beeps.

It is a static site with no backend. The roster, the options and the record of what has been programmed
stay in your browser's local storage. The master password is used for the session and never stored.

> Independent project. Not affiliated with or endorsed by the manufacturer of the AE-100.
> **Status: built from the manual and tested against a simulator. Not yet validated on a real unit.**
> See [docs/ROADMAP.md](docs/ROADMAP.md) for the validation checklist.

## What it does

- **Roster**: residents (directory code, name, telephone, entry code) and stand-alone entry codes, with
  validation against the unit's limits (125 entries in total, 16-character names, 14-digit numbers,
  4-digit codes, 2 or 3 digit directory codes).
- **CSV**: download a template, import with a preview and line-numbered messages, merge or replace,
  export. Leading zeros lost in a spreadsheet are restored.
- **Sync**: the AE-100 cannot be read back over the telephone, so the app records what it has programmed
  and sends only the differences. Edits become delete + add, because the unit cannot modify an entry by
  telephone.
- **Calibrate**: on a test call, the app learns how the unit's beeps sound through your dialer and the
  shortest reliable tone length, and saves them for the site. Rehearse it first with a simulated unit.
- **Sites**: keep several sites in one browser, each with its own roster, record and audio settings.
- **Interruptions are safe**: a countdown and an automatic ✱ keep the unit in programming mode while
  you decide on a problem; an interrupted session can be resumed, and the change that was in flight is
  cleared and re-sent rather than guessed.
- **Four ways to send**: speaker + microphone (checks the beeps after every field), speaker only, guided
  (you press the keys the page shows), and a built-in simulator for rehearsal.
- **Both programming methods** from the manual (Standard and Alternate), unit options, relay latch and
  release, master password change, and multi-unit copy and poll.
- **Reference**: all 31 programming steps from the manual with their codes and telephone availability.

What cannot be done by telephone at all (the manual rules it out) is listed in the app as keypad tasks:
display language, welcome text, unit and sub-unit numbers, modify entry, delete all, total reset, system
errors and system information.

## Using it

1. Open the site and add residents and codes on the **Roster** tab, or import a CSV on
   **Import / Export**.
2. Once per site, call the unit and run **Calibrate → Auto-calibrate**, then save.
3. On the **Program** tab choose how the tones reach the unit and review the list of changes.
4. Call the AE-100's line. It answers on the third ring and sounds status beeps.
5. Enter the master password and press **Send**.

Keep several sites in one browser with the **Site** picker in the header (New site, Delete this site).
Name a site on **Options**.

Only one browser tab edits at a time: other tabs on the app are read-only and show its changes, and
**Use here** moves editing to that tab (not while a session is running in the other one).

Dialers process microphone audio for speech and can damage tones. Read **Help & reference** in the app
before the first real call: turn off noise suppression, prefer a virtual audio cable, lengthen the tones
if steps are rejected, and fall back to guided mode, which always works.

## Browser requirements

A current Chrome or Edge supports every feature. Firefox and Safari currently cannot choose the output
device for the tones. The page checks what this browser can do (feature detection, not the browser's name) and shows a
notice at the top for anything missing, with how to fix it and what still works:

| Needed | Without it |
| --- | --- |
| Local storage that can be written | **Blocking:** nothing is kept after the page closes (private browsing, blocked site data, full storage). |
| A secure page (HTTPS or `localhost`) | No microphone, output-device choice or tab lock. Guided and speaker-only modes still work. |
| Web Audio | No tones and no beep detection: only guided mode works. |
| Microphone (`getUserMedia`) and permission to use it | No speaker + microphone mode and no Calibrate on a call. The app asks only when you press **Allow microphone**. |
| Output-device choice (`AudioContext.setSinkId`, Chromium) | Tones play on the system default output; make the virtual cable the default instead. |
| Web Locks and `BroadcastChannel` | Weaker protection against editing in two tabs at once; use one tab at a time. |

Browsers have no speaker permission. The notices say when the output device saved for the site is not
connected or when none is listed, and **Play test tone** (Audio setup, Program and Calibrate tabs) plays
a plain, non-keypad tone through the site's output so you can confirm it by ear. Chromium names speakers
and virtual cables only after the microphone is allowed.

## Privacy and safety

- Rosters and backups contain names, telephone numbers and door codes. `.gitignore` excludes `*.csv` and
  backup files; do not commit them.
- Each backup file holds one site. It never contains the master password or this browser's audio device
  choices. Restore it over the current site or add it as a new one.
- This tool changes who can open a door. Review the list of changes before sending, and test an entry
  code at the door afterwards.
- Turning automatic answer off, or losing a changed master password, cuts off remote programming until
  someone visits the keypad. The app asks for confirmation before either.

## Development

Requires Node 22.

```bash
npm ci
npm run dev        # local dev server
npm test           # unit and end-to-end (simulator) tests
npm run typecheck
npm run build      # static site in dist/
```

The microphone and output-device selection need a secure origin: `localhost` or HTTPS (GitHub Pages).

Pushing to `main` runs CI and deploys to GitHub Pages (enable it once under Settings → Pages → Source:
GitHub Actions).

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): how the code is organized and why
- [docs/PROTOCOL.md](docs/PROTOCOL.md): what the manual says, and the open questions
- [docs/ROADMAP.md](docs/ROADMAP.md): real-unit validation checklist and planned work

## License

MIT. See [LICENSE](LICENSE).

# Working in this repo

Static web app (Vite + React + TypeScript) that programs a Linear AE-100 over a phone call with DTMF.

- `npm ci`, `npm test`, `npm run typecheck`, `npm run build`. Node 22.
- Read `docs/ARCHITECTURE.md` first. `src/core` is pure and must not import from `src/audio` or `src/ui`.
- The manual is the spec: `docs/PROTOCOL.md` summarizes it and lists assumptions. Do not invent
  command numbers or beep behaviour; if the manual is silent, mark it "unverified" and add it to the
  open questions.
- Any protocol change goes in three places: `protocol/commands.ts`, `protocol/builders.ts`,
  `session/simulator.ts`, with tests.
- Never commit rosters, backups or passwords. Never persist the master password.

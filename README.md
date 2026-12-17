# Conversation chime

Plays a short chime when the agent starts waiting for you, and another when a
conversation turn finishes — so you can look away from the window.

## What you hear

| Cue | When |
|---|---|
| Two rising notes | The agent opened a question popup: `ask_user_question`, a plan review, or a permission approval. |
| A three-note arpeggio | A conversation turn finished. |

Both cues differ in register and contour, so they are distinguishable without
looking at the screen.

## How it works

- The whole feature is the browser half. It reads the Client's own Session
  status (`useSessionStatus`, `useSessions` from the `shell.overlay` slot props)
  and plays a cue on a status edge. No Host tool, no model request, no polling.
- Both cues are synthesized with Web Audio at play time: there is no audio
  asset, no network request, and nothing is written to the Session log or to
  disk.
- Every top-level conversation is watched, including a fork, so a turn that
  ends while you are reading another conversation still chimes. Subagent runs
  are skipped.
- Each cue carries the identity of the request it announces, so re-observing
  the same question stays silent while a different question arriving a moment
  later still plays. Reopening an already-answered question from its tool row
  shows a read-only card and stays silent.
- A completion waits about 1.5 s before sounding. A goal-driven run closes one
  round and immediately starts the next, so the next round starting inside that
  window withdraws the cue: you hear "finished", not "next round".
- A page that blocks audio until you interact still hears every later chime:
  the engine resumes on your first click or key press.

## Tests

`npm test` runs `test/turn-chime.test.cjs`. It loads the real `client.js`
through the same `window.__ModuleLoader__` registration the page uses, drives
the overlay with synthetic Session snapshots, and records the notes scheduled
by a stub `AudioContext`. It covers the silent first render, question and
completion edges, duplicate suppression, the read-only review card, resumed
rounds, subagents, ordinary forks, the 512-entry cleanup guard, and malformed
snapshots.

## Turning it off

Open **Plugins**, find **对话提示音 / Conversation chime** under installed
plugins, and switch it off. That removes the sounds; switching it back on
restores them. There is no separate volume control — the cue follows the system
output volume, and it is deliberately quiet.

## Limits

- Sounds play while the window is focused too; there is no "only when unfocused"
  filter.
- A question that was already waiting when the page loaded does not chime; the
  first render records the baseline silently.
- Pressing Esc to interrupt a turn ends it, so that also chimes.
- The plugin draws nothing and adds no settings row of its own.

## Files

| File | Role |
|---|---|
| `index.js` | Host half; an empty `apply()` because the bundle has no Host behavior. |
| `client.js` | The overlay adapter. `CuePolicy` owns Session status edges and identity state; the engine turns decisions into Web Audio cues. |
| `cordis.patch.yml` | Inserts the Loader row this bundle owns. |
| `test/turn-chime.test.cjs` | Headless behavior test through the real registration seam. |

## Implementation note

Every declaration in `client.js` sits inside one IIFE. A Client bundle is a
classic script that shares the page's global scope, so a top-level `const` that
another bundle also declares throws a redeclaration error and leaves this module
with no registration at all — which looks exactly like a plugin that does
nothing. Keep new top-level declarations inside the wrapper.

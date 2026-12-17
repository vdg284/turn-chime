# Glossary

## CuePolicy

The in-process module that decides which cues one overlay renders for a Session
status snapshot. It owns the previous-snapshot baseline, announced question keys,
the bounded announced history and recent-question guard, and the top-level
completion edge. It returns decisions only; it does not create audio.

## Cue

One audible notification: either the two-note question cue or the three-note
completion cue.

## Session status edge

A change between two `useSessionStatus` snapshots that deserves attention: a new
live question request, a top-level Session going from running to idle, or a
Session resuming before the completion cue is played.

## Top-level Session

A Session whose `origin` is not `subagent`. Ordinary forks count as top-level
conversations.

## Completion settle

The 1.5 second wait before the completion cue sounds. A Session resuming inside
that window withdraws the pending cue.
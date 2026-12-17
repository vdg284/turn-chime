/**
 * Client half of the conversation chime.
 *
 * Renders nothing. It occupies a root-scope overlay cell only to read two
 * standard Session signals the Host does not otherwise expose to a plugin:
 *
 * - `useSessionStatus` reports every Session's running state and its current
 *   pending interaction, so a new question (or approval) request and a
 *   `running → idle` edge are both visible without polling the Host.
 * - `useSessions` identifies top-level Sessions, so a subagent finishing its own
 *   run does not chime on every delegation.
 *
 * The chime itself is synthesized with Web Audio: no audio asset, no network,
 * and nothing leaves the machine. A page that blocks audio until a user gesture
 * still hears every later chime, because the engine resumes on the first click
 * or key press.
 *
 * Every declaration stays inside this IIFE on purpose. A Client bundle is a
 * classic script sharing the page's global scope, so a top-level `const` that
 * another bundle also declares would throw a redeclaration error and leave this
 * module with no registration at all.
 */
(() => {
  /** Relative loudness of the two cues. */
  const QUESTION_PEAK = 0.16
  const COMPLETION_PEAK = 0.13

/**
 * How long a completion waits before it sounds. A goal-driven run closes one
 * Turn and immediately starts the next, so an immediate cue would announce
 * "finished" once per round; a round that resumes inside this window cancels
 * the pending cue.
 */
const DONE_SETTLE_MS = 1500

/**
 * Note table of both cues: `[frequency Hz, offset s, duration s, peak gain]`.
 * The question cue rises twice and reads as "come and look"; the completion cue
 * is a soft major arpeggio that reads as "finished".
 */
const CUES = {
  question: [
    [880, 0, 0.16, QUESTION_PEAK],
    [1174.66, 0.12, 0.24, QUESTION_PEAK * 0.85],
  ],
  done: [
    [523.25, 0, 0.18, COMPLETION_PEAK],
    [659.25, 0.1, 0.18, COMPLETION_PEAK * 0.92],
    [783.99, 0.2, 0.34, COMPLETION_PEAK * 0.85],
  ],
}

/**
 * Decide which cues one overlay should play for a new status snapshot.
 *
 * The policy owns the edge rules and their state: the first snapshot is a
 * silent baseline, subagent sessions never count as top-level completions,
 * a live question is announced once, and a round that resumes cancels the
 * previous completion cue. The engine only turns the returned decisions into
 * audio.
 * @returns {{ observe: (statuses: Map<string, object>, sessions: object) => { resume: boolean, question: boolean, done: boolean } }} one policy instance.
 */
function createCuePolicy() {
  /** @type {Map<string, { key: string | undefined, running: boolean }> | null} */
  let previous = null
  /** Request keys already announced. */
  const announced = new Set()
  /**
   * The last question token heard. The engine used to remember this after the
   * 512-entry set was cleared; keeping it here preserves that guard.
   * @type {string | undefined}
   */
  let lastQuestionToken

  return {
    observe(statuses, sessions) {
      const prior = previous
      const next = new Map()
      const topLevel = new Set()
      const rows = sessions !== null && typeof sessions === 'object' ? sessions.byId : undefined
      for (const id of Object.keys(rows ?? {})) {
        // Only a subagent run is excluded. A historical ordinary fork may keep
        // a parent id while still being a conversation of its own.
        if (rows[id].origin === 'subagent') continue
        topLevel.add(id)
      }
      const statusEntries = statuses instanceof Map ? statuses : []
      let question = false
      let done = false
      let resumed = false
      for (const [id, status] of statusEntries) {
        const interaction = status.pendingInteraction
        const key = interaction === undefined ? undefined : String(interaction.key)
        next.set(id, { key, running: status.running === true })
        if (prior === null) continue
        const before = prior.get(id)
        // A Session first seen in this render has no edge to report; the next
        // change against the recorded baseline does.
        if (before === undefined) continue
        // A live request publishes a card without `review`; the read-only card
        // of an already-answered call carries the recorded answers instead and
        // must not sound the "come and answer me" cue.
        if (key !== undefined && interaction.review === undefined) {
          const token = `${id}\u0000${key}`
          if (!announced.has(key) && lastQuestionToken !== token) {
            announced.add(key)
            lastQuestionToken = token
            question = true
          }
        }
        if (topLevel.has(id) && status.running === true && before.running === false) resumed = true
        if (topLevel.has(id) && before.running && status.running === false) done = true
      }
      // A long session list would otherwise accumulate every question ever
      // announced; the identity of an old request is no longer needed.
      if (announced.size > 512) announced.clear()
      previous = next
      return { resume: resumed, question, done }
    },
  }
}

/**
 * Create the audio engine owned by one plugin instance.
 *
 * The AudioContext is created on first use, never at registration, so a page
 * that never needs a chime never opens an audio device.
 * @returns {object} the engine with its two cues and the pending-completion hold.
 */
function createChimeEngine() {
  /** @type {AudioContext | undefined} */
  let context
  let resumeArmed = false
  /** Set by {@link close}: a disposed plugin must never reopen an audio device. */
  let closed = false
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let pendingDone
  /** @type {Array<() => void>} */
  const listeners = []

  /**
   * Open the shared context once.
   * @returns {AudioContext | undefined} the context, or undefined where Web Audio is unavailable.
   */
  function ensureContext() {
    if (context !== undefined) return context
    const Ctor = globalThis.AudioContext ?? globalThis.webkitAudioContext
    if (typeof Ctor !== 'function') return undefined
    try {
      context = new Ctor()
    } catch {
      context = undefined
    }
    return context
  }

  /**
   * Resume a suspended context on the next real user gesture. Desktop Electron
   * usually needs none; a browser tab opened without a gesture does.
   * @param {AudioContext} audio - the context to unlock.
   */
  function armResume(audio) {
    if (resumeArmed) return
    resumeArmed = true
    const unlock = () => {
      if (audio.state !== 'suspended') return
      void audio.resume().catch(() => {})
    }
    for (const type of ['pointerdown', 'keydown']) {
      window.addEventListener(type, unlock, { capture: true })
      listeners.push(() => { window.removeEventListener(type, unlock, { capture: true }) })
    }
  }

  /**
   * Schedule one note with a short attack and a natural decay.
   * @param {AudioContext} audio - the context to schedule in.
   * @param {readonly number[]} entry - `[frequency, offset, duration, peak]`.
   * @param {number} origin - context time the cue starts at.
   */
  function note(audio, entry, origin) {
    const [frequency, offset, duration, peak] = entry
    const start = origin + offset
    const oscillator = audio.createOscillator()
    const gain = audio.createGain()
    oscillator.type = 'sine'
    oscillator.frequency.setValueAtTime(frequency, start)
    gain.gain.setValueAtTime(0.0001, start)
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), start + 0.014)
    gain.gain.exponentialRampToValueAtTime(0.0001, start + duration)
    oscillator.connect(gain)
    gain.connect(audio.destination)
    // Detach when the note ends; otherwise every cue leaves two nodes wired to
    // the destination for the life of the page.
    oscillator.onended = () => {
      try {
        oscillator.disconnect()
        gain.disconnect()
      } catch {
        // A context torn down underneath the note needs no recovery.
      }
    }
    oscillator.start(start)
    oscillator.stop(start + duration + 0.03)
  }

  /**
   * Sound one cue now.
   * @param {'question'|'done'} kind - which cue to play.
   */
  function emit(kind) {
    if (closed) return
    const notes = CUES[kind]
    if (notes === undefined) return
    const audio = ensureContext()
    if (audio === undefined) return
    if (audio.state === 'suspended') {
      armResume(audio)
      void audio.resume().catch(() => {})
    }
    try {
      const origin = audio.currentTime + 0.01
      for (const entry of notes) note(audio, entry, origin)
    } catch {
      // A refused schedule must never surface as a broken UI.
    }
  }

  /** Drop a completion still waiting out its settle window. */
  function cancelDone() {
    if (pendingDone === undefined) return
    clearTimeout(pendingDone)
    pendingDone = undefined
  }

  return {
    /**
     * A question, plan review, or approval is waiting for the user.
     */
    question() {
      if (closed) return
      emit('question')
    },
    /**
     * A top-level turn closed. The cue waits briefly, because a goal-driven run
     * closes one Turn and starts the next; {@link resume} cancels it.
     */
    done() {
      if (closed) return
      cancelDone()
      pendingDone = setTimeout(() => {
        pendingDone = undefined
        emit('done')
      }, DONE_SETTLE_MS)
    },
    /** A Session started running again: the previous completion was not the end. */
    resume() {
      cancelDone()
    },
    close() {
      closed = true
      cancelDone()
      for (const remove of listeners.splice(0)) remove()
      resumeArmed = false
      const audio = context
      context = undefined
      if (audio === undefined) return
      try {
        void audio.close().catch(() => {})
      } catch {
        // An already closed context needs no recovery.
      }
    },
  }
}

window.__ModuleLoader__.load({
  id: '@local/turn-chime',
  factory(require) {
    const React = require('react')

    /**
     * Null-rendering overlay occupant that turns Session status edges into cues.
     * @param {object} props - overlay standard props plus the injected chime face.
     * @returns {null} nothing is drawn.
     */
    function Chime(props) {
      const statuses = props.useSessionStatus(snapshot => snapshot)
      const sessions = props.useSessions(snapshot => snapshot)
      const policy = React.useRef(null)
      if (policy.current === null) policy.current = createCuePolicy()

      React.useEffect(() => {
        const decisions = policy.current.observe(statuses, sessions)
        if (decisions.resume) props.chime.resume()
        if (decisions.question) props.chime.question()
        if (decisions.done) props.chime.done()
      }, [statuses, sessions, props.chime])

      return null
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        const engine = createChimeEngine()
        ctx.effect(() => () => { engine.close() }, 'turn-chime: audio')

        const chime = {
          /** The agent is waiting on an answer. */
          question: () => { engine.question() },
          /** A top-level turn finished. */
          done: () => { engine.done() },
          /** A Session started running again; withdraw a pending completion. */
          resume: () => { engine.resume() },
        }

        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'turn-chime',
          order: 60,
          inject: () => ({ chime }),
        }, Chime))
      },
    }
  },
})
})()

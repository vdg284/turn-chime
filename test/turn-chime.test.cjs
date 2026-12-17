/**
 * Behavior tests for the turn-chime Client bundle.
 *
 * The test loads the real client.js through the same window.__ModuleLoader__
 * registration seam the page uses. A small React stub persists refs across
 * renders and runs effects synchronously; a stub AudioContext records every
 * scheduled note; fake timers expose the 1.5 s completion settle window.
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const BUNDLE = path.join(__dirname, '..', 'client.js')
const SOURCE = fs.readFileSync(BUNDLE, 'utf8')

function createReactStub() {
  let refs = []
  let cursor = 0
  let effects = []
  const api = {
    useRef(initial) {
      if (refs[cursor] === undefined) refs[cursor] = { current: initial }
      return refs[cursor++]
    },
    useEffect(effect) {
      effects.push(effect)
    },
  }
  return {
    api,
    begin() {
      cursor = 0
      effects = []
    },
    flush() {
      const pending = effects
      effects = []
      for (const effect of pending) effect()
    },
  }
}

function createHarness() {
  const notes = []
  const timers = new Map()
  let nextTimer = 1
  let contextCount = 0
  let clock = 0

  class StubAudioContext {
    constructor() {
      contextCount += 1
      this.state = 'running'
      this.currentTime = 0
      this.destination = { kind: 'destination' }
    }

    createOscillator() {
      const record = { frequency: undefined, start: undefined, stop: undefined, onended: undefined }
      return {
        type: '',
        frequency: {
          setValueAtTime(value) { record.frequency = value },
        },
        connect() {},
        disconnect() {},
        start(at) {
          record.start = at
          notes.push(record)
        },
        stop(at) { record.stop = at },
        set onended(handler) { record.onended = handler },
        get onended() { return record.onended },
      }
    }

    createGain() {
      return {
        gain: {
          setValueAtTime() {},
          exponentialRampToValueAtTime() {},
        },
        connect() {},
        disconnect() {},
      }
    }

    resume() {
      this.state = 'running'
      return Promise.resolve()
    }

    close() {
      return Promise.resolve()
    }
  }

  function fakeSetTimeout(callback, delay) {
    const id = nextTimer++
    timers.set(id, { callback, due: clock + delay })
    return id
  }

  function fakeClearTimeout(id) {
    timers.delete(id)
  }

  function advance(ms) {
    clock += ms
    const due = [...timers.entries()]
      .filter(([, timer]) => timer.due <= clock)
      .sort((left, right) => left[1].due - right[1].due || left[0] - right[0])
    for (const [id, timer] of due) {
      if (!timers.has(id)) continue
      timers.delete(id)
      timer.callback()
    }
  }

  const react = createReactStub()
  let registration
  const window = {
    addEventListener() {},
    removeEventListener() {},
    __ModuleLoader__: {
      load(value) { registration = value },
    },
  }

  const sandbox = {
    window,
    console,
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
    AudioContext: StubAudioContext,
    // Share the collection intrinsics so the statuses Map created by the test
    // passes the bundle's own `instanceof Map` guard across the vm realm.
    Map,
    Set,
  }
  vm.createContext(sandbox)
  vm.runInContext(SOURCE, sandbox, { filename: BUNDLE })

  assert.equal(registration?.id, '@local/turn-chime')
  const plugin = registration.factory((specifier) => {
    if (specifier === 'react') return react.api
    throw new Error(`unexpected require(${JSON.stringify(specifier)})`)
  })

  const disposers = []
  const registered = []
  const ctx = {
    effect(setup) {
      const dispose = setup()
      if (typeof dispose === 'function') disposers.push(dispose)
      return () => {}
    },
    slots: {
      inject(_name, callback) { callback() },
      register(options, component) {
        registered.push({ options, component })
        return () => {}
      },
    },
  }
  plugin.apply(ctx)
  assert.equal(registered.length, 1)
  assert.equal(registered[0].options.name, 'shell.overlay')
  assert.equal(registered[0].options.id, 'turn-chime')

  const overlay = registered[0]
  const injected = overlay.options.inject?.() ?? {}
  function render(statuses, sessions) {
    react.begin()
    overlay.component({
      ...injected,
      useSessionStatus: selector => selector(statuses),
      useSessions: selector => selector(sessions),
    })
    react.flush()
  }

  function dispose() {
    while (disposers.length > 0) {
      const disposeEffect = disposers.pop()
      try { disposeEffect() } catch {}
    }
  }

  return {
    render,
    advance,
    notes,
    get contextCount() { return contextCount },
    dispose,
  }
}

const ROOT = { byId: { s1: { origin: 'root' } } }

function rootSessions(ids = ['s1']) {
  return { byId: Object.fromEntries(ids.map(id => [id, { origin: 'root' }])) }
}

function statusMap(entries) {
  return new Map(Object.entries(entries))
}

function running(run = true, key, extra = {}) {
  return {
    running: run,
    ...(key === undefined ? {} : { pendingInteraction: { key, ...extra } }),
  }
}

function assertQuestion(notes) {
  assert.equal(notes.length, 2)
  assert.equal(notes[0].frequency, 880)
  assert.ok(notes[1].frequency > notes[0].frequency)
}

function assertCompletion(notes) {
  assert.equal(notes.length, 3)
  assert.ok(notes[0].frequency < notes[1].frequency)
  assert.ok(notes[1].frequency < notes[2].frequency)
}

function use(t) {
  const harness = createHarness()
  t.after(() => harness.dispose())
  return harness
}

test('first snapshot is silent even when a question is already waiting', (t) => {
  const h = use(t)
  h.render(statusMap({ s1: running(true, 'q0') }), ROOT)
  assert.equal(h.notes.length, 0)
  assert.equal(h.contextCount, 0)
})

test('a new question plays a two-note rising cue', (t) => {
  const h = use(t)
  h.render(statusMap({ s1: running(false) }), ROOT)
  h.render(statusMap({ s1: running(true, 'q1') }), ROOT)
  assertQuestion(h.notes)
  assert.equal(h.contextCount, 1)
})

test('the same pending question is announced only once', (t) => {
  const h = use(t)
  h.render(statusMap({ s1: running(false) }), ROOT)
  h.render(statusMap({ s1: running(true, 'q1') }), ROOT)
  h.render(statusMap({ s1: running(true, 'q1') }), ROOT)
  h.render(statusMap({ s1: running(true, 'q1') }), ROOT)
  assertQuestion(h.notes)
})

test('a read-only review card does not play the question cue', (t) => {
  const h = use(t)
  h.render(statusMap({ s1: running(false) }), ROOT)
  h.render(statusMap({ s1: running(false, 'a1', { review: { answers: [] } }) }), ROOT)
  assert.equal(h.notes.length, 0)
})

test('a top-level completion waits 1500 ms then plays a three-note rising cue', (t) => {
  const h = use(t)
  h.render(statusMap({ s1: running(true) }), ROOT)
  h.render(statusMap({ s1: running(false) }), ROOT)
  assert.equal(h.notes.length, 0)
  h.advance(1499)
  assert.equal(h.notes.length, 0)
  h.advance(1)
  assertCompletion(h.notes)
})

test('a resumed round cancels the pending completion cue', (t) => {
  const h = use(t)
  h.render(statusMap({ s1: running(true) }), ROOT)
  h.render(statusMap({ s1: running(false) }), ROOT)
  h.advance(500)
  h.render(statusMap({ s1: running(true) }), ROOT)
  h.advance(2000)
  assert.equal(h.notes.length, 0)
})

test('a resumed round still plays a new question and drops the old completion', (t) => {
  const h = use(t)
  h.render(statusMap({ s1: running(true), s2: running(false) }), rootSessions(['s1', 's2']))
  h.render(statusMap({ s1: running(false), s2: running(false) }), rootSessions(['s1', 's2']))
  h.advance(500)
  h.render(statusMap({ s1: running(true), s2: running(true, 'q1') }), rootSessions(['s1', 's2']))
  assertQuestion(h.notes)
  h.advance(2000)
  assert.equal(h.notes.length, 2)
})

test('a question opened while the Session is idle still plays the question cue', (t) => {
  const h = use(t)
  h.render(statusMap({ s1: running(false) }), ROOT)
  h.render(statusMap({ s1: running(false, 'confirm-1') }), ROOT)
  assertQuestion(h.notes)
})

test('a subagent completion does not play the completion cue', (t) => {
  const h = use(t)
  const sessions = { byId: { sub: { origin: 'subagent' } } }
  h.render(statusMap({ sub: running(true) }), sessions)
  h.render(statusMap({ sub: running(false) }), sessions)
  h.advance(2000)
  assert.equal(h.notes.length, 0)
})

test('an ordinary fork still counts as a top-level conversation', (t) => {
  const h = use(t)
  const sessions = { byId: { fork: { origin: 'root', parentId: 'p1' } } }
  h.render(statusMap({ fork: running(true) }), sessions)
  h.render(statusMap({ fork: running(false) }), sessions)
  h.advance(1500)
  assertCompletion(h.notes)
})

test('malformed status snapshots do not throw or play a cue', (t) => {
  const h = use(t)
  assert.doesNotThrow(() => h.render(undefined, null))
  assert.doesNotThrow(() => h.render(null, { byId: null }))
  assert.doesNotThrow(() => h.render(new Map(), { byId: {} }))
  assert.equal(h.notes.length, 0)
})

test('the 512 cleanup keeps the recent-question guard', (t) => {
  const h = use(t)
  h.render(statusMap({ s1: running(true) }), ROOT)
  for (let index = 1; index <= 513; index += 1) {
    h.render(statusMap({ s1: running(true, `q${index}`) }), ROOT)
  }
  const afterMany = h.notes.length
  assert.equal(afterMany, 513 * 2)
  h.render(statusMap({ s1: running(true, 'q513') }), ROOT)
  assert.equal(h.notes.length, afterMany)
})

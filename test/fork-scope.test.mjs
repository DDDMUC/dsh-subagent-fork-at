import assert from 'node:assert/strict'
import { test } from 'node:test'

import { installTurnBoundaryOverride, runWithForkBoundary } from '../fork-scope.js'

class FakeSession {
  constructor(eventCount) {
    this.events = Array.from({ length: eventCount }, (_, seq) => ({ seq, type: 'x' }))
  }

  get seq() {
    return this.events.length
  }

  async readEvents(fromSeq, toSeqExclusive) {
    const end = toSeqExclusive ?? this.events.length
    return this.events.slice(fromSeq, end)
  }
}

class FakeAgents {
  turnBoundaryOf(session) {
    return {
      openTurnStartSeq: 10,
      lastStepStartSeq: 20,
      lastStepBoundary: { kind: 'start', seq: 20 },
      lastTurn: 3,
    }
  }
}

/** The 0.4.1 manager's forkPoint() logic, reproduced over an agents/session pair. */
function managerForkPoint(agents, session) {
  const { openTurnStartSeq, lastStepBoundary: step } = agents.turnBoundaryOf(session)
  const inStep = openTurnStartSeq !== null && step?.kind === 'start' && step.seq > openTurnStartSeq
  const end = inStep ? step.seq : session.seq
  return end === 0 ? null : end - 1
}

test('inside a fork scope the manager takes the capped session.seq branch', () => {
  const agents = new FakeAgents()
  const restore = installTurnBoundaryOverride(agents)
  const session = new FakeSession(100)
  const boundary = 57

  // Outside the scope the live mid-step projection is unchanged.
  assert.equal(managerForkPoint(agents, session), 19)

  const result = runWithForkBoundary(session, boundary, () => ({
    seq: session.seq,
    boundary: managerForkPoint(agents, session),
    projection: agents.turnBoundaryOf(session),
  }))
  assert.equal(result.seq, boundary + 1)
  assert.equal(result.boundary, boundary)
  assert.equal(result.projection.openTurnStartSeq, null)

  // Outside again: untouched.
  assert.equal(managerForkPoint(agents, session), 19)
  assert.equal(session.seq, 100)
  restore()
})

test('the cap follows async context and leaves unrelated sessions alone', async () => {
  const agents = new FakeAgents()
  const restore = installTurnBoundaryOverride(agents)
  const parent = new FakeSession(100)
  const other = new FakeSession(40)
  const boundary = 57

  await runWithForkBoundary(parent, boundary, async () => {
    await Promise.resolve()
    assert.equal(managerForkPoint(agents, parent), boundary)
    assert.equal(session_seq(other), 40)
    assert.equal(agents.turnBoundaryOf(other).openTurnStartSeq, 10)
  })

  assert.equal(managerForkPoint(agents, parent), 19)
  assert.equal(session_seq(parent), 100)
  restore()
})

function session_seq(session) {
  return session.seq
}

test('readEvents is capped inside the scope', async () => {
  const session = new FakeSession(100)
  await runWithForkBoundary(session, 57, async () => {
    const all = await session.readEvents(0)
    assert.equal(all.length, 58)
    const tail = await session.readEvents(50, 100)
    assert.equal(tail.length, 8)
  })
  assert.equal((await session.readEvents(0)).length, 100)
})

test('restore removes the override and is idempotent', () => {
  const agents = new FakeAgents()
  const first = installTurnBoundaryOverride(agents)
  const second = installTurnBoundaryOverride(agents)

  assert.equal(agents.turnBoundaryOf(new FakeSession(10)).openTurnStartSeq, 10)
  first()
  first()
  second()
  // Back to the prototype method: still reports the live open step.
  assert.equal(agents.turnBoundaryOf(new FakeSession(10)).openTurnStartSeq, 10)
  assert.equal(Object.getOwnPropertyDescriptor(agents, 'turnBoundaryOf'), undefined)
})

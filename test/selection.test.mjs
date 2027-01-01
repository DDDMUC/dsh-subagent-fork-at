import assert from 'node:assert/strict'
import { test } from 'node:test'

import { completedTurnEnds, describeTurns, resolveBoundary } from '../selection.js'

/** Build a synthetic log: each turn contributes one user event and one turn/end. */
function log(...turnCounts) {
  const events = []
  let seq = 0
  for (const steps of turnCounts) {
    events.push({ type: 'user/message', seq: seq++ })
    for (let step = 0; step < steps; step += 1) events.push({ type: 'tool/call', seq: seq++ })
    events.push({ type: 'turn/end', seq: seq++ })
  }
  return events
}

test('no completed turn rejects with NO_COMPLETED_TURN', () => {
  const result = resolveBoundary(log(), 1)
  assert.equal(result.ok, false)
  assert.equal(result.code, 'NO_COMPLETED_TURN')
  assert.equal(result.total, 0)
})

test('omitted at selects the latest completed turn', () => {
  const events = log(1, 2, 0)
  const result = resolveBoundary(events)
  assert.equal(result.ok, true)
  assert.equal(result.turn, 3)
  assert.equal(result.total, 3)
  assert.equal(events[result.boundary].type, 'turn/end')
})

test('at selects the requested completed turn', () => {
  const events = log(2, 0, 3)
  const second = resolveBoundary(events, 2)
  assert.equal(second.ok, true)
  assert.equal(second.turn, 2)
  assert.equal(events[second.boundary].type, 'turn/end')
  // The boundary must sit after everything the turn produced.
  assert.equal(second.boundary, completedTurnEnds(events)[1].seq)

  const first = resolveBoundary(events, 1)
  assert.equal(first.ok, true)
  assert.ok(first.boundary < second.boundary)
})

test('resolved boundaries expose the exact turn and inclusive end sequence', () => {
  const events = [
    { type: 'turn/end', seq: 3 },
    { type: 'turn/end', seq: 8 },
    { type: 'turn/end', seq: 14 },
  ]
  assert.deepEqual(resolveBoundary(events, 2), { ok: true, boundary: 8, turn: 2, total: 3 })
  assert.deepEqual(resolveBoundary(events), { ok: true, boundary: 14, turn: 3, total: 3 })
})

test('in-flight turn is not selectable', () => {
  const events = log(1, 0)
  // A trailing turn that has started but not ended.
  events.push({ type: 'user/message', seq: events.length })
  const result = resolveBoundary(events)
  assert.equal(result.ok, true)
  assert.equal(result.total, 2)
  assert.equal(result.boundary, events.at(-2).seq)
})

test('out of range returns the available turns', () => {
  const events = log(0, 0)
  for (const requested of [-1, 0, 3, 99]) {
    const result = resolveBoundary(events, requested)
    assert.equal(result.ok, false)
    assert.equal(result.code, 'OUT_OF_RANGE')
    assert.equal(result.total, 2)
    assert.equal(describeTurns(result.turns), '1(seq=1), 2(seq=3)')
  }
})

test('non-integer at is invalid', () => {
  const events = log(0, 0)
  for (const requested of [1.5, '2', Number.NaN]) {
    const result = resolveBoundary(events, requested)
    assert.equal(result.ok, false)
    assert.equal(result.code, 'INVALID_AT')
  }
})

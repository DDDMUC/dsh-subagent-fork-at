/**
 * Pure turn-selection helpers. No DSH imports, so these are testable with plain node.
 *
 * A "completed turn" is the prefix of the session log up to and including a
 * `turn/end` event: that is the only cut the harness itself treats as balanced.
 */

/**
 * @param {ReadonlyArray<{ type: string, seq: number }>} events
 * @returns {{ turn: number, seq: number }[]} completed turns, in order
 */
export function completedTurnEnds(events) {
  const turns = []
  for (const event of events) {
    if (event.type === 'turn/end') turns.push({ turn: turns.length + 1, seq: event.seq })
  }
  return turns
}

/**
 * Resolve the model-supplied `at` to an inclusive fork boundary.
 *
 * @param {ReadonlyArray<{ type: string, seq: number }>} events
 * @param {number | undefined} at - 1-based completed turn; omitted means the latest one
 * @returns {{ ok: true, boundary: number, turn: number, total: number }
 *   | { ok: false, code: 'NO_COMPLETED_TURN' | 'OUT_OF_RANGE' | 'INVALID_AT', total: number, turns: { turn: number, seq: number }[] }}
 */
export function resolveBoundary(events, at) {
  const turns = completedTurnEnds(events)
  const total = turns.length
  if (total === 0) return { ok: false, code: 'NO_COMPLETED_TURN', total, turns }

  const selected = at === undefined ? total : at
  if (!Number.isInteger(selected)) return { ok: false, code: 'INVALID_AT', total, turns }
  if (selected < 1 || selected > total) {
    return { ok: false, code: 'OUT_OF_RANGE', total, turns, requested: selected }
  }
  return { ok: true, boundary: turns[selected - 1].seq, turn: selected, total }
}

/**
 * Human/model readable list of completed turns for an error result.
 * @param {{ turn: number, seq: number }[]} turns
 * @returns {string}
 */
export function describeTurns(turns) {
  return turns.map((entry) => `${entry.turn}(seq=${entry.seq})`).join(', ')
}

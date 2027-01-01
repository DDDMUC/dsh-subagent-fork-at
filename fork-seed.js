/**
 * Local copy of the harness fork-seed construction.
 *
 * The plugin cannot import `@deepseek-ai/dsh-session`: that package is not on the
 * public registry at the running version, and profile bundles resolve only their
 * own dependencies. The logic below mirrors
 * `packages/session/session/src/fork.ts` + `openTurnClosers` in `repair.ts`
 * for dsh 0.2.2-rc.5, so re-check it after a harness upgrade.
 */

const CLOSER_TEXT = {
  started: 'The history inherited by this branch records this tool call starting but does not include its result. The parent session may have completed it after the fork point. Decide whether to retry from the tool semantics: retry only if the operation is read-only or idempotent; if it may have side effects, first verify external state or ask the user. Do not retry blindly.',
  notStarted: 'The history inherited by this branch has no record of this tool call starting. The parent session may have executed it after the fork point. Decide whether to retry from the tool semantics: retry only if the operation is read-only or idempotent; if it may have side effects, first verify external state or ask the user. Do not retry blindly.',
}

/**
 * Synthetic events that balance a log whose tail turn is still open.
 * @param {ReadonlyArray<any>} events
 * @returns {any[]} closer events, empty when the log is already balanced
 */
function openTurnClosers(events) {
  let openTurn = null
  let openStep = null
  let last
  /** @type {Map<string, { turn: number, step: number, callSeq?: number }>} */
  const pending = new Map()

  for (const event of events) {
    last = { seq: event.seq, time: event.time }
    switch (event.type) {
      case 'turn/start':
        openTurn = event.data.turn
        openStep = null
        pending.clear()
        break
      case 'turn/end':
        openTurn = null
        openStep = null
        pending.clear()
        break
      case 'step/start':
        openStep = event.data.step
        break
      case 'step/end':
        openStep = null
        pending.clear()
        break
      case 'assistant/message':
        for (const block of event.data.message.content) {
          if (block.type === 'tool-call') {
            pending.set(block.id, { turn: event.data.turn, step: event.data.step })
          }
        }
        break
      case 'tool/call': {
        const entry = pending.get(event.data.callId)
        if (entry !== undefined) entry.callSeq = event.seq
        break
      }
      case 'tool/result': {
        const callId = event.data.message.source.callId
        const entry = pending.get(callId)
        if (event.surfaceOp === 'append' && entry !== undefined
          && entry.turn === event.data.turn && entry.step === event.data.step) {
          pending.delete(callId)
        }
        break
      }
      default:
        break
    }
  }

  if (openTurn === null || last === undefined) return []

  const time = last.time
  let seq = last.seq + 1
  const closers = []

  for (const [callId, { turn, step, callSeq }] of pending) {
    const started = callSeq !== undefined
    const resultSeq = seq++
    closers.push({
      type: 'tool/result',
      seq: resultSeq,
      time,
      data: {
        turn,
        step,
        message: {
          id: `forked-tool-result-${callId}-${resultSeq}`,
          role: 'tool',
          toolCallId: callId,
          isError: true,
          source: { kind: 'tool', callId },
          content: [{ type: 'text', text: started ? CLOSER_TEXT.started : CLOSER_TEXT.notStarted }],
        },
        error: started
          ? { name: 'ToolOutcomeUnknownError', code: 'TOOL_OUTCOME_UNKNOWN' }
          : { name: 'ToolNotStartedError', code: 'TOOL_NOT_STARTED' },
      },
      surfaceOp: 'append',
      ...started ? { sourceEventSeqs: [callSeq] } : {},
    })
  }

  if (openStep !== null) {
    closers.push({ type: 'step/end', seq: seq++, time, data: { turn: openTurn, step: openStep } })
  }
  closers.push({
    type: 'turn/end',
    seq: seq++,
    time,
    data: { turn: openTurn, reason: { kind: 'forked' } },
  })
  return closers
}

/**
 * Copy an inclusive event prefix, mark the inherited cut, and close its open tail.
 * @param {ReadonlyArray<any>} events source log, contiguous from seq 0
 * @param {number} boundary inclusive source event seq the child inherits through
 * @returns {any[]} the child's seed
 */
export function buildForkSeed(events, boundary) {
  const prefix = events.slice(0, boundary + 1)
  prefix.push({
    type: 'session/end-seed',
    seq: boundary + 1,
    time: events[boundary].time,
    data: { inherited: true },
  })
  return prefix.concat(openTurnClosers(prefix))
}

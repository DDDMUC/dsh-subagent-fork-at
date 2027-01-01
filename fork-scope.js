import { AsyncLocalStorage } from 'node:async_hooks'

const forkScope = new AsyncLocalStorage()
const patchedSessions = new WeakMap()
const patchedAgents = new WeakMap()

function findPropertyDescriptor(target, property) {
  let current = target
  while (current !== null) {
    const descriptor = Object.getOwnPropertyDescriptor(current, property)
    if (descriptor !== undefined) return descriptor
    current = Object.getPrototypeOf(current)
  }
  return undefined
}

function installSessionView(session) {
  if (patchedSessions.has(session)) return

  const seqDescriptor = findPropertyDescriptor(session, 'seq')
  const readSeq = seqDescriptor?.get !== undefined
    ? () => seqDescriptor.get.call(session)
    : seqDescriptor !== undefined && 'value' in seqDescriptor
      ? () => seqDescriptor.value
      : () => undefined
  const originalReadEvents = typeof session.readEvents === 'function'
    ? session.readEvents.bind(session)
    : undefined

  if (seqDescriptor !== undefined && (seqDescriptor.configurable || !Object.prototype.hasOwnProperty.call(session, 'seq'))) {
    Object.defineProperty(session, 'seq', {
      configurable: true,
      enumerable: seqDescriptor.enumerable,
      get() {
        const active = forkScope.getStore()
        return active?.session === session ? active.boundary + 1 : readSeq()
      },
    })
  }

  if (originalReadEvents !== undefined) {
    Object.defineProperty(session, 'readEvents', {
      configurable: true,
      enumerable: false,
      writable: true,
      value(fromSeq, toSeqExclusive) {
        const active = forkScope.getStore()
        if (active?.session !== session) return originalReadEvents(fromSeq, toSeqExclusive)

        const cap = active.boundary + 1
        const requested = toSeqExclusive === undefined ? cap : Math.min(Number(toSeqExclusive), cap)
        return originalReadEvents(fromSeq, requested)
      },
    })
  }

  patchedSessions.set(session, true)
}

/**
 * Make the 0.4.1 manager's `forkPoint` read the scoped boundary instead of the
 * live step position.
 *
 * Since 0.4.1 the manager derives the cut from `ctx.agents.turnBoundaryOf(session)`
 * (a projection over the whole log) and only falls back to `session.seq` when no
 * step is open. Patching `session.seq` alone therefore does nothing while a tool
 * call runs inside a step: `inStep` stays true and the current `step/start` wins.
 * Inside a fork scope we report no open turn, so the manager uses the capped
 * `session.seq` (boundary + 1) and asks the session fork for `at: boundary`.
 *
 * The patch is installed on the agents service instance that `ctx.agents`
 * resolves to; Cordis forwards `defineProperty` to that instance. It is
 * idempotent and its disposer restores the previous descriptor.
 *
 * @param {object} agents `ctx.agents` service.
 * @returns {() => void} Restores the service descriptor.
 */
export function installTurnBoundaryOverride(agents) {
  if (patchedAgents.has(agents)) return () => {}
  const descriptor = findPropertyDescriptor(agents, 'turnBoundaryOf')
  if (descriptor === undefined || typeof descriptor.value !== 'function') {
    throw new Error('subagent-fork-at: ctx.agents.turnBoundaryOf is unavailable')
  }
  const original = descriptor.value
  const previousOwn = Object.getOwnPropertyDescriptor(agents, 'turnBoundaryOf')

  const wrapped = function turnBoundaryOf(session) {
    const real = original.call(this, session)
    const active = forkScope.getStore()
    if (active === undefined || active.session !== session) return real
    // No open turn: forkPoint() then takes the capped session.seq branch.
    return { ...real, openTurnStartSeq: null }
  }

  Object.defineProperty(agents, 'turnBoundaryOf', {
    configurable: true,
    enumerable: previousOwn?.enumerable ?? false,
    writable: true,
    value: wrapped,
  })
  patchedAgents.set(agents, { previousOwn, wrapped })

  return () => {
    const { previousOwn: before, wrapped: installed } = patchedAgents.get(agents) ?? {}
    if (installed !== wrapped) return
    if (Object.getOwnPropertyDescriptor(agents, 'turnBoundaryOf')?.value !== wrapped) return
    if (before === undefined) Reflect.deleteProperty(agents, 'turnBoundaryOf')
    else Object.defineProperty(agents, 'turnBoundaryOf', before)
    patchedAgents.delete(agents)
  }
}

/**
 * Run one managed subagent start with its parent session's fork boundary capped
 * to the selected inclusive event sequence. The cap follows async context and
 * does not affect unrelated work or concurrent fork requests.
 *
 * @param {object} session Live parent Session.
 * @param {number} boundary Inclusive source event sequence of a completed turn.
 * @param {() => any} operation Operation that starts the managed child.
 * @returns {any} The operation's exact return value or Promise.
 */
export function runWithForkBoundary(session, boundary, operation) {
  if (!Number.isInteger(boundary) || boundary < 0) {
    throw new TypeError(`fork boundary must be a non-negative integer, got ${String(boundary)}`)
  }
  if (typeof operation !== 'function') throw new TypeError('fork scope operation must be a function')
  installSessionView(session)
  return forkScope.run({ session, boundary }, operation)
}

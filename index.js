/**
 * Host half: a `fork-at` subagent provider plus the `subagent_fork_at` tool.
 *
 * The harness already forks *sessions* at any event seq (`ctx.sessions.fork(source, boundary)`);
 * what it does not expose is the same choice on the subagent path. This plugin adds that
 * choice without touching the harness: it registers one provider whose only difference
 * from the shipped `fork` backend is where the inherited prefix ends.
 *
 * The boundary travels through an AsyncLocalStorage-backed Session view because the 0.4.x
 * manager reads `parent.session.seq` and then finds the last `turn/end` in that prefix.
 */

import { installTurnBoundaryOverride, runWithForkBoundary } from './fork-scope.js'
import { describeTurns, resolveBoundary } from './selection.js'

export const name = 'subagent-fork-at'

export const inject = ['subagents', 'tools', 'agents']

/** Provider name registered on `ctx.subagents`. */
const PROVIDER = 'fork-at'

/** The one-shot selection handed to the provider for the activation it is preparing. */
class ForkAtProvider {
  name = PROVIDER

  capabilities = {
    agentOptions: true,
    agentPreset: false,
    outputSchema: true,
    depthLimit: true,
  }

  inheritsParentContext = true
  continuable = true
}

/**
 * Host plugin entry.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 */
export function apply(ctx) {
  ctx.subagents.registerProvider(new ForkAtProvider())
  // 0.4.1: the manager's forkPoint() reads turnBoundaryOf(session), so the
  // scoped session.seq cap alone is not enough; see installTurnBoundaryOverride.
  ctx.effect(() => installTurnBoundaryOverride(ctx.agents), 'subagent-fork-at.turn-boundary')

  // A plain ToolDefinition. `parameters` goes to the wire verbatim (ToolSchema.parameters
  // is Record<string, unknown>), so it must already be JSON Schema - defineTool()'s
  // custom-schema conversion is not available to profile bundles.
  const definition = {
    name: 'subagent_fork_at',
    description:
      'Delegate to a subagent whose conversation is the caller\'s own session forked at a chosen '
      + 'COMPLETED turn (1-based), instead of only at the latest one. Everything the parent said or '
      + 'did after that turn is absent from the child, which then continues from there with `prompt` '
      + 'as its first new instruction. Use this to branch off an earlier state of this conversation '
      + '(re-do a decision, explore an alternative, review work that predates the newest turns). '
      + 'Omit `at` to get the same effect as `subagent_fork` (fork after the latest completed turn). '
      + 'This tool starts an independently managed subagent and immediately returns its name; its '
      + 'result is delivered to you when it finishes. The child sees only the turns up to the fork '
      + 'point, so do not assume it knows anything said after them.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        at: {
          type: 'number',
          description:
            'Which completed turn to fork after: 1 = after the first completed turn, 2 = after the second, '
            + 'and so on. Omit to fork after the latest completed turn. Turns still in progress are not '
            + 'selectable. An out-of-range value returns the list of available turns.',
        },
        prompt: {
          type: 'string',
          description:
            'The task for the forked subagent. It already sees this conversation up to the fork point, '
            + 'so build on that and state what it must do from there. It cannot see anything said after the '
            + 'fork point, so restate anything newer that it needs.',
        },
        description: {
          type: 'string',
          description:
            'A short (3-5 word) description of the delegated task, for display. '
            + 'Use the language of the user\'s current request.',
        },
        name: {
          type: 'string',
          description:
            'Optional short name for the subagent, unique among the subagents you create: lower-case '
            + 'letters, digits, and hyphens, starting with a letter, at most 32 characters; `lead` is '
            + 'reserved for the root agent. Omitted names default to agent-1, agent-2, and so on.',
        },
        cwd: {
          type: 'string',
          description:
            'Initial child working directory. Relative paths use your current directory; omitted inherits it. '
            + 'Later directory changes in either agent are independent.',
        },
      },
      required: ['prompt', 'description'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          kind: { type: 'string', const: 'activation' },
          name: { type: 'string' },
          at: { type: 'number' },
          seq: { type: 'number' },
        },
        required: ['kind', 'name', 'at', 'seq'],
      },
      render: (_args, value) => [{
        type: 'text',
        text: `forked subagent ${value.name} after turn ${value.at} (event seq ${value.seq})`,
      }],
      presentationMeta: (_args, value) => ({ kind: value.kind, name: value.name }),
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const parent = exec.agent
      if (!parent) {
        throw new Error('subagent_fork_at requires a calling agent (exec.agent was undefined)')
      }

      // oxlint-disable-next-line typescript/no-deprecated -- Same read the shipped fork backend makes.
      const events = parent.session.snapshotEvents()
      const resolved = resolveBoundary(events, args.at)
      if (!resolved.ok) {
        if (resolved.code === 'NO_COMPLETED_TURN') {
          throw new Error(
            'subagent_fork_at: this conversation has no completed turn to fork from yet. '
            + 'Use `subagent` for a fresh child, or retry once this turn has ended.',
          )
        }
        if (resolved.code === 'INVALID_AT') {
          throw new Error(
            `subagent_fork_at: \`at\` must be a positive integer or omitted, got ${String(args.at)}.`,
          )
        }
        throw new Error(
          `subagent_fork_at: \`at\` = ${String(args.at)} is out of range. Available completed turns: `
          + `${describeTurns(resolved.turns)} (total ${resolved.total}); pass a number in 1..${resolved.total}, `
          + 'or omit `at` to fork after the latest one.',
        )
      }

      const started = await runWithForkBoundary(parent.session, resolved.boundary, () => ctx.subagents.startActivation({
         provider: PROVIDER,
         label: args.description,
        ...args.name === undefined ? {} : { name: args.name },
        ...args.cwd === undefined ? {} : { cwd: args.cwd },
        prompt: [{ type: 'text', text: args.prompt }],
        parent,
        maxDepth: ctx.subagents.resolveMaxDepth(),
        signal: exec.signal,
        delivery: 'parent',
      }))

      return { kind: 'activation', name: started.name, at: resolved.turn, seq: resolved.boundary }
    },
  }

  ctx.effect(() => {
    const unregister = ctx.tools.register(definition)
    return () => unregister()
  })
}

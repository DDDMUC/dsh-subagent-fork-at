# dsh-subagent-fork-at

A DeepSeek Harness plugin that lets the **model** start a managed continuable subagent from
**any completed turn** of its own conversation, not only from the latest one.

`subagent_fork` is hard-wired to the last `turn/end`. In DSH 0.4.x the local subagent manager
reads `parent.session.seq`, then finds the last `turn/end` in that prefix before calling the
normal Session fork implementation. This plugin keeps that manager path — including child
catalogs, persistence, cancellation, result delivery, cold resume, and follow-up messages —
but supplies a scoped `seq`/`readEvents` view during startup so the manager sees the requested
earlier prefix.

## What it adds

- Tool `subagent_fork_at`
- Subagent provider `fork-at`

```ts
subagent_fork_at({
  at?: number,        // 1-based completed turn; omitted = the latest one
  prompt: string,
  description: string,
  name?: string,
  cwd?: string,
})
```

The child inherits the parent conversation **up to the fork point only**. Anything said or
done after that turn is invisible to it, and `prompt` is its first new instruction.

Out-of-range or non-integer `at` fails the tool call with the list of available turns
(`1(seq=11), 2(seq=27), …`), so the model can correct itself and retry.

## Why the boundary lives in AsyncLocalStorage

The 0.4.x `SubagentActivationSpec` has no fork-position field. The manager computes the fork
prefix from `parent.session.seq` inside the same async chain as `startActivation`, before it
calls `Session.readonlyView().fork(...)`. The tool therefore wraps that call in
`runWithForkBoundary(...)`; the Session view reads the boundary only when the current async
scope targets that exact parent session. The provider declares `continuable: true`, so DSH owns
the child lifecycle instead of treating it as an external one-shot run.

### 0.4.1-alpha.1: turnBoundaryOf also has to be scoped

From 0.4.1 the manager no longer cuts purely from `session.seq`. Its `forkPoint(session)` reads
`ctx.agents.turnBoundaryOf(session)` — a projection over the whole log — and when that reports an
open step (`openTurnStartSeq !== null`, `lastStepBoundary.kind === 'start'`) it takes
`step.seq - 1` and ignores `session.seq` entirely. A tool call always runs inside a step, so the
`session.seq` cap alone never took effect.

`installTurnBoundaryOverride(ctx.agents)` therefore wraps `turnBoundaryOf` on the agents service
(installed in an effect, restored on dispose). Inside a fork scope for the selected parent session
it reports `openTurnStartSeq: null`; the real projection still answers every other call and every
other session. `forkPoint` then takes the `session.seq` branch, which the ALS scope caps to
`boundary + 1`, giving `at: boundary` to `Session.readonlyView().fork(...)`.

Verified live on 0.4.1-alpha.1 (2026-12-31) and 0.4.1-alpha.2 (2027-01-01): `subagent_fork_at(at=1)` returned
`agent-1 after turn 1 (event seq 57)` and the child's persisted session has exactly one inherited
`turn/end` at seq 57, followed by its own `subagent/descriptor` (`provider: fork-at`).

## Offline verification

`verify-seed.cjs` decompresses real session logs (multi-frame zstd) and asserts that this
plugin's `buildForkSeed` is deep-equal to `@deepseek-ai/dsh-session/fork` for every completed
turn, every turn start, and a stride sample of all event seqs. It also checks contiguous seqs,
the inherited marker position, and that an open tail is closed by `turn/end`.

```
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" verify-seed.cjs \
  "$DSH_HOME/sessions/<cwd-key>/<session-id>/session.v4.jsonl.zstd"
```

Last run on 0.2.2-rc.5: 2 sessions, 996 cut points (769 landing inside an open turn,
224 synthetic `tool/result` closers), 0 mismatches.

## Known limitation

Only completed `turn/end` events are selectable. Forking inside an open turn would create an
unbalanced conversation, so the tool rejects it and reports the available completed turns.

## Tool schema: do not copy the shipped shorthand

A profile bundle cannot import `@deepseek-ai/dsh-tools`, so `defineTool()` is unavailable and
its `parameters: { field: { type, required, description } }` shorthand is **not** converted.
`ctx.tools.register` passes `parameters` to the wire verbatim, so it must already be JSON Schema:

```js
parameters: {
  type: 'object',
  additionalProperties: false,
  properties: { prompt: { type: 'string', description: '…' } },
  required: ['prompt'],
}
```

Shipping the shorthand made every model request fail with `400 invalid_request` and took every
session in the process down with it, not just the delegating one. `preflight.cjs` exists because
of that: it captures the definition this plugin would register and validates both schemas with
the harness's own `assertObjectJsonSchema`, and it proves that a bare property table is rejected.
Run it on the harness runtime **before** installing:

```
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" preflight.cjs
```

`PREFLIGHT PASS` is the only result that may be followed by an install.

## Install

From GitHub (DSH accepts pnpm's `github:` shorthand):

```
dsh plugin --profile <profile> add github:DDDMUC/dsh-subagent-fork-at
```

Or install this directory as a local bundle, for development:

```
dsh plugin --profile <profile> add <absolute path to this directory>
```

**Plugins → Add plugin** in the desktop UI accepts the same install spec. Restart the host
after installing.

The profile must allow delegation: the `subagent` plugin's `maxDepth` setting has to be at
least 1. With `maxDepth: 0` every delegation tool, including `subagent_fork_at`, is refused
by the harness with `subagent depth 1 exceeds maxDepth 0`.

If this bundle was ever disabled, `install_bundle` re-links the package but leaves the existing
profile row `disabled: true`, so the plugin loads as `enabled: false, fiberPhase: null` and no
tool appears. Re-enable the row itself (`plugin_manager` `set_plugin` with the entry id
`include:subagent-fork-at`), then confirm the tool is visible before testing.

Install alone proves nothing about the wire: exercise one real `subagent_fork_at` call
immediately after installing, and inspect its result, before leaving it enabled.

## Verify

In a new session with at least two completed turns, ask the agent to fork after turn 1.
The tool call should return `forked subagent <name> after turn 1 (event seq N)`, and the
subagent must not know anything from turn 2 onward.

## Layout

| File | Role |
| --- | --- |
 | `index.js` | provider registration + tool definition |
| `fork-scope.js` | AsyncLocalStorage-backed per-operation Session boundary view |
 | `selection.js` | pure turn selection (`completedTurnEnds`, `resolveBoundary`) |
 | `preflight.cjs` | validates the real tool definition with `assertObjectJsonSchema` |
| `verify-seed.cjs` | proves the local fork-seed copy matches the harness on real session logs |
| `test/selection.test.mjs` | `node --test` coverage for the selection logic |
| `test/fork-scope.test.mjs` | covers the 0.4.1 `turnBoundaryOf` scoping and `forkPoint` result |
| `cordis.patch.yml` | bundle patch inserting the plugin row |

MIT.

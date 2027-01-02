# 实现原理

## 目标

原生 `subagent_fork` 由 manager 自己决定继承到哪：0.4.1 的语义是「继承委派时已经记录的全部事件，只排除进行中的那个 step」。本插件不改这条路径，只让模型通过 `at` 选择第 N 个**已完成轮次**作为切点，并继续复用 manager 的 continuable 子代理生命周期。

## 为什么不直接改 provider

0.4.x 的 `SubagentActivationSpec` 没有 fork 位置字段。声明 `continuable: true` 的 provider 不（也不应该）接触子会话，继承历史由 manager 计算。所以本插件只注册一个 `fork-at` provider：

- `capabilities`: `agentOptions` / `agentPreset` / `depthLimit`
- `inheritsParentContext = true`
- `continuable = true`

子代理的 catalog、持久化、取消、结果回投、冷恢复和 `send_message` 续聊仍归 DSH 的 manager 所有。

## 用 AsyncLocalStorage 限定边界

工具在调用 `ctx.subagents.startActivation(...)` 前，用 `runWithForkBoundary(session, boundary, fn)` 把它包起来。`boundary` 是第 `at` 个 `turn/end` 的 seq（inclusive）：

- 作用域内：父 session 的 `seq` 读作 `boundary + 1`，`readEvents` 的结果截到 `boundary`；
- 只有当前异步上下文中、且正好是那个父 session 的读取被截断；其它会话不受影响；
- 作用域是随 async 上下文传播的，并发请求互不干扰。

## 0.4.1 起：还要遮住 `turnBoundaryOf`

0.4.1 的 manager `forkPoint(session)` 不再只看 `session.seq`：

```ts
const { openTurnStartSeq, lastStepBoundary: step } = this.ctx.agents.turnBoundaryOf(session)
const inStep = openTurnStartSeq !== null && step?.kind === 'start' && step.seq > openTurnStartSeq
const end = inStep ? step.seq : session.seq
return end === 0 ? null : SessionSeq(end - 1)
```

工具调用总是发生在某个 step 里，所以 `inStep` 为真时会把 `session.seq` 分支整个跳过，只截 `session.seq` 没有效果。

因此 `installTurnBoundaryOverride(ctx.agents)` 会包装 `ctx.agents` 服务上的 `turnBoundaryOf`（安装在一个 effect 里，插件卸载时恢复原描述符）：

- 在 fork 作用域内、且查询的正是父 session 时，返回 `{ ...real, openTurnStartSeq: null }` —— 让 manager 认为没有进行中的 turn；
- `forkPoint` 因而走 `session.seq` 分支（被作用域截成 `boundary + 1`），算出 `forkAt = boundary`；
- 最后 manager 调用 `session.readonlyView().fork(childId, { at: boundary, ... })`，由 session fork 的 `buildForkSeed` 处理前缀和收尾；
- 作用域外、其它 session 返回原始投影，行为不变。

注意：`ctx.agents` 是 Cordis 的可追踪代理，`Object.defineProperty` 会落到真实服务实例上；上面的替换属于对 harness 内部行为的适配。

## 限制与脆弱点

- 只能选已完整结束的 `turn/end` 轮次；进行中的一轮不能被选（工具会拒绝并列出可选轮次）。
- 依赖 manager 的内部实现：`forkPoint` 读取 `turnBoundaryOf` / `session.seq`，最终走 `Session.readonlyView().fork`。DSH 升级后需要重新对照并跑测试。
- profile 里 `subagent.maxDepth: 0` 时，harness 直接拒绝所有委派，错误是 `subagent depth 1 exceeds maxDepth 0`；这是配置，不是插件故障。

## 已验证版本

| DSH 版本 | 验证日期 |
| --- | --- |
| 0.4.1-alpha.1 | 2026-12-31 |
| 0.4.1-alpha.2 | 2027-01-01 |

验证方法见 [verification.md](verification.md)。

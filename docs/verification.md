# 验证

## 单元测试

```sh
node test/selection.test.mjs
node test/fork-scope.test.mjs
```

- `selection`：把 `at` 换算成第 N 个 `turn/end` 的 seq；覆盖越界、非整数、进行中的轮次不可选。
- `fork-scope`：模拟 0.4.1 manager 的 `forkPoint()` 逻辑，验证：
  - 作用域内 `turnBoundaryOf` 报告无 open turn，`session.seq` 被截到 `boundary + 1`，manager 算出 `forkAt = boundary`；
  - 作用域外与其它 session 仍是原始投影；
  - `readEvents` 在作用域内被截断；
  - 安装/恢复 `turnBoundaryOf` 覆盖幂等且能还原。

## preflight（安装前必跑）

```sh
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" preflight.cjs
```

它用 mock ctx 捕获实际要注册的 ToolDefinition，再用 DSH 自己的 `assertObjectJsonSchema` 校验 `parameters` 和 `output.schema`，并证明「裸属性表」会被拒绝。只有打印 `PREFLIGHT PASS` 才能继续安装。

## verify-seed.cjs（离线对拍）

```sh
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" verify-seed.cjs \
  "$DSH_HOME/sessions/<cwd-key>/<session-id>/session.v4.jsonl.zstd"
```

它解开真实的多帧 zstd 会话日志，对每个已完成轮次、每个 turn start、以及按步长抽样的事件 seq，断言本地的 `fork-seed.js` 与 `@deepseek-ai/dsh-session/fork` 的 `buildForkSeed` 深度相等，同时检查 seq 连续、`session/end-seed` 标记位置、开放尾部被 `turn/end` 闭合。`fork-seed.js` 是给这个验证用的本地副本；插件运行时已直接交给 manager / session fork，不再使用它。

最后一次运行（DSH 0.2.2-rc.5）：2 个会话、996 个切点（769 个切在未闭合轮次中间，产生 224 个合成 `tool/result`），0 处不一致。

## 真实调用验证

在 DSH 0.4.1-alpha.1（2026-12-31）和 0.4.1-alpha.2（2027-01-01）上都做过：

1. 临时把 profile 的 `subagent.maxDepth` 从 0 调到 1（先备份，测完恢复原值并校验文件哈希）。
2. 调用 `subagent_fork_at(at=1, prompt=...)`，返回 `forked subagent agent-1 after turn 1 (event seq 57)`。
3. 读取子会话的持久化日志：`isSeeded: true`、`origin: subagent`、`delegationDepth: 1`；继承前缀止于 seq 57（第 1 轮 `turn/end`），`session/end-seed` 位于 3 和 58，`subagent/descriptor` 的 `provider: "fork-at"`、`mode: "continuable"`；子代理自己的一轮在更晚的 seq 结束。
4. 子代理的回答引用了第 1 条用户消息，并明确表示不知道后续话题。
5. 恢复 `maxDepth` 为 0。

## 安装后检查

- 插件在插件列表里是 `enabled: true, fiberPhase: active`。
- 安装/启用只说明加载成功，必须再发一次真实 `subagent_fork_at` 调用并检查结果，才算验证通过。

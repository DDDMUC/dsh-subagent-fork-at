# 注意事项

## 工具 schema 必须已经是 JSON Schema

profile bundle 无法 `import @deepseek-ai/dsh-tools`，拿不到 `defineTool()`，所以它那套

```js
parameters: { field: { type, required, description } }
```

的简写**不会**被转换。`ctx.tools.register` 会把 `parameters` 原样发给上游，必须直接给 JSON Schema：

```js
parameters: {
  type: 'object',
  additionalProperties: false,
  properties: { prompt: { type: 'string', description: '…' } },
  required: ['prompt'],
}
```

早期版本发过简写，导致所有模型请求 `400 invalid_request`，并把同一进程里的所有会话一起拖垮（不只是发起委派的那一个）。`preflight.cjs` 就是为此存在的：安装前必须在 harness 运行时上跑它，看到 `PREFLIGHT PASS` 才能装。

## 安装与启用

- 安装前先跑 `preflight.cjs`。
- profile 的 `subagent` 插件配置 `maxDepth` 必须 `>= 1`。为 0 时所有委派工具（包括 `subagent_fork_at`）都会被 harness 拒绝：`subagent depth 1 exceeds maxDepth 0`。
- 装完重启宿主。
- 如果这个 bundle 之前被禁用过，重新 `install_bundle` 只会重链包，不会清掉 profile 里那行 `disabled: true`：插件会以 `enabled: false, fiberPhase: null` 加载，工具不出现。要对着条目本身用 `plugin_manager` 的 `set_plugin` 打开它（entry id：`include:subagent-fork-at`），再确认工具可见。
- 不要把「`application: applied` / 插件列表里 active」当作能力可用：装完或启用后立刻发一次真实的 `subagent_fork_at` 调用，确认切点正确后再保持启用。

## 改动后的自查

- 改代码后跑 `node --check index.js`、`node --check fork-scope.js`、两个测试文件，以及 `preflight.cjs`。
- 0.4.1 的 manager 在 `forkPoint()` 里还读 `ctx.agents.turnBoundaryOf(session)`（投影）；升级 DSH 后要重新核对 [design.md](design.md) 里描述的内部行为是否仍然成立。

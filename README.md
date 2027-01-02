# dsh-subagent-fork-at

DeepSeek Harness 插件：让模型从自己对话的任意已完成轮次分叉出一个子代理。
A DeepSeek Harness plugin that forks a subagent from any completed turn of the model's own conversation.

## 中文

原生 `subagent_fork` 只能继承最新状态；本插件新增工具 `subagent_fork_at`，由模型自己指定轮次。

```ts
subagent_fork_at({
  at?: number,        // 第几个已完成轮次（从 1 起）；省略 = 最新一轮
  prompt: string,
  description: string,
  name?: string,
  cwd?: string,
})
```

- 子代理只看到 `at` 轮及之前的内容，之后的对话对它不可见。
- 子代理是托管的 continuable 子代理：有名字、可用 `send_message` 续聊、结果自动回投。
- 越界或非整数的 `at` 会报错并列出可选轮次；只能选已完整结束的轮次。
- 需要 DSH `>= 0.4.1-alpha.1`，且 profile 的 `subagent.maxDepth` 至少为 1。

### 安装

```sh
dsh plugin --profile <profile> add dsh-subagent-fork-at
# 或
dsh plugin --profile <profile> add github:DDDMUC/dsh-subagent-fork-at
```

装完重启宿主。

### 文档

- [实现原理](docs/design.md)
- [验证](docs/verification.md)
- [注意事项](docs/notes.md)

MIT

## English

Native `subagent_fork` inherits only the latest state. This plugin adds `subagent_fork_at`, which lets the model pick a completed turn itself.

```ts
subagent_fork_at({
  at?: number,        // 1-based completed turn; omitted = the latest one
  prompt: string,
  description: string,
  name?: string,
  cwd?: string,
})
```

- The child sees only the conversation up to `at`; later turns are invisible to it.
- It is a managed, continuable subagent: named, follows up via `send_message`, results delivered back.
- An out-of-range or non-integer `at` fails with the list of available turns; only completed turns are selectable.
- Requires DeepSeek Harness `>= 0.4.1-alpha.1` and `subagent.maxDepth >= 1` in the profile.

### Install

```sh
dsh plugin --profile <profile> add dsh-subagent-fork-at
# or
dsh plugin --profile <profile> add github:DDDMUC/dsh-subagent-fork-at
```

Restart the host after installing.

### Docs

- [Design](docs/design.md)
- [Verification](docs/verification.md)
- [Notes](docs/notes.md)

MIT

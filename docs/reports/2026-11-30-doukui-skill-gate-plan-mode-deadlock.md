# 问题报告：skill 门控 hook 和 Claude Code Plan 模式互相卡死

> 2026-11-30 · 项目 `E:\Desktop\magpie-plugins`（前一天用 `init-doukui-fusion.sh` 初始化）· doukui v0.9.0（全局安装）加仓库副本 `E:\Desktop\doukui` · Claude Code 原生 Plan 模式 · Windows 11

## 一句话

触发 `skill-doukui-plan` 后门控把状态置成 `waiting`，按规则又必须进 Plan 模式；Plan 模式里唯一能写的是计划文件，它也被门控拦掉，审批和复位都走不到，流程死锁。

## 现象

1. 按 CLAUDE.md 的规则调用 `skill-doukui-plan`。PostToolUse hook 把 `harness.state` 置成 `waiting`。
2. 紧接着 `EnterPlanMode`。Plan 模式只允许写 `~/.claude/plans/<id>.md`。
3. `Write` 这个计划文件被拦，界面只给一行：

   ```
   PreToolUse:Write hook error: [node "E:/Desktop/doukui/plugins/core/hook-skill-gate/index.js" --pre-tool]: No stderr output
   ```

4. `ExitPlanMode` 要先有计划文件才能提交审批；审批没给，Plan 模式下又不能跑改状态的 `--reset`。走到头了。
5. 最后由用户授权，用 Bash 把计划写进文件，才走通。

## 根因

三个缺陷叠在一起，各自独立成立。

**1. 门控不看路径。** `_handlePreToolUse` 只要状态是 `waiting` 就拦所有 Edit 和 Write，没有例外清单，Claude Code 的计划文件和普通代码文件一视同仁。

**2. 规则互相矛盾。** 项目 CLAUDE.md 和 SessionStart 提示要求「触发这五个 skill 必须直接 EnterPlanMode」；skill 文案的 Step 4 用 `AskUserQuestion` 确认、Step 5 写着「Plan 模式内确认后写入」。Claude Code 原生 Plan 模式的要求相反：审批只能走 `ExitPlanMode`，任何写盘都要等批准之后。

**3. 拒绝原因模型看不到。** hook 拦截时把 `{allowed: false, reason}` 写到 stdout 并以退出码 2 结束，stderr 是空的。Claude Code 对退出码 2 只把 stderr 回给模型，所以模型只看到「No stderr output」，不知道是被门控拦的。

## 复现

1. 在任何带 `<!-- doukui -->` 的项目里调用 `skill-doukui-plan`。
2. 调 `EnterPlanMode`。
3. 用 `Write` 写 Plan 模式指定的计划文件。

预期：写入成功，随后可以 `ExitPlanMode`。实际：被拦，见上面的报错。

拦截时 hook 的真实输出（状态为 `waiting` 时喂一份假的 Write 请求实测）：

```
exit: 2
stdout: {"allowed": false, "reason": "Blocked: current state is \"waiting\". Edit/Write operations are not allowed while waiting for human confirmation."}
stderr: ""
```

## 证据

- `<项目>/.claude-state`：出问题时是 `{"harness":{"state":"waiting"}}`，`--reset` 后是 `{"harness":{"state":"idle"}}`。
- `plugins/core/hook-skill-gate/index.js`（v0.9.0）：
  - `_handlePreToolUse`：受限工具写死为 `Edit`、`Write`，状态命中 `blockedStates` 就拒绝。
  - `_handlePostToolUse`：受门控的 skill 跑完就置 `waiting`，只有 `harness.planRisk === 'low'` 时豁免。
  - `main()`：拒绝时结果写 stdout，`process.exit(2)`；`--reset` 是唯一的复位入口，注释写明「run after human-checkpoint approval」。
- 受门控的 skill 共 7 个，`plugin.json` 里都是 `gatedByCode: true`：skill-agent-dispatcher、skill-agentic-loop、skill-batch-task-creator、skill-doukui-plan、skill-split-work-package、skill-task-creator、skill-workflow-orchestrator。

## 附带发现

- **门控 hook 登记了两处。** 用户级 `~/.claude/settings.json` 用仓库副本 `E:/Desktop/doukui/plugins/core/hook-skill-gate/index.js`，项目级 `.claude/settings.json` 用全局安装副本 `D:/…/node_modules/doukui/plugins/core/hook-skill-gate/index.js`。两份代码可以不同版本，操作的是同一个状态文件。报错里出现的是仓库副本那条。
- **门控只认工具名。** 只拦 `Edit` 和 `Write`，Bash 写文件不经过它。这次的绕过就说明了这一点。
- **影响面。** 同一份「触发即进 Plan 模式」名单里的另外四个 skill（task-creator、batch-task-creator、split-work-package、agentic-loop）走的是同一套规则，按理会遇到同样的死锁；这次只复现了 doukui-plan，其余没有逐个验证。

## 修复建议

按性价比排序，前三条改动都很小。

1. **给计划文件放行。** `_handlePreToolUse` 加一份路径白名单：`~/.claude/plans/` 和项目里的 `claude-code-plan/`，并允许在 `harness-config.yaml` 里配置。这一条直接解开死锁。
2. **让模型看到拒绝原因。** 拦截时把原因写到 stderr；或者退出码用 0，stdout 输出 Claude Code 认的结构化拒绝：`hookSpecificOutput.permissionDecision: "deny"` 加 `permissionDecisionReason`。
3. **批准后自动复位。** 给 `ExitPlanMode` 挂一个 PostToolUse hook，批准就把状态复位，不再依赖模型记得去跑 `--reset`。
4. **skill-doukui-plan 的文案对齐原生 Plan 模式。** Step 4 改成「用 `ExitPlanMode` 提交审批」；Step 5 改成「批准后：复位门控，把计划文件内容写入 `docs/plan/{slug}.md`，跑 `plan-lint`」。
5. **去掉重复登记。** `init-doukui-fusion.sh` 写项目级 hook 之前，先查用户级有没有登记过同一个 hook。
6. **可选：doukui-plan 不纳入代码门控。** 它只产出计划文档，写代码的是 agentic-loop 和 dispatcher。

## 修好后的验收

按「复现」走一遍，应当看到：写计划文件不再被拦；故意用 `Write` 写一个代码文件时被拦，并且模型能看到「状态是 waiting」这句话；`ExitPlanMode` 批准后 `.claude-state` 自动回到 `idle`。

## 当时的处理

用户授权后用 Bash 写计划文件；计划批准后手动执行 `node <hook 安装路径>/index.js --reset`，之后的写入恢复正常。

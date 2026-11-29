
<!-- doukui -->

## Harness Plan Mode 优先级规则

当以下 skill 被触发时，必须直接调用 `EnterPlanMode` 进入 Plan 模式，不得先执行 brainstorming 或其他分析工作：

- `skill-task-creator`
- `skill-batch-task-creator`
- `skill-split-work-package`
- `skill-agentic-loop`
- `skill-doukui-plan`

这些 skill 的 skill.md 中已标注 `plan_mode_required: true`，优先级高于 superpowers:brainstorming。
收到匹配上述 skill 的请求时，跳过 brainstorming 检查，立即进入 Plan 模式。

<!-- doukui -->

<!-- doukui-fusion-start -->
## Doukui × Superpowers 分工

- 本项目以 **Doukui Harness** 为宏观调度层，**Superpowers** 为方法论纪律层
- **选主**：多 WP/目标驱动 → Doukui 主导；单 plan/探索性 → SP 主导；默认 Doukui 主导
- **总指挥唯一**：Doukui loop/dispatcher 主导流程时，SP executing-plans 仅作单 WP 内部参考
- **进度统一出口**：走 Doukui progress-tracker（PROGRESS.md / task.md），禁止双写
- **方法论强制**：Teamee 内部遵循 TDD + verification + systematic-debugging
- **门控归 Doukui**：P1 human-checkpoint、P3 checklist，SP 不绕过
- **P0 走 spec → plan**：先 SP brainstorming 产 spec，再 doukui-plan 产 plan-reader 契约计划（docs/plan/）
<!-- doukui-fusion-end -->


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
Plan 模式内只写计划文件（`~/.claude/plans/`，门控放行），审批走 `ExitPlanMode`；批准后门控自动复位，再把 skill 产物落盘（`docs/plan/`、`docs/wp/` 等）。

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

## magpie 插件开发
- 写或改 magpie 插件前：📖按需 Read `reference/magpie-plugin-spec.md`（六种插件、加载规则、各运行时约束、测试与上架）
- 新插件从模板起：`cp -r templates/<kind> packages/<name>`，改 `package.json` 的 `name`，再 `node scripts/try.mjs packages/<name>` 沙箱试装
- 开发中的插件只进沙箱，确认能加载后再 `magpie plugin add` 到真实的 magpie

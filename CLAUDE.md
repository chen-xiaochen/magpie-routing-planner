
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
## Doukui 主导 × Superpowers 辅助分工

- **Doukui 完全主导**：全流程唯一总指挥（`skill-doukui-plan` 产 `docs/plan/` → `ExitPlanMode` P1 审批 → `skill-agentic-loop` / `skill-agent-dispatcher` 调度执行 → `doukui verify` P3 验收 → P4 汇报）
- **Superpowers 辅助支援**：仅作内部质量支援层（Teamee 写码前用 TDD、Lead 重派前用 `systematic-debugging`；需求模糊时可做轻量澄清；验收与代码审查归 Doukui verify / code-reviewer 角色），不担任流程主导、不走 `superpowers:writing-plans` / `executing-plans`
- **进度与门控唯一出口**：进度统一走 Doukui（`PROGRESS.md` / `task.md`），门控统一归 Doukui（P1 / P3），禁止双写或绕过
- **规划直入 Doukui**：新功能/改造直接进 Plan 模式用 `skill-doukui-plan` 产出 plan-reader 契约计划（`docs/plan/`），无需先走 SP 重型 spec 流程
<!-- doukui-fusion-end -->

## magpie 插件开发
- 写或改 magpie 插件前：📖按需 Read `reference/magpie-plugin-spec.md`（六种插件、加载规则、各运行时约束、测试与上架）
- 新插件从模板起：`cp -r templates/<kind> packages/<name>`，改 `package.json` 的 `name`，再 `node scripts/try.mjs packages/<name>` 沙箱试装
- 开发中的插件只进沙箱，确认能加载后再 `magpie plugin add` 到真实的 magpie

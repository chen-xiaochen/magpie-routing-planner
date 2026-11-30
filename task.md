# task.md — 任务清单（主索引）

> 入口来源：`skill-agentic-loop` Step 0 路径 A，计划文件 `docs/plan/routing-rules-planner.md`。
> loopId：`loop-20261130-routing-planner`，2026-11-30 18:5x 达成（achieved，第 7 轮 retry 补齐证据）。loop 运行记录见 `PROGRESS.md`。

## 📊 快速概览

- **进度**: 6/6 (100%)
- **计划**: `docs/plan/routing-rules-planner.md`（6 个 WP，49 个任务项全部通过，其中 9 项带 `[verify:]` 机器判定 9/9）
- **设计**: `docs/superpowers/specs/2026-11-29-routing-rules-planner-design.md`（第 3 版；实施中的修正见 `PROGRESS.md`「设计修正记录」）
- **平台规则**: `reference/magpie-plugin-spec.md`
- **产物**: `packages/routing-planner/`（已装进真实 magpie）、`templates/page-service/`、`scripts/try.mjs`、`README.md`

## 🔥 待办工作包

无。

## ✅ 最近完成（最新10个）

| 完成日期 | 工作包ID | 模块名称 | 说明 |
|----------|----------|----------|------|
| 2026-11-30 | WP-6 | 端到端验证与收尾 | ✅ 完成 · 工具路径两次跑通（第二次换规划模型）、页面路径与 App 集成人工门通过、备注限 low 端到端坐实、README、临时分组已删、56 测全绿 |
| 2026-11-30 | WP-5 | 页面 | ✅ 完成 · 服务页真界面（两个下拉、开始规划、模型备注、结果区、恢复按钮）；56 个单测全绿；亮暗截图；修掉 WP-4 遗留的 gatewayJson 未绑 addr bug |
| 2026-11-30 | WP-4 | 本地服务和工具 | ✅ 完成 · `src/service.js`（四接口、令牌 401、单飞 409、CORS）、`src/tool.js`；53 个单测全绿 |
| 2026-11-30 | WP-3 | 规划流程 | ✅ 完成 · `prompt.js`、`plan.js`、`apply.js`、`settings.js`；42 个单测全绿；超时三道门、复核不一致自动恢复 |
| 2026-11-30 | WP-2 | 数据归并和规则处理 | ✅ 完成 · `src/magpie.js`、`collect.js`、`rules.js`；24 个单测全绿；真实网关只读冒烟通过 |
| 2026-11-30 | WP-1 | 沙箱脚本与页面服务模板 | ✅ 完成 · `try.sh`→`try.mjs`（加 `--expect`）；`templates/page-service/`；发现插件页 CSP 禁 fetch，改为整页导航到服务 |

## 📝 最近活动（非工作包）

| 日期 | 活动描述 |
|------|----------|
| 2026-11-30 | 第 4 版修订：先预览确认后写回（页面「应用到分组」、工具 `--apply`）、规划只看稳定信号、「至少一个条件」校验、规划模型自动 low、端口 3488 改 3990、入口页自动跳转；74 个单测全绿，浏览器六步流程实测通过 |
| 2026-11-30 | WP-6 第 6 项 Lead 复核改判后 retry：真写一条 GLM-5.4 备注跑通「备注限 low 落在规则上」；排除性备注不强制生效记为已知限制 |
| 2026-11-30 | 复核口径修正入档：写回复核按解析后深比较 |
| 2026-11-30 | P1 批准，agentic-loop 启动；阈值覆盖为 12 轮、单轮 60 分钟、实际执行 8 小时 |
| 2026-11-30 | 生成计划 `docs/plan/routing-rules-planner.md`，plan-lint 结论可用 |
| 2026-11-30 | 写问题报告 `docs/reports/2026-11-30-doukui-skill-gate-plan-mode-deadlock.md` |
| 2026-11-29 | 插件设计定稿（第 3 版）：页面加本地服务加工具，规划模型可换 |

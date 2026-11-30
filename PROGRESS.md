# PROGRESS.md

> 项目进度与 loop 运行记录，是唯一持久层。上下文压缩或会话中断后，从「loop 运行记录」和「事件日志」的末尾恢复。

## loop 运行记录

```
# loopId: loop-20261130-routing-planner
# planFilePath: docs/plan/routing-rules-planner.md     # 每轮 doukui verify 显式携带
# goal: { wpIds: [WP-1, WP-2, WP-3, WP-4, WP-5, WP-6], successCriteria: 9 条，见计划文件「## 成功标准」 }
# 上限（生效值，默认见 mirror-rules.md「阈值默认值」）: max_iterations=12, max_round_time_ms=3600000, max_wall_time_ms=28800000, divergence_threshold=3, proximity_goal=0.9
# 墙钟口径: 只累计实际执行时间，人工门等待不计
# 入口来源: skill-agentic-loop Step 0 路径 A（plan-lint --json 退出码 0，riskLow=false）
# harness 适配: 没有 TaskCreate/TaskUpdate/TaskList，WP 状态和 teamee_map 记在本文件；Teamee 后台运行，完成通知就是监控循环的事件
# 门控处理: 用 Skill 工具调 skill-agent-dispatcher 后门控上锁（实测确认），P1 已批准，Lead 随后立即 --reset
# status: achieved           # 2026-11-30 18:5x 结算：6/6 WP 完成，49/49 项通过，verify 9/9；第 7 轮 retry 补齐第 6 项证据
# iteration: 7               # 共 7 轮（6 dispatch + 1 retry），无 resplit
# roundStartedAt: 2026-11-30T07:12+08:00
# activeMs: 约 7200000（实际执行约 120 分钟；人工门与配额中断等待不计）
# divergenceStreak: 0
# lastProximity: 1.0         # 第 7 轮（WP-6 checklist 13/13）
# failingDrivers: []
# history:
#   - { iteration: 7, action: "retry WP-6", teamee: "implementer-tWP-6-retry", verify: "由 Lead 复跑全绿", leadJudgement: "第 6 项：判定点 A 成立（备注限 low 落在规则上）、B 不成立（排除性备注模型未遵守，记为已知限制）", proximity: 1.0, verdict: "achieved", wpResult: "WP-6 完成 13/13（含已知限制）" }
#   - { iteration: 6, action: "dispatch WP-6", teamee: "implementer-tWP-6", verify: "3/3 过", leadJudgement: "manual 9/10 过，第 6 项证据不足（Lead 复核改判）", proximity: 0.923, verdict: "continue", wpResult: "WP-6 12/13，转 retry" }
#   - { iteration: 5, action: "dispatch WP-5", teamee: "implementer-tWP-5", verify: "1/1 过", leadJudgement: "manual 4/4 过（截图核验）", proximity: 1.0, verdict: "continue", wpResult: "WP-5 完成 5/5" }
#   - { iteration: 4, action: "dispatch WP-4", teamee: "implementer-tWP-4", verify: "1/1 过", leadJudgement: "manual 5/5 过", proximity: 1.0, verdict: "continue", wpResult: "WP-4 完成 6/6" }
#   - { iteration: 3, action: "dispatch WP-3", teamee: "implementer-tWP-3", verify: "1/1 过", leadJudgement: "manual 6/6 过", proximity: 1.0, verdict: "continue", wpResult: "WP-3 完成 7/7" }
#   - { iteration: 2, action: "dispatch WP-2", teamee: "implementer-tWP-2", verify: "1/1 过", leadJudgement: "manual 8/8 过", proximity: 1.0, verdict: "continue", wpResult: "WP-2 完成 9/9" }
#   - { iteration: 1, action: "dispatch WP-1", teamee: "implementer-tWP-1", verify: "2/2 过", leadJudgement: "manual 7/7 过（含人工门回填）", proximity: 1.0, verdict: "continue", wpResult: "WP-1 完成 9/9" }
```

## 设计修正记录

- **插件页连本地服务只能整页导航**（WP-1 实测 + 源码核实）：插件页 CSP 由 magpie 写死 `connect-src 'none'`。可行模式：插件页只放入口按钮，`location.href = magpie.service`（App 里为空串，回落 `127.0.0.1:<端口>`），界面和 fetch 都在服务自己给出的页面里。
- **服务页接口必须用相对路径**（WP-5 实测）：经 `magpie web` 打开时服务页落在代理子路径下，绝对路径会打到 magpie 根上。
- **界面落点在服务页**：`--magpie-*` 变量在服务页拿不到，主题用入口页传参加 `prefers-color-scheme` 兜底。
- **令牌由服务端渲染注入**，不写 `page/data.js`；写接口校验 `authorization: Bearer <令牌>`。
- **写回复核按解析后的深比较**（键序不敏感）。
- **`gatewayJson` 必须绑 addr**（WP-5 修掉 WP-4 的 bug，否则 `/state` 的 models 静默为空）。

## 发现与遗留（已交付可用，建议后续处理）

> 2026-11-30 遗留清理：以下三项已修复（默认规划模型、备注硬校验、tokens 方向在 41c1573 里；GET /settings 与 try.mjs 顶层命令在后续 commit）。剩余的都不阻塞使用。

**2026-11-30 晚，按用户实测反馈做的第 4 版修订（已全部落地，真实 magpie 上实测）：**

- **先预览、确认后写回**：`plan_rules` 和页面都只出方案，带 `--apply` 或点「应用到分组」才写回。方案落盘在 `pending/<分组>.json`，关掉页面再回来还在；不满意点「重新生成」。
- **规划只看稳定信号**：额度窗口、近期错误率、平均首字延迟不进规划输入。用户反馈这些几小时就恢复，不该成为长期规则的限制。
- **「至少一个条件」校验**：之前规划模型出了无条件规则，magpie 整份拒收（用户看到的 `rule 8: it needs a condition`）。现在写回前就拦下，带问题清单重试。
- **规划模型自动用 low**：页面下拉一选就丢 `:low` 后缀，规划变慢。现在自动补。
- **服务端口 3488 改 3990**：3488 落进 Windows 保留端口范围，监听被拒，表现为「127.0.0.1 拒绝连接」。
- **入口页自动跳转**：进来 300 毫秒跳到服务页，入口卡片只在跳转失败时给人手动入口。
- 实测中又修了四处：判断模型带档位后缀被误判不认识；magpie 在没有意图规则时去掉 `classifier`，被复核误判成写坏而自动恢复；「差别」把同模型不同条件的规则并成一条；备注区复选框排版。

- ~~排除性备注不强制生效~~ 已修：备注支持勾「不进替补」（`noFallback: true`），`validatePlan` 硬校验拒绝违规规划，UI 有复选框（测试覆盖）。
- ~~tokens 显示方向疑似反了~~ 已修：`fmtRule` 改为「长度≥」。
- ~~默认规划模型不可用~~ 已修：默认值改 `zcode/GLM-5.3-Flash:low`（带思考强度后缀，实测 5-13 秒完成）。
- ~~`GET /settings` 未实现~~ 已修：返回设置（读操作，无需令牌）。
- ~~`scripts/try.mjs` 不透传顶层 `group` 命令~~ 已修：`groups`、`group` 加入透传列表，沙箱建/列/删分组实测通过。
- `magpie tool` 只认全名 `routing-planner_plan_rules`；README 已按全名写。
- 规划调用的用量记在 agent `Bun` 名下。
- Windows Git Bash 的 curl `-d` 传中文会变 GBK 乱码；插件走 fetch + JSON.stringify 不受影响。
- Doukui 门控：只有用 Skill 工具调受门控的 skill 才上锁，斜杠命令不上锁；问题报告见 `docs/reports/2026-11-30-doukui-skill-gate-plan-mode-deadlock.md`。

## WP 状态

| WP | 标题 | 依赖 | 状态 | 通过/总数 | Teamee | 备注 |
|----|------|------|------|-----------|--------|------|
| WP-1 | 改写沙箱脚本并新增页面服务模板 | - | ✅ 完成 | 9/9 | implementer-tWP-1（已销毁） | |
| WP-2 | 实现数据归并和规则处理 | WP-1 | ✅ 完成 | 9/9 | implementer-tWP-2（已销毁） | 24 个单测全绿 |
| WP-3 | 实现规划流程 | WP-2 | ✅ 完成 | 7/7 | implementer-tWP-3（已销毁） | 42 个单测全绿 |
| WP-4 | 实现本地服务和工具 | WP-3 | ✅ 完成 | 6/6 | implementer-tWP-4（已销毁） | 53 个单测全绿 |
| WP-5 | 实现页面 | WP-4 | ✅ 完成 | 5/5 | implementer-tWP-5（已销毁） | 56 个单测全绿 |
| WP-6 | 端到端验证与收尾 | WP-3, WP-4, WP-5 | ✅ 完成 | 13/13 | implementer-tWP-6、-6-retry（均已销毁） | 工具路径两次跑通、页面路径人工门通过、备注限 low 端到端坐实、README、临时分组已删 |

## Teamee 映射

全部逻辑销毁，映射为空。

## 人工门记录

| WP | 动作 | 结果 |
|----|------|------|
| WP-1 | 在 App 窗口点「Say hello」，看是否出现 hello 行 | ✅ 通过（用户确认出现 hello 行），模板已卸载 |
| WP-6 | 在 App 里打开「路由规则规划」，选 zz-planner-test，点「开始规划」等结果，再点「恢复上一版」 | ✅ 通过（用户确认两项都符合预期） |

## 配额中断记录

```
quota-interrupt: {
  wpId: WP-6,
  断点: 备注已按成员 id 原样写入；调工具时规划模型 zcode/GLM-5.3-Flash-Trial:low 被上游拒绝（HTTP 400，"ZCode has no active limited quota for GLM-5.3-Flash-Trial"，额度已耗尽），分组保持原样、无备份,
  只读探测: zcode/GLM-5.3-Flash:low → 200（约 7 秒）；zcode/GLM-5.3:low → 200（约 3 秒）,
  处理: Lead 决定本次验证用工具的 --planner 参数临时指定 zcode/GLM-5.3-Flash:low；验证后把 settings.planner 落成 zcode/GLM-5.3-Flash:low（原值已无额度，留着用户一点就报错）,
  口径: 不计发散，proximity 冻结
}
```

## 事件日志

| 时间 | 事件 |
|------|------|
| 2026-11-30 20:15 | 第 4 版修订完成：先预览确认后写回、规划只看稳定信号、「至少一个条件」校验、规划模型自动 low；74 测全绿；真实 magpie 上命令行两步实测通过，浏览器六步流程（出方案、刷新载入、应用、重新生成、暗色、恢复上一版）通过；临时分组及其方案、备份已清 |
| 2026-11-30 19:4x | 端口 3488 落进 Windows 保留端口范围（EACCES），改 3990；入口页改为加载卡片并 300 毫秒自动跳转 |
| 2026-11-30 18:5x | 第 7 轮结算：retry 完成，判定点 A 成立、B 不成立（记为已知限制）；WP-6 13/13；loop achieved，实际执行约 120 分钟 |
| 2026-11-30 18:45 | WP-6 retry 最终报告：规划跑通（换 `zcode/GLM-5.3-Flash:low`，12 秒写回 5 条规则）；A 成立、B 不成立（排除性备注模型未遵守）；清理完成（临时分组删、备注清空、备份目录清空、真实分组未碰） |
| 2026-11-30 18:44 | Lead 拍板：A，用 `zcode/GLM-5.3-Flash:low`；走工具的 `--planner` 参数；结束后 settings 落成 Flash:low 不恢复已无额度的 Trial |
| 2026-11-30 18:43 | 重试 Teamee 回报阻塞：Trial 无额度 400；只读探测出两个可用模型；配额中断入档 |
| 2026-11-30 18:42 | 接手协议：会话重启后读基线、核对漂移（无）；implementer-tWP-6-retry 续跑 |
| 2026-11-30 07:12 | 第 7 轮：retry WP-6（第 6 项证据不足），full_restart 重派 implementer-tWP-6-retry；随后会话中断 |
| 2026-11-30 07:10 | Lead 复核成功标准：第 6 轮曾判 achieved，发现「模型备注 → 规则」端到端没跑过（当时 notes 为空），改判 WP-6 第 6 项证据不足 |
| 2026-11-30 07:08 | WP-6 第二段回报：第 3、9 项人工门通过；临时分组已删；README 已写 |
| 2026-11-30 07:05 | 人工门回填：通过（两项都符合预期） |
| 2026-11-30 02:5x | WP-6 第一段回报：第 1、2、4、5、6 项完成；默认规划模型超时问题入档；转人工门 |
| 2026-11-30 02:33 | 第 6 轮开始：dispatch WP-6 |
| 2026-11-30 02:1x | WP-5 结算：5/5 过（56 测全绿） |
| 2026-11-30 02:10 | WP-4 结算：6/6 过（53 测全绿） |
| 2026-11-30 01:52 | WP-3 结算：7/7 过（42 测全绿） |
| 2026-11-30 01:39 | WP-2 结算：9/9 过（24 测全绿） |
| 2026-11-30 01:36 | WP-1 结算：9/9 过（人工门回填通过） |
| 2026-11-30 00:44 | 第 1 轮开始：dispatch WP-1 |
| 2026-11-30 | loop 启动：P1 已批准，阈值覆盖见上 |

| 2026-11-30 20:5x | 发布：npm routing-planner@0.1.1（latest）；图标两处（page/icon.svg 标签单色、magpie.icon 卡片渐变 data URI）；补 LICENSE（包内+仓库根）、中英 summary、opencode 搜索关键词；GitHub 打 magpie-plugin topic（monorepo 吃不到 Unofficial 收录，仅作标记）；沙箱 npm 安装链路验证通过 |
| 2026-11-30 21:0x | 社区 registry PR：magpie-community/plugins#1759（registry.json +3 行，条目 kind: page、图标走 raw 直链、npm 0.1.1 已在架）；克隆两次失败（代理坏包/超慢）改走 GitHub contents API 完成分支提交 |

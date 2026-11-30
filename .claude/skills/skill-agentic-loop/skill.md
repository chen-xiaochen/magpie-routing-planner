---
name: skill-agentic-loop
description: "Use when user says \"自主循环\", \"agentic loop\", \"目标驱动执行\", or needs a goal-driven P2↔P3 self-closing loop that retries failed checklist items autonomously until achieved/diverged/timeout, then returns to P1 human-checkpoint or proceeds to P4"
---

<!-- CONTEXT-CONFIG
max_tokens: 200000
safety_margin: 40000
chunk_lines: 500
strategy: auto
thresholds: small=200, medium=800, large=2000
CONTEXT-CONFIG -->

# Agentic Loop (半自主目标驱动执行循环 · implicit session team 多 agent 版)

判定规则自持（`mirror-rules.md` 为唯一真相源）的目标驱动自主循环 Skill：含 checklist 失败项的任务自主 P2→P3→P2 重试至达成，或触顶/发散/熔断时安全回退到 P1。

> **🔴 两条不可违反红线**（全文仅此处定义，Important 引用）：
> 1. **入口必须先规划**：触发即进 Plan 模式，按**三级优先级**解析计划路径（参数路径 > `.claude/plan.md` > `docs/plan/` 扫描），经 `doukui plan-lint` 拆为 WP 集合；无计划时回退 `skill-task-creator`/`skill-split-work-package` 从原始需求拆 WP，或提示用户用 `/skill-doukui-plan` 生成计划到 `docs/plan/`（Step 0）。**没有拆好的 WP，loop 不启动**。
> 2. **Act 必须多 agent**：loop 永不自己写代码。每轮 Act 一律委托 `skill-agent-dispatcher`，用 implicit session team + subagent（1:1 spawn Teamee，`subagent_type` 走 dispatcher 的 `resolve_subagent_type(role_id)` 双分支路由）执行选定 WP。**单 agent 手写 = 违规**。

> **设计依据**: `docs/design/agentic-loop-design.md`（循环体 §4 / 安全边界 §7 / 持久化 §8 / 实现指引 §10）
> **判定规则**: `mirror-rules.md`（本 skill 目录）——Observe/Think/Reflect/Decide 规则与**阈值默认值**的唯一真相源，改规则或默认阈值直接改它。引用规则用步骤名/符号名（禁止硬编码行号）；不存在 JS 判定代码镜像与 CI 镜像锁。

## 运行时执行模型（执行者必读）

| 层 | 谁执行 | 说明 |
|----|--------|------|
| **Observe / Think / Reflect / Decide** | Claude 按 mirror-rules 规则判定 | 终止优先级、proximity 公式、发散检测均在 `mirror-rules.md` |
| **Act** | **委托 `skill-agent-dispatcher` 多 agent 执行**（唯一执行出口） | decision → dispatchTarget → 调 dispatcher → `skill-checklist` 重验回填 CheckResult（Step 4）。**loop 不直接 spawn Teamee，更不写代码** |
| **持久化** | `skill-progress-tracker`（PROGRESS.md）+ task.md | 每轮记 verdict/proximity，防上下文压缩丢失 |

**loop 永远不绕过 dispatcher 直接执行**——dispatcher 是 loop Act 层的执行单元。

## When to Use

**触发词**: "自主循环" / "agentic loop" / "目标驱动执行" / "自动重试失败项" / "P2P3 自闭环" / "这个任务自动跑到达成为止"

**适用**: 已生成计划需自主执行（首要：`/skill-doukui-plan` 产出 `docs/plan/{slug}.md` 或 `.claude/plan.md`，Step 0 路径 A）；目标驱动、需动态决定下一步；需 P2↔P3 自主重试；多轮迭代的长程收敛任务。
**不适用**: 一次性小改动、不要自闭环 → 直接 `skill-agent-dispatcher`；需 P0 重新规划 → loop 不越界 P0。

> **WP 数量不构成退化理由**：拆出 1 个 WP 也走完整多 agent 闭环；唯一不启动的情形是解析不出 WP 或存在循环依赖，提示用户提供/修正计划而非"退化"（修复 cboot 根因：旧版让"单 WP、无失败预期"合法退化）。

## Step-by-Step Implementation

```
Step 0 规划 → Step 1 human-checkpoint → Step 2 初始化记录 → Step 2.5 会话内自轮询（Observe → Think → Act（Step 4）→ Reflect → Decide）→ Step 5 出口分流
```

### Step 0: P0 规划（Plan 模式内拆 WP）🔴 不可跳过

本 skill 标注 `plan_mode_required: true`，触发即进 Plan 模式，**在 Plan 模式内完成 WP 拆解，不得直接写代码**。两条入口路径按优先级取其一：

#### 路径 A（优先）：读已有计划，`doukui plan-lint` 取 goal

| 优先级 | 来源 | 说明 |
|--------|------|------|
| **1（最高）** | 调用方传入路径参数 | 如 `/skill-agentic-loop docs/plan/xxx.md`，该路径即 `planFilePath` |
| **2** | `.claude/plan.md` 存在 | 向后兼容 |
| **3（回退）** | 扫描 `docs/plan/*.md` 最新 | 取最近修改的 `.md`（`skill-doukui-plan` 产物落点） |

1. **实跑** `doukui plan-lint <显式路径> --json`（只读，Plan 模式内可执行）。退出码 0 = 可用：取 `goal` + `workPackages`（含 `checklist[{id,category,item,verify}]`）+ `dependencyGraph` 作为 loop 输入，**不重新做 P0 拆解**（计划已是用户认可的目标分解）。
2. **退出码 1 = 不可用**，按原因提示用户，**不启动 loop**：
   - `plan-not-found` / `wpIds-empty` → 提示"未读到可执行计划：请先用 `/skill-doukui-plan` 生成计划到 `docs/plan/`（再用 `/skill-agentic-loop docs/plan/xxx.md` 传入），或写 `.claude/plan.md`，或改用线性 `skill-agent-dispatcher`"。**不得**说"loop 无收益 / 退化"。
   - `cyclic-dependency` → 提示修正计划的依赖声明后再启动。`successCriteria-empty` → 提示补充「## 成功标准」section。
3. **CLI 被权限拦截时的回退**（P1 列 WP 仍可完成）：人肉核验四条——① 每个 `##` section 含 `- [ ]` 任务项（纯叙述不算 WP）；② 有非空「## 成功标准」section；③ 依赖无环；④ verify 尾标形如 `[verify: command]`（命令不含右方括号）。通过即按同样的 goal / workPackages / dependencyGraph 结构手工拆出 WP。
4. 进入 Step 1。

#### 路径 B（回退）：无计划时从原始需求拆 WP

三级路径都未命中且用户给出原始需求时：把需求当"目标"，调 `skill-task-creator` / `skill-split-work-package` 拆成 WP（每个 WP 有交付物 + 可量化验收 checklist + 依赖），进入 Step 1。

#### 共同产出（两条路径都满足）

`goal.wpIds` + 每个 WP 的验收 checklist（含 verify 尾标项）+ 依赖图（供 dispatcher blockedBy 排序）+ `planFilePath`；达成判定 = 全部 WP checklist 全过 AND proximity ≥ proximity_goal AND 无 pending/failed WP。写入 task.md 并标注入口来源。

> 没有 Step 0 产出的 WP 集合，**禁止进入后续步骤**——修复"没规划阶段直接开写"的硬性闸门。

### Step 1: 前置确认（P1 human-checkpoint）

loop 半自主，**入口必须经 P1 人确认**：P1 清单并入 `ExitPlanMode` 提交内容（写 Plan 模式计划文件，门控放行），**计划全文即审批内容**，批准即 P1 通过、门控自动复位。

> **风险分级轻量化**：plan 声明 `风险分级: low`（纯文档/测试补充类，plan-lint 输出 `riskLow=true`）时，P1 只报一句「已声明低风险（N 个 WP：xx/xx/xx），确认开跑？」；未声明风险的 plan 照常完整人审。

1. **目标定义**：Step 0 产出的 `goal.wpIds` + 达成判定（checklist 全过 + proximity ≥ `proximity_goal`）
2. **安全边界**：loop 仅 P2↔P3 自主，不越界 P0；出口 achieved→P4 completion-report，timeout/diverged/circuit_broken→终止报告（Step 5），不强制回 P1
3. **上限（全部可配置）**：五项阈值 **默认值唯一自持于 mirror-rules.md「阈值默认值」节**；覆盖方式：触发时随参数（如 `/skill-agentic-loop max_iterations=10`）或审批前澄清指定（AskUserQuestion 不替代审批），生效值记入 Step 2。

批准后进入 Step 2；要调整则改计划重新提交。

### Step 2: 初始化 loop 记录（goal + loopId）

批准后（门控随审批自动复位）：生成 `loopId`（如 `loop-20260613-电商前端-{rand}`），写入 PROGRESS.md：

```
# loop 运行记录（PROGRESS.md）：
# loopId: loop-20260613-cybershop-a1b2c3
# planFilePath: docs/plan/cybershop.md     # 🔴 每轮 doukui verify 显式携带，不依赖缺省解析
# goal: { wpIds: [WP-101, WP-102, WP-103], successCriteria: [...] }
# 上限（生效值，默认见 mirror-rules.md「阈值默认值」）: max_iterations=…, max_round_time_ms=…, max_wall_time_ms=…, divergence_threshold=…, proximity_goal=…
# iteration: 0
# history: []   （每轮追加 verdict/proximity）
```

> 运行时由 Claude 通过 PROGRESS.md 维护 loop 状态（progress-tracker），防上下文压缩。路径 B 无计划文件时 `planFilePath` 写 task.md，checklist 项全为 manual。

### Step 2.5: 进入会话内自轮询（唯一执行路径）🔴

**本会话直接跑**——Read `mirror-rules.md`，按其规则框在当前会话内自轮询（Observe→Think→Act→Reflect→Decide，Act 委托 dispatcher）；无外部子进程、无单轮硬超时掐死。用户要求「后台挂机跑」时如实说明：执行路径只有会话内自轮询一种。

### Step 4: Act 集成（🔴 委托 dispatcher 多 agent，loop 不写代码）

#### 4.0 会话内端到端数据流

```
think(snapshot) → decision（dispatch/retry/resplit/noop，retry/resplit 携带 failingDrivers）
  → 映射为 dispatchTarget（4.2）→ 调 skill-agent-dispatcher（4.3）
  → skill-checklist 重验：实跑 doukui verify，解析 CheckResult（4.4）
  → 作为本轮 lastChecklist 交给 Reflect（4.5 / mirror-rules Step 3c）→ 下一轮 Observe/Think 消费
```

> **关键边界**：`dispatchTarget` 只是「待执行的指令」，不是「已执行结果」——一律以 checklist 回填的 CheckResult 为准。

#### 4.1 noop 直接返回

若 `decision.action === 'noop'`：无可执行项，跳过 Act。

#### 4.2 把 Think 决策映射为 dispatcher 任务

```
dispatchTarget = {
  wpId: decision.targetWp,
  mode: decision.action,                          # dispatch | retry | resplit
  strategy: decision.strategy || 'full_restart',  # full_restart | checkpoint_resume | resplit
  context: (retry+checkpoint_resume) ? { completedFiles, remaining } : undefined,
  failingDrivers: decision.failingDrivers || []   # 🔴 retry/resplit 时重点修复的失败项明细
}
```

> **`failingDrivers` 语义**：来源 Think 的 `decision.failingDrivers`（源头是 Reflect 从 `lastChecklist.failedItems` 归一化的 `{wpId, category, item, reason}`）；仅 `mode=retry`/`resplit` 时有值，`dispatch` 为空数组；去向是 dispatcher「重派发」步骤——refine prompt 注入它，让重做 Teamee 优先修复这些失败项而非原样重做。

#### 4.3 委托 skill-agent-dispatcher 执行（单 WP）

触发 `skill-agent-dispatcher` 执行 `dispatchTarget`。dispatcher 内部完成全部编排（**loop 不自己 spawn，也不写代码**）：TaskCreate(WP, description 含 WP 文档路径) + blockedBy 依赖 → 角色匹配（roles-reference.md）→ 1:1 spawn 专用 Teamee：

```
Agent(
  name="{role_id}-t{task.id}",                      # retry 时命名 {role_id}-t{task.id}-retry
  subagent_type=resolve_subagent_type(role_id),      # 双分支：存在 .claude/agents/{role_id}.md 生成物 → role_id；否则回退 general-purpose
  prompt=build_single_task_prompt(...)               # 含 WP 文档路径 + 角色赋能 + 记忆（retry 时为注入 failingDrivers 的 refine prompt）
)
```

→ 监控循环：Teamee 执行 → TaskUpdate completed → `markTeameeDestroyed` 逻辑销毁（无协议帧）。retry/resplit 走 dispatcher「重派发」步骤（逻辑销毁旧 Teamee → refine prompt 重 spawn），不越界 P0。

> **关键不变量**：每个 WP 由一个专用 Teamee 执行，绝不共享；完成即销毁；路由只走 `resolve_subagent_type` 双分支（两分支都具备 Write/Edit/Bash，禁止 Explore 等只读类型）。

#### 4.4 执行后按 skill-checklist 重验（实跑 `doukui verify`）

```
# Lead 实跑（planFilePath 取自 Step 2 记录头）：
doukui verify <planFilePath> --wp {dispatchTarget.wpId} [--timeout 秒] [--json]
# 退出码：0 = 全部 verify 项通过 / 1 = 有失败（含用法或解析错误）/ 2 = 该 WP 无 verify 项（全 manual）
# - verify 项（带 [verify: command] 尾标）：以退出码为准，命令失败即 fail，不凭 Teamee 自述放行；
#   命令不可执行（PATH/环境）或超时 → 记环境 fail 并在 failingDrivers 标注
# - manual 项（无尾标）：Lead 逐条判定，与 verify 结果合并为最终 CheckResult（passed = verify 全过且 manual 全过）
# - 人读输出末尾的 ```json:machine-readable 块即 CheckResult（--json 直出同结构）：
#   { wpId, passed, summary:{total,passed,failed,manual}, verifyResults:[{id,item,command,exitCode,passed}],
#     failedItems:[{category,id,item,reason}], manualItems:[{id,item}] }
# - item.id 由 plan-reader 生成（{wpId-slug}-{序号}），跨轮稳定，否则发散检测误判
```

#### 4.5 把 checklistResult 交给 Reflect（Step 3c 消费）

将 `checklistResult` 作为本轮 `lastChecklist`，Reflect 据此算 proximity/failingDrivers。若尚未产出机器可读 block，Reflect 走降级评分（基于 WP 完成度近似 proximity，见 mirror-rules Step 3c）。

### Step 5: 出口分流（verdict 衔接）

| verdict | 含义 | 后续动作 | 进入阶段 |
|---------|------|---------|---------|
| `continue` | 未达终止条件 | 回下一轮 | P2↔P3 继续 |
| `achieved` | checklist 全过 + proximity 达标 + 无 pending/failed | 调 `skill-completion-report`（附 loop.history 摘要：迭代数 / proximity 趋势 / 各 WP 状态） | **进 P4** |
| `timeout` | 迭代上限 / 墙钟上限 / 单轮时长超限 | 输出终止报告（趋势 + 失败明细） | **输出报告（终止）** |
| `diverged` | 连续 `divergence_threshold` 轮 proximity 无进展 | 输出终止报告（附最近 N 轮趋势） | **输出报告（终止）** |
| `circuit_broken` | 人主动全局终止（Step 6） | 输出终止报告 | **输出报告（终止）** |

> 🔴 **出口行为**：终态 verdict 一律直接输出终止报告，不强制回 P1；人仍可经 Step 6 主动介入（保留的安全边界，非默认回 P1 流程）。

#### `outputTerminalReport(loopId, verdict)` 终止报告契约

1. 记录最终 status 到 PROGRESS.md
2. 会话内生成报告：结论 summary（第 N 轮以 verdict 终止 / 最终 proximity / 剩余失败项数 / 建议下一步）+ proximity 趋势表（最近 N 轮 iteration / proximity / failedCount / verdict）+ 失败项明细表（wpId / category / item / reason，来自 failingDrivers）
3. 直接把报告 markdown 输出给用户（不必触发 human-checkpoint 全流程），末尾附「可选后续」（建议，非强制 P1）：继续等待 / 调整 goal 或阈值（回 Step 0 / Step 1）/ 手动修复失败项（人接管）/ 终止

### Step 6: 人介入通道（直接告知 Lead）

loop 运行期间，人可随时直接向 Lead 说（无文件通道）：**暂停**（不再推进新轮，已有 Teamee 跑完）/ **中止**（status=aborted，verdict=aborted，回 P1）/ **全局熔断**（verdict=circuit_broken，mirror-rules Step 3d 规则「熔断」，回 P1）。

## 安全边界（不可越界，design.md §7.1）

| 边界 | 规则（在本 skill 的体现） |
|------|------|
| **入口必先规划** | 触发即进 Plan 模式，Step 0 不可跳过（`plan_mode_required: true` + 硬闸门） |
| **不越界 P0** | loop 仅 P2↔P3 自主。即使 Think 判定"需新拆分"，也仅在现有 goal 范围内 resplit 拆当前失败 WP，不重新触发 P0 全局规划（dispatch 有越界保护，pending WP 必须在 goal.wpIds 内） |
| **P1 保留点** | 入口必须 P1 确认；终态直接输出终止报告，人经 Step 6 主动介入（Step 1 / Step 5） |
| **Act 必须多 agent** | loop 永不自己写代码，Act 一律委托 dispatcher（Step 4，单 agent 手写 = 违规） |
| **不做破坏性操作** | Act 仅 dispatch/retry/resplit，不删除产物、不 force push、不改 git history |
| **人可随时介入** | 暂停/中止/全局熔断（Step 6） |
| **双重硬上限** | `max_iterations` + `max_wall_time_ms` 防无限循环；人主动全局终止熔断兜底 |

## 状态持久化（防上下文压缩，design.md §8）

loop 全程用 `skill-progress-tracker`（PROGRESS.md）+ task.md 记录：每轮 Decide 后把 verdict/proximity/iteration 追加到 history；压缩后重新进入时读 loop 记录，从最近 history 末尾 + iteration 恢复；记录含 `lastUpdatedAt` / `iteration`，供人观测卡死。

**关键不变量**：任意轮中断后重新进入必须能从最近 history 恢复（幂等）；iteration 单调递增，压缩后不回退；history 完整保留所有轮判定（发散检测依赖完整 history）。

## Integration with Other Skills

| Skill | 集成点 |
|-------|--------|
| `doukui plan-lint`（plan-reader） | P0 规划入口：Step 0 路径 A 解析 planFilePath，`--json` 取 `{goal, workPackages, dependencyGraph}` |
| `doukui verify` | Step 4.4 verify 项批跑，退出码口径 |
| `skill-doukui-plan` | 计划来源：生成到 `docs/plan/{slug}.md`，再以 `/skill-agentic-loop docs/plan/{slug}.md` 传入 |
| `skill-task-creator` / `skill-split-work-package` | Step 0 路径 B 从原始需求拆 WP |
| `skill-human-checkpoint` / `skill-progress-tracker` | Step 1 P1 确认 / Observe 读快照与每轮 history 记录 |
| `skill-agent-dispatcher` | **Act 执行单元**：Step 4 委托其 1:1 spawn Teamee 执行 WP / 重派发 retry·resplit |
| `skill-checklist` / `skill-experience-logger` | Act 后重验解析 CheckResult / 每轮提炼失败项经验（可选） |
| `skill-completion-report` | P4 出口：achieved 触发 |
| `mirror-rules.md` | 判定规则唯一真相源：Step 2.5 起按其规则框自轮询 |

## Important

1. **两条红线无任何例外**（见文首）：无 `goal.wpIds` 不启动；单 WP、看起来简单也必须走 dispatcher（修复 cboot 退化根因）。
2. **loop 是决策层，dispatcher 是 Act 执行单元** — spawn Teamee 与写代码全归 dispatcher（design.md §7.1 / §9.1）。
3. **P1 保留点** — 启动前必须 human-checkpoint；终态直接输出终止报告，人经 Step 6 主动介入。
4. **verdict 衔接无歧义** — `achieved` → P4；`timeout`/`diverged`/`circuit_broken` → `outputTerminalReport`；`continue` → 下一轮。
5. **不越界 P0** — resplit 仅限当前 goal 内拆失败 WP。
6. **状态全程持久化** — 每轮写回 history，压缩后从最近 history 恢复，iteration 单调递增。
7. **双重硬上限 + 熔断兜底** — `max_iterations` + `max_wall_time_ms` 防无限循环；人主动全局终止触发 `circuit_broken`。
8. **判定规则唯一真相源 = mirror-rules.md** — 规则与阈值默认值自持于该文件，改规则直接改它。
9. **依赖 checklist 机器可读输出 + verify 退出码** — refine 反馈依赖 CheckResult 的 `failedItems`；verify 项以 `doukui verify` 退出码为准，manual 项才 LLM 判；未就绪时走降级评分。

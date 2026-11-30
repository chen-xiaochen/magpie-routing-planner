---
name: skill-agent-dispatcher
description: "Use when user says \"批量执行\", \"并行执行\", \"调度子代理\", or needs to execute multiple work packages using Agent subagents. Analyzes dependencies and dispatches tasks in parallel or sequential order."
---

<!-- AGENT-DISPATCHER-CONFIG
concurrency: default_max=6, schedules=[{name=peak, time_range={start=14:00, end=18:00}, max_concurrent=3}]
AGENT-DISPATCHER-CONFIG -->

# Agent Dispatcher (Implicit Session Team 版)

基于 **Claude Code implicit session team** 机制的子代理批量任务调度技能，支持角色赋能和记忆注入。

## When to Use

**触发词**: "批量执行" / "并行执行" / "调度子代理" / "派发任务" / "执行工作包 WP-XXX, WP-YYY" / "开始批量任务" / "agent-dispatcher"

## Quick Reference

| 场景 | 执行方式 |
|------|----------|
| 无依赖的多个工作包 | 并行执行 (每 WP 一个专用 Teamee) |
| 有依赖链的工作包 | blockedBy 阻塞 + 依赖解除后按需创建 Teamee |
| 混合依赖 | 监控循环动态创建 + 即时销毁 |
| retry / resplit 重做某个 WP | Lead 带 `dispatchTarget` 再调本 skill（Step 8 重派发） |

## 团队机制现状 (🔴 必读)

Claude Code harness 为 **implicit session team 模式**：每个 session 自动有一个 implicit team，subagent（Teamee）一经 spawn 自动加入，**并行 spawn + SendMessage + 共享 Task List 的协作能力随之可用**。`TeamCreate`/`TeamDelete` 工具已移除。运行规则：
- **`team_name` 是 Lead 内部的批次逻辑标签**，仅用于执行报告标识；不进 Agent 参数、不驱动团队创建、不作 team-cleanup 目标。
- **Teamee 销毁走逻辑销毁**（`markTeameeDestroyed`，从映射表移除），无协议帧；session team 随 session 自动清理（`team-cleanup` CLI 只清历史残留目录，见下文）。
- **持久化口径**：PROGRESS.md 为唯一持久层，dispatcher 不写自有 state 文件；上下文压缩恢复 = 读 TaskList + PROGRESS.md 该轮 history。
- **人介入通道**：pause / abort / 全局终止 = 直接告知 Lead（skill-agentic-loop Step 6 既有语义），无文件指令通道。

## SendMessage 使用规范 (🔴 必须遵守)

1. **🔴 绝不携带 protocol frame**（`shutdown_request` / `shutdown_response` / `permission` / `mode` / `plan` 的 JSON）——harness 工具层直接拦截报错，根本不要尝试。
2. **只用于纯文本状态沟通**，且**必须带 summary 参数**（5-10 词预览）：`SendMessage(to=target, summary="Task 1 status update", message="Task #1 已完成进度 50%")`
3. **Teamee 销毁走逻辑销毁**（`markTeameeDestroyed(teamee_map, task_id)`），不依赖任何协议帧，无需等待响应、无需发送 shutdown。
4. **历史残留团队目录清理走确定性 CLI**（按需执行）：`node bin/doukui.js team-cleanup <residual_team_name> --force`——CLI 直接走文件系统删除，不调用 TeamDelete。

**原则**：SendMessage 是**纯文本沟通通道**；Teamee 生命周期管理走**逻辑销毁 + CLI**，两者解耦。

## Step-by-Step Implementation

### Step 1: 解析工作包 + 分析依赖

读 task.md 取下一个可用 WP 编号 → 提取待执行工作包的依赖关系 → 构建依赖图并检测循环依赖（有环报错退出）→ 拓扑排序确定执行顺序。

### Step 2: 批次标签 team_name（Lead 内部变量，无工具调用）

`team_name = "batch-{YYYYMMDD}-{work-package-ids}"`（单工作包 `batch-20260314-WP073`，批量 `batch-20260314-WP073-075`），仅用于执行报告的批次标识。

### Step 3: 创建任务 + 设置依赖

```
TaskCreate:
  subject: "WP-037: 凝视区域形状升级"
  description: |
    ## 📖 必读：工作包文档
    - 文档路径: `docs/wp/WP-037.md`（问题分析、实施计划、关键文件、验收标准）
    ---
    {工作包简要描述}
  status: pending

TaskUpdate:                       # 设置依赖关系
  taskId: "{依赖任务的 ID}"
  addBlockedBy: ["{被依赖任务的 ID}"]
```

**⚠️ 重要**: description 必须包含工作包文档路径，让 Subagent 知道从哪里获取完整上下文！

### Step 4-5: 角色匹配 + 记忆准备

📖 执行前 Read `.claude/skills/skill-agent-dispatcher/roles-reference.md`：**Step 4** 角色匹配算法（关键词/任务类型/模块标签加权评分）、**Step 5** 预计算角色和记忆的流程、角色赋能系统、记忆注入机制、经验沉淀闭环。

**模型分级提示**: role YAML 声明 `model` 字段时，先 `doukui build` 生成 `.claude/agents/{roleId}.md`，之后 Teamee 按 frontmatter model 路由（spawn 时走 Step 6 双分支路由）。

### Step 6: 初始创建 Teamee（首次可用任务）

<HARD-GATE>
Step 5 完成后，立即检查有哪些任务的 blockedBy 已满足。
为每个 initially-unblocked 的任务创建专用 Teamee。
不可跳过此步骤！
</HARD-GATE>

**⚠️ 重要: Teamee spawn 路由双分支规则（全流程所有 spawn 点统一遵循，下文各处不再重复）**:

- **存在生成物 `.claude/agents/{roleId}.md` → `subagent_type={roleId}`**（Claude Code 按其 frontmatter model 路由模型，实现 per-role 模型分级）
- **无生成物 → 回退 `subagent_type="general-purpose"`**（Prompt 携带角色赋能，与历史行为一致）
- 判定方法：spawn 前查该角色 id 的 `.claude/agents/{roleId}.md` 是否存在（一次 ls/glob）

```
def resolve_subagent_type(role_id):
    """spawn 路由双分支（全流程唯一判定点，各 spawn 处调用）"""
    return role_id if file_exists(f".claude/agents/{role_id}.md") else "general-purpose"
```

两个分支都禁止使用 `Explore` 或其他只读 agent 类型（没有 Write/Edit/Bash，无法写代码/改文件/跑测试）。

**标准 spawn 块**（Step 6 初始创建、Step 6.5 Phase C、Step 8 重派发统一复用；重派发仅命名/prompt/idle 计数不同，见 Step 8）：

```
teamee_map = {}   # {task_id: teamee_name}
idle_state = {}   # {task_id: {started_at, idle_nudge_sent, retry_count}}  idle 自愈状态，Lead 循环内变量

for task in [t for t in TaskList() if t.status == "pending" and is_unblocked(t)]:   # Step 6.5 加 t.owner == "" and t.id not in teamee_map
    assignment = wp_assignments[task.id]
    teamee_name = f"{assignment.role_id}-t{task.id}"
    TaskUpdate(taskId=task.id, owner=teamee_name)          # 预分配 owner
    Agent(name=teamee_name, subagent_type=resolve_subagent_type(assignment.role_id),   # 双分支路由；自动加入 implicit session team
          prompt=build_single_task_prompt(teamee_name, task.id, assignment.role_prompt, assignment.memories, assignment.wp_doc_path))
    teamee_map[task.id] = teamee_name
    idle_state[task.id] = {"started_at": now(), "idle_nudge_sent": False, "retry_count": 0}
    # 输出: "为任务 {task.id} 创建专用 Teamee: {teamee_name}"；spawn 事件写入 PROGRESS.md

# ---- 1:1 映射验证（仅 Step 6 初始创建时）----
unblocked_verify = [t for t in TaskList() if t.status == "pending" and is_unblocked(t)]
if len(teamee_map) != len(unblocked_verify):
    # 输出: "⚠️ 验证失败: 有 {len(unblocked_verify)} 个已解除阻塞的 WP 但只创建了 {len(teamee_map)} 个 Teamee"
    # 输出: "❌ 这可能意味着某些 WP 被错误合并。请检查以上步骤是否严格遵循 1:1 映射规则。"
else:
    # 输出: "✅ 1:1 映射验证通过: {len(teamee_map)} 个 Teamee 对应 {len(unblocked_verify)} 个已解除阻塞的 WP"
```

### Step 6.5: 监控循环 (🔴 关键步骤 — 动态创建 + 即时销毁)

<HARD-GATE>
Lead Agent 必须进入监控循环，不可跳过！
此循环负责:
1. 检测 newly-unblocked 任务 → 按需创建专用 Teamee
2. 检测已完成任务 → 即时销毁对应 Teamee
3. 判断全部完成 → 退出循环
这是保证资源及时释放和依赖正确解析的核心机制。
</HARD-GATE>

```
# 基础规则 (🔴 必须遵守):
# 1. 任务完成 → markTeameeDestroyed(teamee_map, task_id) 逻辑销毁（无协议帧）
# 2. 下文所有「输出:」注释均为**直接文本输出**（写进回复正文），禁止用 SendMessage 发送；SendMessage 规范见上文

loop_interval = 30  # 秒
max_wait_time = 7200  # 2 小时
start_time = now()
# 上下文压缩恢复：读 PROGRESS.md 该轮 history（spawn / 催促 / 重 spawn 事件）重建 teamee_map 与 idle_state；
# idle_state 不可恢复时按空处理（最坏后果 = 已催促的 Teamee 再被催促一次）

while (now() - start_time) < max_wait_time:
    loop_iteration += 1
    tasks = TaskList()                                          # ---- Phase A ----

    for task in tasks:                                          # ---- Phase B: 逻辑销毁已完成的 Teamee ----
        if task.status == "completed" and task.id in teamee_map:
            # 输出: "任务 {task.id} 已完成，逻辑销毁 Teamee: {teamee_map[task.id]}"
            markTeameeDestroyed(teamee_map, task.id)
            idle_state.pop(task.id, None)

    max_concurrent = get_max_concurrent(get_config("agent_dispatcher.concurrency"), now())   # ---- Phase C ----
    active_count = len(teamee_map)
    for task in tasks:
        if task.status == "pending" and task.owner == "" and is_unblocked(task):
            if active_count >= max_concurrent:      # C0.1 并发上限（含 schedules 时段匹配）
                # 输出: "并发上限 {max_concurrent} 已达，任务 {task.id} 保持 pending"
                continue
            if task.id in teamee_map:               # C1. 防止重复创建
                continue
            <执行 Step 6「标准 spawn 块」的单任务体>   # C2-C5：预计算角色 → 命名 → 预分配 owner → Agent → 记录映射与 idle_state
            active_count += 1

    if count(status == "completed") == len(tasks):              # ---- Phase D: 退出条件 ----
        # 输出: "所有任务完成，退出监控循环"
        break
    if count(status == "pending") > 0 and count(status == "in_progress") == 0 and len(teamee_map) == 0:
        # 输出: "异常: 有待处理任务但无活跃 Teamee 且无映射"   # Phase D2 异常检测
        break

    # ---- Phase D2-idle: idle 不执行检测（映射非空但 Task 长时间未推进）----
    # 🔴 命中 → 自愈流程（催促 → 重 spawn → 熔断），绝不 Lead 接手（见文末 HARD-GATE）
    idle_threshold = loop_interval * 2  # 建议取 loop_interval 的 2-3 倍或显式配置项
    for task_id, teamee_name in list(teamee_map.items()):
        task = find_by_id(tasks, task_id)
        if task is None:
            continue
        # 双验证：status 未推进 + 产物弱信号（WP 文档无产物路径声明 → 按停滞判定）
        st = idle_state.get(task_id, {"started_at": start_time, "idle_nudge_sent": False, "retry_count": 0})
        if task.status in ("pending", "in_progress") and (now() - st["started_at"]) >= idle_threshold:
            pass  # 📖按需：Read recovery-reference.md（§Phase D2-idle-heal）—— 催促去重 / spawn 参数验证 / 重 spawn 三合一 / 超限熔断

    sleep(loop_interval)

if (now() - start_time) >= max_wait_time:                       # 超时处理
    # 输出: "监控超时，强制执行清理"
    remaining_count = len(teamee_map)
    for task_id in list(teamee_map.keys()):
        markTeameeDestroyed(teamee_map, task_id)   # 逻辑销毁所有残留 Teamee（无协议帧）
    # 输出: "监控超时，已逻辑销毁 {remaining_count} 个残留 Teamee，转入 Step 7 目录清理"
```

**idle 自愈关键不变量**（防"spawn 即判 idle→每轮自愈→熔断"死亡螺旋）：
- idle 计时起点 = `idle_state[task_id].started_at`（spawn / 重 spawn 时刷新为 now()），**非 TaskList 对象**
- 催促去重位 `idle_nudge_sent`：本 idle 窗口内仅催促一次，催促后给满一个 idle_threshold 窗口才允许进重 spawn；**首轮只催促不重 spawn**
- 重 spawn 时 `retry_count += 1` + `started_at = now()` + `idle_nudge_sent = False` **三者必须同一次赋值完成**（缺任一都会复活死亡螺旋）
- 状态载体是 Lead 循环内变量，spawn / 催促 / 重 spawn 事件记入 PROGRESS.md；上下文压缩后 `idle_state` 清零，**最坏后果 = 多催促一次**（天花板：压缩频繁且自愈频发时再评估回持久化）

**辅助函数已外移**（is_unblocked 阻塞判断 / get_max_concurrent + is_time_in_range 并发上限时段匹配，含跨午夜）：

📖按需：实现阻塞判断与并发控制时 → Read monitoring-reference.md（§辅助函数 is_unblocked / 并发控制）

**监控循环关键特性**: Phase B (即时销毁) 先于 Phase C (创建)，资源先释放再分配；每轮检查 `teamee_map` 防重复创建/销毁；异常检测同时检查映射是否为空。

### Step 7: 清理(逻辑销毁 + 历史残留目录可选清理)

当前 session 的 implicit team 随 session 自动清理，无需 TeamDelete；Step 6.5 已逻辑销毁全部 Teamee。本步骤职责：① 确认 `teamee_map` 已空；② 可选地用 `team-cleanup` CLI 清理**历史残留**的显式/UUID 团队目录（非当前 session team）。

📖 执行前 Read `.claude/skills/skill-agent-dispatcher/cleanup-reference.md`：权限要求、Step 7a-7h 完整清理流程（安全检查 → 逻辑销毁 → team-cleanup CLI → 验证）、Error Handling、Cleanup Guarantee。

### Step 8: 重派发（retry / resplit 入口）

**触发**：Lead（`skill-agentic-loop`）带 `dispatchTarget{mode: retry|resplit, wpId, strategy, failingDrivers}` 直接再调本 skill——这是 retry / resplit 的唯一入口。

```
1. 定位目标：按 dispatchTarget.wpId 找到 Task（teamee_map 中有映射的旧 Teamee）
2. 逻辑销毁旧 Teamee：markTeameeDestroyed(teamee_map, task_id)
3. 命名与路由：new_teamee_name = f"{assignment.role_id}-t{task_id}-retry"
   subagent_type = resolve_subagent_type(assignment.role_id)   # 双分支路由（同 Step 6）
4. prompt（两种策略都注入 failingDrivers，每项 {wpId, category, item, reason}；为空不输出重点修复段）：
   - strategy == "checkpoint_resume" → build_resume_prompt(completed_files, remaining, failing_drivers)
   - 否则（full_restart / resplit）→ build_refine_prompt(memories, wp_doc_path, failing_drivers)
   让承接重做的 Teamee 优先修复这些失败项，而非原样重做
5. 重 spawn：Agent(name=new_teamee_name, subagent_type=..., prompt=prompt)
   TaskUpdate(taskId=task_id, owner=new_teamee_name)；teamee_map[task_id] = new_teamee_name
   idle_state[task_id] = {"started_at": now(), "idle_nudge_sent": False, "retry_count": 旧值 + 1}   # 三合一
6. 重派发事件（wpId / strategy / failingDrivers 条数 / retry 次数）写入 PROGRESS.md → 回 Step 6.5 监控循环
```

📖按需：prompt 构造细则（重点修复段）与重派发后 idle 处理 → Read recovery-reference.md（§重派发 restart 规格）

## Teamee Prompt 模板

📖 创建 Teamee 时（Step 6 / Step 6.5 / Step 8）Read `.claude/skills/skill-agent-dispatcher/roles-reference.md` 底部的完整 Prompt 模板（`build_single_task_prompt()` 构建）：1:1 任务绑定、工作包文档优先阅读、完成后以 SendMessage 向 Lead 报告并等待逻辑销毁、状态同步必须执行。

## 共享上下文机制

Teamee 自动共享 CLAUDE.md / Skills / MCP Servers / 项目代码（无需干预）；主动共享走 SendMessage 纯文本状态沟通。

📖按需：需消息类型格式表/共享方式明细 → Read monitoring-reference.md（§共享上下文机制）

## Dependency Analysis

### 依赖图构建

1. **读取工作包清单** → 2. **解析依赖声明**（`依赖: WP-XXX`）→ 3. **构建有向图**（节点=工作包，边=依赖）→ 4. **拓扑排序** → 5. **检测循环依赖**（有环则报错）

```
❌ 检测到循环依赖: WP-037 → WP-038 → WP-039 → WP-037（四位编号同理）
请手动解除依赖关系后重试。
```

### 依赖分析输出规范

**输出必须且只能包含**：① 每个 WP 的 `blockedBy` 依赖关系（来自 WP 文档声明）；② 拓扑排序后的执行批次（可并行 / 必须串行）；③ 循环依赖检测结果。

**禁止输出**：❌ 各 WP 修改的文件列表或文件重叠分析；❌ "WP-XXX~YYY 修改同一文件"之类陈述；❌ 基于文件重叠的调度建议。

**原因**: 文件冲突评估不属于 dispatcher 职责。WP 之间需要串行，应在 WP 创建阶段通过 blockedBy 声明。

## File Conflict Policy

| 规则 | 说明 |
|------|------|
| **绝对禁止** | 不得因多个 WP 修改同一文件而合并为单 agent |
| **绝对禁止** | 不得自行添加基于文件重叠的 blockedBy 依赖 |
| **唯一依据** | blockedBy 只来自 WP 文档中声明的依赖关系 |

场景：WP-023, WP-024, WP-025 都修改 file.java 且都依赖 WP-022 —— ❌ 合并到一个 agent 顺序执行；✅ 无互相依赖 → 并行执行，每 WP 一个 Teamee；✅ 需要串行 → 回 WP 创建阶段添加 blockedBy（WP-024 blockedBy WP-023）。

| Forbidden Thought | Reality |
|---------|---------|
| "它们修改同一文件，应该合并" / "应该串行" | ❌ 1:1 规则是绝对的；安全性由 WP 设计者负责 |
| "我应该为它们添加隐式依赖" | ❌ blockedBy 只来自 WP 文档声明 |
| "并行编辑同一文件会冲突" | ❌ 这不是 dispatcher 应该关心的问题 |

## Execution Report

批量执行完成后生成汇总报告到 `docs/reports/{YYYY-MM-DD}_{工作包列表}_execution_report.md`，必备段落：**基本信息**（批次标签 / 执行日期 / 工作包列表）、**执行总览**（Task ID / 工作包 / 角色 / 状态 / 依赖 / 说明）、**详细结果**（每个 WP 的执行者、子任务完成情况、文件变更）、**文件变更汇总**（新增 / 修改 / 测试计数）、**新增经验**（如有）、报告生成时间戳。

## 拆分工作包执行支持

工作包有子工作包时自动识别并按依赖调度（simple / standard / fine-grained 三种拆分模式；验证关卡 verify 失败 → 停止后续）。

📖按需：遇拆分工作包/需判定拆分模式处理方式 → Read monitoring-reference.md（§拆分工作包执行支持）

## Integration with Other Skills

| Skill | 集成点 |
|-------|--------|
| `skill-agentic-loop` | Act 执行单元：loop 带 `dispatchTarget` 调用本 skill（首次 dispatch / Step 8 重派发） |
| `role-manager` / `human-checkpoint` / `completion-report` | 查看角色 / 批量执行前确认执行计划 / 批量执行后生成报告 |
| `checklist` / `experience-logger` | 每个工作包完成后检查 / 批量执行后记录经验 |
| `task-creator` / `batch-task-creator` | 支持拆分工作包创建 / 批量拆分 |

## Important

1. **implicit session team 自动提供协作能力** - subagent 自动加入，共享 Task List + SendMessage，**无需 TeamCreate**(工具已移除)；`team_name` 仅为 Lead 内部批次标签。
2. **Lead 按需分配 (1:1)** - 每个 WP 由 Lead 创建专用 Teamee 并预分配，禁止一个 Teamee 处理多个 WP。
3. **逻辑销毁 + 批末清理** - Teamee 完成后立即从映射表移除（markTeameeDestroyed，无协议帧）；目录级清理在批末按需执行（team-cleanup CLI）。
4. **角色匹配 + 记忆注入 + 经验沉淀闭环** - 专业角色比通用代理更高效，从历史经验中学习。
5. **🔴 监控循环不可跳过** - Lead 必须进入 Step 6.5 监控循环，负责动态创建和即时销毁。
6. **🔴 文件冲突不得触发合并** - 多 WP 改同一文件也必须每 WP 一个 Teamee；blockedBy 只以 WP 文档声明为准，禁加隐式依赖。
7. **🔴 retry / resplit 只走 Step 8 重派发** - Lead 带 `dispatchTarget` 再调，逻辑销毁旧 Teamee 后以注入 `failingDrivers` 的 refine prompt 重 spawn；idle 自愈状态存 Lead 循环内变量，PROGRESS.md 是唯一持久层。

---

<HARD-GATE>
🔴 Lead 禁止直接接手执行 WP 内容（绝对红线，无任何例外）

无论任务多轻量、素材多齐备、是否线性链、有无并行收益，Lead 不得直接
写 WP 产物（代码/文档/报告）。Teamee spawn 成功但 idle 不执行时，只能
在 Teamee 机制内处理：
  - Phase D2-idle 检测触发 → ≤1 次 SendMessage 催促 → 排查 spawn 参数
    → markTeameeDestroyed + retry_count < max_retries 时重新 spawn
    → 超限熔断 TaskUpdate(status="failed")
  - 绝不 fallback 到 Lead 自己写产物（无任何 Lead 接手分支）

WP-181 的 Lead 接手完成是被用户明确否决的反例，不得作为先例引用。
依据：记忆 teamee-spawn-idle-no-execution（"绝对禁止 Lead 接手"）、
      记忆 teamee-report-needs-sendmessage（Teamee 报告须用 SendMessage）
</HARD-GATE>

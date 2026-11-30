# Dispatcher Recovery Reference（异常处置与恢复细则）

> 本文件是 skill-agent-dispatcher 的按需参考（渐进式加载约定）。规则本体仍在 SKILL.md（Phase D2-idle 注释块 + idle 自愈关键不变量 + Step 8 重派发 + 文末 HARD-GATE）；以下仅在自愈 / 重派发 / 恢复场景触发时按 📖指针 Read。
> 状态载体统一为 Lead 循环内变量 `idle_state = {task_id: {started_at, idle_nudge_sent, retry_count}}`（与 `teamee_map` 同侧），事件记入 PROGRESS.md 该轮 history。

## Phase D2-idle-heal 自愈流程

触发条件（SKILL.md Phase D2-idle 检测段）：task_stalled 且 `(now() - idle_state[task_id].started_at) >= idle_threshold`。命中后展开（`st` 即 `idle_state[task_id]`）：

```
            # 输出: "⚠️ idle 检测: Teamee {teamee_name} (task {task_id}) 停滞，进入自愈流程"
            # ---- Step 1: 首轮仅催促一次（去重位），给满一个 idle_threshold 窗口，本轮不重 spawn ----
            if not st["idle_nudge_sent"]:
                SendMessage(to=teamee_name, summary="idle 检测催促，请立即执行任务",
                    message=f"检测到任务 {task_id} 长时间未推进。请立即开始执行 WP 文档中的任务，完成后用 SendMessage 向 team-lead 发送完成报告。")
                st["idle_nudge_sent"] = True
                record_progress("nudge", task_id)      # 事件写入 PROGRESS.md
                continue  # 下一轮若仍 idle 且已催促，才进 Step 2-4
            # 输出: "idle 自愈: task {task_id} 已催促过仍无推进，进 Step 2-4 重 spawn"
            # ---- Step 2: 验证 spawn 参数（定位根因，避免原样重 spawn 仍 idle）----
            assignment = wp_assignments[task_id]
            spawn_params_ok = (
                resolve_subagent_type(assignment.role_id) in (assignment.role_id, "general-purpose")  # 双分支放行
                and task_id in assignment.prompt
                and assignment.wp_doc_path in assignment.prompt
                and "SendMessage" in assignment.prompt  # prompt 须要求完成报告用 SendMessage
            )
            if not spawn_params_ok:
                # 输出: "spawn 参数异常 (subagent_type/prompt 完整性)，将在重 spawn 时修正"
                pass
            # ---- Step 3: 仍不执行 → 逻辑销毁旧 Teamee（无协议帧）----
            markTeameeDestroyed(teamee_map, task_id)
            # ---- Step 4: retry_count < max_retries → 重新 spawn ----
            max_retries = 3
            if st["retry_count"] < max_retries:
                new_teamee_name = f"{assignment.role_id}-t{task_id}-idle-retry"
                prompt = build_refine_prompt(          # idle 重 spawn 非失败项修复，failing_drivers 为空
                    teamee_name=new_teamee_name, task_id=task_id, role_prompt=assignment.role_prompt,
                    memories=assignment.memories, wp_doc_path=assignment.wp_doc_path, failing_drivers=[])
                Agent(name=new_teamee_name, subagent_type=resolve_subagent_type(assignment.role_id), prompt=prompt)  # 双分支路由（见 Step 6 规则）
                teamee_map[task_id] = new_teamee_name
                # 三合一赋值（缺任一复活死亡螺旋）：递增 retry + 刷新 started_at + 重置催促去重位
                st["retry_count"] += 1; st["started_at"] = now(); st["idle_nudge_sent"] = False
                record_progress("idle-respawn", task_id, st["retry_count"])
                # 输出: "idle 自愈: task {task_id} 重新 spawn 为 {new_teamee_name} (retry {st['retry_count']}/{max_retries})"
            else:
                # ---- Step 5: 超限 → 熔断，绝不 Lead 接手，转 Step 7 清理 ----
                TaskUpdate(taskId=task_id, status="failed")
                idle_state.pop(task_id, None)
                record_progress("idle-circuit-broken", task_id)
                # 输出: "🔴 idle 自愈超限: task {task_id} 重试 {st['retry_count']}/{max_retries} 仍 idle，熔断标记 failed，绝不 Lead 接手，转 Step 7 清理"
```

> 上下文压缩后 `idle_state` 清零，恢复时按 `{"started_at": start_time, "idle_nudge_sent": False, "retry_count": 0}` 兜底——最坏后果是多催促一次。

## 重派发 restart 规格（SKILL.md Step 8 的展开）

`failingDrivers` 每项 `{wpId, category, item, reason}`（来源 loop Step 4.2，Reflect 从 `lastChecklist.failedItems` 归一化）；仅 retry/resplit 有值，dispatch 首次执行为空。

```
# 1. 定位目标 Task：按 dispatchTarget.wpId 匹配 TaskList 中 subject "WP-XXX: ..."（或 wp_assignments 的 wp_id）
# 2. 逻辑销毁旧 Teamee（无协议帧）：markTeameeDestroyed(teamee_map, task_id)
# 3. 命名与路由
assignment = wp_assignments[task_id]
new_teamee_name = f"{assignment.role_id}-t{task_id}-retry"
# 4. prompt：两种策略都注入 failing_drivers（refine 通道），让承接重做的 Teamee 优先修这些失败项
context = dispatchTarget.get("context", {})
if dispatchTarget["strategy"] == "checkpoint_resume":
    prompt = build_resume_prompt(              # 复杂任务：注入已完成文件上下文 + 失败项重点修复段
        teamee_name=new_teamee_name, task_id=task_id, role_prompt=assignment.role_prompt,
        completed_files=context.get("completedFiles", []), remaining=context.get("remaining", []),
        failing_drivers=dispatchTarget["failingDrivers"])
else:  # full_restart / resplit：从头执行，仍注入失败项重点修复段（区分 retry 与首次 dispatch）
    prompt = build_refine_prompt(
        teamee_name=new_teamee_name, task_id=task_id, role_prompt=assignment.role_prompt,
        memories=assignment.memories, wp_doc_path=assignment.wp_doc_path,
        failing_drivers=dispatchTarget["failingDrivers"])
# 5. 重 spawn + 三合一 idle 赋值
Agent(name=new_teamee_name, subagent_type=resolve_subagent_type(assignment.role_id), prompt=prompt)
TaskUpdate(taskId=task_id, owner=new_teamee_name)
teamee_map[task_id] = new_teamee_name
st = idle_state.setdefault(task_id, {"retry_count": 0})
idle_state[task_id] = {"started_at": now(), "idle_nudge_sent": False, "retry_count": st["retry_count"] + 1}
record_progress("redispatch", task_id, dispatchTarget["mode"], dispatchTarget["strategy"], len(dispatchTarget["failingDrivers"]))
# 6. 回 Step 6.5 监控循环
```

**resplit 模式补充**：`strategy='resplit'` 时把当前失败 WP 拆为子 WP（TaskCreate 子任务 + blockedBy，按 monitoring-reference.md「拆分工作包执行支持」调度），旧 Teamee 同样逻辑销毁；只拆当前失败 WP，不越界 P0。

### build_resume_prompt / build_refine_prompt（重点修复段）

`failing_drivers` 非空时输出「重点修复」段，为空不输出（退化为标准 prompt，向后兼容）：

```
def render_refine_section(failing_drivers, mode_label):
    refine_lines = "\n".join(f"- [{d.get('category','?')}] {d.get('item','?')} — {d.get('reason','?')}（WP: {d.get('wpId','?')}）" for d in failing_drivers)
    return f'''
## 🔴 本轮重点修复的失败项（来自上轮 checklist，优先处理）
你是在 {mode_label} 模式下重新执行任务。以下是你上轮 checklist 未通过的失败项明细。
**请优先、针对性地修复这些项**，而非盲目原样重做：
{refine_lines}
逐条核对你修复了每一项的失败原因（reason）。只有它们通过，本轮才算有效改进（而非无效重做）。'''

def build_resume_prompt(teamee_name, task_id, role_prompt, completed_files, remaining, failing_drivers=None):
    base = f'''你是 {teamee_name}，是一名 {role_prompt}。
## 任务重启 (Checkpoint Resume)
你正在重新执行任务 #{task_id}。之前的执行已完成部分工作，你将从断点继续。
### 已完成的文件
{chr(10).join(f"- {f}" for f in completed_files)}
### 待完成的工作
{chr(10).join(f"- {r}" for r in remaining)}
请阅读已完成文件的最新状态，然后继续执行剩余工作。不要重复已完成的工作，直接从断点继续。'''
    return base + (render_refine_section(failing_drivers, "checkpoint_resume") if failing_drivers else "")

def build_refine_prompt(teamee_name, task_id, role_prompt, memories, wp_doc_path, failing_drivers=None):
    base = build_single_task_prompt(teamee_name, task_id, role_prompt, memories, wp_doc_path)
    return base + (render_refine_section(failing_drivers, "retry（full_restart）") if failing_drivers else "")
```

## 上下文恢复协议

监控循环因上下文压缩（auto-compact）中断后恢复（dispatcher 不写自有 state 文件，PROGRESS.md 是唯一持久层）：

```
1. Read PROGRESS.md 尾部最近 history（loop 记录 / spawn / 催促 / 重 spawn / 重派发事件）
   - 无记录 → 首次运行，从头开始；已终止（completed/failed）→ 无需恢复
2. TaskList() 取任务状态，重建 teamee_map：in_progress 且 owner 非空的 task → teamee_map[task.id] = owner
3. 重建 idle_state：history 有最近 spawn/重 spawn 时间则以此为 started_at，
   否则按 {"started_at": start_time, "idle_nudge_sent": False, "retry_count": 0} 兜底（最坏后果 = 多催促一次）
4. 校验有效性：teamee_map 中的 Teamee 已失联（SendMessage 无响应且超过 idle_threshold）→ 走 Phase D2-idle-heal
5. 继续监控循环（loop_iteration 从恢复值 +1 开始）
```

# Dispatcher Monitoring Reference（监控循环运行时细则）

> 本文件是 skill-agent-dispatcher 的按需参考（渐进式加载约定）。规则本体与触发条件仍在 SKILL.md 主干（Step 6 / Step 6.5 监控循环 Phase C、拆分工作包执行支持、共享上下文机制）；以下章节仅在遇到对应运行时场景时按 📖指针 Read，无需预载。

## 辅助函数（is_unblocked / 并发控制）

**辅助函数 — 判断任务是否已解除阻塞**:
```
def is_unblocked(task):
    """检查任务的所有 blockedBy 依赖是否都已满足"""
    if not task.blockedBy:
        return True
    all_tasks = TaskList()
    for blocker_id in task.blockedBy:
        blocker = find_by_id(all_tasks, blocker_id)
        if blocker.status != "completed":
            return False
    return True
```

**辅助函数 — 并发控制**（Phase C 使用）:
```
def get_max_concurrent(config, current_time):
    """根据当前时间匹配 schedule，返回对应并发上限"""
    if not config or not config.get("schedules"):
        return config.get("default_max", 6) if config else 6

    current_hhmm = current_time.strftime("%H:%M")
    for schedule in config["schedules"]:
        start = schedule["time_range"]["start"]
        end = schedule["time_range"]["end"]
        if is_time_in_range(current_hhmm, start, end):
            return schedule["max_concurrent"]

    return config.get("default_max", 6)

def is_time_in_range(current, start, end):
    """判断当前时间是否在范围内，支持跨午夜"""
    if start <= end:
        return start <= current < end
    else:  # 跨午夜，如 22:00-06:00
        return current >= start or current < end
```

配置来源：`agent_dispatcher.concurrency`（plugin.json / harness-config.yaml，字段 `default_max` + `schedules[{name, time_range:{start,end}, max_concurrent}]`）。Phase C 每轮用 `get_max_concurrent(config, now())` 取当前时段上限，活跃 Teamee 数（`len(teamee_map)`）达上限即跳过创建、任务保持 pending。

## 拆分工作包执行支持

当工作包有子工作包时，agent-dispatcher 会自动识别并按依赖调度。

### 执行流程

```
1. 读取父工作包文档 (docs/wp/WP-XXX.md)
2. 检测拆分模式 (simple/standard/fine-grained)
3. 解析子工作包列表 + 依赖关系
4. 创建 Task List 任务 + 设置 blockedBy
5. 角色匹配 → 分配角色
6. 按依赖顺序调度执行
7. 验证关卡: verify 失败 → 停止后续; verify 通过 → 继续
```

### 拆分模式处理

| 模式 | 处理方式 |
|------|----------|
| **simple** | 不拆分，直接作为单个任务调度 |
| **standard** | 4 个子任务: impl → test → verify → review（依赖链） |
| **fine-grained** | 按模块拆分多个 impl，每个独立 test，最后统一 verify + review |

## 共享上下文机制

### 自动共享 (无需干预)

| 资源 | 共享方式 |
|------|----------|
| `CLAUDE.md` | 所有 Teamee 自动加载 |
| Skills | 继承 Lead 的 skills |
| MCP Servers | 共享相同的 MCP 配置 |
| 项目代码 | 共享同一工作目录 |

### 主动共享 (通过 SendMessage)

> Teamee 一经 spawn **自动加入 implicit session team**——SendMessage 与共享 Task List 的协作能力由 implicit session team 提供。

| 消息类型 | 格式 | 用途 |
|----------|------|------|
| `shutdown_request` / `shutdown_response` | (deprecated) | 不再使用；harness 拦截含 protocol frame 的 SendMessage message。Teamee 状态同步改为 TaskUpdate(completed) → Lead 检测 → markTeameeDestroyed |
| 纯文本状态 | string + summary | Teamee 间/向 Lead 的进度沟通（唯一允许的 SendMessage 用途） |

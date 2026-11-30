# loop 判定规则（唯一真相源 · 会话内执行路径）

> **何时读本文件**：skill Step 2.5 的**唯一执行路径**——在当前会话内按本文件规则框自轮询跑 loop
>（Observe→Think→Act→Reflect→Decide，Act 委托 `skill-agent-dispatcher` 多 agent）。
>
> **🔴 唯一真相源声明**：本文件是 loop 判定规则（Think/Decide 优先级、proximity 公式、发散判定）
> 与阈值默认值的**唯一真相源**，阈值数字自持于本文件。skill.md 是行为正文（流程编排 + Act 委托）。
> 修改判定规则或默认阈值：**直接改本文件**——不存在 JS 判定代码镜像，也没有 CI 镜像锁。

## 阈值默认值（唯一自持）

loop 的全部阈值数字只在本表定义，skill.md Step 1 只引用不复制。用户可在触发 skill 时随参数传入、或在 P1 确认时覆盖任一项，覆盖值写入 Step 2 的 loop 记录；未指定取本表默认值。

| 阈值 | 默认值 | 含义 |
|------|--------|------|
| `max_iterations` | 6 | 轮次上限 |
| `max_round_time_ms` | 600000 | 单轮最长时间（10 分钟） |
| `max_wall_time_ms` | 3600000 | 总墙钟上限（1 小时） |
| `divergence_threshold` | 3 | 连续 N 轮 proximity 无进展即判发散 |
| `proximity_goal` | 0.9 | 达成判定阈值 |

## 主循环骨架

**Claude 循环执行 Observe→Think→Act→Reflect→Decide 一轮，按 verdict 分流**。判定规则即下方各步规则框（本文件是唯一真相源）。

```
safetyMaxRounds = 50   # 外层保险（内部已有 max_iterations/max_wall_time 双重硬上限）
rounds = 0
finalVerdict = null

while rounds < safetyMaxRounds:
    rounds += 1
    iteration += 1

    # ---- Observe（Step 3a）----
    snapshot = observe()            # 读 PROGRESS.md/task.md：pending/completed/failed WP + 上轮 checklist

    # ---- Think（Step 3b）----
    decision = think(snapshot)      # dispatch | retry | resplit | noop

    # ---- Act（Step 4，委托 dispatcher 多 agent）----
    checklistResult = act(decision) # 🔴 委托 skill-agent-dispatcher 用 implicit session team 多 agent 执行

    # ---- Reflect（Step 3c）----
    evalResult = reflect(snapshot, checklistResult)   # proximity / converged / diverged

    # ---- Decide（Step 3d）----
    verdict = decide(evalResult, snapshot)   # continue | achieved | timeout | diverged | circuit_broken

    # 记录本轮到 history（progress-tracker）
    record(iteration, verdict, evalResult.proximity)

    输出: "[loop {loopId}] iter {iteration} verdict={verdict} proximity={evalResult.proximity}"

    if verdict == 'continue':
        continue
    finalVerdict = verdict
    break

# 按 verdict 分流（见 skill.md Step 5 / Step 6）
```

## 接手协议（resume-protocol）

> **触发**：会话中断/上下文压缩后，新 Lead 接手一个未关闭的 loop（现实来源：nest 项目 11-09 driver 暴毙后，会话间接手 iteration 接续）。接手不是重启——基线核对通过后从最后记录点续跑。

1. **读基线**：Read `PROGRESS.md` 尾部最近 loop 记录，提取 `loopId` / `goal` / `max_iterations` / 最后记录的 `iteration`（含该轮 verdict 与 proximity）
2. **核对漂移**：`git log --oneline -5` + `git status --short`，与最后记录的 commit 对比——最后记录之后无漂移改动 → 直接接手；有漂移 → 列出差异清单，人工确认归属（本 loop 产物 / 外部改动）后再接手
3. **接续计数**：`iteration` 从最后记录值 +1 接续，**不回退、不重计**（回退会让发散检测 `divergenceStreak` 与上限判定失真）
4. **接手声明**：输出一行 `[loop {loopId}] resumed at iter {N} next={decision}`（`decision` 按 Step 3b 优先级给出下步），然后进 Observe 正常轮询

## 配额中断惯例（quota-interruption）

> **触发**：Teamee 报 429/限额类中断（「5h 窗口」「quota」「rate limit」字样）。配额中断是外部供给问题，不是任务发散（现实来源：2026-10-17~11-13 nest 记录月均 15+ 次实撞；现虽基本不撞，惯例留档备重活场景）。

1. **记录**：Lead 在 `PROGRESS.md` 该轮追加结构化中断块：
   ```
   quota-interrupt: {
     wpId: <WP id>,
     断点: <已完成内容>,
     落盘未提交清单: <已写入文件但未结算的路径>,
     额度重置点: <如已知，5h 窗口的重置时刻>
   }
   ```
2. **续跑**：额度重置后**优先同 Teamee SendMessage 续跑**（上下文保全，从断点接续）；Teamee 已失联则走接手协议（resume-protocol）由新 Teamee 承接
3. **降档**：同一窗口内第二次撞限额 → 并发降档提示（如 3→1，拉长剩余额度）
4. **不计发散**：配额中断轮 `divergenceStreak` 不增长、proximity 冻结（沿用中断前最后值），上限判定只累计实际执行轮（同人工门口径）

## 人工门协议（human-gate-protocol）

> **触发**：WP 执行需真机/人工环境操作（编译/部署/物理验证）且 Teamee 无法完成（现实来源：pocket-x 11-14 真机编译人工门 round1/2）。人工门是受控暂停，不是发散。

1. **结构化暂停块**：Lead 在 `PROGRESS.md` 该轮记录写入：
   ```
   human-gate: {
     wpId: <WP id>,
     待人工动作: <编译/部署/物理验证的具体操作>,
     检查点: <回填时核对什么>,
     结果回填格式: <通过/失败 + 产物路径或日志位置>,
     恢复路径: <回填后 Lead 从哪一步继续>
   }
   ```
2. **置 paused**：loop 状态置 `paused`（不推进新轮），明确告知用户待人工动作与回填格式
3. **结果回填分流**：通过 → 正常进 Reflect（按上轮 checklist 口径）；失败 → 失败项按 Step 3b `failingDrivers` 链路注入 retry
4. **不计发散**：人工门等待期间 `divergenceStreak` 不增长、proximity 冻结（沿用回填前最后值），上限判定只累计实际执行轮

## env-fact 沉淀召回协议（env-fact-protocol）

> **动机**：🔴 陷阱只活在 `PROGRESS.md` 的 loop history 里，loop 关闭归档后下个 loop 的 Teamee 看不到（现实来源：nest 各 loop 反复踩同款陷阱）。沉淀到 memories 才能跨 loop 复用。

**沉淀**（loop 关闭时，achieved / diverged / timeout 均执行）：
1. 把本次 loop 的 🔴陷阱 / env-fact / 结转提示 从 `PROGRESS.md` history 提炼为条目
2. 追加到 `.claude/agents/memories/lead.md`（目录为 doukui 记忆约定目录；文件不存在则创建）：
   ```
   ## {日期} {loopId} {主题}
   - <事实一行：现象 + 根因/规避>
   - <事实一行>
   ```

**召回**（每次 dispatch/retry 组装 Teamee prompt 前）：
1. 取目标 WP 的标题 + 关键词（模块名/技术名词）
2. 在 `.claude/agents/memories/*.md` 检索命中行，取命中行所在的完整条目段（从 `## {日期} {loopId}` 标题起）
3. 命中条目注入 Teamee prompt 的「相关经验」区；**零命中零注入**——不灌全文件（token 纪律）

## Step 3a: Observe 规则
读取当前快照（来源：`skill-progress-tracker` 的 PROGRESS.md + task.md）：
- `workPackages`：goal.wpIds 中 `pending`（未完成）/ `completed`（已通过 checklist）/ `failed`（上轮 checklist 失败待重试）/ `blocked`（依赖未满足）
- `lastChecklist`：上轮 Act 产出的 CheckResult（来自 skill-checklist 机器可读 block）
- 进度趋势：最近 N 轮 proximity 序列（发散检测用）

> **`failed` 的来源口径**（WP-176-2）：
> `workPackages.failed` 不是凭空写出，而是由 `lastChecklist.failedItems` 聚合——把每条失败项的 `wpId` 去重后得到待重试的 WP 列表（排除已 `completed`、限定 `goal.wpIds` 范围）。这样 `_think` 的 `wp.failed.length > 0` 才能真实命中 retry（修复偏差1：原先 failed 写死空数组 → retry 永远走不到）。运行时 Claude 聚合时同理：从上轮 CheckResult.failedItems 取 wpId 集合作为 `failed`。

## Step 3b: Think 规则（dispatch/retry/resplit/noop 优先级）
优先级：**失败项重试 > 待执行调度 > 被阻塞 noop**
1. 若有 `failed` WP（`wp.failed` 非空，见 Step 3a 来源口径）→ `retry`：
   - `targetWp = wp.failed[0]`（首个失败 WP）
   - `strategy`：该 WP 有 checkpoint → `checkpoint_resume`，否则 `full_restart`
   - **`failingDrivers`**：携带 Reflect 回填的失败项明细（优先 `state.failingDrivers`，回退最近一次 `state.lastEval.failingDrivers`，二者均空降级为 `[]`），供 skill.md Step 4.2 下发给承接重做的 Teamee 作为 refine 反馈
2. 若 `failed` 为空但上轮 `lastChecklist.passed === false` → `resplit`（`targetWp = lastChecklist.wpId`，`strategy='resplit'`，不越界 P0 全局规划）
3. 若有 `pending` WP（且在 goal.wpIds 范围内，越界保护）→ `dispatch`（`targetWp` 为 goal 范围内首个 pending，`strategy='full_restart'`）
4. 全部被阻塞 → `noop`（持续 noop 由发散/上限兜底）

> **retry vs resplit 分流**（修复偏差1）：真实数据流是 `wp.failed.length > 0` 命中 retry、`failed` 空但 `lastChecklist.passed===false` 命中 resplit。运行时 Claude 严格按此优先级——先看 `failed`（来自 failedItems 聚合），再看 `lastChecklist.passed`，二者顺序不可换，否则会把真实 retry 误判成 resplit。

## Step 3c: Reflect 规则
- `proximity = 1 - (failed / total)`（来自上轮 CheckResult.summary；钳到 [0,1]）；无 checklist 时降级按 WP 完成度 `completed/total`
- `converged`：本轮 proximity 严格 > 上一轮
- `divergenceStreak`：从 history 末尾数连续多少轮 proximity 不增（含回退）
- `diverged`：`divergenceStreak >= divergence_threshold`（默认 3）；已达成态（proximity≥goal 且 allPassed）不算发散
- `failingDrivers`：由 `CheckResult.failedItems` 归一化产出，每项结构 `{wpId, category, item, reason}`（WP-176-1）
- **verify 结算纪律**：WP 结算时，checklist 项带 verify 声明 → Lead **先实跑命令看退出码再下判断**；命令失败即该项 fail，不凭 Teamee 自述放行；命令本身不可执行（PATH/环境）→ 记为环境 fail 并在 `failingDrivers` 标注；verify 项可经 `doukui verify <plan路径> --wp WP-NNN` 批跑（退出码 0 全过 / 1 有失败 / 2 无 verify 项），命令失败口径不变

> **`failingDrivers` refine 通道（完整流转，修复偏差2）**——以下五步必须打通同一条链路：
> 1. **产出**：Reflect 把 `lastChecklist.failedItems` 归一化为 `failingDrivers`（写入 `EvalResult.failingDrivers`）。
> 2. **回填 state**：`state.failingDrivers = evalResult.failingDrivers || []`、`state.divergenceStreak = evalResult.divergenceStreak`。运行时 Claude 等效地把它记到本轮 PROGRESS.md / state 记录里，供下轮读取。
> 3. **下轮 Think 消费**（Step 3b）：retry decision 携带 `decision.failingDrivers`（优先 `state.failingDrivers`，回退 `state.lastEval.failingDrivers`）。
> 4. **进入 skill.md Step 4.2**：把 `decision.failingDrivers` 映射进 `dispatchTarget.failingDrivers`。
> 5. **dispatcher → 重做 Teamee**（WP-176-6）：dispatcher restart 创建新 Teamee 时把 `failingDrivers` 注入 prompt，Teamee 据此优先修复这些失败项。
>
> 缺第 2 步（回填）或第 4 步（进 dispatcher 参数）都会让链路断裂——这正是偏差1/偏差2 的根因：数据算出来了但没流到重做者手里。

## Step 3d: Decide 规则（熔断 > 发散 > 达成 > 上限 > 继续）
优先级 **熔断 > 发散 > 达成 > 上限 > 继续**（「达成」上提到「上限」之前——修复末轮 `iteration==max_iterations` 时 proximity 已达标却被抢判 `timeout` 的 bug：末轮达标应判 `achieved`，未达标才判 `timeout` 兜底）：
1. **熔断**：人主动全局终止（skill Step 6 通道）→ `circuit_broken`（人要求全局终止即触发）
2. **发散**：`divergenceStreak >= divergence_threshold` → `diverged`
3. **达成**：`allPassed && proximity >= proximity_goal && noPending && noFailed` → `achieved`
4. **上限**：`iteration >= max_iterations`、墙钟超 `max_wall_time_ms`、或单轮时长超 `max_round_time_ms` → `timeout`（兜底：本轮未达成才判 timeout）
5. 否则 → `continue`

> **`noFailed` 现真实生效**（修复偏差1）：`noFailed = (!wp.failed || wp.failed.length===0) && (!evalResult.failingDrivers || evalResult.failingDrivers.length===0)`。即 WP 级 failed 列表与 CheckResult 级 failingDrivers 明细**任一非空**都判为"仍有失败项"，不能进 `achieved`。运行时 Claude 复现时须同时检查这两个来源，不可只看 `wp.failed`。

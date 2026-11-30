---
name: skill-doukui-plan
description: "目标驱动计划生成器 - 把自然语言需求/目标分解为符合 plan-reader 契约的结构化计划，输出到 docs/plan/，供 skill-agentic-loop 读取拆 WP 自闭环执行。仅生成计划，不执行、不拆 WP 文档。"
---

<!-- CONTEXT-CONFIG
max_tokens: 200000
safety_margin: 40000
chunk_lines: 500
strategy: auto
thresholds: small=200, medium=800, large=2000
CONTEXT-CONFIG -->

# Doukui Plan (目标驱动计划生成器 · 对接 skill-agentic-loop)

把用户的自然语言需求/目标，在 Plan 模式内分解为**符合 `plan-reader` 解析契约**的结构化计划，输出到 `docs/plan/{slug}.md`，供 `skill-agentic-loop` 读取并拆为 WP 集合自闭环执行。

> 🔴 **本 skill 的两条不可违反红线**：
> 1. **只生成计划，不执行**：本 skill 仅产出 `docs/plan/*.md` 计划文件。**绝不写代码、绝不创建 `docs/wp/` 工作包文档、绝不调用 `skill-agent-dispatcher`**。执行是 `skill-agentic-loop` 的事；拆 WP 文档是 `skill-task-creator` 的事。三者边界见下表。
> 2. **格式必须对齐 plan-reader 契约**：产出计划必须能被 `plan-reader.parsePlanToGoal()` 解析出**非空** `goal.wpIds` 且**无 error**。否则下游 agentic-loop 不启动——这是本 skill 的核心价值，违反即等于没产出。

> **契约基准（红线，逐项对齐）**：`plugins/runtime/plan-reader.js`（`parsePlanToGoal()` 的解析逻辑）
> **下游消费方**：`skill-agentic-loop`（Step 0 路径 A 读计划 → 拆 WP → 自闭环）

---

## 三者边界（避免混淆，必读）

| Skill | 产出物 | 消费方 | 格式 |
|-------|--------|--------|------|
| **`skill-doukui-plan`**（本 skill） | `docs/plan/*.md`（**计划**） | `skill-agentic-loop`（经 plan-reader 解析） | `##` section + `- [ ]` 任务项 + `## 成功标准` |
| `skill-task-creator` | `docs/wp/WP-XXX.md`（**工作包**） | `skill-agent-dispatcher` | 工作包文档格式 |
| `skill-agentic-loop` | 自闭环执行结果 | — | 读计划/工作包，不产出计划 |

> 计划（plan）和工作包文档（WP doc）格式**不可互换**。本 skill 产的是 plan-reader 能读的**计划**，不是工作包文档。

---

## When to Use

**触发词**:
- "生成计划" / "制定计划" / "写计划" / "规划方案"
- "目标分解" / "doukui-plan"
- "generate plan" / "make plan"

**适用场景**（满足任一）:
- 用户给出一个**目标/需求**，希望交给 `skill-agentic-loop` 自闭环执行，但还没有可读的计划文件
- 用户希望把模糊需求结构化为 `##` section + checklist 的形式
- 用户想用 `/skill-agentic-loop docs/plan/xxx.md` 但缺一份符合契约的 `xxx.md`

**不适用**:
- 用户要的是"工作包文档"（给 dispatcher 用）→ 用 `skill-task-creator`
- 用户要的是"直接执行"（已有计划或简单改动）→ 直接 `skill-agent-dispatcher` 或 `skill-agentic-loop`
- 用户要的是"拆分已有大任务为多个工作包文档"→ 用 `skill-split-work-package`

---

## Flow

```dot
digraph doukui_plan {
    rankdir=TB;
    "Step 0: 进入 Plan 模式" [shape=box, style=filled, fillcolor=lightblue];
    "Step 1: 理解用户需求/目标" [shape=box];
    "Step 2: 按 plan-reader 契约分解" [shape=box, style=filled, fillcolor=lightyellow];
    "Step 3: 确定输出路径 docs/plan/{slug}.md" [shape=box];
    "Step 4: 写计划文件 + ExitPlanMode 提交审批" [shape=box, style=filled, fillcolor=lightcoral];
    "Step 5: 批准后落盘 docs/plan/{slug}.md + plan-lint 自查" [shape=box];
    "Step 6: 输出报告 + agentic-loop 调用指令 → 停止" [shape=box, style=filled, fillcolor=lightgreen];

    "Step 0: 进入 Plan 模式" -> "Step 1: 理解用户需求/目标";
    "Step 1: 理解用户需求/目标" -> "Step 2: 按 plan-reader 契约分解";
    "Step 2: 按 plan-reader 契约分解" -> "Step 3: 确定输出路径 docs/plan/{slug}.md";
    "Step 3: 确定输出路径 docs/plan/{slug}.md" -> "Step 4: Plan 模式内请求用户确认";
    "Step 4: Plan 模式内请求用户确认" -> "Step 5: 写入 docs/plan/{slug}.md";
    "Step 5: 写入 docs/plan/{slug}.md" -> "Step 6: 输出报告 + agentic-loop 调用指令 → 停止";
}
```

---

## Step-by-Step Implementation

### Step 0: 进入 Plan 模式 🔴 不可跳过

本 skill 标注 `plan_mode_required: true`，**触发即进 Plan 模式**。在 Plan 模式内完成需求理解、分解与用户确认，**不得在确认前写入文件、不得写代码**。

### Step 1: 理解用户需求/目标

把用户输入理解为**目标**（"做成什么/达成什么"），而非"立即动手的任务清单"。

- 提炼核心目标（一句话能说清的达成状态）
- 识别交付物边界（要做什么、不做什么）
- 识别关键约束（技术栈、性能、兼容性等）
- 若需求模糊，用 `AskUserQuestion` 澄清（最多 1-2 轮），不要替用户臆测

> 目标必须是**可被 checklist 验证**的（如"CLI 能跑、命令可增删查、数据持久化"），而非"做出一个东西"。可量化的目标才能在下游 agentic-loop 经 checklist 评分。

### Step 2: 按 plan-reader 契约分解 🔴 红线步骤

把目标分解为**符合 `plan-reader` 解析契约**的计划结构，确保产出能被 `parsePlanToGoal()` 解析出非空 `goal.wpIds`。**契约的机器判定入口是 `doukui plan-lint docs/plan/{slug}.md`**（Step 5 写盘后实跑），契约全貌以命令输出为准。

#### 回退要点（plan-lint 被权限拦截时按此自查，四条缺一计划即不可用）

1. **section 含任务项**：每个工作单元一个 `##` section，内含 `- [ ]` 任务项；只有文字描述的 section 会被判「不可执行」过滤掉。验收 / 单测 / 集成项用 `[acceptance]` / `[unit]` / `[integration]` 前缀分类
2. **成功标准 section**：必须有一个 `## 成功标准`（或 `## 验收标准`），列普通要点行 `- xxx`
3. **依赖无环**：依赖写在 section 内（`依赖 WP-N` / `depends on WP-N`），A→B 则 B 不能→A。派生编号生成时未知，依赖优先指向含显式编号的 section；越界引用被白名单过滤忽略而非报错
4. **verify 尾标**：可命令验证的验收项**必须带 `[verify: 命令]` 尾标**（跑命令看退出码，零 token 客观判定）；无法命令化的项括注原因才留 LLM 判断

> 显式 `WP-NNN` 编号一般不写，让 loop 按运行时 task.md 现状派生；仅用户明确指定编号体系时才写 `## WP-NNN: 标题`。

### Step 3: 确定输出路径 `docs/plan/{slug}.md`

- 从目标主题生成 slug：kebab-case，取主题关键词 1-3 个（如"做一个待办清单 CLI" → `todo-cli`）
- 路径：`docs/plan/{slug}.md`
- 若 `docs/plan/{slug}.md` 已存在，追加序号（如 `todo-cli-2.md`），不覆盖
- 若 `docs/plan/` 目录不存在，Step 5 写入时创建（首次运行）

### Step 4: 写计划文件 + `ExitPlanMode` 提交审批

把计划全文写入 **Plan 模式指定的计划文件**（`~/.claude/plans/<id>.md`——Plan 模式内唯一可写产物，门控对计划文件放行），然后用 `ExitPlanMode` 提交审批。**计划全文即审批内容**，须完整包含：

- 各 `##` section（工作单元）及其 checklist 概要
- 依赖关系（如有）
- `## 成功标准` 要点
- 拟落盘路径：`docs/plan/{slug}.md`

用户要求调整 → 修订计划文件后重新提交 `ExitPlanMode`。

> 审批前不落盘任何 skill 产物（`docs/plan/` 也在批准后才写）。`AskUserQuestion` 可用于审批前的澄清点选，不替代 `ExitPlanMode` 审批。

### Step 5: 批准后落盘 `docs/plan/{slug}.md` + plan-lint 自查

`ExitPlanMode` 批准后（门控 hook 随审批自动复位；若写入仍被拦，跑 settings.json 里 hook-skill-gate 同款命令 + `--reset`）：把批准的计划内容写入 `docs/plan/{slug}.md`。**严格按下方格式模板**（与 plan-reader 契约逐项对齐）：

```markdown
# {计划标题：一句目标}

{可选：1-2 句背景/目标说明，非任务项}

## {工作单元 1：动词开头的可执行标题}
- [ ] 任务项 1（具体到可验证）
- [ ] 任务项 2
- [ ] [acceptance] 验收项（量化标准）
- [ ] [acceptance] 命令可验证的验收项（如"单测全绿"）[verify: npm test]

## {工作单元 2}
依赖 {单元1的WP编号或"先完成 {工作单元 1}"}
- [ ] 任务项 1
- [ ] [unit] 单测项

## {工作单元 N}
- [ ] ...

## 成功标准
- 全部工作单元 checklist 通过
- {量化达成标准，如"CLI 能本地运行、命令全部可用、数据持久化到文件"}
- {量化达成标准，如"npm test 全绿"}
```

> 模板要点（与契约逐项对应）：
> - 每个工作单元是 `##` section，标题动词开头（"实现 X" / "创建 Y" / "添加 Z"）
> - section 内必须有 `- [ ]` 任务项（否则不可执行）
> - 验收/单测/集成项用 `[category]` 前缀分类
> - **可命令验证的验收项默认带 `[verify: 命令]` 尾标**（跑命令看退出码，零 token 客观判定）；无法命令化的项括注原因，才留 LLM 判断
> - 依赖写在 section body 开头（`依赖 WP-N` / `depends on WP-N` / `先完成 X`）
> - **必须有 `## 成功标准` section**

落盘后**实跑自查**（只读命令）：

```bash
doukui plan-lint docs/plan/{slug}.md
```

- exit 0：摘要列出工作单元 / 拓扑序 / 成功标准 / verify 覆盖率 → 进 Step 6
- exit 1：按输出的 `wpIds-empty` / `successCriteria-empty` / `cyclic-dependency` / `plan-*` 原因**回 Step 2 修订**，重写后重跑
- 命令被权限拦截：按 Step 2 回退要点四条人工自查

### Step 6: 输出简洁报告 → 停止

plan-lint 通过后，输出简洁报告并**停止**（不进入执行）：

```
✅ 已生成计划：docs/plan/{slug}.md

工作单元：N 个（{单元标题列表}）
依赖关系：{有/无}
成功标准：{概要}

下一步（交给 agentic-loop 自闭环执行）：
  /skill-agentic-loop docs/plan/{slug}.md

或手动执行某个工作单元：
  /skill-agent-dispatcher {对应 WP}
```

> **到此停止**。不执行计划、不拆 WP 文档、不调用 dispatcher。执行是 `skill-agentic-loop` 的职责。

---

## Forbidden（边界，违反即违规）

- ❌ **写代码**：本 skill 只产出计划 markdown，绝不 Write/Edit 代码文件
- ❌ **创建 `docs/wp/` 工作包文档**：那是 `skill-task-creator` 的产出，格式不同（工作包文档 ≠ plan-reader 可读的计划）
- ❌ **调用 `skill-agent-dispatcher`**：执行不是本 skill 的事，让用户自己触发 `/skill-agentic-loop`
- ❌ **跳过 plan-reader 契约**：不按 `##` + `- [ ]` + `## 成功标准` 结构产出，导致下游 loop 无法解析
- ❌ **生成循环依赖**：A→B→A 之类，plan-reader 会抛 `PLAN_CYCLIC_DEPENDENCY`
- ❌ **section 内无任务项**：只有文字描述的 section 会被 plan-reader 判"不可执行"过滤掉
- ❌ **缺 `## 成功标准`**：导致 `goal.successCriteria` 为空，达成判定无依据

---

## 输出路径约定

- 目录：`docs/plan/`（首次运行需创建）
- 文件名：`{主题-slug}.md`（kebab-case，1-3 个关键词）
- 同名冲突：追加序号 `{slug}-2.md`，不覆盖
- 不写 git（`docs/` 被 `.gitignore` 排除是预期行为，产物落盘即生效）

---

## Integration with Other Skills

| Skill | 集成点 | 本 skill 中的角色 |
|-------|--------|------------------|
| `plan-reader` | 契约基准 | 本 skill 产出的计划必须能被 `parsePlanToGoal()` 解析出非空 `goal.wpIds` 无 error（Step 2 红线） |
| `skill-agentic-loop` | 下游消费方 | 本 skill 产出的 `docs/plan/{slug}.md` 由其 Step 0 路径 A 读取（路径优先级：参数路径 > `.claude/plan.md` > docs/plan 扫描） |
| `skill-task-creator` | 边界区分 | 它产出 `docs/wp/WP-XXX.md`（工作包文档，给 dispatcher）；本 skill 产出计划（给 agentic-loop）。格式不可互换 |
| `skill-agent-dispatcher` | 不集成 | 本 skill 不调用它；用户在 Step 6 报告里自行决定是否触发执行 |

---

## Important

1. **只生成计划** — 产出 `docs/plan/{slug}.md`，不写代码、不拆 WP 文档、不调 dispatcher。
2. **格式必须对齐 plan-reader 契约** — `##` section（内含 `- [ ]` 任务项）+ 依赖声明 + `## 成功标准`；无循环依赖。这是本 skill 的核心价值，违反即产出不可用。
3. **触发即进 Plan 模式** — `plan_mode_required: true`；审批（`ExitPlanMode`）前只写计划文件，批准后才落盘 `docs/plan/`。
4. **与 skill-task-creator 边界清晰** — 计划（plan，给 agentic-loop）≠ 工作包文档（WP doc，给 dispatcher）。
5. **下一步交给用户** — 报告末尾给出 `/skill-agentic-loop docs/plan/{slug}.md` 调用指令，由用户决定是否执行。

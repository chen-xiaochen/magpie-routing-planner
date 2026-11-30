---
name: skill-checklist
description: "Use when user says \"运行检查\", \"执行清单\", \"检查清单\", or after completing a work package to verify quality"
---

<!-- CONTEXT-CONFIG
max_tokens: 200000
safety_margin: 40000
chunk_lines: 500
strategy: auto
thresholds: small=200, medium=800, large=2000
CONTEXT-CONFIG -->

# Checklist

对象是工作包**自带的 checklist**（plan 派生项）：verify 项实跑命令，manual 项 Lead 判，末尾输出机器可读结果。

## When to Use
- 用户说 "运行检查" / "执行清单" / "检查清单"
- 每个工作包完成后（loop Act 后 / dispatcher 单 WP 完成后）

## Flow
1. **取 checklist**：plan 中该 WP 的 `- [ ]` 任务项（plan-reader 产出 `checklist[{id, category, item, verify}]`）；无 plan 文件时取 WP 文档「验收标准」逐条编号为 manual 项
2. **verify 项实跑**：`doukui verify <planFilePath> --wp {wpId}`，退出码 0 = 全过 / 1 = 有失败 / 2 = 无 verify 项。verify 项以退出码为准（命令失败即 fail，不凭 Teamee 自述放行；不可执行/超时记环境 fail）
3. **manual 项 Lead 判**：无 `[verify: command]` 尾标的项由 Lead 逐条核验（读产物/跑测试），给出 passed 与失败 reason
4. **合并输出**：`passed = verify 全过 && manual 全过`，按下文契约输出报告
5. 未通过 → 不自行修复，交回调用方（retry / 重派发）重验

## Report Template

人类可读表格（工作包 / 检查时间 / verify 与 manual 通过数 / 未通过项 / 建议）后**追加** `json:machine-readable` fenced block——供 agentic loop Reflect 层程序化消费（`doukui verify` 输出末尾自带同形状块），与表格**并存**。字段规范详见 `docs/design/agentic-loop-design.md` §5.4：

| 字段 | 类型 | 说明 |
|------|------|------|
| `wpId` | string | 受检工作包 ID |
| `checkedAt` | string | ISO 8601 检查时间 |
| `passed` | boolean | 全部通过才 `true`（与表格"状态"一致） |
| `summary` | object | `{ total, passed, failed }` 总数统计 |
| `categories[].name` | string | 类别名（verify / manual，或 plan 项的 category） |
| `categories[].passed` | boolean | 该类全过才 `true` |
| `categories[].items[].id` | string | **稳定 ID**（见下方规则） |
| `categories[].items[].reason` | string? | 失败原因（仅 failed 项必填） |
| `failedItems` | array | 扁平失败项列表，loop `failingDrivers` 直接映射 |

**🔴 `item.id` 跨轮稳定性规则（发散检测前提）**：
- id 由 plan-reader 生成（`{wpId-slug}-{序号}`）；同一检查项跨多轮 Report **必须用同一个 id**
- **禁止**使用行号、时间戳、随机串或每次重新编号——否则 Agentic Loop 的发散检测（"同一失败项反复失败"）无法跨轮比对
- 序号一经分配不再变更；新增检查项追加新序号，不重排已有项

## Important
- 每个工作包完成后必须执行此检查
- verify 项零 LLM 判断，以 `doukui verify` 退出码为准；manual 项才 Lead 判
- 未通过时交回调用方修复后重验

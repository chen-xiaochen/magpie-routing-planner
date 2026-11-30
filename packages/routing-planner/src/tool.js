// 工具 plan_rules：agent 调的入口，和服务层（页面路径）走同一个 runPlan。
// magpie 给工具 55 秒硬上限，超时直接报错，所以 deadlineMs 50000、规划模型最多 35000。
// args 用 JSON Schema（零依赖，不引 zod），magpie 会按它校验入参再调 execute。
import { runPlan } from "./plan.js"

// 规则一行：条件 → 主模型 → 替补。条件取规划字段里可读的部分。
const fmtRule = (r) => {
  const cond = []
  if (r.intent) cond.push(`意图「${r.intent}」`)
  if (r.compact) cond.push("压缩")
  if (r.images) cond.push("带图")
  if (r.tokens) cond.push(`长度≥${r.tokens}`)
  if (r.useEffort) cond.push(`思考强度 ${r.useEffort}`)
  const target = [r.use, ...(r.more || [])].join(" → ")
  return (cond.length ? `${cond.join("，")} → ` : "") + target
}

// runPlan 的结果 → 给 agent 看的文本。失败时说明原因（validate/timeout/verify 各有话术）。
export const formatPlanResult = (r) => {
  if (!r?.ok) {
    if (r?.stage === "validate") {
      return `规划没通过校验，什么都没写，分组保持原样：\n${(r.errors || []).map((e) => `- ${e}`).join("\n")}`
    }
    return `规划失败（${r?.stage || "未知"}）：${r?.reason || "没有返回原因"}`
  }
  const lines = [
    `已写回分组规则（规划模型 ${r.planner}）。`,
    "",
    `新规则 ${r.rules.length} 条：`,
    ...r.rules.map((x) => `- ${fmtRule(x)}`),
    "",
    r.diff.length ? `和上一版的差别：\n${r.diff.map((d) => `- ${d}`).join("\n")}` : "和上一版的差别：无",
    "",
    `备份：${r.backupPath}`,
    "恢复上一版：页面上点「恢复上一版」，或把备份文件的内容经 magpie group import - --over <分组> 导回去。",
  ]
  if (r.notes?.length) lines.push("", "规划模型说明：", ...r.notes.map((n) => `- ${n}`))
  return lines.join("\n")
}

export const buildTool = () => ({
  description:
    "用规划模型重排 magpie 路由组的规则：读分组现状和真实用量数据，生成新的意图/压缩/长度/带图规则并写回，写回前自动备份。不合法或超时就什么都不写，分组保持原样。",
  args: {
    type: "object",
    properties: {
      group: { type: "string", description: "分组 id，magpie groups 输出里 group/<id> 的 <id>" },
      request: { type: "string", description: "对规则的需求，一句话，可省略" },
      planner: { type: "string", description: "规划模型 id，可省略，默认用设置里的" },
    },
    required: ["group"],
  },
  execute: async (args, ctx) =>
    formatPlanResult(
      await runPlan({
        group: args.group,
        request: typeof args.request === "string" ? args.request : "",
        planner: typeof args.planner === "string" && args.planner !== "" ? args.planner : undefined,
        directory: ctx.directory,
        deadlineMs: 50000,
        plannerMaxMs: 35000,
      }),
    ),
})

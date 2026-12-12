// [unit] tool.js：结果文本——失败带过程日志路径尾行，成功不带。
import { test } from "node:test"
import assert from "node:assert/strict"
import { formatPlanResult, formatApplyResult } from "../src/tool.js"

test("校验失败文本：错误逐行列出，尾行带过程日志路径", () => {
  const text = formatPlanResult({
    ok: false,
    stage: "validate",
    errors: ["判断模型「x/y」不在已知模型或分组里"],
    logPath: "C:/cfg/routing-planner/log.txt",
  })
  assert.ok(text.includes("规划没通过校验"))
  assert.ok(text.includes("不在已知模型"))
  assert.ok(text.includes("过程日志：C:/cfg/routing-planner/log.txt"))
})

test("reason 形态的失败也带 logPath；没 logPath 不加尾行；成功文本不带", () => {
  const t1 = formatApplyResult({ ok: false, stage: "verify", reason: "magpie 拒收这份方案", logPath: "C:/cfg/routing-planner/log.txt" })
  assert.ok(t1.includes("过程日志：C:/cfg/routing-planner/log.txt"))
  const t2 = formatPlanResult({ ok: false, stage: "timeout", reason: "超时" })
  assert.ok(!t2.includes("过程日志"), "没 logPath 就不加")
  const t3 = formatPlanResult({ ok: true, rules: [], diff: [], retainedCount: 0, group: "g", logPath: "C:/cfg/routing-planner/log.txt" })
  assert.ok(!t3.includes("过程日志"), "成功不提日志")
})

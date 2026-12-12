// [unit] prompt.js：提示词拼得全（成员表、备注、当前/备份规则、需求、规则词汇与限制），回包解析容错。
import { test } from "node:test"
import assert from "node:assert/strict"
import { buildPlannerMessages, parsePlannerOutput } from "../src/prompt.js"

const member = {
  id: "zcode/GLM-5.3-Flash-Trial",
  subscription: true,
  pricing: null,
  contextWindow: 128000,
  image: false,
  calls: 1500,
  errorRate: 0.01,
  avgTtftMs: 7000,
  outTokensPerSec: 57,
  reasoningShare: 0,
  quotaWindows: [{ name: "5 hours", used: 95, resetsAt: "2026-11-29T19:58:35Z" }],
}

test("buildPlannerMessages：system 有规则词汇、限制和输出格式；user 有成员表、备注、当前/备份规则、需求", () => {
  const msgs = buildPlannerMessages({
    table: [member],
    notes: [{ model: "zcode/GLM-5.4", note: "会过度思考：规则里限 low" }],
    currentRules: [{ use: "zcode/GLM-5.3", more: ["zcode/GLM-5.3-Flash"] }],
    backupRules: [{ use: "old/m", more: ["old2/m"] }],
    request: "探索类多给 Flash",
    memberIds: ["zcode/GLM-5.3-Flash-Trial", "zcode/GLM-5.3"],
  })
  assert.equal(msgs.length, 2)
  assert.equal(msgs[0].role, "system")
  const sys = msgs[0].content
  for (const s of ["use", "more", "intent", "compact", "tokens", "images", "useEffort", "20 条", "6 个", "200 字符", "替补", "classifier", "useEffort 压低", "订阅内含"]) {
    assert.ok(sys.includes(s), `system 缺 ${s}`)
  }
  const user = msgs[1].content
  for (const s of [
    "zcode/GLM-5.3-Flash-Trial",
    "zcode/GLM-5.3-Flash-Trial、zcode/GLM-5.3", // 可用成员 id 清单
    "订阅内含，无目录价",
    "上下文 128000",
    "不能看图",
    "调用 1500 次",
    "zcode/GLM-5.4：会过度思考：规则里限 low",
    "old/m", // 上一版规则
    "上一版规则",
    "探索类多给 Flash",
  ]) {
    assert.ok(user.includes(s), `user 缺 ${s}`)
  }
  // 瞬时信号不进规划输入：规则长期生效，几小时就恢复的额度窗口和错误率会被当成降档理由
  for (const s of ["错误率", "首字", "额度窗口", "5 hours"]) assert.ok(!user.includes(s), `user 不该有 ${s}`)
  for (const s of ["规则是长期生效的", "至少带一个条件", "请求长度达到这个数才命中"]) assert.ok(sys.includes(s), `system 缺 ${s}`)
})

test("buildPlannerMessages：按 token 计费带目录价，没备份写「没有备份」，需求为空写明", () => {
  const msgs = buildPlannerMessages({
    table: [{ ...member, pricing: { prompt: "0.0000006", completion: "0.0000022" }, image: true }],
    notes: [],
    currentRules: [],
    backupRules: null,
    request: "  ",
    memberIds: ["zcode/GLM-5.3-Flash-Trial"],
  })
  const user = msgs[1].content
  assert.ok(user.includes("prompt 0.0000006 / completion 0.0000022"))
  assert.ok(user.includes("能看图"))
  assert.ok(user.includes("没有备份"))
  assert.ok(user.includes("（无，按成员现状排）"))
  assert.ok(user.includes("（无）")) // 备注为空
})

test("parsePlannerOutput：剥 ```json 围栏和围栏外的文字", () => {
  const plan = { classifier: "group/free", rules: [{ use: "a/m", more: ["b/m"] }], notes: ["说明"] }
  assert.deepEqual(parsePlannerOutput("```json\n" + JSON.stringify(plan, null, 2) + "\n```"), plan)
  assert.deepEqual(parsePlannerOutput(`好的，方案如下：${JSON.stringify(plan)} 以上。`), plan)
})

test("parsePlannerOutput：content 为 null 或空抛「没回有效内容」；缺 rules 数组抛错；notes 过滤非字符串", () => {
  assert.throws(() => parsePlannerOutput(null), /没回有效内容/)
  assert.throws(() => parsePlannerOutput("   "), /没回有效内容/)
  assert.throws(() => parsePlannerOutput("只有文字没有 JSON"), /没找到 JSON/)
  assert.throws(() => parsePlannerOutput('{"classifier":"group/free"}'), /rules/)
  const r = parsePlannerOutput('{"rules":[{"use":"a/m"}],"notes":["ok",42,null,""]}')
  assert.deepEqual(r.notes, ["ok"])
  assert.equal(r.classifier, undefined)
})

test("noFallback 备注渲染成硬性要求写进 user 消息", () => {
  const msgs = buildPlannerMessages({
    table: [],
    notes: [{ model: "zcode/GLM-5.4:low+high+max", note: "会过度思考", noFallback: true }],
    currentRules: [],
    memberIds: ["zcode/GLM-5.4:low+high+max"],
  })
  const user = msgs.find((m) => m.role === "user").content
  assert.match(user, /【硬性要求】/)
  assert.match(user, /不得把它放进任何规则的替补/)
})

test("判断模型候选清单进 user 消息；system 限定只能从清单里逐字选", () => {
  const msgs = buildPlannerMessages({
    table: [],
    notes: [],
    currentRules: [],
    memberIds: ["zcode/GLM-5.3-Flash-Trial", "zcode/GLM-5.3"],
    classifierCandidates: ["group/free", "zcode/GLM-5.3-Flash-Trial", "zcode/GLM-5.3", "group/zz"],
  })
  const user = msgs.find((m) => m.role === "user").content
  assert.ok(user.includes("【判断模型候选】"))
  for (const c of ["zcode/GLM-5.3-Flash-Trial", "zcode/GLM-5.3", "group/free", "group/zz"]) {
    assert.ok(user.includes(c), `候选清单缺 ${c}`)
  }
  assert.ok(msgs[0].content.includes("只能从【判断模型候选】清单里逐字选"))
})

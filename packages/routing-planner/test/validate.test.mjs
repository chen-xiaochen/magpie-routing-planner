// [unit] 校验：各类非法计划被拒并列出原因，合法计划通过。
import { test } from "node:test"
import assert from "node:assert/strict"
import { validatePlan } from "../src/rules.js"

const memberIds = ["zcode/GLM-5.4:low+high+max", "zcode/GLM-5.3", "zcode/GLM-5.3-Flash-Trial", "zcode/GLM-5.3-Flash"]
const knownModelIds = ["zcode/GLM-5.3", "group/free", "group/zcodegroup"]
const ctx = { memberIds, knownModelIds, hasClassifier: false }

test("非成员 id 被拒", () => {
  const r = validatePlan({ rules: [{ use: "zcode/nope", more: ["zcode/GLM-5.3"] }] }, ctx)
  assert.equal(r.ok, false)
  assert.ok(r.errors.some((e) => e.includes("zcode/nope") && e.includes("成员 id")))
  const r2 = validatePlan({ rules: [{ use: "zcode/GLM-5.3", more: ["zcode/ghost"] }] }, ctx)
  assert.ok(r2.errors.some((e) => e.includes("zcode/ghost")))
})

test("只有一个成员的规则被拒", () => {
  const r = validatePlan({ rules: [{ use: "zcode/GLM-5.3" }] }, ctx)
  assert.equal(r.ok, false)
  assert.ok(r.errors.some((e) => e.includes("至少要一个主模型加一个替补")))
  // 主模型和替补重复也只有一个成员
  const r2 = validatePlan({ rules: [{ use: "zcode/GLM-5.3", more: ["zcode/GLM-5.3"] }] }, ctx)
  assert.equal(r2.ok, false)
})

test("白名单外的字段被拒", () => {
  const r = validatePlan({ rules: [{ use: "zcode/GLM-5.3", more: ["zcode/GLM-5.3-Flash"], pause: true }] }, ctx)
  assert.equal(r.ok, false)
  assert.ok(r.errors.some((e) => e.includes("pause")))
})

test("没有任何条件的规则被拒（magpie 会拒收这种规则）", () => {
  const r = validatePlan({ rules: [{ use: "zcode/GLM-5.3", more: ["zcode/GLM-5.3-Flash"] }] }, ctx)
  assert.equal(r.ok, false)
  assert.ok(r.errors.some((e) => e.includes("没有任何条件")))
})

test("没有判断模型的意图规则被拒；classifier 不在已知模型里也被拒", () => {
  const rule = { use: "zcode/GLM-5.3", more: ["zcode/GLM-5.3-Flash"], intent: "an easy task" }
  const r = validatePlan({ rules: [rule] }, ctx)
  assert.equal(r.ok, false)
  assert.ok(r.errors.some((e) => e.includes("判断模型")))
  // 分组原来有 classifier 就行
  assert.equal(validatePlan({ rules: [rule] }, { ...ctx, hasClassifier: true }).ok, true)
  // 计划给了不认识的 classifier
  const r3 = validatePlan({ rules: [rule], classifier: "group/ghost" }, { ...ctx, hasClassifier: true })
  assert.equal(r3.ok, false)
  assert.ok(r3.errors.some((e) => e.includes("group/ghost")))
  // 计划给了认识的 classifier
  assert.equal(validatePlan({ rules: [rule], classifier: "group/free" }, ctx).ok, true)
})

test("超过 20 条规则或 6 个意图被拒", () => {
  const many = Array.from({ length: 21 }, (_, i) => ({ use: "zcode/GLM-5.3", more: ["zcode/GLM-5.3-Flash"] }))
  const r = validatePlan({ rules: many }, ctx)
  assert.equal(r.ok, false)
  assert.ok(r.errors.some((e) => e.includes("超过上限 20 条")))
  const intents = Array.from({ length: 7 }, (_, i) => ({
    use: "zcode/GLM-5.3",
    more: ["zcode/GLM-5.3-Flash"],
    intent: `intent ${i}`,
  }))
  const r2 = validatePlan({ rules: intents }, { ...ctx, hasClassifier: true })
  assert.equal(r2.ok, false)
  assert.ok(r2.errors.some((e) => e.includes("意图")))
})

test("useEffort、tokens、intent 的取值校验", () => {
  const bad = { use: "zcode/GLM-5.3", more: ["zcode/GLM-5.3-Flash"], useEffort: "ultra", tokens: -1, intent: "" }
  const r = validatePlan({ rules: [bad] }, ctx)
  assert.equal(r.ok, false)
  assert.ok(r.errors.some((e) => e.includes("useEffort")))
  assert.ok(r.errors.some((e) => e.includes("tokens")))
  assert.ok(r.errors.some((e) => e.includes("intent")))
  const longIntent = { use: "zcode/GLM-5.3", more: ["zcode/GLM-5.3-Flash"], intent: "x".repeat(201) }
  assert.ok(validatePlan({ rules: [longIntent] }, ctx).errors.some((e) => e.includes("200 字符")))
})

test("分组成员不足两个直接拒绝，不调模型", () => {
  const r = validatePlan({ rules: [] }, { ...ctx, memberIds: ["zcode/GLM-5.3"] })
  assert.equal(r.ok, false)
  assert.ok(r.errors[0].includes("成员不足两个"))
})

test("合法计划通过，normalized 只留白名单字段", () => {
  const plan = {
    classifier: "group/free",
    rules: [
      { use: "zcode/GLM-5.4:low+high+max", more: ["zcode/GLM-5.3"], useEffort: "low", intent: "a hard task" },
      { use: "zcode/GLM-5.3-Flash-Trial", more: ["zcode/GLM-5.3-Flash"], compact: true },
    ],
  }
  const r = validatePlan(plan, ctx)
  assert.equal(r.ok, true)
  assert.deepEqual(r.normalized.rules[0], { use: "zcode/GLM-5.4:low+high+max", more: ["zcode/GLM-5.3"], useEffort: "low", intent: "a hard task" })
  assert.equal(r.normalized.classifier, "group/free")
  // 空计划拒
  assert.equal(validatePlan({ rules: [] }, ctx).ok, false)
  assert.equal(validatePlan(null, ctx).ok, false)
})

test("被备注声明不进替补的模型不得出现在替补里；当主模型可以", () => {
  const nofbCtx = { ...ctx, noFallbackIds: ["zcode/GLM-5.4:low+high+max"] }
  const r = validatePlan({ rules: [{ use: "zcode/GLM-5.3", more: ["zcode/GLM-5.4:low+high+max"] }] }, nofbCtx)
  assert.equal(r.ok, false)
  assert.ok(r.errors.some((e) => e.includes("不进替补") && e.includes("zcode/GLM-5.4:low+high+max")))
  // 当主模型没问题（备注限的是替补位）
  const okPlan = { rules: [{ use: "zcode/GLM-5.4:low+high+max", more: ["zcode/GLM-5.3"], useEffort: "low", images: true }] }
  assert.equal(validatePlan(okPlan, nofbCtx).ok, true)
})

test("判断模型写成带档位后缀的成员 id 也认，归一成不带后缀的模型 id", () => {
  const rule = { use: "zcode/GLM-5.4:low+high+max", more: ["zcode/GLM-5.3-Flash"], intent: "an easy task" }
  const r = validatePlan({ rules: [rule], classifier: "zcode/GLM-5.3:high" }, ctx)
  assert.equal(r.ok, true)
  assert.equal(r.normalized.classifier, "zcode/GLM-5.3")
  // 去掉后缀也不认识才算不认识
  const r2 = validatePlan({ rules: [rule], classifier: "zcode/ghost:low" }, ctx)
  assert.equal(r2.ok, false)
  assert.ok(r2.errors.some((e) => e.includes("zcode/ghost:low")))
})

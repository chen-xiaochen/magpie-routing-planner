// [unit] 规则分类：规划字段全落白名单内算规划规则，带保留字段算保留规则。
import { test } from "node:test"
import assert from "node:assert/strict"
import { isPlannedRule, splitRules } from "../src/rules.js"

test("只带规划字段的规则算规划规则", () => {
  assert.equal(isPlannedRule({ use: "zcode/GLM-5.3" }), true)
  assert.equal(isPlannedRule({ use: "zcode/GLM-5.3", more: ["zcode/GLM-5.3-Flash"], compact: true }), true)
  assert.equal(isPlannedRule({ use: "zcode/GLM-5.4:low+high+max", useEffort: "low", intent: "a hard task" }), true)
  assert.equal(isPlannedRule({ use: "zcode/GLM-5.3", tokens: 4096 }), true)
  assert.equal(isPlannedRule({ use: "zcode/GLM-5.3", images: true }), true)
  // 全部规划字段一起出现
  assert.equal(
    isPlannedRule({ use: "a/m", more: ["b/m"], intent: "x", compact: true, tokens: 100, images: true, useEffort: "low" }),
    true,
  )
})

test("带保留字段任一个的算保留规则", () => {
  assert.equal(isPlannedRule({ use: "a/m", pause: true }), false)
  assert.equal(isPlannedRule({ use: "a/m", effort: "low" }), false)
  assert.equal(isPlannedRule({ use: "a/m", agents: ["plan"] }), false)
  assert.equal(isPlannedRule({ use: "a/m", time: { from: "09:00", to: "18:00" } }), false)
  assert.equal(isPlannedRule({ use: "a/m", where: [{ field: "input.tokens", op: "gt", value: 1000 }] }), false)
})

test("规划字段和保留字段混在一起算保留规则；不认识的字段也算保留规则", () => {
  assert.equal(isPlannedRule({ use: "a/m", more: ["b/m"], pause: true }), false)
  assert.equal(isPlannedRule({ use: "a/m", something: 1 }), false)
  assert.equal(isPlannedRule(null), false)
  assert.equal(isPlannedRule("use"), false)
})

test("splitRules 两组都保持原相对顺序", () => {
  const rules = [
    { use: "a/m", time: { from: "09:00", to: "10:00" } },
    { use: "a/m", compact: true },
    { use: "b/m", pause: true },
    { use: "c/m", more: ["a/m"], intent: "x" },
    { use: "d/m", agents: ["plan"] },
    { use: "e/m", tokens: 100 },
  ]
  const { retained, planned } = splitRules(rules)
  assert.deepEqual(retained, [rules[0], rules[2], rules[4]])
  assert.deepEqual(planned, [rules[1], rules[3], rules[5]])
})

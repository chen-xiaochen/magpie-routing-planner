// [unit] 合并导出文档：保留规则在前且相对顺序不变，其余字段原样，入参不被改。
// 附 diffRules 和一个照真实 zcodegroup 导出形状做的往返用例。
import { test } from "node:test"
import assert from "node:assert/strict"
import { mergeGroupDoc, diffRules, splitRules } from "../src/rules.js"
import { docWithRetained } from "./fixtures.mjs"

test("保留规则在前且相对顺序不变，规划规则排在后面；其余字段原样；入参不被改", () => {
  const before = JSON.parse(JSON.stringify(docWithRetained))
  const planned = [
    { use: "zcode/GLM-5.3-Flash-Trial", more: ["zcode/GLM-5.3-Flash"], intent: "an easy task" },
    { use: "zcode/GLM-5.4:low+high+max", more: ["zcode/GLM-5.3"], useEffort: "low", intent: "a hard task" },
  ]
  const doc = mergeGroupDoc(docWithRetained, { plannedRules: planned, classifier: "group/zcodegroup" })
  // 保留规则在前，原相对顺序
  const { retained } = splitRules(docWithRetained.group.rules)
  assert.deepEqual(doc.group.rules.slice(0, retained.length), retained)
  assert.deepEqual(doc.group.rules.slice(retained.length), planned)
  // 成员、路由、note、classifierMore、intentSure、classifyPrompt 原样
  assert.deepEqual(doc.group.members, docWithRetained.group.members)
  assert.equal(doc.group.routing, docWithRetained.group.routing)
  assert.equal(doc.group.note, docWithRetained.group.note)
  assert.deepEqual(doc.group.classifierMore, docWithRetained.group.classifierMore)
  assert.equal(doc.group.intentSure, docWithRetained.group.intentSure)
  assert.equal(doc.group.classifyPrompt, docWithRetained.group.classifyPrompt)
  assert.equal(doc.magpie, docWithRetained.magpie)
  assert.equal(doc.version, docWithRetained.version)
  // classifier 换了
  assert.equal(doc.group.classifier, "group/zcodegroup")
  // 入参原样
  assert.deepEqual(docWithRetained, before)
})

test("classifier 不传就保留原值", () => {
  const doc = mergeGroupDoc(docWithRetained, { plannedRules: [{ use: "zcode/GLM-5.3", more: ["zcode/GLM-5.3-Flash"] }] })
  assert.equal(doc.group.classifier, docWithRetained.group.classifier)
})

test("没有保留规则时全部换掉；分组没有 rules 时也能合并", () => {
  const doc = { magpie: "routing-group", version: 1, group: { id: "g", members: ["a/m", "b/m"] } }
  const merged = mergeGroupDoc(doc, { plannedRules: [{ use: "a/m", more: ["b/m"] }] })
  assert.deepEqual(merged.group.rules, [{ use: "a/m", more: ["b/m"] }])
})

test("diffRules：新增、删除、改动各一条", () => {
  const before = [
    { use: "a/m", more: ["b/m"], compact: true },
    { use: "b/m", intent: "an easy task" },
    { use: "c/m", more: ["a/m"] },
  ]
  const after = [
    { use: "a/m", more: ["b/m"], compact: true, tokens: 4096 },
    { use: "b/m", intent: "an easy task" },
    { use: "d/m", more: ["c/m"] },
  ]
  const changes = diffRules(before, after)
  // 压缩规则多了一个长度条件：算换了一条规则（删旧增新），条件变了就是另一条规则
  assert.equal(changes.length, 4)
  assert.ok(changes.some((c) => c.startsWith("新增：") && c.includes("d/m")))
  assert.ok(changes.some((c) => c.startsWith("删除：") && c.includes("c/m")))
  assert.ok(changes.includes("删除：a/m · 压缩"))
  assert.ok(changes.includes("新增：a/m · 压缩，长度≥4096"))
  // 没变就没有输出
  assert.deepEqual(diffRules(before, before), [])
  // 条件没变、只有替补变了才算改动
  assert.deepEqual(diffRules(before, [{ ...before[0], more: ["x/m"] }, before[1], before[2]]), ["改动：a/m · 压缩"])
})

test("往返：合并后的文档结构和原导出一致，字段集合不变，能被 import 接受的形状", () => {
  const planned = [
    { use: "zcode/GLM-5.3", more: ["zcode/GLM-5.4:low+high+max"], intent: "a medium task: editing code in one or two files" },
    { use: "zcode/GLM-5.3-Flash-Trial", more: ["zcode/GLM-5.3-Flash"], intent: "an exploration task" },
  ]
  const merged = mergeGroupDoc(docWithRetained, { plannedRules: planned })
  // 顶层和 group 的键集合不变（import 往返保真的前提）
  assert.deepEqual(Object.keys(merged).sort(), Object.keys(docWithRetained).sort())
  assert.deepEqual(Object.keys(merged.group).sort(), Object.keys(docWithRetained.group).sort())
  // 每条规则的字段都落在已知字段里（magpie 导入认识的形状）
  for (const rule of merged.group.rules) {
    for (const f of Object.keys(rule)) {
      assert.ok(
        ["use", "more", "intent", "compact", "tokens", "images", "useEffort", "pause", "effort", "agents", "time", "where"].includes(f),
        `规则出现未知字段 ${f}`,
      )
    }
    assert.equal(typeof rule.use, "string")
    // 每条规则指向的成员都在分组成员里（magpie 会悄悄丢掉指向非成员的规则）
    for (const id of [rule.use, ...(rule.more || [])]) assert.ok(docWithRetained.group.members.includes(id), `非成员 id ${id}`)
  }
  // JSON 序列化再回来等于自身（写入 stdin 的就是这段 JSON）
  assert.deepEqual(JSON.parse(JSON.stringify(merged)), merged)
})

test("diffRules：同一个模型的不同条件算不同规则，摘要把条件写全", () => {
  const before = [{ use: "a/m", more: ["b/m"] }]
  const after = [
    { use: "a/m", more: ["b/m"], compact: true },
    { use: "a/m", more: ["b/m"], images: true },
    { use: "a/m", more: ["b/m"], tokens: 200000 },
  ]
  const changes = diffRules(before, after)
  assert.equal(changes.length, 4, "新增三条 + 删除一条")
  assert.ok(changes.some((c) => c.startsWith("新增：a/m · 长度≥200000")))
  // 只有替补变了算改动
  assert.deepEqual(diffRules([{ use: "a/m", compact: true }], [{ use: "a/m", more: ["b/m"], compact: true }]), [
    "改动：a/m · 压缩",
  ])
})

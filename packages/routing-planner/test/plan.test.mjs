// [unit] 流程：非法内容不写、写回前超时不写、复核不一致恢复备份、合法结果按「保留在前、规划在后」写回。
// 规划模型、magpie 命令全用假实现，不碰真实 magpie 和真实文件系统（备份/设置另有 apply/settings 测试）。
import { test } from "node:test"
import assert from "node:assert/strict"
import { runPlan } from "../src/plan.js"
import { buildMembersTable } from "../src/collect.js"
import { groupDoc, usage, models, quotas } from "./fixtures.mjs"

const GROUP = "zcodegroup"
const PLANNER_DEFAULT = "zcode/GLM-5.3-Flash-Trial"
const GOOD_PLAN = {
  classifier: "group/free",
  rules: [
    { use: "zcode/GLM-5.3-Flash-Trial", more: ["zcode/GLM-5.3-Flash"], compact: true },
    { use: "zcode/GLM-5.3", more: ["zcode/GLM-5.3-Flash-Trial"], intent: "easy tasks: short answers" },
  ],
  notes: ["已按成员现状重排"],
}

const makeCtx = () => ({
  groupDoc,
  addr: "127.0.0.1:3425",
  usage,
  models,
  quotas,
  members: buildMembersTable({ groupDoc, usage, models, quotas }),
})

// 假 magpie 命令：groups 给分组记号；share 按当前状态回；import 记录并更新状态。
function fakeMagpie({ exported = JSON.stringify(groupDoc), afterImport = null } = {}) {
  const calls = []
  const state = { exported }
  const run = async (args, opts = {}) => {
    calls.push({ args, input: opts.input })
    if (args[0] === "groups") return "free\n  group/free  2 models\n  group/zz  1 model\n"
    if (args[0] === "group" && args[1] === "share") return state.exported
    if (args[0] === "group" && args[1] === "import") {
      state.exported = afterImport ? afterImport() : opts.input
      return ""
    }
    throw new Error(`假 magpie 不认识：${args.join(" ")}`)
  }
  return { run, calls, state }
}

function makeDeps({ content, exported, afterImport, now } = {}) {
  const mag = fakeMagpie({ exported, afterImport })
  const chat = []
  const deps = {
    runMagpie: mag.run,
    loadContext: async () => makeCtx(),
    readSettings: async () => ({ planner: PLANNER_DEFAULT, notes: [] }),
    chatCompletion: async (args) => {
      chat.push(args)
      const c = Array.isArray(content) ? content[chat.length - 1] : content
      return { choices: [{ message: { content: c } }] }
    },
    saveBackup: async (_dir, _group, doc) => {
      mag.calls.push({ args: ["__saveBackup"], doc })
      return "C:/fake/backup.json"
    },
    latestBackup: async () => null,
  }
  if (now) deps.now = now
  return { deps, mag, chat }
}

const importsOf = (mag) => mag.calls.filter((c) => c.args[1] === "import")

test("规划合法：备份 → 写回（保留规则在前、规划规则在后、classifier 换新、其余字段原样）→ 复核过", async () => {
  const { deps, mag, chat } = makeDeps({ content: JSON.stringify(GOOD_PLAN) })
  const r = await runPlan({ group: GROUP, directory: "C:/x", deadlineMs: 50000, planner: "zcode/GLM-5.4", deps })
  assert.equal(r.ok, true)
  assert.equal(r.applied, true)
  assert.equal(r.planner, "zcode/GLM-5.4")
  assert.equal(r.backupPath, "C:/fake/backup.json")
  assert.deepEqual(r.notes, GOOD_PLAN.notes)
  // 规划模型拿到的预算 = deadline - 10 秒写回保留，封顶 plannerMaxMs
  assert.equal(chat[0].model, "zcode/GLM-5.4")
  assert.ok(chat[0].timeoutMs <= 40000 && chat[0].timeoutMs > 30000) // deadline - 10 秒写回保留（真实时钟有毫秒抖动）
  // 备份的是写回前的分组文档
  const saved = mag.calls.find((c) => c.args[0] === "__saveBackup")
  assert.deepEqual(saved.doc, groupDoc)
  // 写回内容
  const imp = importsOf(mag)
  assert.equal(imp.length, 1)
  assert.deepEqual(imp[0].args, ["group", "import", "-", "--over", GROUP])
  const written = JSON.parse(imp[0].input)
  assert.equal(written.group.rules.length, 3)
  assert.deepEqual(written.group.rules[0], groupDoc.group.rules[0]) // 保留规则原样在前
  assert.deepEqual(written.group.rules[1], GOOD_PLAN.rules[0])
  assert.deepEqual(written.group.rules[2], GOOD_PLAN.rules[1])
  assert.equal(written.group.classifier, "group/free")
  // 成员、路由、note、classifierMore、intentSure、classifyPrompt 原样
  for (const f of ["members", "routing", "note", "classifierMore", "intentSure", "classifyPrompt"]) {
    assert.deepEqual(written.group[f], groupDoc.group[f], f)
  }
  // diff：第一条规划和夹具里现有规则逐字相同不算改动，只有意图规则一增一删
  assert.equal(r.diff.length, 2)
  assert.ok(r.diff.some((s) => s.startsWith("新增")))
  assert.ok(r.diff.some((s) => s.startsWith("删除")))
})

test("规划模型回非法内容：重试一次仍非法，什么都不写", async () => {
  const { deps, mag, chat } = makeDeps({ content: "我觉得用 GLM-5.4 就挺好，不用改规则。" })
  const r = await runPlan({ group: GROUP, directory: "C:/x", deadlineMs: 50000, deps })
  assert.equal(r.ok, false)
  assert.equal(r.stage, "validate")
  assert.ok(Array.isArray(r.errors) && r.errors.length > 0)
  assert.equal(chat.length, 2) // 带问题清单重试了一次
  assert.ok(chat[1].messages.at(-1).content.includes("没通过校验"))
  assert.equal(importsOf(mag).length, 0) // 什么都没写
})

test("校验不过重试一次后合法：正常写回", async () => {
  const { deps, mag, chat } = makeDeps({ content: ["先不回 JSON，说两句", JSON.stringify(GOOD_PLAN)] })
  const r = await runPlan({ group: GROUP, directory: "C:/x", deadlineMs: 50000, deps })
  assert.equal(r.ok, true)
  assert.equal(chat.length, 2)
  assert.equal(importsOf(mag).length, 1)
})

test("一开始剩余时间就不够：直接超时，模型都没调", async () => {
  const { deps, mag, chat } = makeDeps({ content: JSON.stringify(GOOD_PLAN) })
  const r = await runPlan({ group: GROUP, directory: "C:/x", deadlineMs: 8000, deps })
  assert.equal(r.ok, false)
  assert.equal(r.stage, "timeout")
  assert.ok(r.reason.includes(PLANNER_DEFAULT)) // 原因含规划模型名和等了多久
  assert.ok(r.reason.includes("秒"))
  assert.equal(chat.length, 0)
  assert.equal(importsOf(mag).length, 0)
})

test("写回前剩余不足 10 秒：不进写回，什么都没写（时钟走假）", async () => {
  let t = 0
  const { deps, mag, chat } = makeDeps({ content: JSON.stringify(GOOD_PLAN), now: () => t })
  deps.loadContext = async () => {
    t = 1000 // 取数花 1 秒
    return makeCtx()
  }
  const realChat = deps.chatCompletion
  deps.chatCompletion = async (args) => {
    t = 44000 // 规划模型把时间吃掉，规划完剩 6 秒
    return realChat(args)
  }
  const r = await runPlan({ group: GROUP, directory: "C:/x", deadlineMs: 50000, deps })
  assert.equal(r.ok, false)
  assert.equal(r.stage, "timeout")
  assert.ok(r.reason.includes("不足 10 秒"))
  assert.equal(chat.length, 1)
  assert.equal(chat[0].timeoutMs, 39000) // min(剩余 49000 - 10000, 100000)
  assert.equal(importsOf(mag).length, 0) // 什么都没写
})

test("写回后复核不一致：恢复写回前的备份并报错", async () => {
  const restored = []
  const { deps, mag } = makeDeps({
    content: JSON.stringify(GOOD_PLAN),
    exported: JSON.stringify(groupDoc),
    // magpie 收下之后导出的是另一个东西（模拟悄悄丢规则）
    afterImport: () => JSON.stringify({ magpie: "routing-group", version: 1, group: { id: GROUP, rules: [] } }),
  })
  deps.restoreBackup = async (_dir, group, doc) => restored.push({ group, doc })
  const r = await runPlan({ group: GROUP, directory: "C:/x", deadlineMs: 50000, deps })
  assert.equal(r.ok, false)
  assert.equal(r.stage, "verify")
  assert.equal(r.restored, true)
  assert.equal(importsOf(mag).length, 1) // 只写了一次，复核发现不一致
  assert.deepEqual(restored[0].doc, groupDoc) // 恢复的是写回前的文档
  assert.ok(r.reason.includes("恢复"))
})

test("成员不足两个：不调模型直接拒；planner 不传时用设置里的", async () => {
  const { deps, mag, chat } = makeDeps({ content: JSON.stringify(GOOD_PLAN) })
  deps.loadContext = async () => ({
    ...makeCtx(),
    groupDoc: { ...groupDoc, group: { ...groupDoc.group, members: ["zcode/GLM-5.3"] } },
  })
  const r = await runPlan({ group: GROUP, directory: "C:/x", deadlineMs: 50000, deps })
  assert.equal(r.ok, false)
  assert.equal(r.stage, "validate")
  assert.ok(r.errors[0].includes("成员不足两个"))
  assert.equal(chat.length, 0)

  // 默认规划模型从设置来
  const { deps: deps2, chat: chat2 } = makeDeps({ content: JSON.stringify(GOOD_PLAN) })
  const r2 = await runPlan({ group: GROUP, directory: "C:/x", deadlineMs: 50000, deps: deps2 })
  assert.equal(r2.ok, true)
  assert.equal(chat2[0].model, PLANNER_DEFAULT)
  assert.equal(r2.planner, PLANNER_DEFAULT)
})

test("规划模型超时抛错：按超时返回，什么都没写", async () => {
  const { deps, mag, chat } = makeDeps({})
  deps.chatCompletion = async () => {
    chat.push(1)
    throw new Error("请求超时（40000ms）")
  }
  const r = await runPlan({ group: GROUP, directory: "C:/x", deadlineMs: 50000, deps })
  assert.equal(r.ok, false)
  assert.equal(r.stage, "timeout")
  assert.equal(chat.length, 1) // 没有拿超时的调用去重试
  assert.equal(importsOf(mag).length, 0)
})

test("模型备注从设置进提示词；上一版备份的规则也进提示词", async () => {
  const { deps, chat } = makeDeps({ content: JSON.stringify(GOOD_PLAN) })
  deps.readSettings = async () => ({
    planner: PLANNER_DEFAULT,
    notes: [{ model: "zcode/GLM-5.4", note: "会过度思考：规则里限 low" }],
  })
  deps.latestBackup = async () => ({ path: "C:/fake/b.json", doc: { group: { rules: [{ use: "old/m", more: ["old2/m"] }] } } })
  await runPlan({ group: GROUP, directory: "C:/x", request: "探索类多给 Flash", deadlineMs: 50000, deps })
  const user = chat[0].messages.at(-1).content
  assert.ok(user.includes("会过度思考：规则里限 low"))
  assert.ok(user.includes("old/m"))
  assert.ok(user.includes("探索类多给 Flash"))
})

test("备注 noFallback：模型被排进替补整份打回；当主模型带 useEffort low 通过", async () => {
  const NOFB_NOTES = [{ model: "zcode/GLM-5.3-Flash-Trial", note: "额度会过期：不要放进替补", noFallback: true }]
  const bad = {
    classifier: "group/free",
    rules: [{ use: "zcode/GLM-5.3", more: ["zcode/GLM-5.3-Flash-Trial"], intent: "easy tasks: short answers" }],
    notes: ["Trial 进了替补"],
  }
  const { deps, mag, chat } = makeDeps({ content: JSON.stringify(bad) })
  deps.readSettings = async () => ({ planner: PLANNER_DEFAULT, notes: NOFB_NOTES })
  const r = await runPlan({ group: GROUP, directory: "C:/x", deadlineMs: 50000, deps })
  assert.equal(r.ok, false)
  assert.equal(r.stage, "validate")
  assert.ok(r.errors.some((e) => e.includes("不进替补") && e.includes("zcode/GLM-5.3-Flash-Trial")))
  assert.equal(importsOf(mag).length, 0) // 什么都没写

  // 当主模型（use）并限 useEffort low：通过并写回
  const good = {
    classifier: "group/free",
    rules: [{ use: "zcode/GLM-5.3-Flash-Trial", more: ["zcode/GLM-5.3"], useEffort: "low", intent: "easy tasks" }],
  }
  const { deps: deps2, mag: mag2 } = makeDeps({ content: JSON.stringify(good) })
  deps2.readSettings = async () => ({ planner: PLANNER_DEFAULT, notes: NOFB_NOTES })
  const r2 = await runPlan({ group: GROUP, directory: "C:/x", deadlineMs: 50000, deps: deps2 })
  assert.equal(r2.ok, true)
  const planned = r2.rules.find((x) => x.use === "zcode/GLM-5.3-Flash-Trial" && x.useEffort === "low")
  assert.deepEqual(planned, good.rules[0])
  assert.equal(importsOf(mag2).length, 1)
})

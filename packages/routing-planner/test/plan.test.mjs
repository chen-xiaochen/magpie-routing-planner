// [unit] 流程：runPlan 只出方案（校验不过带问题清单重试一次、方案落盘），applyProposal 才写回
// （重新校验 → 备份 → 导入 → 复核，复核不一致恢复备份）。规划模型、magpie 命令全用假实现，
// 不碰真实 magpie 和真实文件系统（备份/设置另有 apply/settings 测试）。
import { test } from "node:test"
import assert from "node:assert/strict"
import { runPlan, applyProposal, previewPending, plannerWithLow } from "../src/plan.js"
import { buildMembersTable } from "../src/collect.js"
import { groupDoc, usage, models, quotas } from "./fixtures.mjs"

const GROUP = "zcodegroup"
const PLANNER_DEFAULT = "zcode/GLM-5.3-Flash" // 夹具里它有 low 档，规划请求会自动补成 :low
const PLANNER_LOW = "zcode/GLM-5.3-Flash:low"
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

// 假 magpie 命令：groups 给分组记号；share 按当前状态回；import 记录并更新状态（可设 importError 模拟拒收）。
function fakeMagpie({ exported = JSON.stringify(groupDoc), afterImport = null } = {}) {
  const calls = []
  const state = { exported, afterImport, importError: null }
  const run = async (args, opts = {}) => {
    calls.push({ args, input: opts.input })
    if (args[0] === "groups") return "free\n  group/free  2 models\n  group/zz  1 model\n"
    if (args[0] === "group" && args[1] === "share") return state.exported
    if (args[0] === "group" && args[1] === "import") {
      if (state.importError) throw new Error(state.importError)
      state.exported = state.afterImport ? state.afterImport(JSON.parse(opts.input)) : opts.input
      return ""
    }
    throw new Error(`假 magpie 不认识：${args.join(" ")}`)
  }
  return { run, calls, state }
}

function makeDeps({ content, exported, afterImport } = {}) {
  const mag = fakeMagpie({ exported, afterImport })
  const chat = []
  const pending = new Map()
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
    savePending: async (_dir, g, p) => {
      pending.set(g, p)
      return "C:/fake/pending.json"
    },
    readPending: async (_dir, g) => pending.get(g) ?? null,
    clearPending: async (_dir, g) => pending.delete(g),
    latestBackup: async () => null,
    // 日志默认假件：单测不碰真实文件系统；要断言日志内容的用例自己覆盖它
    appendLog: async () => {},
  }
  return { deps, mag, chat, pending }
}

const importsOf = (mag) => mag.calls.filter((c) => c.args[1] === "import")

// ——— runPlan：只出方案 ———

test("出方案：不写回、方案落盘待确认；规则是合并后的完整列表（手写保留在前），规划模型自动补 low", async () => {
  const { deps, mag, chat, pending } = makeDeps({ content: JSON.stringify(GOOD_PLAN) })
  const r = await runPlan({ group: GROUP, directory: "C:/x", deadlineMs: 50000, deps })
  assert.equal(r.ok, true)
  assert.equal(r.applied, false)
  assert.equal(importsOf(mag).length, 0, "出方案不写回")
  assert.ok(!mag.calls.some((c) => c.args[0] === "__saveBackup"), "出方案不备份")
  // 方案落盘：待确认的是规划规则本身
  assert.equal(pending.get(GROUP).rules.length, 2)
  assert.deepEqual(pending.get(GROUP).rules, GOOD_PLAN.rules)
  assert.equal(pending.get(GROUP).classifier, "group/free")
  assert.equal(pending.get(GROUP).planner, PLANNER_LOW)
  assert.ok(pending.get(GROUP).savedAt)
  // 给页面的是合并后的完整规则：保留规则 1 条在前，规划规则 2 条在后
  assert.equal(r.rules.length, 3)
  assert.equal(r.retainedCount, 1)
  assert.deepEqual(r.rules[0], groupDoc.group.rules[0])
  assert.deepEqual(r.rules[1], GOOD_PLAN.rules[0])
  assert.deepEqual(r.rules[2], GOOD_PLAN.rules[1])
  assert.deepEqual(r.notes, GOOD_PLAN.notes)
  // 和现有规划规则比：第 1 条逐字相同不算改动，只有意图规则一增一删
  assert.equal(r.diff.length, 2)
  assert.ok(r.diff.some((s) => s.startsWith("新增")))
  assert.ok(r.diff.some((s) => s.startsWith("删除")))
  // 规划模型：设置里是 zcode/GLM-5.3-Flash，模型有 low 档 → 请求用 :low；预算 = 剩余时间，封顶 plannerMaxMs
  assert.equal(r.planner, PLANNER_LOW)
  assert.equal(chat[0].model, PLANNER_LOW)
  assert.ok(chat[0].timeoutMs <= 50000 && chat[0].timeoutMs > 45000)
})

test("规划模型回非法内容：带问题清单重试一次仍非法，不出方案、什么都不写", async () => {
  const { deps, mag, chat, pending } = makeDeps({ content: "我觉得用 GLM-5.4 就挺好，不用改规则。" })
  const r = await runPlan({ group: GROUP, directory: "C:/x", deadlineMs: 50000, deps })
  assert.equal(r.ok, false)
  assert.equal(r.stage, "validate")
  assert.ok(Array.isArray(r.errors) && r.errors.length > 0)
  assert.equal(chat.length, 2, "重试了一次")
  assert.ok(chat[1].messages.at(-1).content.includes("没通过校验"))
  assert.equal(pending.size, 0)
  assert.equal(importsOf(mag).length, 0)
})

test("校验不过重试一次后通过：出方案，不写回", async () => {
  const { deps, mag, chat, pending } = makeDeps({ content: ["先不回 JSON，说两句", JSON.stringify(GOOD_PLAN)] })
  const r = await runPlan({ group: GROUP, directory: "C:/x", deadlineMs: 50000, deps })
  assert.equal(r.ok, true)
  assert.equal(chat.length, 2)
  assert.equal(pending.size, 1)
  assert.equal(importsOf(mag).length, 0)
})

test("没有任何条件的规则被拦下，问题清单反馈给规划模型后重试通过", async () => {
  const bad = { rules: [{ use: "zcode/GLM-5.3", more: ["zcode/GLM-5.3-Flash"] }], notes: [] }
  const { deps, mag, chat } = makeDeps({ content: [JSON.stringify(bad), JSON.stringify(GOOD_PLAN)] })
  const r = await runPlan({ group: GROUP, directory: "C:/x", deadlineMs: 50000, deps })
  assert.equal(r.ok, true)
  assert.equal(chat.length, 2)
  assert.ok(chat[1].messages.at(-1).content.includes("没有任何条件"))
  assert.equal(importsOf(mag).length, 0)
})

test("判断模型用分组成员 id（不在 /v1/models 里）也过校验：成员必然是已知模型", async () => {
  // 复现线上报错：规划模型拿成员表里的 id 当判断模型，当时 /v1/models 恰好没列它
  const doc = structuredClone(groupDoc)
  doc.group.members = ["zcode/OnlyMember", "zcode/Other"]
  doc.group.rules = []
  const plan = { classifier: "zcode/OnlyMember", rules: [{ use: "zcode/Other", more: ["zcode/OnlyMember"], intent: "an easy task" }] }
  const { deps } = makeDeps({ content: JSON.stringify(plan) })
  deps.loadContext = async () => ({ ...makeCtx(), groupDoc: doc, members: buildMembersTable({ groupDoc: doc, usage, models, quotas }) })
  const r = await runPlan({ group: GROUP, directory: "C:/x", deadlineMs: 50000, deps })
  assert.equal(r.ok, true)
  assert.equal(r.classifier, "zcode/OnlyMember")
  assert.ok(r.logPath.endsWith("log.txt"), "成功结果也带日志路径")
})

test("规划过程落日志：失败带 logPath，日志记回包、校验错误和已知模型清单", async () => {
  const { deps } = makeDeps({ content: "我觉得用 GLM-5.4 就挺好，不用改规则。" })
  const entries = []
  deps.appendLog = async (_dir, text) => entries.push(text)
  const r = await runPlan({ group: GROUP, directory: "C:/x", deadlineMs: 50000, deps })
  assert.equal(r.ok, false)
  assert.ok(r.logPath.endsWith("log.txt"))
  assert.ok(entries.some((t) => t.includes("规划开始") && t.includes(GROUP)))
  assert.ok(entries.some((t) => t.includes("GLM-5.4 就挺好")), "规划模型原始回包进日志")
  assert.ok(entries.some((t) => t.includes("校验失败")))
  assert.ok(entries.some((t) => t.includes("已知模型") && t.includes("group/free")), "校验错误附完整已知模型清单")
})

test("应用被 magpie 拒收：结果带 logPath，日志记拒收原因", async () => {
  const { deps, mag } = makeDeps({ content: JSON.stringify(GOOD_PLAN) })
  const entries = []
  deps.appendLog = async (_dir, text) => entries.push(text)
  await runPlan({ group: GROUP, directory: "C:/x", deadlineMs: 50000, deps })
  mag.state.importError = "rule needs a condition"
  const r = await applyProposal({ group: GROUP, directory: "C:/x", deps })
  assert.equal(r.ok, false)
  assert.ok(r.logPath.endsWith("log.txt"))
  assert.ok(entries.some((t) => t.includes("magpie 拒收") && t.includes("rule needs a condition")))
})

test("成员不足被拦也落日志；match 通配模式的空成员给专门提示", async () => {
  const { deps } = makeDeps({ content: JSON.stringify(GOOD_PLAN) })
  const entries = []
  deps.appendLog = async (_dir, text) => entries.push(text)
  const shortDoc = structuredClone(groupDoc)
  shortDoc.group.members = ["zcode/GLM-5.3"]
  deps.loadContext = async () => ({ ...makeCtx(), groupDoc: shortDoc })
  const r = await runPlan({ group: GROUP, directory: "C:/x", deadlineMs: 50000, deps })
  assert.equal(r.ok, false)
  assert.ok(r.errors[0].includes("成员不足两个"))
  assert.ok(entries.some((t) => t.includes("规划被拦") && t.includes("成员不足两个")), "拦截原因进日志")

  // 分组切成 match 通配模式（members 为 null）时报错文案点明模式，免得看着像数据丢了
  const matchDoc = structuredClone(groupDoc)
  matchDoc.group.members = null
  matchDoc.group.match = ["zcode/*"]
  const { deps: deps2 } = makeDeps({ content: JSON.stringify(GOOD_PLAN) })
  const entries2 = []
  deps2.appendLog = async (_dir, text) => entries2.push(text)
  deps2.loadContext = async () => ({ ...makeCtx(), groupDoc: matchDoc })
  const r2 = await runPlan({ group: GROUP, directory: "C:/x", deadlineMs: 50000, deps: deps2 })
  assert.equal(r2.ok, false)
  assert.ok(r2.errors[0].includes("通配匹配"), "match 模式要有专门提示")
  assert.ok(r2.errors[0].includes("zcode/*"))
  assert.ok(entries2.some((t) => t.includes("规划被拦")))
})

test("没选规划模型：不读分组、不调模型，提示先去插件页面选", async () => {
  const { deps, chat } = makeDeps({ content: JSON.stringify(GOOD_PLAN) })
  deps.readSettings = async () => ({ planner: "", notes: [] })
  let loaded = 0
  deps.loadContext = async () => {
    loaded++
    return makeCtx()
  }
  const r = await runPlan({ group: GROUP, directory: "C:/x", deadlineMs: 50000, deps })
  assert.equal(r.ok, false)
  assert.equal(r.stage, "plan")
  assert.ok(r.reason.includes("还没选规划模型"))
  assert.ok(r.reason.includes("「规划模型」"))
  assert.equal(loaded, 0)
  assert.equal(chat.length, 0)
})

test("一开始剩余时间就不够一次规划：直接超时，模型都没调", async () => {
  const { deps, mag, chat } = makeDeps({ content: JSON.stringify(GOOD_PLAN) })
  const r = await runPlan({ group: GROUP, directory: "C:/x", deadlineMs: 3000, deps })
  assert.equal(r.ok, false)
  assert.equal(r.stage, "timeout")
  assert.ok(r.reason.includes(PLANNER_DEFAULT)) // 原因含规划模型名和等了多久
  assert.ok(r.reason.includes("秒"))
  assert.equal(chat.length, 0)
  assert.equal(importsOf(mag).length, 0)
})

test("规划模型超时抛错：按超时返回，不拿超时的调用去重试", async () => {
  const { deps, mag, chat, pending } = makeDeps({})
  deps.chatCompletion = async () => {
    chat.push(1)
    throw new Error("请求超时（40000ms）")
  }
  const r = await runPlan({ group: GROUP, directory: "C:/x", deadlineMs: 50000, deps })
  assert.equal(r.ok, false)
  assert.equal(r.stage, "timeout")
  assert.equal(chat.length, 1)
  assert.equal(pending.size, 0)
  assert.equal(importsOf(mag).length, 0)
})

test("读分组失败给结构化原因；成员不足两个：不调模型直接拒；planner 不传时用设置里的", async () => {
  const { deps: deps0 } = makeDeps({ content: JSON.stringify(GOOD_PLAN) })
  deps0.loadContext = async () => {
    throw new Error("no group such")
  }
  const r0 = await runPlan({ group: "such", directory: "C:/x", deadlineMs: 50000, deps: deps0 })
  assert.equal(r0.ok, false)
  assert.equal(r0.stage, "plan")
  assert.ok(r0.reason.includes("读分组 such 失败"))

  const { deps, chat } = makeDeps({ content: JSON.stringify(GOOD_PLAN) })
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
  assert.equal(chat2[0].model, PLANNER_LOW)
  assert.equal(r2.planner, PLANNER_LOW)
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
  const { deps } = makeDeps({ content: JSON.stringify(bad) })
  deps.readSettings = async () => ({ planner: PLANNER_DEFAULT, notes: NOFB_NOTES })
  const r = await runPlan({ group: GROUP, directory: "C:/x", deadlineMs: 50000, deps })
  assert.equal(r.ok, false)
  assert.equal(r.stage, "validate")
  assert.ok(r.errors.some((e) => e.includes("不进替补") && e.includes("zcode/GLM-5.3-Flash-Trial")))

  // 当主模型（use）并限 useEffort low：通过
  const good = {
    classifier: "group/free",
    rules: [{ use: "zcode/GLM-5.3-Flash-Trial", more: ["zcode/GLM-5.3"], useEffort: "low", intent: "easy tasks" }],
  }
  const { deps: deps2, pending } = makeDeps({ content: JSON.stringify(good) })
  deps2.readSettings = async () => ({ planner: PLANNER_DEFAULT, notes: NOFB_NOTES })
  const r2 = await runPlan({ group: GROUP, directory: "C:/x", deadlineMs: 50000, deps: deps2 })
  assert.equal(r2.ok, true)
  assert.deepEqual(pending.get(GROUP).rules, good.rules)
})

test("plannerWithLow：id 没带档位且模型有 low 档补 :low；已带档位或没有 low 档原样", () => {
  assert.equal(plannerWithLow("zcode/GLM-5.3", models.data), "zcode/GLM-5.3:low")
  assert.equal(plannerWithLow("zcode/GLM-5.4:high", models.data), "zcode/GLM-5.4:high", "已带档位不动")
  assert.equal(plannerWithLow("group/free", models.data), "group/free", "没有 low 档不动")
  assert.equal(plannerWithLow("nope/x", models.data), "nope/x", "不认识的模型不动")
  assert.equal(plannerWithLow("a/b"), "a/b", "没有模型列表不动")
})

// ——— previewPending / applyProposal ———

test("previewPending：按分组现状摆出落盘的方案；没有方案返回 null", async () => {
  const { deps, mag, pending } = makeDeps({ content: JSON.stringify(GOOD_PLAN) })
  assert.equal(await previewPending({ group: GROUP, directory: "C:/x", deps }), null)
  await runPlan({ group: GROUP, directory: "C:/x", deadlineMs: 50000, deps })
  const r = await previewPending({ group: GROUP, directory: "C:/x", deps })
  assert.equal(r.ok, true)
  assert.equal(r.applied, false)
  assert.equal(r.rules.length, 3)
  assert.equal(r.planner, PLANNER_LOW)
  assert.equal(r.classifier, "group/free", "回包带方案生效的判断模型")
  assert.equal(r.groupClassifier, "group/free", "回带分组现值")
  assert.equal(pending.size, 1, "只是摆出来，不清方案")
  assert.equal(importsOf(mag).length, 0)
})

test("方案回包带判断模型生效值和分组现值；应用时 classifier 参数覆盖方案建议", async () => {
  const plan = {
    classifier: "zcode/GLM-5.3",
    rules: [{ use: "zcode/GLM-5.3", more: ["zcode/GLM-5.3-Flash"], intent: "easy tasks: short answers" }],
    notes: [],
  }
  const { deps, mag, pending } = makeDeps({ content: JSON.stringify(plan) })
  const r = await runPlan({ group: GROUP, directory: "C:/x", deadlineMs: 50000, deps })
  assert.equal(r.classifier, "zcode/GLM-5.3", "生效值取方案建议")
  assert.equal(r.groupClassifier, "group/free", "分组现值是夹具里的 group/free")
  assert.equal(pending.get(GROUP).classifier, "zcode/GLM-5.3")

  // 应用时页面下拉改选了另一个：写回用覆盖值
  const r2 = await applyProposal({ group: GROUP, directory: "C:/x", classifier: "zcode/GLM-5.4", deps })
  assert.equal(r2.ok, true)
  assert.equal(r2.applied, true)
  assert.equal(r2.classifier, "zcode/GLM-5.4", "回包生效值是覆盖后的")
  assert.equal(r2.groupClassifier, "group/free")
  const written = JSON.parse(importsOf(mag).at(-1).input)
  assert.equal(written.group.classifier, "zcode/GLM-5.4")
  // 覆盖的判断模型也得是已知模型：不在已知表里的整份拒
  const { deps: deps2, mag: mag2 } = makeDeps({ content: JSON.stringify(plan) })
  await runPlan({ group: GROUP, directory: "C:/x", deadlineMs: 50000, deps: deps2 })
  const r3 = await applyProposal({ group: GROUP, directory: "C:/x", classifier: "nope/x", deps: deps2 })
  assert.equal(r3.ok, false)
  assert.equal(r3.stage, "validate")
  assert.ok(r3.errors.some((e) => e.includes("nope/x")), "覆盖值过不了校验要有话说")
  assert.equal(importsOf(mag2).length, 0, "没写回")
})

test("应用方案：备份 → 写回（保留规则在前、classifier 换新、其余字段原样）→ 复核过 → 清掉待确认方案", async () => {
  const { deps, mag, pending } = makeDeps({ content: JSON.stringify(GOOD_PLAN) })
  await runPlan({ group: GROUP, directory: "C:/x", deadlineMs: 50000, deps })
  const r = await applyProposal({ group: GROUP, directory: "C:/x", deps })
  assert.equal(r.ok, true)
  assert.equal(r.applied, true)
  assert.equal(r.backupPath, "C:/fake/backup.json")
  assert.equal(pending.size, 0, "应用后待确认方案清掉")
  assert.equal(r.rules.length, 3)
  assert.equal(r.retainedCount, 1)
  // 备份的是写回前的分组文档
  const saved = mag.calls.find((c) => c.args[0] === "__saveBackup")
  assert.deepEqual(saved.doc, groupDoc)
  // 写回内容
  const imp = importsOf(mag)
  assert.equal(imp.length, 1)
  assert.deepEqual(imp[0].args, ["group", "import", "-", "--over", GROUP])
  const written = JSON.parse(imp[0].input)
  assert.deepEqual(written.group.rules[0], groupDoc.group.rules[0]) // 保留规则原样在前
  assert.deepEqual(written.group.rules[1], GOOD_PLAN.rules[0])
  assert.deepEqual(written.group.rules[2], GOOD_PLAN.rules[1])
  assert.equal(written.group.classifier, "group/free")
  for (const f of ["members", "routing", "note", "classifierMore", "intentSure", "classifyPrompt"]) {
    assert.deepEqual(written.group[f], groupDoc.group[f], f)
  }
})

test("没有待确认方案：不写回，给出原因", async () => {
  const { deps, mag } = makeDeps({})
  const r = await applyProposal({ group: GROUP, directory: "C:/x", deps })
  assert.equal(r.ok, false)
  assert.equal(r.stage, "apply")
  assert.ok(r.reason.includes("先规划一次"))
  assert.equal(importsOf(mag).length, 0)
})

test("预览后分组变了（成员被移走）：方案失效，不写回并清掉", async () => {
  const { deps, mag, pending } = makeDeps({ content: JSON.stringify(GOOD_PLAN) })
  await runPlan({ group: GROUP, directory: "C:/x", deadlineMs: 50000, deps })
  // 预览之后 Flash-Trial 被移出分组（magpie 会连带删掉指向它的规则）
  const shrunk = structuredClone(groupDoc)
  shrunk.group.members = shrunk.group.members.filter((m) => !m.includes("Flash-Trial"))
  shrunk.group.rules = shrunk.group.rules.filter((x) => x.use !== "zcode/GLM-5.3-Flash-Trial")
  mag.state.exported = JSON.stringify(shrunk)
  deps.loadContext = async () => ({ ...makeCtx(), groupDoc: shrunk })
  const r = await applyProposal({ group: GROUP, directory: "C:/x", deps })
  assert.equal(r.ok, false)
  assert.equal(r.stage, "validate")
  assert.equal(r.stale, true)
  assert.ok(r.reason.includes("已失效"))
  assert.ok(r.errors.some((e) => e.includes("成员 id")))
  assert.equal(pending.size, 0, "失效的方案清掉")
  assert.equal(importsOf(mag).length, 0)
  assert.ok(!mag.calls.some((c) => c.args[0] === "__saveBackup"))
})

test("magpie 拒收（导入报错）且分组没变：给结构化原因，不恢复、方案留着", async () => {
  const { deps, mag, pending } = makeDeps({ content: JSON.stringify(GOOD_PLAN) })
  await runPlan({ group: GROUP, directory: "C:/x", deadlineMs: 50000, deps })
  mag.state.importError = "magpie: rule 8: it needs a condition"
  const r = await applyProposal({ group: GROUP, directory: "C:/x", deps })
  assert.equal(r.ok, false)
  assert.equal(r.stage, "verify")
  assert.ok(r.reason.includes("magpie 拒收这份方案，分组保持原样"))
  assert.ok(r.reason.includes("it needs a condition"))
  assert.equal(r.restored, undefined, "分组没变就不用恢复")
  assert.equal(importsOf(mag).length, 1, "只试了那一次导入")
  assert.equal(pending.size, 1, "方案留着给用户看")
})

test("写回后复核不一致：恢复写回前的备份并报错", async () => {
  const { deps, mag } = makeDeps({
    content: JSON.stringify(GOOD_PLAN),
    // magpie 收下之后导出的是另一个东西（模拟悄悄丢规则）
    afterImport: () => JSON.stringify({ magpie: "routing-group", version: 1, group: { id: GROUP, rules: [] } }),
  })
  await runPlan({ group: GROUP, directory: "C:/x", deadlineMs: 50000, deps })
  const r = await applyProposal({ group: GROUP, directory: "C:/x", deps })
  assert.equal(r.ok, false)
  assert.equal(r.stage, "verify")
  assert.equal(r.restored, true)
  assert.ok(r.reason.includes("恢复"))
  const imp = importsOf(mag)
  assert.equal(imp.length, 2, "写了一次，复核不一致后恢复了一次")
  assert.deepEqual(JSON.parse(imp[1].input), groupDoc, "恢复的是写回前的文档")
})

test("复核只看规则和判断模型：方案没有意图规则时 magpie 去掉 classifier，不算写坏", async () => {
  const noIntent = { rules: [{ use: "zcode/GLM-5.3-Flash-Trial", more: ["zcode/GLM-5.3-Flash"], compact: true }] }
  const { deps, mag, pending } = makeDeps({ content: JSON.stringify(noIntent) })
  await runPlan({ group: GROUP, directory: "C:/x", deadlineMs: 50000, deps })
  // magpie 收下后导出：规则原样，分组原来的 classifier 被去掉（没有意图规则时 magpie 自己的规矩）
  mag.state.afterImport = (doc) => {
    const d = structuredClone(doc)
    delete d.group.classifier
    return JSON.stringify(d)
  }
  const r = await applyProposal({ group: GROUP, directory: "C:/x", deps })
  assert.equal(r.ok, true)
  assert.equal(r.applied, true)
  assert.equal(importsOf(mag).length, 1, "没有误判成写坏，不需要恢复")
  assert.equal(pending.size, 0)
})

test("方案有意图规则但判断模型没留住：算写坏，恢复备份", async () => {
  const { deps, mag } = makeDeps({ content: JSON.stringify(GOOD_PLAN) })
  await runPlan({ group: GROUP, directory: "C:/x", deadlineMs: 50000, deps })
  mag.state.afterImport = (doc) => {
    const d = structuredClone(doc)
    delete d.group.classifier
    return JSON.stringify(d)
  }
  const r = await applyProposal({ group: GROUP, directory: "C:/x", deps })
  assert.equal(r.ok, false)
  assert.equal(r.restored, true)
  assert.equal(importsOf(mag).length, 2)
})

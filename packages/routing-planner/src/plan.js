// 规划流程总控：取数 → 调规划模型 → 校验 → 出方案。这一步只出方案，不写回。
// 写回在 applyProposal：把待确认的方案应用到分组（备份 → 导入 → 复核，必要时恢复）。
// deps 全部可注入，单测用假件。
import { deepStrictEqual } from "node:assert/strict"
import { runMagpie, chatCompletion } from "./magpie.js"
import { loadContext } from "./collect.js"
import { validatePlan, mergeGroupDoc, diffRules, splitRules } from "./rules.js"
import { buildPlannerMessages, parsePlannerOutput } from "./prompt.js"
import { savePending, readPending, clearPending, saveBackup, latestBackup, restoreBackup } from "./apply.js"
import { readSettings } from "./settings.js"

const MIN_PLANNER_MS = 5000 // 给规划模型的最小预算

// 写回复核口径：解析后的深比较（键序不敏感），不比字符串字节。
const docEquals = (a, b) => {
  try {
    deepStrictEqual(a, b)
    return true
  } catch {
    return false
  }
}

// magpie groups 的文本输出里解析 group/<id> 记号，判断模型候选要用。
const groupIdsFromText = (text) => [...new Set(text.match(/group\/[^\s，,;"']+/g) || [])]
const baseId = (id) => String(id || "").split(":")[0]

// 规划请求一律用 low 思考强度：模型 id 没带 :档位、且模型有 low 这一档时自动补上。
// 规划是轻活，高强度思考只会拖慢，工具路径 35 秒预算内还回不完。
export const plannerWithLow = (id, models = []) => {
  if (!id || id.includes(":")) return id
  const levels = (models || []).find((m) => m?.id === id)?.reasoning_levels
  return Array.isArray(levels) && levels.includes("low") ? `${id}:low` : id
}

// 读分组现状，组装校验要用的上下文。runPlan、previewPending、applyProposal 共用。
async function loadTarget({ group, directory, d, settings }) {
  const ctx = await d.loadContext({ group, directory })
  const groupDoc = ctx.groupDoc
  const memberIds = groupDoc?.group?.members || []
  // 已知模型 = /v1/models 的模型 id + magpie groups 文本里的 group/<id> 记号
  const knownModelIds = [
    ...new Set([...(ctx.models?.data || []).map((m) => m.id), ...groupIdsFromText(await d.runMagpie(["groups"]))]),
  ]
  // 备注声明「不进替补」的模型（noFallback）：按成员 id 原样或去掉 :effort 后缀匹配，交 validatePlan 硬校验
  const noFallbackModels = (settings.notes || []).filter((n) => n && n.noFallback).map((n) => n.model).filter(Boolean)
  const noFallbackIds = memberIds.filter((id) => noFallbackModels.some((m) => m === id || baseId(m) === baseId(id)))
  return {
    ctx,
    groupDoc,
    memberIds,
    vctx: { memberIds, knownModelIds, hasClassifier: !!groupDoc.group.classifier, noFallbackIds },
  }
}

// 方案和写回结果的公共形状：rules 是合并后的完整规则（手写保留的在前），retainedCount 标出前几条是保留的。
const shape = (groupDoc, merged, extra) => ({
  rules: merged.group.rules,
  retainedCount: splitRules(groupDoc.group.rules || []).retained.length,
  diff: diffRules(groupDoc.group.rules || [], merged.group.rules),
  ...extra,
})

// 出方案：调规划模型，校验（不过带问题清单重试一次），通过后把方案落盘待确认。不写回分组。
export async function runPlan({
  group,
  request = "",
  planner,
  directory,
  deadlineMs = Infinity,
  plannerMaxMs = 100000,
  deps = {},
}) {
  const d = { runMagpie, chatCompletion, loadContext, savePending, latestBackup, readSettings, now: Date.now, ...deps }
  const startedAt = d.now()
  const remaining = () => deadlineMs - (d.now() - startedAt)
  const secs = (ms) => `${Math.max(0, Math.round(ms / 1000))} 秒`
  const settings = await d.readSettings(directory)
  const plannerId = planner || settings.planner
  // 还没选规划模型：不读分组、不调模型，告诉用户先去哪选
  if (!plannerId) {
    return { ok: false, stage: "plan", reason: "还没选规划模型：在插件页面的「规划模型」里选一个，或带 planner 参数指定" }
  }
  const timeoutResult = (why) => ({
    ok: false,
    stage: "timeout",
    reason: `规划模型 ${plannerId} 跑了 ${secs(d.now() - startedAt)} 还没能出方案：${why}。什么都没写，分组保持原样。`,
  })

  if (remaining() < MIN_PLANNER_MS) return timeoutResult("剩余时间不够一次规划")

  let t
  try {
    t = await loadTarget({ group, directory, d, settings })
  } catch (e) {
    return { ok: false, stage: "plan", reason: `读分组 ${group} 失败：${e?.message || e}` }
  }
  // 分组成员不足两个直接拒绝，不调模型
  if (t.memberIds.length < 2) {
    return { ok: false, stage: "validate", errors: [`分组成员不足两个（现有 ${t.memberIds.length} 个），不规划`] }
  }

  const backup = await d.latestBackup(directory, group)
  const messages = buildPlannerMessages({
    table: t.ctx.members,
    notes: settings.notes,
    currentRules: t.groupDoc.group.rules || [],
    backupRules: backup?.doc?.group?.rules ?? null,
    request,
    memberIds: t.memberIds,
  })
  // 规划模型 id 没带 :档位、且模型有 low 这一档时自动补上（规划是轻活，高强度思考只会拖慢）
  const plannerCall = plannerWithLow(plannerId, t.ctx.models?.data)

  let plan = null
  let notes = []
  let errors = null
  for (let attempt = 0; attempt < 2; attempt++) {
    // 规划模型预算：封顶 plannerMaxMs；不够最小预算时首轮按超时返回，重试轮作废
    const budget = Math.min(remaining(), plannerMaxMs)
    if (budget < MIN_PLANNER_MS) {
      if (attempt === 0) return timeoutResult("给规划模型的时间不够")
      break
    }
    const msgs = errors
      ? [...messages, { role: "user", content: `你上一轮的输出没通过校验：\n${errors.map((e) => `- ${e}`).join("\n")}\n请修正这些问题，重新只回一段 JSON。` }]
      : messages
    let content
    try {
      const res = await d.chatCompletion({ addr: t.ctx.addr, model: plannerCall, messages: msgs, timeoutMs: budget })
      content = res?.choices?.[0]?.message?.content
    } catch (e) {
      if (String(e?.message || "").includes("超时")) return timeoutResult(`规划模型没回完（${e.message}）`)
      return { ok: false, stage: "plan", reason: `调规划模型 ${plannerCall} 失败：${e.message}` }
    }
    let parsed = null
    let parseError = null
    try {
      parsed = parsePlannerOutput(content)
    } catch (e) {
      parseError = e.message
    }
    const v = parsed ? validatePlan(parsed, t.vctx) : { ok: false, errors: [parseError] }
    if (v.ok) {
      plan = v.normalized
      notes = parsed.notes || []
      break
    }
    errors = v.errors
  }
  if (!plan) return { ok: false, stage: "validate", errors }

  const merged = mergeGroupDoc(t.groupDoc, { plannedRules: plan.rules, classifier: plan.classifier })
  const proposal = {
    group,
    classifier: plan.classifier ?? null,
    rules: plan.rules,
    notes,
    planner: plannerCall,
    savedAt: new Date(d.now()).toISOString(),
  }
  await d.savePending(directory, group, proposal)
  return {
    ok: true,
    applied: false,
    ...shape(t.groupDoc, merged),
    notes,
    planner: plannerCall,
    savedAt: proposal.savedAt,
    // 页面「意图判断模型」下拉用：方案生效值（建议值，没有则沿用分组现值）+ 分组现值
    classifier: merged.group.classifier ?? null,
    groupClassifier: t.groupDoc?.group?.classifier ?? null,
  }
}

// 把落盘的待确认方案按分组现状摆出来（关掉页面再回来时用）。没有方案返回 null。
export async function previewPending({ group, directory, deps = {} }) {
  const d = { runMagpie, loadContext, readPending, readSettings, ...deps }
  const pending = await d.readPending(directory, group)
  if (!pending) return null
  const t = await loadTarget({ group, directory, d, settings: await d.readSettings(directory) })
  const merged = mergeGroupDoc(t.groupDoc, { plannedRules: pending.rules, classifier: pending.classifier })
  return {
    ok: true,
    applied: false,
    ...shape(t.groupDoc, merged),
    notes: pending.notes ?? [],
    planner: pending.planner,
    savedAt: pending.savedAt,
    classifier: merged.group.classifier ?? null,
    groupClassifier: t.groupDoc?.group?.classifier ?? null,
  }
}

// 应用待确认的方案：重新校验（分组在预览后可能变了）→ 备份 → 导入 → 复核；复核不一致就恢复备份。
// 这一步不调规划模型，一旦开始就跑完。classifier 是页面「意图判断模型」下拉的覆盖值：
// 非空字符串才用（校验时一并归一），否则落回方案里存的建议值。
export async function applyProposal({ group, directory, classifier, deps = {} }) {
  const d = { runMagpie, loadContext, readPending, clearPending, saveBackup, restoreBackup, readSettings, ...deps }
  const pending = await d.readPending(directory, group)
  if (!pending) return { ok: false, stage: "apply", reason: "没有待确认的方案：先规划一次，看过方案再应用" }

  const t = await loadTarget({ group, directory, d, settings: await d.readSettings(directory) })
  if (t.memberIds.length < 2) {
    await d.clearPending(directory, group)
    return { ok: false, stage: "validate", stale: true, errors: [`分组成员不足两个（现有 ${t.memberIds.length} 个），方案已失效`], reason: "预览之后分组变了，这份方案已失效，请重新规划" }
  }
  const clf = typeof classifier === "string" && classifier !== "" ? classifier : pending.classifier
  const v = validatePlan({ rules: pending.rules, ...(clf ? { classifier: clf } : {}) }, t.vctx)
  if (!v.ok) {
    await d.clearPending(directory, group)
    return { ok: false, stage: "validate", stale: true, errors: v.errors, reason: "预览之后分组变了，这份方案已失效，请重新规划" }
  }

  const merged = mergeGroupDoc(t.groupDoc, { plannedRules: v.normalized.rules, classifier: v.normalized.classifier })
  const backupPath = await d.saveBackup(directory, group, t.groupDoc)
  let rejected = null
  try {
    await d.runMagpie(["group", "import", "-", "--over", group], { input: JSON.stringify(merged) })
  } catch (e) {
    rejected = e?.message || String(e)
  }
  let after = null
  try {
    after = JSON.parse(await d.runMagpie(["group", "share", group, "--text"]))
  } catch {}

  // 复核只看规则和判断模型：magpie 导入时会按自己的规矩归一别的字段
  // （比如方案里没有意图规则就把分组原来的 classifier 去掉），那些不算写坏。
  const needsClassifier = merged.group.rules.some((r) => r.intent)
  const written =
    !rejected &&
    docEquals(after?.group?.rules, merged.group.rules) &&
    (!needsClassifier || docEquals(after?.group?.classifier, merged.group.classifier))
  if (written) {
    await d.clearPending(directory, group)
    return {
      ok: true,
      applied: true,
      ...shape(t.groupDoc, merged),
      backupPath,
      notes: pending.notes ?? [],
      planner: pending.planner,
      classifier: merged.group.classifier ?? null,
      groupClassifier: t.groupDoc?.group?.classifier ?? null,
    }
  }
  // magpie 拒收且分组没变：方案留著给用户看，重新规划会覆盖它
  if (rejected && docEquals(after, t.groupDoc)) {
    return { ok: false, stage: "verify", reason: `magpie 拒收这份方案，分组保持原样：${rejected}`, backupPath }
  }
  await d.restoreBackup(directory, group, t.groupDoc, { runMagpie: d.runMagpie })
  return {
    ok: false,
    stage: "verify",
    reason: `写回后复核不一致，已恢复到写回前的规则（备份 ${backupPath}）`,
    restored: true,
    backupPath,
  }
}

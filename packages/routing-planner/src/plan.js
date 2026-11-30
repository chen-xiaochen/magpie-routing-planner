// 规划流程总控：取数 → 调规划模型 → 校验 → 合并 → 备份 → 写回 → 复核。
// 超时语义（照设计文档）：没进写回就超时，什么都没写并给原因；进写回前剩余不足 10 秒不进写回；
// 写回一旦开始就跑完（备份、导入、复核、必要时恢复），不被 deadline 打断。
// deps 全部可注入，单测用假件。
import { deepStrictEqual } from "node:assert/strict"
import { runMagpie, chatCompletion } from "./magpie.js"
import { loadContext } from "./collect.js"
import { validatePlan, mergeGroupDoc, diffRules } from "./rules.js"
import { buildPlannerMessages, parsePlannerOutput } from "./prompt.js"
import { saveBackup, latestBackup, restoreBackup } from "./apply.js"
import { readSettings } from "./settings.js"

const WRITE_RESERVE_MS = 10000 // 进写回前至少要剩这么多
const MIN_PLANNER_MS = 5000   // 给规划模型的最小预算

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

export async function runPlan({
  group,
  request = "",
  planner,
  directory,
  deadlineMs = Infinity,
  plannerMaxMs = 100000,
  deps = {},
}) {
  const d = {
    runMagpie, chatCompletion, loadContext,
    saveBackup, latestBackup, restoreBackup, readSettings,
    now: Date.now,
    ...deps,
  }
  const startedAt = d.now()
  const remaining = () => deadlineMs - (d.now() - startedAt)
  const secs = (ms) => `${Math.max(0, Math.round(ms / 1000))} 秒`
  const timeoutResult = (why) => ({
    ok: false,
    stage: "timeout",
    reason: `规划模型 ${plannerModel} 跑了 ${secs(d.now() - startedAt)} 还没能写回：${why}。什么都没写，分组保持原样。`,
  })

  const settings = await d.readSettings(directory)
  const plannerModel = planner || settings.planner

  if (remaining() < WRITE_RESERVE_MS + MIN_PLANNER_MS) return timeoutResult("剩余时间不够一次规划")

  const ctx = await d.loadContext({ group, directory })
  const groupDoc = ctx.groupDoc
  const memberIds = groupDoc?.group?.members || []
  // 分组成员不足两个直接拒绝，不调模型
  if (memberIds.length < 2) {
    return { ok: false, stage: "validate", errors: [`分组成员不足两个（现有 ${memberIds.length} 个），不规划`] }
  }

  // 已知模型 = /v1/models 的模型 id + magpie groups 文本里的 group/<id> 记号
  const knownModelIds = [
    ...new Set([
      ...(ctx.models?.data || []).map((m) => m.id),
      ...groupIdsFromText(await d.runMagpie(["groups"])),
    ]),
  ]

  const backup = await d.latestBackup(directory, group)
  const messages = buildPlannerMessages({
    table: ctx.members,
    notes: settings.notes,
    currentRules: groupDoc.group.rules || [],
    backupRules: backup?.doc?.group?.rules ?? null,
    request,
    memberIds,
  })

  // 备注声明「不进替补」的模型（noFallback）：按成员 id 原样或去掉 :effort 后缀匹配，交 validatePlan 硬校验
  const baseId = (id) => String(id || "").split(":")[0]
  const noFallbackModels = (settings.notes || []).filter((n) => n && n.noFallback).map((n) => n.model).filter(Boolean)
  const noFallbackIds = memberIds.filter((id) =>
    noFallbackModels.some((m) => m === id || baseId(m) === baseId(id)),
  )

  const vctx = { memberIds, knownModelIds, hasClassifier: !!groupDoc.group.classifier, noFallbackIds }
  let plan = null
  let notes = []
  let errors = null
  for (let attempt = 0; attempt < 2; attempt++) {
    // 规划模型预算：剩余减去写回保留，封顶 plannerMaxMs；不够最小预算时首轮按超时返回，重试轮作废
    const budget = Math.min(remaining() - WRITE_RESERVE_MS, plannerMaxMs)
    if (budget < MIN_PLANNER_MS) {
      if (attempt === 0) return timeoutResult("给规划模型的时间不够")
      break
    }
    const msgs = errors
      ? [...messages, { role: "user", content: `你上一轮的输出没通过校验：\n${errors.map((e) => `- ${e}`).join("\n")}\n请修正这些问题，重新只回一段 JSON。` }]
      : messages
    let content
    try {
      const res = await d.chatCompletion({ addr: ctx.addr, model: plannerModel, messages: msgs, timeoutMs: budget })
      content = res?.choices?.[0]?.message?.content
    } catch (e) {
      if (String(e?.message || "").includes("超时")) return timeoutResult(`规划模型没回完（${e.message}）`)
      return { ok: false, stage: "plan", reason: `调规划模型 ${plannerModel} 失败：${e.message}` }
    }
    let parsed = null
    let parseError = null
    try {
      parsed = parsePlannerOutput(content)
    } catch (e) {
      parseError = e.message
    }
    const v = parsed ? validatePlan(parsed, vctx) : { ok: false, errors: [parseError] }
    if (v.ok) {
      plan = v.normalized
      notes = parsed.notes || []
      break
    }
    errors = v.errors
  }
  if (!plan) return { ok: false, stage: "validate", errors }

  const merged = mergeGroupDoc(groupDoc, { plannedRules: plan.rules, classifier: plan.classifier })

  if (remaining() < WRITE_RESERVE_MS) return timeoutResult("进写回前剩余时间不足 10 秒")

  // —— 写回阶段，一旦开始就跑完，不看 deadline ——
  const backupPath = await d.saveBackup(directory, group, groupDoc)
  await d.runMagpie(["group", "import", "-", "--over", group], { input: JSON.stringify(merged) })
  let after = null
  try {
    after = JSON.parse(await d.runMagpie(["group", "share", group, "--text"]))
  } catch {}
  if (!docEquals(after, merged)) {
    await d.restoreBackup(directory, group, groupDoc, { runMagpie: d.runMagpie })
    return {
      ok: false,
      stage: "verify",
      reason: `写回后复核不一致：magpie 导出的分组和写进去的不一样，已恢复备份 ${backupPath}`,
      restored: true,
      backupPath,
    }
  }
  return {
    ok: true,
    applied: true,
    rules: merged.group.rules,
    diff: diffRules(groupDoc.group.rules || [], merged.group.rules),
    backupPath,
    notes,
    planner: plannerModel,
  }
}

// [unit] 成员表：用量行按 provider/model 归并到成员，带 :effort 后缀或不同账号的行并成一行；
// 缺数据给 null 不造 0；loadContext 的依赖注入编排。
import { test } from "node:test"
import assert from "node:assert/strict"
import { buildMembersTable, loadContext, baseIdOf } from "../src/collect.js"
import { groupDoc, usage, models, quotas } from "./fixtures.mjs"

test("baseIdOf 去掉账号和 :effort 后缀", () => {
  assert.equal(baseIdOf("zcode/GLM-5.3-Flash-Trial @ user@example.com"), "zcode/GLM-5.3-Flash-Trial")
  assert.equal(baseIdOf("zcode/GLM-5.4:low+high+max"), "zcode/GLM-5.4")
  assert.equal(baseIdOf("zcode/GLM-5.3 @ user@example.com"), "zcode/GLM-5.3")
})

test("用量行按 provider/model 归并：不同账号并成一行，:effort 后缀成员对上无后缀的用量行", () => {
  const table = buildMembersTable({ groupDoc, usage, models, quotas })
  assert.equal(table.length, groupDoc.group.members.length)
  const trial = table.find((r) => r.id === "zcode/GLM-5.3-Flash-Trial")
  // 两个账号的行并成一行：calls、ttft_ms、decode_out 都求和
  assert.equal(trial.calls, 1500)
  assert.equal(trial.errors, 15)
  assert.equal(trial.avgTtftMs, 1100000 / 150)
  assert.equal(trial.outTokensPerSec, (500000 / 300000) * 1000)
  assert.equal(trial.reasoningShare, 0)
  const glm54 = table.find((r) => r.id === "zcode/GLM-5.4:low+high+max")
  assert.equal(glm54.baseId, "zcode/GLM-5.4")
  assert.equal(glm54.calls, 1116)
  assert.ok(Math.abs(glm54.reasoningShare - 500 / 1126539) < 1e-12)
})

test("订阅、目录价、上下文、能否看图、额度窗口", () => {
  const table = buildMembersTable({ groupDoc, usage, models, quotas })
  const glm54 = table.find((r) => r.id === "zcode/GLM-5.4:low+high+max")
  assert.equal(glm54.subscription, true) // zcode 是 subscription
  assert.equal(glm54.pricing, null) // 订阅模型没有 pricing
  assert.equal(glm54.contextWindow, 200000)
  assert.equal(glm54.image, true)
  assert.equal(glm54.quotaWindows.length, 2)
  assert.deepEqual(glm54.quotaWindows[0], { name: "5 hours", used: 95, remaining: 5, resetsAt: "2026-11-29T19:58:35.075Z" })

  const glm53 = table.find((r) => r.id === "zcode/GLM-5.3")
  assert.equal(glm53.pricing, models.data.find((m) => m.id === "zcode/GLM-5.3").pricing)
  assert.equal(glm53.image, false)
  assert.equal(glm53.subscription, true)
})

test("timed 为 0 或字段缺失时指标是 null，不造 0；错误率按归并后的行算", () => {
  const table = buildMembersTable({ groupDoc, usage, models, quotas })
  const glm53 = table.find((r) => r.id === "zcode/GLM-5.3")
  assert.equal(glm53.calls, null)
  assert.equal(glm53.avgTtftMs, null)
  assert.equal(glm53.outTokensPerSec, null)
  assert.equal(glm53.errorRate, null)
  const trial = table.find((r) => r.id === "zcode/GLM-5.3-Flash-Trial")
  assert.ok(Math.abs(trial.errorRate - 15 / 1500) < 1e-12)
  // 没有任何用量的成员：全是 null，额度窗口为空数组
  const empty = buildMembersTable({
    groupDoc: { group: { members: ["zcode/GLM-5.3"] } },
    usage: { models: [] },
    models: { data: [] },
    quotas: { data: [] },
  })[0]
  assert.equal(empty.calls, null)
  assert.equal(empty.subscription, false)
  assert.equal(empty.pricing, null)
  assert.deepEqual(empty.quotaWindows, [])
})

test("loadContext 编排取数：magpie 命令 + 三个网关 GET，归并成成员表", async () => {
  const calls = []
  const deps = {
    runMagpie: async (args) => {
      calls.push(["magpie", ...args])
      return JSON.stringify(groupDoc)
    },
    readGatewayAddr: async (directory) => {
      calls.push(["addr", directory])
      return "127.0.0.1:3425"
    },
    gatewayJson: async (path, { addr }) => {
      calls.push(["get", path, addr])
      if (path === "/v1/magpie/usage") return usage
      if (path === "/v1/models") return models
      if (path === "/v1/magpie/quotas") return quotas
      throw new Error(`unexpected path ${path}`)
    },
  }
  const ctx = await loadContext({ group: "zcodegroup", directory: "C:/Users/x/.config/magpie" }, deps)
  assert.deepEqual(calls[0], ["magpie", "group", "share", "zcodegroup", "--text"])
  assert.deepEqual(calls[1], ["addr", "C:/Users/x/.config/magpie"])
  assert.deepEqual(calls.slice(2), [
    ["get", "/v1/magpie/usage", "127.0.0.1:3425"],
    ["get", "/v1/models", "127.0.0.1:3425"],
    ["get", "/v1/magpie/quotas", "127.0.0.1:3425"],
  ])
  assert.equal(ctx.groupDoc.group.id, "zcodegroup")
  assert.equal(ctx.members.length, 4)
  assert.equal(ctx.members[0].id, "zcode/GLM-5.4:low+high+max")
})

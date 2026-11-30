// [unit] 服务：无令牌/错令牌写操作 401；同分组并发 409、跑完摘掉；GET /state 形状（分组、模型、设置，不含令牌）；
// POST /plan 参数透传给 runPlan（页面时限 120000/100000）；POST /undo 恢复最近备份；PUT /settings 合并写回；
// OPTIONS 预检放行 authorization、content-type；GET / 内嵌令牌。
// 另加：parseGroups 容错解析（真实 magpie groups 样例）；index.mjs 只导出一个插件函数；工具 args 的 group 必填。
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { startService, parseGroups } from "../src/service.js"
import { buildTool, formatPlanResult } from "../src/tool.js"

// 真实 magpie groups 输出（2026-11-30 抓的，FREE 组规则链截短）
const GROUPS_TEXT = `  千问MASS    group/qianwenmass  drain no member ready  mass/* (matches nothing) → linxi/* (matches nothing)
  ZCode 家族  group/zcodegroup   order · 6 rules        zcode/GLM-5.4:low+high+max → zcode/GLM-5.3 → zcode/GLM-5.3-Flash-Trial  ← Claude Code
  FREE        group/free         order                  openrouter/… → …
  免费模型

  removed: auto-gpt-6-2-astra, auto-gpt-6-2-sol · magpie group restore <id> brings one back
    (each is a {"hidden": true} record in providers.json that keeps it removed; deleting the record brings it back)
  found groups are off · magpie group auto on brings them back
`

const TOKEN = "tok123"
const DIR = "fake-config-dir"

const makeDeps = (over = {}) => {
  const calls = { runPlan: [], restore: [], settings: [] }
  const deps = {
    runMagpie: async () => GROUPS_TEXT,
    gatewayJson: async () => ({ data: [{ id: "zcode/GLM-5.3", display_name: "GLM", reasoning_levels: ["low", "high"] }] }),
    readSettings: async () => ({ planner: "zcode/GLM-5.3-Flash-Trial", notes: [] }),
    writeSettings: async (_dir, patch) => {
      calls.settings.push(patch)
      return { planner: patch.planner ?? "zcode/GLM-5.3-Flash-Trial", notes: patch.notes ?? [] }
    },
    runPlan: async (args) => {
      calls.runPlan.push(args)
      return over.planResult ?? { ok: true, rules: [], diff: [], backupPath: "b.json", notes: [], planner: "m" }
    },
    latestBackup: async () => null,
    restoreBackup: async (_dir, group, doc) => calls.restore.push({ group, doc }),
    ...over.deps,
  }
  return { deps, calls }
}

const start = async (over = {}) => {
  const { deps, calls } = makeDeps(over)
  const { server, port, token } = await startService({ port: 0, directory: DIR, deps, token: TOKEN })
  return { server, base: `http://127.0.0.1:${port}`, calls }
}

const stop = (server) => {
  server.closeIdleConnections?.()
  server.close()
}

test("parseGroups：取名字和 group/<id>，跳过状态行和续行", () => {
  assert.deepEqual(parseGroups(GROUPS_TEXT), [
    { name: "千问MASS", id: "qianwenmass" },
    { name: "ZCode 家族", id: "zcodegroup" },
    { name: "FREE", id: "free" },
  ])
  assert.deepEqual(parseGroups(""), [])
  assert.deepEqual(parseGroups("found groups are off · magpie group auto on brings them back"), [])
  assert.deepEqual(parseGroups(null), [])
})

test("写操作不带令牌或带错令牌回 401", async () => {
  const { server, base } = await start()
  try {
    for (const [method, path, body] of [
      ["POST", "/plan", '{"group":"g"}'],
      ["POST", "/undo", '{"group":"g"}'],
      ["PUT", "/settings", "{}"],
    ]) {
      const none = await fetch(base + path, { method, body })
      assert.equal(none.status, 401, `${method} ${path} 无令牌`)
      const wrong = await fetch(base + path, { method, body, headers: { authorization: "Bearer wrong" } })
      assert.equal(wrong.status, 401, `${method} ${path} 错令牌`)
    }
  } finally {
    stop(server)
  }
})

test("GET /state 给出分组、模型、设置，回包带 CORS 头且不含令牌", async () => {
  const { server, base } = await start()
  try {
    const res = await fetch(base + "/state")
    assert.equal(res.status, 200)
    assert.equal(res.headers.get("access-control-allow-origin"), "*")
    const body = await res.json()
    assert.deepEqual(body.groups, [
      { name: "千问MASS", id: "qianwenmass" },
      { name: "ZCode 家族", id: "zcodegroup" },
      { name: "FREE", id: "free" },
    ])
    assert.deepEqual(body.models, [{ id: "zcode/GLM-5.3", display_name: "GLM", reasoning_levels: ["low", "high"] }])
    assert.deepEqual(body.settings, { planner: "zcode/GLM-5.3-Flash-Trial", notes: [] })
    assert.ok(!JSON.stringify(body).includes(TOKEN), "state 不含令牌")
  } finally {
    stop(server)
  }
})

test("POST /plan 校验令牌并把参数透传给 runPlan（页面时限 120000/100000）；缺 group 回 400", async () => {
  const { server, base, calls } = await start()
  try {
    const res = await fetch(base + "/plan", {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({ group: "free", request: "省着点用", planner: "zcode/GLM-5.4" }),
    })
    assert.equal(res.status, 200)
    assert.deepEqual(calls.runPlan, [
      { group: "free", request: "省着点用", planner: "zcode/GLM-5.4", directory: DIR, deadlineMs: 120000, plannerMaxMs: 100000 },
    ])
    const bad = await fetch(base + "/plan", { method: "POST", headers: { authorization: `Bearer ${TOKEN}` }, body: '{"request":"x"}' })
    assert.equal(bad.status, 400)
  } finally {
    stop(server)
  }
})

test("同一分组重复提交回 409，跑完摘掉；别的分组不受影响", async () => {
  let release
  const gate = new Promise((r) => (release = r))
  const runPlan = () => gate.then(() => ({ ok: true, rules: [], diff: [], backupPath: "b.json", notes: [], planner: "m" }))
  const { server, base } = await start({ deps: { runPlan } })
  try {
    const headers = { authorization: `Bearer ${TOKEN}` }
    const first = fetch(base + "/plan", { method: "POST", headers, body: '{"group":"free"}' })
    await new Promise((r) => setTimeout(r, 100)) // 等第一个请求进服务、占住单飞位
    const second = await fetch(base + "/plan", { method: "POST", headers, body: '{"group":"free"}' })
    assert.equal(second.status, 409)
    const other = fetch(base + "/plan", { method: "POST", headers, body: '{"group":"zcodegroup"}' })
    release()
    assert.equal((await first).status, 200)
    assert.equal((await other).status, 200)
    const again = await fetch(base + "/plan", { method: "POST", headers, body: '{"group":"free"}' })
    assert.equal(again.status, 200, "跑完后再提交同一分组不再 409")
  } finally {
    stop(server)
  }
})

test("POST /undo 恢复最近备份并返回备份路径；没备份回 404", async () => {
  const doc = { group: { rules: [{ use: "a" }] } }
  const { server, base, calls } = await start({
    deps: { latestBackup: async () => ({ path: "backups/free-x.json", doc }) },
  })
  try {
    const res = await fetch(base + "/undo", { method: "POST", headers: { authorization: `Bearer ${TOKEN}` }, body: '{"group":"free"}' })
    assert.equal(res.status, 200)
    const body = await res.json()
    assert.equal(body.restored, "backups/free-x.json")
    assert.deepEqual(calls.restore, [{ group: "free", doc }])
  } finally {
    stop(server)
  }
  const { server: s2, base: b2 } = await start()
  try {
    const res = await fetch(b2 + "/undo", { method: "POST", headers: { authorization: `Bearer ${TOKEN}` }, body: '{"group":"free"}' })
    assert.equal(res.status, 404)
  } finally {
    stop(s2)
  }
})

test("PUT /settings 校验令牌后合并写回，返回保存后的设置", async () => {
  const { server, base, calls } = await start()
  try {
    const res = await fetch(base + "/settings", { method: "PUT", headers: { authorization: `Bearer ${TOKEN}` }, body: '{"planner":"zcode/GLM-5.4"}' })
    assert.equal(res.status, 200)
    const body = await res.json()
    assert.equal(body.planner, "zcode/GLM-5.4")
    assert.deepEqual(calls.settings, [{ planner: "zcode/GLM-5.4" }])
  } finally {
    stop(server)
  }
})

test("OPTIONS 预检回 204 并放行 authorization、content-type", async () => {
  const { server, base } = await start()
  try {
    const res = await fetch(base + "/plan", { method: "OPTIONS" })
    assert.equal(res.status, 204)
    assert.equal(res.headers.get("access-control-allow-origin"), "*")
    assert.equal(res.headers.get("access-control-allow-headers"), "authorization, content-type")
  } finally {
    stop(server)
  }
})

test("GET / 的占位页内嵌令牌；GET /hello 保留", async () => {
  const { server, base } = await start()
  try {
    const html = await (await fetch(base + "/")).text()
    assert.ok(html.includes(`window.__TOKEN__ = "${TOKEN}"`), "令牌内嵌进页面")
    const hello = await (await fetch(base + "/hello")).text()
    assert.ok(hello.startsWith("hello"))
    const miss = await fetch(base + "/nope")
    assert.equal(miss.status, 404)
  } finally {
    stop(server)
  }
})

test("index.mjs 只导出一个插件函数；工具 args 的 group 必填", async () => {
  const src = await readFile(new URL("../index.mjs", import.meta.url), "utf8")
  const exported = [...src.matchAll(/^export\s+(?:const|async function|function|class)\s+(\w+)/gm)].map((m) => m[1])
  assert.deepEqual(exported, ["RoutingPlanner"])
  const tool = buildTool()
  assert.ok(tool.args.required.includes("group"))
  assert.equal(typeof tool.execute, "function")
})

test("formatPlanResult：成功列规则和备份，validate 失败列错误清单", () => {
  const ok = formatPlanResult({
    ok: true,
    planner: "zcode/GLM-5.4",
    rules: [{ intent: "写代码", use: "zcode/GLM-5.4", more: ["zcode/GLM-5.3"], useEffort: "low" }],
    diff: ["新增：zcode/GLM-5.4 · 写代码"],
    backupPath: "backups/free-x.json",
    notes: ["GLM-5.4 会过度思考，限了 low"],
  })
  assert.ok(ok.includes("意图「写代码」，思考强度 low → zcode/GLM-5.4 → zcode/GLM-5.3"))
  assert.ok(ok.includes("新增：zcode/GLM-5.4 · 写代码"))
  assert.ok(ok.includes("备份：backups/free-x.json"))
  const bad = formatPlanResult({ ok: false, stage: "validate", errors: ["第 1 条不是对象"] })
  assert.ok(bad.includes("第 1 条不是对象"))
  assert.ok(bad.includes("什么都没写"))
  const timeout = formatPlanResult({ ok: false, stage: "timeout", reason: "规划模型没回完" })
  assert.ok(timeout.includes("规划模型没回完"))
})

test("GET /settings 返回设置（读操作，不要令牌）", async () => {
  const { server, base } = await start()
  try {
    const res = await fetch(`${base}/settings`)
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), { planner: "zcode/GLM-5.3-Flash-Trial", notes: [] })
  } finally {
    stop(server)
  }
})

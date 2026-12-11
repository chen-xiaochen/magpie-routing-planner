// [unit] 服务：无令牌/错令牌写操作 401；同分组并发 409、跑完摘掉；GET /state 形状（分组、模型、设置，不含令牌）；
// POST /plan 参数透传给 runPlan（页面时限 120000/100000）；POST /undo 恢复最近备份；PUT /settings 合并写回；
// OPTIONS 预检放行 authorization、content-type；GET / 内嵌令牌。
// 来源守卫：伪造/缺失 Host 403；外域 Origin 全接口 403；GET / 只回导航；读接口验令牌；CORS 回显放行的 Origin。
// 另加：parseGroups 容错解析（真实 magpie groups 样例）；index.mjs 只导出一个插件函数；工具 args 的 group 必填。
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { request, Agent } from "node:http"
import { startService, parseGroups } from "../src/service.js"
import { buildTool, formatPlanResult, formatApplyResult } from "../src/tool.js"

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
  const calls = { runPlan: [], apply: [], preview: [], restore: [], settings: [] }
  const deps = {
    runMagpie: async () => GROUPS_TEXT,
    gatewayJson: async () => ({ data: [{ id: "zcode/GLM-5.3", display_name: "GLM", reasoning_levels: ["low", "high"] }] }),
    readSettings: async () => ({ planner: "zcode/GLM-5.3-Flash-Trial", notes: [] }),
    writeSettings: async (_dir, patch) => {
      calls.settings.push(patch)
      return { planner: patch.planner ?? "zcode/GLM-5.3-Flash-Trial", notes: patch.notes ?? [] }
    },
    // 页面路径：plan 只出方案，apply 才写回
    runPlan: async (args) => {
      calls.runPlan.push(args)
      return over.planResult ?? { ok: true, applied: false, rules: [], diff: [], notes: [], planner: "m" }
    },
    applyProposal: async (args) => {
      calls.apply.push(args)
      return over.applyResult ?? { ok: true, applied: true, rules: [], diff: [], backupPath: "b.json", notes: [], planner: "m" }
    },
    previewPending: async (args) => {
      calls.preview.push(args)
      return over.pending ?? null
    },
    pendingGroups: async () => over.pendingGroups ?? [],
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

// 守卫矩阵用例走 http.request：fetch 改不了 Host 头；而且全局 fetch 的连接池在「旧服务刚关、新服务恰好
// 分到同一端口」时会复用半死连接，偶发 fetch failed。keepAlive: false 每请求一条新连接，用完即关，没这个竞态。
// Host 缺省由 Node 自动补成 127.0.0.1:<端口>（HTTP/1.1 必带）；要伪造/省略 Host 就显式传 headers.host 或 setHost: false。
const rawAgent = new Agent({ keepAlive: false })
const rawRequest = (port, { method = "GET", path = "/", headers = {}, setHost, body } = {}) =>
  new Promise((resolve, reject) => {
    const req = request(
      { host: "127.0.0.1", port, method, path, headers, agent: rawAgent, setHost: setHost ?? headers.host === undefined },
      (res) => {
        const chunks = []
        res.on("data", (c) => chunks.push(c))
        res.on("end", () =>
          resolve({
            status: res.statusCode,
            headers: res.headers,
            text: () => Buffer.concat(chunks).toString("utf8"),
          }),
        )
      },
    )
    req.on("error", reject)
    if (body) req.write(body)
    req.end()
  })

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
      ["POST", "/apply", '{"group":"g"}'],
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

test("GET /state 给出分组、模型、设置，回包回显 Origin 且不含令牌", async () => {
  const { server, base } = await start()
  try {
    const res = await fetch(base + "/state", { headers: { origin: "null", authorization: `Bearer ${TOKEN}` } })
    assert.equal(res.status, 200)
    assert.equal(res.headers.get("access-control-allow-origin"), "null")
    const body = await res.json()
    assert.deepEqual(body.groups, [
      { name: "千问MASS", id: "qianwenmass" },
      { name: "ZCode 家族", id: "zcodegroup" },
      { name: "FREE", id: "free" },
    ])
    assert.deepEqual(body.models, [{ id: "zcode/GLM-5.3", display_name: "GLM", reasoning_levels: ["low", "high"] }])
    assert.deepEqual(body.settings, { planner: "zcode/GLM-5.3-Flash-Trial", notes: [] })
    assert.deepEqual(body.pendingGroups, [], "没有待确认方案时是空列表")
    assert.ok(!JSON.stringify(body).includes(TOKEN), "state 不含令牌")
  } finally {
    stop(server)
  }
})

test("POST /apply 校验令牌后把分组交给 applyProposal；缺 group 回 400；classifier 只透传非空字符串", async () => {
  const { server, base, calls } = await start()
  try {
    const res = await fetch(base + "/apply", { method: "POST", headers: { authorization: `Bearer ${TOKEN}` }, body: '{"group":"free"}' })
    assert.equal(res.status, 200)
    assert.equal((await res.json()).applied, true)
    assert.deepEqual(calls.apply, [{ group: "free", directory: DIR }])
    // 页面的意图判断模型下拉：改了才带 classifier，空串/非字符串不带（applyProposal 落回方案建议）
    const pick = await fetch(base + "/apply", {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
      body: '{"group":"free","classifier":"zcode/GLM-5.3"}',
    })
    assert.equal(pick.status, 200)
    const empty = await fetch(base + "/apply", {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
      body: '{"group":"free","classifier":""}',
    })
    assert.equal(empty.status, 200)
    const notStr = await fetch(base + "/apply", {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
      body: '{"group":"free","classifier":123}',
    })
    assert.equal(notStr.status, 200)
    assert.deepEqual(calls.apply, [
      { group: "free", directory: DIR },
      { group: "free", directory: DIR, classifier: "zcode/GLM-5.3" },
      { group: "free", directory: DIR },
      { group: "free", directory: DIR },
    ])
    const bad = await fetch(base + "/apply", { method: "POST", headers: { authorization: `Bearer ${TOKEN}` }, body: "{}" })
    assert.equal(bad.status, 400)
  } finally {
    stop(server)
  }
})

test("GET /pending/<分组> 给出待确认方案，没有回 404；/state 列出有待确认方案的分组", async () => {
  const auth = { authorization: `Bearer ${TOKEN}` }
  const none = await start()
  try {
    assert.equal((await fetch(none.base + "/pending/free", { headers: auth })).status, 404)
    assert.deepEqual((await (await fetch(none.base + "/state", { headers: auth })).json()).pendingGroups, [])
  } finally {
    stop(none.server)
  }
  const proposal = { ok: true, applied: false, rules: [], diff: [], notes: [], planner: "m" }
  const has = await start({ pending: proposal, pendingGroups: ["free"] })
  try {
    assert.deepEqual(await (await fetch(has.base + "/pending/free", { headers: auth })).json(), proposal)
    assert.deepEqual(has.calls.preview, [{ group: "free", directory: DIR }])
    assert.deepEqual((await (await fetch(has.base + "/state", { headers: auth })).json()).pendingGroups, ["free"])
  } finally {
    stop(has.server)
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
    const res = await fetch(base + "/plan", { method: "OPTIONS", headers: { origin: "null" } })
    assert.equal(res.status, 204)
    assert.equal(res.headers.get("access-control-allow-origin"), "null")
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
  assert.equal(tool.args.properties.apply.type, "boolean", "apply 是可选的布尔开关：默认只出方案")
  assert.equal(typeof tool.execute, "function")
})

test("formatPlanResult：方案文本列规则和差别，写明还没写回、怎么确认；失败各 stage 有话术", () => {
  const preview = formatPlanResult({
    ok: true,
    applied: false,
    group: "free",
    planner: "zcode/GLM-5.4:low",
    rules: [{ intent: "写代码", use: "zcode/GLM-5.4", more: ["zcode/GLM-5.3"], useEffort: "low" }],
    retainedCount: 0,
    diff: ["新增：zcode/GLM-5.4 · 写代码"],
    notes: ["GLM-5.4 会过度思考，限了 low"],
  })
  assert.ok(preview.includes("还没写回"))
  assert.ok(preview.includes("意图「写代码」，思考强度 low → zcode/GLM-5.4 → zcode/GLM-5.3"))
  assert.ok(preview.includes("新增：zcode/GLM-5.4 · 写代码"))
  assert.ok(preview.includes("--group free --apply"), "告诉 agent 确认后怎么写回")
  assert.ok(!preview.includes("备份："), "方案阶段没有备份")
  const bad = formatPlanResult({ ok: false, stage: "validate", errors: ["第 1 条不是对象"] })
  assert.ok(bad.includes("第 1 条不是对象") && bad.includes("什么都没写"))
  const timeout = formatPlanResult({ ok: false, stage: "timeout", reason: "规划模型没回完" })
  assert.ok(timeout.includes("规划模型没回完"))
})

test("formatApplyResult：成功列规则和备份路径；没有方案、被拒收、恢复备份各有话术", () => {
  const ok = formatApplyResult({
    ok: true,
    applied: true,
    planner: "zcode/GLM-5.4:low",
    rules: [{ intent: "写代码", use: "zcode/GLM-5.4", more: ["zcode/GLM-5.3"] }],
    retainedCount: 0,
    diff: [],
    backupPath: "backups/free-x.json",
  })
  assert.ok(ok.includes("已写回分组规则") && ok.includes("备份：backups/free-x.json"))
  const none = formatApplyResult({ ok: false, stage: "apply", reason: "没有待确认的方案" })
  assert.ok(none.includes("应用失败") && none.includes("没有待确认的方案"))
  const rejected = formatApplyResult({ ok: false, stage: "verify", reason: "magpie 拒收这份方案，分组保持原样：x" })
  assert.ok(rejected.includes("写回失败") && rejected.includes("拒收"))
  const restored = formatApplyResult({ ok: false, stage: "verify", restored: true, reason: "写回后复核不一致，已恢复" })
  assert.ok(restored.includes("写回失败") && restored.includes("已恢复"))
  const stale = formatApplyResult({ ok: false, stage: "validate", stale: true, errors: ["第 1 条的 use 不是成员 id"], reason: "预览之后分组变了" })
  assert.ok(stale.includes("方案已失效") && stale.includes("什么都没写"))
})

test("GET /settings 读接口验令牌：不带令牌 401，带令牌 200", async () => {
  const { server, base } = await start()
  try {
    assert.equal((await fetch(`${base}/settings`)).status, 401)
    const res = await fetch(`${base}/settings`, { headers: { authorization: `Bearer ${TOKEN}` } })
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), { planner: "zcode/GLM-5.3-Flash-Trial", notes: [] })
  } finally {
    stop(server)
  }
})

test("守卫：外域 Origin 全接口 403（带令牌也一样），deps 零调用——照维护者探针序列", async () => {
  const { server, base, calls } = await start()
  const port = Number(new URL(base).port)
  try {
    const headers = { origin: "https://evil.example", authorization: `Bearer ${TOKEN}` }
    for (const [method, path, body] of [
      ["GET", "/"],
      ["GET", "/state"],
      ["GET", "/settings"],
      ["GET", "/pending/free"],
      ["PUT", "/settings", '{"planner":"zcode/GLM-5.4"}'],
      ["POST", "/plan", '{"group":"free"}'],
      ["POST", "/apply", '{"group":"free"}'],
    ]) {
      const res = await rawRequest(port, { method, path, headers, body })
      assert.equal(res.status, 403, `${method} ${path} 外域 Origin 要 403`)
      assert.equal(res.headers["access-control-allow-origin"], undefined, "403 不发 CORS 头")
    }
    for (const [name, arr] of Object.entries(calls)) assert.deepEqual(arr, [], `${name} 零调用`)
  } finally {
    stop(server)
  }
})

test("守卫：伪造 Host、端口不对、Host 缺失一律 403", async () => {
  const { server, base } = await start()
  const port = Number(new URL(base).port)
  try {
    assert.equal((await rawRequest(port, { headers: { host: "evil.example" } })).status, 403, "伪造 Host")
    assert.equal((await rawRequest(port, { headers: { host: `127.0.0.1:${port + 1}` } })).status, 403, "端口不对")
    assert.equal((await rawRequest(port, { setHost: false })).status >= 400, true, "Host 缺失被拒（Node 对无 Host 的 HTTP/1.1 请求先回 400，到不了守卫）")
  } finally {
    stop(server)
  }
})

test("守卫：GET / 带 Origin（含 null）一律 403；导航路径 200 含令牌", async () => {
  const { server, base } = await start()
  const port = Number(new URL(base).port)
  try {
    for (const origin of ["null", "https://evil.example", `http://127.0.0.1:${port}`]) {
      assert.equal((await rawRequest(port, { headers: { origin } })).status, 403, `GET / 带 Origin ${origin}`)
    }
    const nav = await rawRequest(port, { path: "/" })
    assert.equal(nav.status, 200)
    assert.ok(nav.text().includes(`window.__TOKEN__ = "${TOKEN}"`), "导航拿到的页面内嵌令牌")
  } finally {
    stop(server)
  }
})

test("守卫：读接口无令牌 401；Origin: null 无令牌写 401", async () => {
  const { server, base } = await start()
  const port = Number(new URL(base).port)
  try {
    for (const path of ["/state", "/settings", "/pending/free"]) {
      assert.equal((await rawRequest(port, { path, headers: { origin: "null" } })).status, 401, `${path} 无令牌`)
    }
    for (const [method, path, body] of [
      ["POST", "/plan", '{"group":"g"}'],
      ["POST", "/apply", '{"group":"g"}'],
      ["POST", "/undo", '{"group":"g"}'],
      ["PUT", "/settings", "{}"],
    ]) {
      assert.equal((await rawRequest(port, { method, path, headers: { origin: "null" }, body })).status, 401, `${method} ${path} 无令牌`)
    }
  } finally {
    stop(server)
  }
})

test("守卫：CORS 回显 null / 自己原样，无 Origin 不发；GET /hello 保持公开", async () => {
  const { server, base } = await start()
  const port = Number(new URL(base).port)
  try {
    const nul = await rawRequest(port, { path: "/state", headers: { origin: "null", authorization: `Bearer ${TOKEN}` } })
    assert.equal(nul.headers["access-control-allow-origin"], "null")
    assert.equal(nul.headers.vary, "Origin")
    const own = await rawRequest(port, { path: "/hello", headers: { origin: `http://localhost:${port}` } })
    assert.equal(own.headers["access-control-allow-origin"], `http://localhost:${port}`)
    const none = await rawRequest(port, { path: "/hello" })
    assert.equal(none.headers["access-control-allow-origin"], undefined)
    assert.equal(none.headers.vary, undefined)
  } finally {
    stop(server)
  }
})

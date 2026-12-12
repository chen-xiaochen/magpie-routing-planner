// [unit] 页面静态检查：插件入口页 index.html 只引外部脚本、没有内联脚本；
// page/app.js 取服务地址时先看 magpie.service、导航 URL 带主题参数。
// 服务页 GET / 含令牌注入和界面要素；/ui.js、/ui.css 能取到，路径穿越被挡。
// ui.js 文本：读请求带令牌、接口走相对路径、没选规划模型有占位和拦截。
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { startService } from "../src/service.js"

const TOKEN = "tok456"

const start = async () => {
  const { server, port } = await startService({ port: 0, directory: "fake-config-dir", deps: {}, token: TOKEN })
  return { server, base: `http://127.0.0.1:${port}` }
}

const stop = (server) => {
  server.closeIdleConnections?.()
  server.close()
}

test("入口页只引外部脚本，没有内联脚本", async () => {
  const html = await readFile(new URL("../page/index.html", import.meta.url), "utf8")
  const scripts = [...html.matchAll(/<script\b[^>]*>/gi)]
  assert.ok(scripts.length >= 2, "入口页要引 bridge 和 app.js")
  for (const [tag] of scripts) assert.match(tag, /\ssrc=/i, "script 必须是外链")
  const rest = html.replace(/<script\b[^>]*>\s*<\/script>/gi, "")
  assert.ok(!rest.toLowerCase().includes("<script"), "去掉外链脚本后不应再有 script 标签（即没有内联脚本）")
})

test("page/app.js 取服务地址先看 magpie.service，导航 URL 带主题参数", async () => {
  const app = await readFile(new URL("../page/app.js", import.meta.url), "utf8")
  assert.match(app, /magpie\.service\s*\|\|/, "服务地址先取 magpie.service 再回落本地端口")
  assert.match(app, /theme=/, "导航 URL 带 ?theme=")
})

test("服务页含令牌注入和界面要素；/ui.js、/ui.css 可取，路径穿越被挡", async () => {
  const { server, base } = await start()
  try {
    const html = await (await fetch(base + "/")).text()
    assert.ok(html.includes(`window.__TOKEN__ = "${TOKEN}"`), "令牌内嵌进页面")
    for (const id of ["group", "planner", "request", "plan", "classifier", "notes", "note-add", "notes-save", "status", "result", "result-title", "result-state", "rules-body", "diff", "plan-notes", "backup", "undo", "propose-actions", "apply", "regen", "backup-row"]) {
      assert.ok(html.includes(`id="${id}"`), `界面要有 ${id}`)
    }
    assert.ok(html.includes('href="ui.css"'), "样式走外部文件（相对路径，代理子路径下也能落对）")
    assert.ok(html.includes('src="ui.js"'), "脚本走外部文件（相对路径）")
    // 操作行在规则表上方：方案出来按钮就在手边，规则再长不用滚到底找
    assert.ok(html.indexOf('id="propose-actions"') < html.indexOf('id="rules-body"'), "「应用到分组/重新生成」在规则表前")
    assert.ok(!html.includes('id="busy"'), "loading 走按钮内嵌，独立 spinner 元素已去掉")

    const js = await fetch(base + "/ui.js")
    assert.equal(js.status, 200)
    assert.match(js.headers.get("content-type") || "", /javascript/)
    const jsText = await js.text()
    assert.ok(jsText.includes("prefers-color-scheme"), "主题有系统偏好兜底")
    assert.ok(jsText.includes("Bearer"), "读写请求都带令牌")
    assert.ok(jsText.includes('fetch("state", { headers })'), "拉 state 带令牌，接口走相对路径（magpie web 代理子路径兼容）")
    assert.ok(jsText.includes('addEventListener("focus"'), "点开分组下拉重新拉分组：magpie 里新增的组不用重启就能选到")
    assert.ok(jsText.includes('fetch(`pending/${encodeURIComponent(group)}`, { headers })'), "拉待确认方案带令牌")
    assert.ok(!/fetch\("\//.test(jsText), "没有绝对路径的 fetch")
    assert.ok(jsText.includes('new Option("先选一个规划模型", "")'), "没选过规划模型时下拉第一项放占位")
    assert.ok(jsText.includes('setStatus("先选一个规划模型", "err")'), "没选规划模型点「开始规划」提示先选")
    assert.ok(jsText.includes("规划中…") && jsText.includes("应用中…"), "两个主操作跑起来换进行时文案")
    assert.ok(jsText.includes('classList.add("loading")'), "loading 是按钮内嵌 spinner")
    assert.ok(jsText.includes('classifier: $("classifier").value'), "应用写回带上所选意图判断模型")
    assert.ok(jsText.includes("fillClassifier"), "方案渲染时填意图判断模型下拉")
    assert.ok(jsText.includes("过程日志"), "失败提示带过程日志路径")
    assert.ok(jsText.includes("plannerLabel"), "规划模型下拉有 label 函数：同名模型带 id 区分，免得选错供应商")

    const css = await fetch(base + "/ui.css")
    assert.equal(css.status, 200)
    assert.match(css.headers.get("content-type") || "", /text\/css/)
    const cssText = await css.text()
    assert.ok(cssText.includes("--bg:"), "css 有主题变量")
    assert.ok(cssText.includes('data-theme="dark"'), "css 有暗色主题")
    // 色板钉住 magpie 原值（暗/亮），防止后续改动悄悄漂离原生观感
    assert.ok(cssText.includes("#1b1c20") && cssText.includes("#f2f2f5"), "背景取 magpie 原值")
    assert.ok(cssText.includes("#a5b4fc") && cssText.includes("#4f46e5"), "强调色取 magpie 原值")
    assert.ok(cssText.includes("--accent-soft:"), "主模型 chip 用 accent-soft")
    assert.ok(cssText.includes(".loading::before"), "按钮内嵌 loading spinner 的样式")

    const dup = await fetch(base + "/ui/%2e%2e/src/service.js")
    assert.equal(dup.status, 404, "编码的 ../ 穿越被挡")
    const miss = await fetch(base + "/ui/nope.js")
    assert.equal(miss.status, 404)
  } finally {
    stop(server)
  }
})

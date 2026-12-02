// 页面要按钮、要调后端时用的模板：宿主部分在 127.0.0.1 上起 HTTP 服务。
// 插件页自己 fetch 不到服务（页面 CSP 是 connect-src 'none'，见 page/app.js），
// 它只负责把 frame 导航到服务（magpie.service 或 http://127.0.0.1:<端口>），
// 真正的界面和 fetch 都在服务给的页面（GET / 的 HTML）里，和 page-chat 的做法一致。
// 端口取 options 里的 port（magpie plugin options <name> '{"port":…}'），没设用 package.json 里 magpie.page.service.port。
// 端口被占时不阻塞插件加载：后台每 2 秒重试。照官方样例 internal/plugin/testdata/pageservice/。
// 入口模块里每个导出的函数都会被当成插件，测试要用的辅助函数挂到 export const _internal 上。
import { readFileSync } from "node:fs"
import { createServer } from "node:http"

const DEFAULT_PORT = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")).magpie.page.service.port

// 服务的界面页：进了这个页就已经到了服务（浏览器经 magpie 代理，App 里直连 127.0.0.1），
// 相对路径的 fetch 在两边都落在同一个服务上，回包下面显示。iframe 是 sandbox="allow-scripts"，
// 内联脚本可以跑（拦内联脚本的是插件页自己的 CSP，服务的响应没有它）。
const uiHTML = `<!doctype html>
<meta charset="utf-8">
<title>Page service</title>
<p id="out">…</p>
<script>
  fetch("hello")
    .then((r) => (r.ok ? r.text() : Promise.reject(new Error("HTTP " + r.status))))
    .then((t) => (document.getElementById("out").textContent = t))
    .catch((e) => (document.getElementById("out").textContent = "请求失败：" + e.message))
</script>
`

const listen = (port) =>
  new Promise((resolve) => {
    const srv = createServer((req, res) => {
      // 模板只有 /hello、不涉密，所以这里用 *。服务有写操作或用户数据时，
      // 要换成 Host/Origin 守卫加令牌，写法见 reference/magpie-plugin-spec.md
      // 「页面」一节和 packages/routing-planner/src/service.js。
      res.setHeader("access-control-allow-origin", "*")
      if (req.method === "GET" && req.url === "/hello") {
        res.setHeader("content-type", "text/plain; charset=utf-8")
        res.end(`hello from 127.0.0.1:${port} at ${new Date().toISOString()}`)
      } else if (req.method === "GET" && (req.url === "/" || req.url === "")) {
        res.setHeader("content-type", "text/html; charset=utf-8")
        res.end(uiHTML)
      } else {
        res.statusCode = 404
        res.end("not found")
      }
    })
    srv.once("error", () => resolve(null))
    srv.listen(port, "127.0.0.1", () => resolve(srv))
  })

export const PageService = async (_input, options) => {
  const port = Number(options?.port) > 0 ? Number(options.port) : DEFAULT_PORT
  ;(async () => {
    for (;;) {
      if (await listen(port)) return
      await new Promise((r) => setTimeout(r, 2000))
    }
  })()
  return {}
}

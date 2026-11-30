// magpie.js 的请求封装：chatCompletion 对着本地假服务验证 POST 路径；其余（runMagpie、readGatewayAddr、
// gatewayJson）已在真实 magpie / 真实网关上只读冒烟验证过（loadContext 冒烟）。
import { test } from "node:test"
import assert from "node:assert/strict"
import { createServer } from "node:http"
import { chatCompletion } from "../src/magpie.js"

test("chatCompletion POST /v1/chat/completions，带认证头，返回解析后的响应体", async () => {
  const seen = {}
  const server = createServer((req, res) => {
    let body = ""
    req.on("data", (d) => (body += d))
    req.on("end", () => {
      seen.method = req.method
      seen.url = req.url
      seen.auth = req.headers.authorization
      seen.body = JSON.parse(body)
      res.setHeader("content-type", "application/json")
      res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: '{"rules":[]}' } }] }))
    })
  })
  await new Promise((r) => server.listen(0, "127.0.0.1", r))
  const port = server.address().port
  try {
    const out = await chatCompletion({
      addr: `127.0.0.1:${port}`,
      model: "zcode/GLM-5.3-Flash-Trial",
      messages: [{ role: "user", content: "plan" }],
      maxTokens: 100,
    })
    assert.equal(out.choices[0].message.content, '{"rules":[]}')
    assert.equal(seen.method, "POST")
    assert.equal(seen.url, "/v1/chat/completions")
    assert.equal(seen.auth, "Bearer magpie")
    assert.equal(seen.body.model, "zcode/GLM-5.3-Flash-Trial")
    assert.equal(seen.body.max_tokens, 100)
  } finally {
    server.close()
  }
})

test("chatCompletion：非 200 回包抛错并带状态码", async () => {
  const server = createServer((req, res) => {
    res.statusCode = 502
    res.end("bad gateway")
  })
  await new Promise((r) => server.listen(0, "127.0.0.1", r))
  try {
    await assert.rejects(
      chatCompletion({ addr: `127.0.0.1:${server.address().port}`, model: "m", messages: [] }),
      /502/,
    )
  } finally {
    server.close()
  }
})

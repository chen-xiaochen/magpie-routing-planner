// 网关钩子跑在 Bun 上：每个 agent 请求在路由前跑一次，在中间件之前。规范见
// https://usemagpie.ai/docs/plugins#gateway-request
// onRequest 返回对象即替换请求，返回 undefined 保持原样；不能拒绝请求。
// 改 model、stream、工具声明会被回滚并记为失败。默认超时 1 秒，请求 I/O 要带 ctx.signal。
// ctx.query 是最新一条用户消息的文字；授权头永远不会给钩子。

export async function onRequest(body, ctx) {
  // 只处理带 messages 数组的请求（Chat Completions），其它协议保持原样
  if (!Array.isArray(body.messages)) return
  const note = await fetch(`${ctx.options.serverUrl}/recall?q=${encodeURIComponent(ctx.query ?? "")}`, { signal: ctx.signal })
    .then((r) => (r.ok ? r.text() : ""))
    .catch(() => "")
  if (!note) return
  body.messages.unshift({ role: "system", content: note })
  return body
}

// 请求结束后的尽力通知，不能改回复，也不会拖住流
export async function onResponse(reply, ctx) {}

// 订阅账号需要重新登录时收到一次：event 是 {provider, providerName, account, state, endsAt?}，不带 token
export async function onSignIn(event, ctx) {}

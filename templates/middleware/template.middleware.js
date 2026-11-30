// 例子改自官方文档「Gateway middleware」：https://usemagpie.ai/docs/plugins#middleware
// 中间件跑在网关进程内的 moejs 上：单文件，不 import 外部包，没有 fetch 和定时器。
// 请求体和事件是 agent 自己的 API（看 ctx.protocol）。返回对象即替换，什么都不返回即原样放行。
// 钩子抛错或超时（请求 250ms、事件 50ms），magpie 当它不存在。
// 选项在 package.json 的 magpie.options 里给样例，用户保存前中间件是空着跑的。

export const events = ["message_start"]

export function onRequest(body, ctx) {
  ctx.state.asked = body.model
  const to = ctx.options.mapping?.[body.model]
  if (to) body.model = to
  if ((ctx.options.blocked ?? []).includes(body.model)) return ctx.reject(403, "not this model")
  return body
}

export function onEvent(ev, ctx) {
  ev.message.model = ctx.state.asked // the agent sees the name it asked for
  return ev
}

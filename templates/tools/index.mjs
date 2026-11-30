// 工具经 magpie 的 MCP 服务 /mcp/magpie/tools 提供给所有 agent，名字是 <插件短名>_<工具名>。
// 短名由 magpie 从包名推导：包名 template-tools 在 0.1.5052 上列出来是 tools_ping，改名后以 magpie plugin 列出的为准。
// args 是 JSON Schema：magpie 先按它校验入参，再调 execute。返回字符串按文本发，对象按 JSON 发。
// 入口模块里每个导出的函数都会被当成插件，测试要用的辅助函数挂到 export const _internal 上。
export const Tools = async () => ({
  tool: {
    ping: {
      description: "Answer with the text it is given.",
      args: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
      async execute({ text }) {
        return text
      },
    },
  },
})

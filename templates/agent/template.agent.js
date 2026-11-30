// 例子改自官方文档「Agent plugins」的 Aider 例子：https://usemagpie.ai/docs/plugins#agents
// 给一个 magpie 没有内置接入的 agent 声明：它在哪里存模型、还要写哪些键。
// 跑在 moejs 上：单文件，不 import 外部包，没有 Node API。
// id 不能是 magpie 自己的 agent（codex、claude 等）。

export const agent = {
  id: "myagent",
  name: "My Agent",
  bin: "myagent", // PATH 上的命令；dir 是能说明它已安装的文件夹
  config: "~/.myagent/config.json", // magpie 改的就是这个文件，没有就创建
  model: "model", // 模型在这个文件里的键，点路径
  prefix: "openai/", // 写在 magpie 模型 id 前面，经 LiteLLM 走 OpenAI 兼容端点的 agent 用 openai/
  notice: "My Agent 启动时才读配置：换模型后重启它。",
}

// 模型之外还要写的键，按键路径给。gateway: { url, v1, key }，model: { id, name, ... }
export function connect({ gateway }) {
  return {
    base_url: gateway.v1,
    api_key: gateway.key,
  }
}

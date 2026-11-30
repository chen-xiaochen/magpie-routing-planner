// 夹具：形状照本机真实数据（magpie 0.1.5052，2026-11-30 抓的），账号字符串换成占位符。
export const groupDoc = {
  magpie: "routing-group",
  version: 1,
  group: {
    id: "zcodegroup",
    name: "ZCode 家族",
    note: "主力分组",
    members: ["zcode/GLM-5.4:low+high+max", "zcode/GLM-5.3", "zcode/GLM-5.3-Flash-Trial", "zcode/GLM-5.3-Flash"],
    routing: "order",
    rules: [
      { use: "zcode/GLM-5.4:low+high+max", effort: "low", agents: ["plan"], pause: true },
      { use: "zcode/GLM-5.3-Flash-Trial", more: ["zcode/GLM-5.3-Flash"], compact: true },
      { use: "zcode/GLM-5.4:low+high+max", more: ["zcode/GLM-5.3"], intent: "a hard task: designing or reviewing architecture" },
    ],
    classifier: "group/free",
    classifierMore: ["openrouter/baidu/ernie-5.5-flash-preview:free"],
    intentSure: 3,
    classifyPrompt: "classify the user intent",
  },
}

// 有保留规则、路由外字段的整组导出，给合并往返用例。
export const docWithRetained = groupDoc

export const usage = {
  period: "30d",
  calls: 4308,
  models: [
    {
      id: "zcode/GLM-5.3-Flash-Trial @ user@example.com",
      provider: "zcode",
      model: "GLM-5.3-Flash-Trial",
      calls: 1000,
      errors: 10,
      timed: 100,
      ttft_ms: 700000,
      decode_ms: 200000,
      decode_out: 400000,
      reasoning: 0,
      output: 634074,
    },
    { id: "zcode/GLM-5.3-Flash-Trial @ user2@example.com", provider: "zcode", model: "GLM-5.3-Flash-Trial", calls: 500, errors: 5, timed: 50, ttft_ms: 400000, decode_ms: 100000, decode_out: 100000, reasoning: 0, output: 100000 },
    { id: "zcode/GLM-5.4 @ user@example.com", provider: "zcode", model: "GLM-5.4", calls: 1116, errors: 2, timed: 775, ttft_ms: 2316546, decode_ms: 12128066, decode_out: 1047028, reasoning: 500, output: 1126539 },
    { id: "zcode/GLM-5.3 @ user@example.com", provider: "zcode", model: "GLM-5.3", calls: 0, errors: 0, timed: 0, ttft_ms: 0, decode_ms: 0, decode_out: 0, reasoning: 0, output: 0 },
    { id: "other/never-used @ user@example.com", provider: "other", model: "never-used", calls: 99, errors: 1, timed: 10, ttft_ms: 5000, decode_ms: 10000, decode_out: 2000, reasoning: 0, output: 1000 },
  ],
}

export const models = {
  data: [
    {
      id: "group/free",
      display_name: "FREE",
      context_window: 1048576,
      reasoning: true,
      reasoning_levels: ["high"],
      modalities: { input: ["text", "image", "video", "audio"], output: ["text"] },
      pricing: { prompt: "0", completion: "0" },
    },
    {
      id: "zcode/GLM-5.4",
      display_name: "GLM-5.4",
      context_window: 200000,
      reasoning: true,
      reasoning_levels: ["low", "high", "max"],
      modalities: { input: ["text", "image"], output: ["text"] },
      // 订阅模型没有 pricing
    },
    {
      id: "zcode/GLM-5.3",
      display_name: "GLM-5.3",
      context_window: 128000,
      reasoning: true,
      reasoning_levels: ["low", "medium", "high"],
      modalities: { input: ["text"], output: ["text"] },
      pricing: { prompt: "0.0000006", completion: "0.0000022" },
    },
    {
      id: "zcode/GLM-5.3-Flash-Trial",
      display_name: "GLM-5.3-Flash-Trial",
      context_window: 128000,
      reasoning: true,
      reasoning_levels: ["low", "medium", "high"],
      modalities: { input: ["text"], output: ["text"] },
      // 订阅模型没有 pricing
    },
    {
      id: "zcode/GLM-5.3-Flash",
      display_name: "GLM-5.3-Flash",
      context_window: 128000,
      reasoning: true,
      reasoning_levels: ["none", "low", "medium", "high"],
      modalities: { input: ["text"], output: ["text"] },
      pricing: { prompt: "0", completion: "0" },
    },
  ],
}

export const quotas = {
  data: [
    {
      provider: "zcode",
      name: "ZCode",
      kind: "subscription",
      plan: "GLM Coding Lite",
      user: "user@example.com",
      windows: [
        { name: "5 hours", used: 95, remaining: 5, resetsAt: "2026-11-29T19:58:35.075Z" },
        { name: "GLM-5.3-Flash-Trial · ZCODE WEEKEND BUILD", used: 60.34, remaining: 39.66, resetsAt: "2026-11-30T01:00:00Z", amount: 181019903, limit: 300000000, display: "181019903 / 300000000" },
      ],
    },
    { provider: "qoder-cn", name: "Qoder CN", kind: "subscription", plan: "personal_standard", user: "user@example.com", windows: [] },
    { provider: "other", name: "Other", kind: "payg", user: "user@example.com", windows: [{ name: "credits", used: 1, remaining: 9, resetsAt: "2026-12-01T00:00:00Z" }] },
  ],
}

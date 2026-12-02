# magpie 插件开发规范（摘要）

> 来源：<https://usemagpie.ai/docs/plugins>（英文原版为准，中文版在 `/docs/zh/plugins`）、<https://github.com/magpie-community/plugins>。
> 摘要于 2026-11-29，对应本机 magpie 0.1.5052。官方迭代很快，细节拿不准时按锚点回原文核对。

## 从模板开始

1. `cp -r templates/<kind> packages/<name>`（kind 见下表；另有 `page-service`：页面加本地服务加工具，页面要按钮、要调后端时用），改 `package.json` 的 `name`。
2. `node scripts/try.mjs packages/<name>` 在沙箱里试装，看加载错误；加 `--expect <文本>` 时输出里没有这段文本就退出码 1。要登录再 `node scripts/try.mjs packages/<name> login <provider>`。
3. 能加载后再装进真实的 magpie：`magpie plugin add ./packages/<name>`。

## 六种插件

| 种类 | 运行在 | package.json | 入口导出 |
| --- | --- | --- | --- |
| 供应商（provider） | Bun 插件宿主 | `main` 指向入口 | `async (input, options) => { config?, auth?, provider?, "chat.headers"? }` |
| 工具（tools） | Bun 插件宿主 | 同上 | 同上，返回 `{ tool: { <name>: { description, args, execute } } }` |
| 网关钩子（hooks） | Bun 插件宿主 | `"magpie": { "hooks": "./hooks.js" }` | 具名 `onRequest`、`onResponse`、`onSignIn` |
| 中间件／路由（middleware） | moejs，网关进程内 | `"magpie": { "middleware": "./x.middleware.js" }` 或 `{ "gateway": "./x.gateway.js" }` | `onRequest`、`onAccount`、`onProvider`、`onEvent`、`onResponse`；`strategies`、`onUsage` |
| Agent | moejs | `"magpie": { "agent": "./x.agent.js" }` | `agent`、`connect?`、`own?` |
| 页面／面板（page） | 沙箱 iframe | `"magpie": { "page": { title, file, icon }, "permissions": [...] }` | 无模块，经 `_magpie/bridge.js` 通信 |

- 一个包可以同时是其中几种。
- 单文件也能装：`magpie plugin add ./x.middleware.js`（另有 `*.hooks.*`、`*.gateway.js`、`*.agent.js`）。
- 工具经 magpie 的 MCP 服务 `/mcp/magpie/tools` 提供给所有 agent，名字是 `<插件短名>_<工具名>`。短名由 magpie 从包名推导（`template-tools` 在 0.1.5052 上是 `tools`，`weather-tools` 是 `weather-tools`），以 `magpie plugin` 列出的为准。一个工具最多跑 55 秒。

## 加载规则

- 入口查找顺序：`exports["./server"]` → `main` → `exports["."]`，都没有再找 `index.ts|tsx|js|mjs|cjs`。
- 入口模块里**每个导出的函数都会被当成插件调用**，测试要用的辅助函数挂到 `export const _internal = {…}` 上。
- 安装来源：npm 包名、`npm:<name>`、`github:owner/repo`、本地路径。npm 包用 `bun add` 装，**不跑安装脚本**（依赖 `postinstall` 的包装不上）；路径就地在原处加载。
- 改了代码：终端里每次 `magpie` 命令都重新加载；App 里要把插件关再开。
- 官方 SDK 是 `@opencode-ai/plugin`。零依赖也行：工具的 `args` 可以直接写 JSON Schema。

## 供应商插件

- `config` 钩子里用 `cfg.provider[id] ??= {...}` 声明供应商，不覆盖用户配置。`npm` 字段决定请求的 API 形状：
  - `@ai-sdk/openai-compatible` → Chat Completions `/chat/completions`
  - `@ai-sdk/openai` → Responses `/responses`
  - `@ai-sdk/anthropic` → Messages `/messages`
  - `@ai-sdk/google` → Gemini
- `auth`：`{ provider, methods, loader, usage?, refresh?, checkin? }`。登录方式 `type` 为 `api` 或 `oauth`。
- `loader(getAuth)` 返回 `{ baseURL, apiKey, headers, fetch }`；`fetch` 收到的已经是目标 API 形状的请求体。
- magpie 自有钩子（OpenCode 会忽略）：`auth.usage`（额度）、`auth.refresh`（续期）、`auth.checkin`（签到）。
- 供应商 id 与 magpie 内置或预设重名时，会被叫作 `<id>-plugin`，取一个只属于自己的 id。
- 登录失效：抛 `Object.assign(new Error(…), { signIn: "expired" })`，或在响应头里给 `X-Magpie-Sign-In: expired | kept | renewed`。
- 模型不给用时回 403 或 404，不要回 401（401 会被读成登录失效）。

## moejs 运行时（中间件／路由／Agent）

- 单文件，只能相对路径 import 插件内的文件；没有 `node_modules`、`fetch`、定时器和 Node API。
- 超时：请求或回复 250ms，流事件 50ms，加载 1s。抛错或超时等于这个钩子不存在，请求原样放行。
- 在 `onRequest` 里改 `body.model` 可以改路由，`ctx.reject(status, message)` 可以拒绝请求。
- 设置从 `ctx.options` 读，用 `magpie plugin options <name> '<json>'` 写；`package.json` 的 `magpie.options` 是默认值样例，不保存选项时中间件是空着跑的。
- 钩子拿到的是 **agent 自己的 API**（看 `ctx.protocol`），不是供应商的。

## 网关钩子（hooks，Bun）

- 每个 agent 请求跑一次，在中间件之前。`onRequest(body, ctx)` 返回对象即替换请求，返回 `undefined` 保持原样；不能拒绝请求。
- 改 `model`、`stream`、工具声明会被回滚并记为失败。默认超时 1s（`gatewayTimeoutMs` 可设 100–30000）。
- 适合等待 I/O（比如召回项目上下文）：能用 `fetch`，配 `ctx.signal`。

## 页面（page）

- 纯 HTML/CSS/JS，不需要 Bun 和构建。沙箱 iframe：不能内联脚本、读不到窗口和存储。
- 和 magpie 说话只靠 `_magpie/bridge.js`：`magpie.ready`、`magpie.read(name, params)`、`magpie.options.get/set`、`magpie.theme`、`magpie.onTheme`、`magpie.openPlugin(name)`、`magpie.onAction(fn)`、`magpie.image.copy/save`。
- `magpie.read` 只能读 `permissions` 里声明过的，只有三个：`usage:summary`、`usage:day`、`providers:list`。读到的内容当公开信息看。
- **页面要按钮、要调后端，就配一个本地服务**（0.1.5052 有）：`"magpie": {"page": {"title": …, "file": …, "service": {"port": 3487, "option": "port"}}}` 加 `main`，没有 `main` 时 `service` 被忽略。宿主部分在 `127.0.0.1` 的这个端口上起 HTTP 服务；端口取 options 里的 `port`，没设就用 package.json 里的；被占时插件函数不要等它，后台重试，否则插件加载被卡住。
- **页面连服务只有一条路：把 frame 导航过去**（0.1.5052 实测）。插件页的 CSP 写死 `connect-src 'none'`（magpie 源码 `internal/gui/pluginpage.go` 的 `pagePolicy`），`fetch`、WebSocket、iframe 全被拦；bridge 自己也是靠 postMessage 让父窗口代跑的。页面取服务地址看 `magpie.service`：经 `magpie web` 在浏览器里打开时是 magpie 代理的地址（`…/_magpie/service/`），导航过去后 magpie 把请求转给 `127.0.0.1:<端口>`；在 App 窗口里是空串，回落到 `http://127.0.0.1:<端口>`（页面读不到 package.json，默认端口要在页面脚本里再写一份）。跳过去以后就是服务自己的页面，相对路径的 fetch 两边都落在服务上；沙箱 frame 的 origin 是 null，服务的回包要放行它——回显请求的 Origin（null 就回 `null`），不用 `*`。服务一旦有写操作或用户数据，还要加守卫：Host 只认 `127.0.0.1:<端口>` 和 `localhost:<端口>`（挡 DNS 重绑定），Origin 只放行 没有 / null / 本服务自己的（其余 403），带令牌的页面只回给导航（无 Origin 的请求），读接口和写接口都验令牌。写法参考本仓库 `packages/routing-planner/src/service.js` 和 magpie-translate 0.2.5 的 `src/server.mjs`。界面和状态都放服务的页面这一层，插件页只当入口。模板：`templates/page-service/`；官方样例：仓库 `internal/plugin/testdata/pageservice/`。
- 带宿主部分的插件，页面每调一次 `magpie.options.set` 都会让 magpie 重启插件宿主，服务跟着断。这类插件的设置走它自己的服务存。
- 页面脚本是经典脚本：用普通 `<script src>`，别用 `type="module"`（沙箱里 origin 是 null，module 会被 CORS 拒掉，社区插件 page-free-tokens 的经验），也不能用顶层 `await`，要异步就包一层 async IIFE。

## package.json 里的 magpie 字段

| 字段 | 作用 |
| --- | --- |
| `magpie.name` | 展示名（npm 名只能是 ASCII，中文名放这里），一行，≤80 字节 |
| `magpie.summary` | Discover 卡片简介 `{ "en": "…", "zh": "…" }`，每种语言一行，≤300 字节 |
| `magpie.icon` | 图标，`https://` 或 `data:image/…`，≤1MB |
| `magpie.maxConcurrency` | 每个账号的并发请求数，1–1000 |
| `magpie.options` | 选项的默认值样例 |

## 测试

- 开发中的插件**不要装进真实的 magpie**。用沙箱：`node scripts/try.mjs <插件目录> [--expect <文本>] [magpie 子命令…]`，它在 `.sandbox/<名字>` 下另起一套 HOME 和配置；目录后的参数原样透传给 magpie（`provider`、`models`、`quota`、`web` 是顶层命令，其余接在 `magpie plugin` 后面）。
- 加载失败的插件会在 `magpie plugin` 里说明原因；钩子报错和插件打印的内容以 `plugin: …` 行出现。
- 单元测试用 `bun test`，测 `_internal` 上的函数。本机 PATH 上没有 bun（magpie 自带的在 `~/.cache/magpie/bun`），要跑得先装。

## 发布与上架

- 发 npm 后用户按包名装：`magpie plugin add <name>`。关键词带 `opencode` 加 `auth`、`plugin`、`provider` 之一才能被插件搜索搜到。
- 深链：`magpie://plugin?name=<npm 包名>`。
- 进社区列表：给 magpie-community/plugins 的 `registry.json` 提 PR。
- GitHub 仓库打 `magpie-plugin` topic 会出现在 Discover → Unofficial，要求 `package.json` 在仓库根目录，monorepo 里的子包走 npm。
- 社区包命名：`@magpie-community/opencode-<name>-auth`、`middleware-<name>`、`tools-<name>`、`page-<name>`、`agent-<name>`；尽量零运行时依赖。

## 安全红线

- Bun 插件以你的权限运行，能看到请求里的全部内容（对话、工具结果）。只把数据发往用户指定的地方，不要写日志。
- 不要解决验证码：签到遇到 captcha 返回 `outcome: "captcha"`。

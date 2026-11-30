# Lead 记忆（env-fact 沉淀）

> 每个 loop 关闭时追加。给后续 Teamee 派活前按 WP 标题和关键词检索，命中条目整段注入 prompt。

## 2026-11-30 loop-20261130-routing-planner 路由组规则 AI 规划插件

- magpie 插件页 CSP 写死 `connect-src 'none'`：页面内 fetch 全拦，连本地服务只能整页导航（插件页做入口按钮，界面由服务的 `GET /` 给出）。
- 经 `magpie web` 打开时服务页落在代理子路径下：服务页的引用和 fetch 全用相对路径，绝对路径会打到 magpie 根上。
- `gatewayJson(path, {addr})` 必须传 addr：入口层用 `readGatewayAddr(directory)` 绑定后注入 deps，否则 `/state` 的 models 静默为空。
- 入口 `index.mjs` 只能导出一个插件函数（每个导出函数都会被当成插件）；可测构件拆到 `src/`，对 `index.mjs` 用源码正则断言导出列表。
- 规划模型要带思考强度后缀（如 `zcode/GLM-5.3-Flash-Trial:low`）：不带后缀会开高强度思考，35 秒预算内回不完，工具路径必超时。
- `magpie tool` 只认全名 `<插件短名>_<工具名>`（`routing-planner_plan_rules`）；规划调用的用量记在 agent `Bun` 名下。
- 写回 magpie 分组后的复核用解析后的深比较（键序不敏感），不要拿 `JSON.stringify` 的字符串比字节。
- `magpie group import - --over <id>` 对非成员 id 的规则静默丢弃（报成功）；成员移出分组时指向它的规则被连带删除。
- `slice(0, length - N)` 做「保留最近 N 个」时 `length < N` 会变负、从尾部删：必须 `Math.max(0, length - N)`，并测「不足 N 份」这条边界。
- `scripts/try.mjs` 不透传顶层 `group` 命令；沙箱里建分组要直接带沙箱环境变量（`HOME`、`USERPROFILE`、`XDG_*`、`MAGPIE_ADDR=127.0.0.1:3499`）跑 magpie。
- 规划模型对「排除性备注」（不要做某事）的遵守不可靠：提示词三处明示仍可能违反，模型说明还会说反话；这类要求要靠校验层兜底（如备注加结构化 `noFallback` 字段 + `validatePlan` 硬校验），纯文本备注靠模型自觉拦不住。
- `zcode/GLM-5.3-Flash-Trial` 的额度已在 ZCode 侧耗尽（HTTP 400 no active limited quota），引用它的规则在 zcodegroup 里标 `not served`；换规划模型用工具自带的 `--planner <模型>` 参数，一次性生效不持久化。
- `tool.js` 的 fmtRule 把 tokens 规则渲染成「长度≤1024」，magpie 的语义是「≥1024 才触发」，方向相反——疑似显示 bug，未核未改。
- Windows Git Bash 的 curl `-d` 传中文会变 GBK 乱码；可用性探测不受影响，传中文要走 fetch + JSON.stringify。
- 插件宿主空闲会退出（3488 随之关闭），`magpie tool` 走网关 3425 不需要宿主在线；改插件 settings 直接写文件即可（每次规划重新读）。
- `magpie group ls` 不是合法子命令，列分组用 `magpie groups`。
- Windows 的保留端口范围会变（`netsh int ipv4 show excludedportrange protocol=tcp`）：落进去的端口监听报 `EACCES`，表现成「127.0.0.1 拒绝连接」。选端口要远离这些范围（本项目用 3990），入口页 `app.js` 里硬编码的端口和 `package.json` 要一起改。
- 规划输入里不能放瞬时信号（额度窗口、近期错误率、首字延迟）：它们几小时就恢复，规划模型会拿它们当降档或排除的理由，而规则是长期生效的。只给稳定信号。
- magpie 要求每条规则至少一个条件（intent、compact、tokens、images 之一），无条件的规则整份导入都会被拒收。
- 写回后的复核只比规则和判断模型：magpie 导入时会归一别的字段（没有意图规则就去掉 `classifier`），拿整份文档做深比较会把正常写回误判成写坏。
- magpie 目录里下架的模型（比如额度耗尽的 Flash-Trial）建不了组，但已留在真实分组里的不受影响，只标 `not served`。
- 复核脚本和页面测试要注意：刷新页面后分组下拉回到第一项，要重新选；按钮在结果出现后的同一轮收尾里才恢复可用。
- Doukui loop 在本 harness 的适配：没有 Task List 工具，WP 状态记 `PROGRESS.md`；Teamee 后台跑，等完成通知当监控循环；用 Skill 工具调受门控的 dispatcher 后门控上锁，P1 批准后立即 `--reset`。

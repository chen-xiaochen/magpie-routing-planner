# 路由组规则 AI 规划插件：页面一键重排 magpie 路由组规则

**Context**：magpie 路由组的规则里模型名是写死的，成员一移出分组，指向它的规则就被连带删掉，只能逐条重写。这个插件让一个可更换的规划模型读分组现状和真实数据，替用户重排规则：独立页面上一个「开始规划」按钮，或对 agent 说一句话。

设计依据是 `docs/superpowers/specs/2026-11-29-routing-rules-planner-design.md`（第 3 版，已确认），流程、校验规则和超时语义以它为准。平台规则见 `reference/magpie-plugin-spec.md`。

执行约束：

- 写操作只在临时分组 `zz-planner-test` 上做，全程不碰 `zcodegroup` 和 `free` 两个真实分组。
- 开发中的插件先过沙箱；端到端才接真实网关 `127.0.0.1:3425`。
- 不提交 git。收尾时杀掉自己起的常驻进程，删掉临时分组。
- 需要人工在场的三处：WP-1 把模板装进真实 magpie、在 App 窗口里点一次按钮；WP-6 把正式插件装进真实 magpie；WP-6 在 App 窗口里点「开始规划」。装进真实 magpie 会重启插件宿主（正在输出的回复先跑完），新插件的服务会占一个端口。

已知风险：

- `magpie tool` 的调用没有实跑过，写法取自 `magpie --help` 和 `magpie tools`，WP-6 第一次跑时以实际输出为准。
- 带 `[verify:]` 的项由 `doukui verify` 机器判定，其余靠执行者自查或人工确认。

## WP-1: 改写沙箱脚本并新增页面服务模板
这一步里的浏览器验证是整份计划的地基：页面能不能连上插件自带的本地服务。这一步不通就停下来报告，后面的单元都依赖这条通道。

- [ ] 把 `scripts/try.sh` 改写成 `scripts/try.mjs`，行为不变（沙箱 HOME、沙箱缓存、从真实缓存拷 Bun、`MAGPIE_ADDR` 指向空端口），目录后的参数原样透传给 magpie，加 `--expect <文本>`：输出里没有这段文本就退出码 1。`doukui verify` 在 Windows 上用 cmd.exe 跑命令，bash 脚本和管道在那里用不了
- [ ] `reference/magpie-plugin-spec.md` 和 `CLAUDE.md` 里的 `bash scripts/try.sh` 改成 `node scripts/try.mjs`，删除 `try.sh`
- [ ] 建 `templates/page-service/`：`package.json` 声明 `main` 和 `magpie.page`（标题 `Page service`，`titles` 带 `zh`，`service` 带 `port` 和 `option: "port"`），照官方样例 `internal/plugin/testdata/pageservice/`
- [ ] `index.mjs` 导出一个插件函数，在 `127.0.0.1` 上起 HTTP 服务：端口取 options 里的 `port`，没取就用 `package.json` 里的；端口被占时不阻塞加载，后台重试
- [ ] `page/index.html` 加 `page/app.js`：一个按钮，点一下请求 `GET /hello` 并把回包显示出来；脚本用普通 `<script src>`；服务地址取 `magpie.service`，为空时用 `http://127.0.0.1:<端口>`
- [ ] [acceptance] 沙箱里模板能加载，列出这个页面 [verify: node scripts/try.mjs templates/page-service --expect "Page service"]
- [ ] [acceptance] 文档已同步 [verify: node -e "process.exit(require('fs').readFileSync('reference/magpie-plugin-spec.md','utf8').includes('page-service')?0:1)"]
- [ ] [integration] 浏览器分支：页面经 `magpie web` 打开时 `magpie.service` 非空。沙箱里起 `node scripts/try.mjs templates/page-service web --addr 127.0.0.1:3431 --no-open`，用 `webapp-testing` 的 Playwright 打开它打印的链接，进到这个插件的页面点按钮，页面显示出服务的回包（需要浏览器，命令验不了）；验完杀掉这个进程
- [ ] [integration] App 窗口分支：App 窗口里 `magpie.service` 是空串，页面回落到 `http://127.0.0.1:<端口>`。把模板装进真实 magpie（`magpie plugin add ./templates/page-service`），在 App 窗口里点一次按钮，页面显示出服务的回包；验完用 `magpie plugin rm` 卸掉（需要人工在场点一次，命令验不了）

## WP-2: 实现数据归并和规则处理
依赖 WP-1

- [ ] 从 `templates/page-service/` 复制出 `packages/routing-planner/`：改包名、页面标题（「路由规则规划」）、默认端口（避开 3425、3430、3431、3499）
- [ ] `src/magpie.js`：跑 `magpie` 命令（PATH 上找）、读 `<配置目录>/gateway.json` 里的网关地址、带超时请求网关接口
- [ ] `src/collect.js`：读分组导出的 JSON、`/v1/magpie/usage`、`/v1/models`、`/v1/magpie/quotas`，归并成成员表（id、订阅还是按量、目录价、上下文、能否看图、调用量、错误率、平均首字延迟、输出速度、思考 token 占比、额度窗口）
- [ ] `src/rules.js`：规则分类、计划校验、合并导出文档、规则前后差别
- [ ] [unit] 规则分类：字段只落在 `use`、`more`、`intent`、`compact`、`tokens`、`images`、`useEffort` 之内的算规划规则；带 `pause`、`effort`、`agents`、`time`、`where` 的算保留规则
- [ ] [unit] 校验：非成员 id、只有一个成员的规则、白名单外的字段、没有判断模型的意图规则、超过 20 条规则或 6 个意图，各自被拒并列出原因；合法计划通过
- [ ] [unit] 合并文档：保留规则在前且相对顺序不变；成员、路由、`note`、`classifierMore`、`intentSure`、`classifyPrompt` 原样
- [ ] [unit] 成员表：用量行按 `provider/model` 归并到成员，带 `:effort` 后缀或不同账号的行并成一行
- [ ] [acceptance] 单测全绿 [verify: node --test packages/routing-planner/test/*.test.mjs]

## WP-3: 实现规划流程
依赖 WP-2

- [ ] `src/prompt.js`：拼提示词（成员表、模型备注、当前规则、最近一份备份的规则、需求、规则写法和限制），解析规划模型回的 JSON
- [ ] `src/plan.js`：串起取数、规划、校验、备份、写回、复核；校验不过带问题清单重试一次，工具路径已用时超过 20 秒不重试
- [ ] 超时语义照设计文档：没进入写回就超时，什么都没写并给出原因；进入写回前剩余不足 10 秒就不进写回；写回一旦开始就跑完
- [ ] `src/apply.js`：备份存到 `<配置目录>/routing-planner/backups/`，每个分组留 10 份，能恢复
- [ ] `src/settings.js`：读写 `<配置目录>/routing-planner/settings.json`（规划模型、模型备注），规划模型默认 `zcode/GLM-5.3-Flash-Trial`
- [ ] [unit] 流程：规划模型回非法内容时什么都不写；超时发生在写回前时什么都不写；写回后复核不一致时恢复备份；规划结果合法时按「保留规则在前、规划规则在后」写回（规划模型、网关请求、`magpie` 命令都用假实现）
- [ ] [acceptance] 单测全绿 [verify: node --test packages/routing-planner/test/*.test.mjs]

## WP-4: 实现本地服务和工具
依赖 WP-3

- [ ] `index.mjs`：插件函数启动服务，返回工具 `plan_rules(group, request?, planner?)`；页面和工具走同一个核心函数
- [ ] 接口：`GET /state`、`POST /plan`、`POST /undo`、`PUT /settings`；带 CORS 头，放行带 `authorization` 和 `content-type` 的预检
- [ ] 令牌：启动时生成随机令牌写进 `page/data.js`，写操作校验令牌；`page/data.js` 进 `.gitignore`
- [ ] 同一个分组同时只跑一个规划；页面路径总时限 120 秒（调规划模型最多 100 秒），工具路径 50 秒（最多 35 秒）
- [ ] [unit] 服务：不带令牌的写操作回 401；同一分组重复提交回 409；`GET /state` 给出分组、模型和设置（端口取 0，依赖用假实现）
- [ ] [acceptance] 沙箱里插件能加载并列出工具 [verify: node scripts/try.mjs packages/routing-planner --expect plan_rules]

## WP-5: 实现页面
依赖 WP-4

- [ ] `page/`：分组下拉、规划模型下拉（记住上次选的）、需求输入框、「开始规划」按钮、模型备注（可增删）、结果区（新规则表、和上一版的差别、规划说明）、「恢复上一版」按钮
- [ ] 状态：进行中转圈；出错时写明原因；成功后显示备份路径和恢复方式
- [ ] 样式用 `--magpie-*` 变量，亮暗主题都看过；不写说明书式的小字
- [ ] [unit] 页面静态检查：`index.html` 只引外部脚本、没有内联脚本；`app.js` 取服务地址时先看 `magpie.service` [verify: node --test packages/routing-planner/test/*.test.mjs]
- [ ] [integration] 浏览器里打开页面：沙箱里起 `node scripts/try.mjs packages/routing-planner web --addr 127.0.0.1:3431 --no-open`，用 Playwright 打开；两个下拉有内容，点按钮后有结果或明确的原因（沙箱里没有可用模型时显示原因）；亮暗主题各截一张图；验完杀掉这个进程（需要浏览器，命令验不了）

## WP-6: 端到端验证与收尾
依赖 WP-3
依赖 WP-4
依赖 WP-5

- [ ] 真实 magpie 里照 `zcodegroup` 的成员建临时分组 `zz-planner-test`
- [ ] 把插件装进真实 magpie：`magpie plugin add ./packages/routing-planner`
- [ ] 页面路径跑一次：在真实 App 里（或经 `magpie web` 用 Playwright）打开页面，选这个临时分组，点「开始规划」；规则写回，每条规划规则至少两个成员，备份文件生成；点「恢复上一版」后规则回到上一版
- [ ] 工具路径跑一次：`magpie tool plan_rules --group zz-planner-test`，工具名和参数写法以 `magpie tools` 列出的为准（本机现有工具按短名列出，如 `web_search`）
- [ ] 换一个规划模型再跑一次，用量页里能看到这次规划用的是新模型
- [ ] 规划结果和成员表对照看一遍：意图分类和模型档次对得上，备注里写的限制落在了规则上
- [ ] 删掉临时分组 `zz-planner-test`
- [ ] 写 `README.md`：怎么打开页面、怎么调工具、怎么恢复上一版、怎么换端口和规划模型
- [ ] [integration] App 窗口里侧边栏出现「路由规则规划」，选分组和规划模型后点「开始规划」能出结果（需要人工在 App 里点一次，命令验不了）
- [ ] [acceptance] 单测全绿 [verify: node --test packages/routing-planner/test/*.test.mjs]
- [ ] [acceptance] 插件已在真实 magpie 里 [verify: node -e "process.exit(require('child_process').execSync('magpie plugin').toString().includes('routing-planner')?0:1)"]
- [ ] [acceptance] 临时分组已删除 [verify: node -e "process.exit(require('child_process').execSync('magpie groups').toString().includes('zz-planner-test')?1:0)"]
- [ ] 收尾：杀掉自己起的常驻进程，`git status` 里没有 `.sandbox` 和 `page/data.js`

## 成功标准
- 全部工作单元的 checklist 通过
- 单测全绿：`node --test packages/routing-planner/test/*.test.mjs`
- 沙箱里插件能加载，`magpie plugin` 列出工具 `plan_rules` 和页面
- 真实 magpie 的 App 里能打开「路由规则规划」，选分组和规划模型后点「开始规划」，规则被重排并写回
- 每条规划规则至少两个成员；规划模型回的内容不合法时什么都不写，并说明原因
- 规划模型可以在页面上更换，下一次规划用新模型
- 模型备注里写的限制（如限制 GLM-5.4 的思考强度）能体现在规则里
- 手写的时段、目录、Agent 条件和暂停规则保持原样
- 每次写回前有备份，能恢复上一版

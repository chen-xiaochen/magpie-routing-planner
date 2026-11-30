# routing-planner

magpie 插件：用规划模型重排路由组的规则。读分组现状和真实用量数据，生成意图/压缩/长度/带图规则并写回；写回前自动备份，可一键恢复上一版。

## 打开页面

magpie App → 侧边栏「插件」组 → 「路由规则规划」。页面会跳到插件本地服务页（`http://127.0.0.1:3488`）。

## 开始规划

页面上选分组和规划模型，点「开始规划」，等 10-40 秒出结果。

- 规划模型选**带 `:low` 后缀**的（如 `zcode/GLM-5.3-Flash:low`），否则高强度思考会超时失败
- 模型备注可勾「**不进替补**」：这是硬要求，校验会拒绝把它放进任何替补的规划，不合法就整体打回
- 规划结果不合法或超时时什么都不写，分组保持原样，并说明原因
- 手写的时段、目录、Agent 条件和暂停规则原样保留

## 恢复上一版

页面上点「恢复上一版」。备份文件在 `<配置目录>/routing-planner/backups/`（Windows 默认 `C:\Users\<用户>\.config\magpie\routing-planner\backups\`）。

## 命令行调工具

```
magpie tool routing-planner_plan_rules --group <分组>
```

可带 `--planner <模型id>`（同样建议带 `:low` 后缀）和 `--request "<一句话需求>"`。工具全名以 `magpie tools` 列出的为准。

## 换规划模型

页面上拉一次就记住（存在插件 settings 里）；或直接调服务：

```
TOKEN=$(curl -s http://127.0.0.1:3488/ | grep -o '__TOKEN__ = "[0-9a-f]*"' | grep -o '[0-9a-f]\{16,\}')
curl -X PUT http://127.0.0.1:3488/settings -H "authorization: Bearer $TOKEN" \
  -H "content-type: application/json" -d '{"planner":"<模型id>"}'
```

## 换端口

```
magpie plugin options routing-planner '{"port":<端口>}'
```

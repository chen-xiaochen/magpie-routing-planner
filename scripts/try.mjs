#!/usr/bin/env node
// 在沙箱里用 magpie 试装一个插件，不碰真实的 magpie、agent 和登录。
//   node scripts/try.mjs <插件目录>                         试装并列出它给出的供应商、工具和页面
//   node scripts/try.mjs <插件目录> --expect <文本>          同上，输出里没有这段文本就退出码 1
//   node scripts/try.mjs <插件目录> login <id>               在沙箱里登录
//   node scripts/try.mjs <插件目录> provider test <id>       发一个最小请求
//   node scripts/try.mjs <插件目录> web --addr 127.0.0.1:3431 --no-open   沙箱里的 App 窗口，开在浏览器里
// 目录后的参数原样透传给 magpie（--expect 是脚本自己的，不透传）：没给跑 magpie plugin；
// provider、models、quota、groups、group、web 是 magpie 的顶层命令，其余接在 magpie plugin 后面。
// 想从头来过：删掉 .sandbox/<插件目录名>。MAGPIE 是 magpie 可执行文件，默认取 PATH 上的。
// 改自 magpie-community/plugins 的 scripts/try.sh（MIT）。
import { spawnSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { basename, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const [target, ...rest] = process.argv.slice(2)
if (!target) {
  console.error("用法: node scripts/try.mjs <插件目录> [--expect <文本>] [magpie 参数…]")
  process.exit(2)
}
let expect = ""
const args = []
for (let i = 0; i < rest.length; i++) {
  if (rest[i] === "--expect") expect = rest[++i] ?? ""
  else args.push(rest[i])
}

const root = fileURLToPath(new URL("../", import.meta.url))
const dir = resolve(target)
const sb = join(root, ".sandbox", basename(dir))
mkdirSync(sb, { recursive: true })

// Bun 从真实缓存拷一份到沙箱共用的缓存里：不用联网下载，也不写真实缓存。拷不到就由 magpie 自己下载。
// install-cache 里是符号链接，Windows 上拷不了，也不需要，跳过。
const bunSrc = join(homedir(), ".cache", "magpie", "bun")
const bunDst = join(root, ".sandbox", ".cache", "magpie", "bun")
if (!existsSync(bunDst) && existsSync(bunSrc)) {
  cpSync(bunSrc, bunDst, { recursive: true, filter: (src) => basename(src) !== "install-cache" })
}

// HOME 和 USERPROFILE 都要给：Windows 上 magpie 的 home 取自 USERPROFILE。
// MAGPIE_ADDR 指向没人听的端口，沙箱不会连上真实网关。
const env = {
  PATH: process.env.PATH,
  SYSTEMROOT: process.env.SYSTEMROOT ?? "",
  TEMP: process.env.TEMP ?? "",
  TMP: process.env.TMP ?? "",
  HOME: sb,
  USERPROFILE: sb,
  XDG_CONFIG_HOME: join(sb, ".config"),
  XDG_CACHE_HOME: join(root, ".sandbox", ".cache"),
  MAGPIE_ADDR: "127.0.0.1:3499",
}
const bin = process.env.MAGPIE ?? "magpie"

// 带 --expect 时收集输出再判；不带时直接继承 stdio，长驻命令（web）才能实时看到链接。
// 返回退出码；check 为 false 时只看 magpie 自己的退出码（首次 plugin add 那一步）。
const run = (cmd, check = true) => {
  const collect = check && expect
  const r = spawnSync(
    bin,
    cmd,
    collect ? { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] } : { env, stdio: ["ignore", "inherit", "inherit"] },
  )
  if (r.error) {
    console.error(r.error.message)
    return 1
  }
  if (collect) {
    const out = (r.stdout ?? "") + (r.stderr ?? "")
    process.stdout.write(out)
    if (r.status === 0 && !out.includes(expect)) {
      console.error(`输出里没有「${expect}」`)
      return 1
    }
  }
  return r.status ?? 1
}

const added = join(sb, ".added")
if (!existsSync(added)) {
  const code = run(["plugin", "add", dir], false)
  if (code !== 0) process.exit(code)
  writeFileSync(added, "")
}

const TOP = new Set(["provider", "models", "quota", "groups", "group", "web"])
const cmd = args.length === 0 ? ["plugin"] : TOP.has(args[0]) ? args : ["plugin", ...args]
process.exit(run(cmd))

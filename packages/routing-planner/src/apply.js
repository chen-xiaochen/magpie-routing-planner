// 备份与恢复：写回前的分组文档存 <配置目录>/routing-planner/backups/，每个分组留最近 10 份。
// 文件名 <group>-<YYYYMMDD-HHmmss>.json，时间戳本地时间，字典序即时间序。
import { mkdir, readdir, readFile, writeFile, rm } from "node:fs/promises"
import { join } from "node:path"
import { runMagpie } from "./magpie.js"

export const backupDir = (directory) => join(directory, "routing-planner", "backups")

const stamp = (d) => {
  const p = (n) => String(n).padStart(2, "0")
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

const mine = async (dir, group) => {
  const files = await readdir(dir)
  return files.filter((f) => f.startsWith(`${group}-`) && f.endsWith(".json")).sort()
}

// 存一份备份并清理同分组旧备份到 10 份，返回文件路径。deps.now 可注入（测试用）。
export async function saveBackup(directory, group, doc, deps = {}) {
  const now = deps.now || Date.now
  const dir = backupDir(directory)
  await mkdir(dir, { recursive: true })
  const path = join(dir, `${group}-${stamp(new Date(now()))}.json`)
  await writeFile(path, JSON.stringify(doc, null, 2), "utf8")
  const files = await mine(dir, group)
  // 少于 10 份时 length-10 为负，slice(0, 负数) 会从尾部删，所以要钳到 0
  for (const f of files.slice(0, Math.max(0, files.length - 10))) await rm(join(dir, f))
  return path
}

// 最近一份备份：返回 {path, doc}；目录不存在、没有备份或解析不了都返回 null。
export async function latestBackup(directory, group) {
  let files
  try {
    files = await mine(backupDir(directory), group)
  } catch {
    return null
  }
  const f = files[files.length - 1]
  if (!f) return null
  const path = join(backupDir(directory), f)
  try {
    return { path, doc: JSON.parse(await readFile(path, "utf8")) }
  } catch {
    return null
  }
}

// 恢复：把备份文档原样经 stdin 导入回分组。
export const restoreBackup = (directory, group, doc, deps = {}) =>
  (deps.runMagpie || runMagpie)(["group", "import", "-", "--over", group], { input: JSON.stringify(doc) })

// [unit] apply.js：备份落盘、每组留 10 份、能按最近一份取回、恢复走 stdin 导入。
import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, readdir, readFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { saveBackup, latestBackup, restoreBackup, backupDir } from "../src/apply.js"
import { groupDoc } from "./fixtures.mjs"

test("saveBackup：时间戳文件名落盘，同分组清到 10 份，其他分组不动", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rp-apply-"))
  const now = () => new Date(2026, 10, 30, 12, 0, 0).getTime()
  for (let i = 0; i < 12; i++) {
    await saveBackup(dir, "g1", { i }, { now: () => now() + i * 1000 })
  }
  await saveBackup(dir, "g2", { other: true }, { now })
  const files = (await readdir(backupDir(dir))).filter((f) => f.startsWith("g1-"))
  assert.equal(files.length, 10)
  assert.ok(files[0].endsWith("g1-20261130-120002.json")) // 12 份清掉最旧的两份
  const latest = await latestBackup(dir, "g1")
  assert.equal(latest.doc.i, 11) // 留的是最新的
  assert.match(latest.path, /g1-20261130-120011\.json$/)
  assert.equal((await latestBackup(dir, "g2")).doc.other, true)
  // 备份内容就是写回前的分组文档
  const raw = JSON.parse(await readFile(latest.path, "utf8"))
  assert.equal(raw.i, 11)
})

test("latestBackup：没有备份目录或没有该分组的备份返回 null", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rp-apply-"))
  assert.equal(await latestBackup(dir, "g1"), null)
  await saveBackup(dir, "g1", { a: 1 })
  assert.equal(await latestBackup(dir, "g2"), null)
})

test("restoreBackup：把备份文档原样经 stdin 走 group import --over", async () => {
  const seen = []
  await restoreBackup("dir", "g1", groupDoc, { runMagpie: async (args, opts) => seen.push({ args, input: opts.input }) })
  assert.deepEqual(seen[0].args, ["group", "import", "-", "--over", "g1"])
  assert.deepEqual(JSON.parse(seen[0].input), groupDoc)
})

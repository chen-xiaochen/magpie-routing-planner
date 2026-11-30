// [unit] settings.js：缺文件/坏 JSON 用默认值不抛；写入合并、读回一致。
import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, mkdir, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { readSettings, writeSettings } from "../src/settings.js"

test("readSettings：文件不存在或解析失败都用默认值，不抛", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rp-settings-"))
  assert.deepEqual(await readSettings(dir), { planner: "zcode/GLM-5.3-Flash:low", notes: [] })
  await mkdir(join(dir, "routing-planner"), { recursive: true })
  await writeFile(join(dir, "routing-planner", "settings.json"), "{oops", "utf8")
  assert.deepEqual(await readSettings(dir), { planner: "zcode/GLM-5.3-Flash:low", notes: [] })
})

test("writeSettings：合并 patch，读回一致；notes 形状是 [{model, note, noFallback?}]", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rp-settings-"))
  const first = await writeSettings(dir, { planner: "zcode/GLM-5.4" })
  assert.equal(first.planner, "zcode/GLM-5.4")
  assert.deepEqual(first.notes, [])
  const second = await writeSettings(dir, {
    notes: [{ model: "zcode/GLM-5.4", note: "会过度思考：规则里限 low", noFallback: true }],
  })
  assert.equal(second.planner, "zcode/GLM-5.4") // 上一条没被冲掉
  const read = await readSettings(dir)
  assert.deepEqual(read, {
    planner: "zcode/GLM-5.4",
    notes: [{ model: "zcode/GLM-5.4", note: "会过度思考：规则里限 low", noFallback: true }],
  })
})

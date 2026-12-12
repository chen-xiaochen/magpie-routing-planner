// [unit] log.js：追加式过程日志，超 512KB 轮转成 log.old.txt，写失败不炸流程。
import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { appendLog, logPath } from "../src/log.js"

test("appendLog：追加带时间戳的条目并返回路径；超 512KB 轮转成 log.old.txt", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rp-log-"))
  try {
    const p = await appendLog(dir, "规划开始 group=g")
    assert.equal(p, logPath(dir))
    assert.ok(p.endsWith("log.txt"))
    let text = await readFile(p, "utf8")
    assert.match(text, /^\d{4}-\d{2}-\d{2}T[^\n]*规划开始 group=g\n/)
    await appendLog(dir, "第二行")
    text = await readFile(p, "utf8")
    assert.ok(text.includes("第二行"))
    assert.equal(text.split("\n").filter(Boolean).length, 2, "每次一条")

    // 超过 512KB：log.txt 挪去 log.old.txt，新文件从头写
    await writeFile(p, "x".repeat(600 * 1024))
    await appendLog(dir, "轮转后的新行")
    const old = await readFile(join(dir, "routing-planner", "log.old.txt"), "utf8")
    assert.ok(old.startsWith("x".repeat(100)), "旧内容整体挪去 log.old.txt")
    const fresh = await readFile(p, "utf8")
    assert.ok(!fresh.includes("x".repeat(100)), "新文件从头写")
    assert.ok(fresh.includes("轮转后的新行"))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("appendLog 写不了也不抛，路径照样返回（日志失败不炸主流程）", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rp-log-"))
  try {
    const blocker = join(dir, "blocker")
    await writeFile(blocker, "x")
    const p = await appendLog(blocker, "不该抛") // blocker 是文件，routing-planner 目录建不出来
    assert.ok(p.endsWith("log.txt"))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

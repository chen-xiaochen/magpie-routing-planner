// 路由规则规划页面脚本：拉 state 填下拉，POST plan 跑规划，PUT settings 记住规划模型和备注，POST undo 恢复上一版。
// 服务页不在插件页的 CSP 里（connect-src 'none' 只管插件页），同源 fetch 直接用。
// 接口一律相对路径：经 magpie web 打开时页面落在 …/_magpie/service/ 子路径下，绝对路径会打到 magpie 根上。
// 写操作都带 Bearer 令牌（服务渲染页面时内嵌的 window.__TOKEN__）。
// 主题：URL ?theme=dark|light 优先（插件入口页把 magpie 的主题传过来），没有就跟系统偏好。
;(() => {
  const theme = new URLSearchParams(location.search).get("theme")
  document.documentElement.dataset.theme =
    theme === "dark" || theme === "light" ? theme : matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"

  const $ = (id) => document.getElementById(id)
  const headers = { "content-type": "application/json", authorization: `Bearer ${window.__TOKEN__ || ""}` }
  const state = { groups: [], models: [], settings: {} }

  const esc = (s) =>
    String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c])

  const setStatus = (text, kind) => {
    const el = $("status")
    el.hidden = !text
    el.textContent = text || ""
    el.className = kind || ""
  }

  const fillSelect = (sel, items, current, emptyText) => {
    sel.innerHTML = ""
    if (!items.length) {
      sel.append(new Option(emptyText, ""))
      sel.disabled = true
      return
    }
    sel.disabled = false
    for (const it of items) sel.append(new Option(it.label, it.value))
    if (items.some((it) => it.value === current)) sel.value = current
  }

  // 条件列：intent 文字、压缩、tokens 阈值、带图；useEffort 落「思考强度」列。
  const condText = (r) =>
    [r.intent && `意图「${r.intent}」`, r.compact && "压缩", r.tokens && `长度超过 ${r.tokens}`, r.images && "带图"]
      .filter(Boolean)
      .join("，") || "其余请求"

  const rulesRows = (rules) =>
    (rules || [])
      .map(
        (r) =>
          `<tr><td>${esc(condText(r))}</td><td><code>${esc(r.use)}</code></td><td>${
            (r.more || []).map((m) => `<code>${esc(m)}</code>`).join("<br>") || "-"
          }</td><td>${r.useEffort ? esc(r.useEffort) : "-"}</td></tr>`,
      )
      .join("")

  const renderResult = (r) => {
    $("rules-body").innerHTML = rulesRows(r.rules)
    const diff = r.diff || []
    $("diff").innerHTML = (diff.length ? diff : ["和上一版一样"]).map((d) => `<li>${esc(d)}</li>`).join("")
    const notes = r.notes || []
    $("plan-notes-block").hidden = !notes.length
    $("plan-notes").innerHTML = notes.map((n) => `<li>${esc(n)}</li>`).join("")
    $("backup").textContent = r.backupPath
    $("result").hidden = false
    setStatus("")
  }

  const renderFailure = (r) => {
    if (r.stage === "validate") {
      setStatus(`规划没通过校验，什么都没写，分组保持原样：\n${(r.errors || []).map((e) => `· ${e}`).join("\n")}`, "err")
    } else {
      setStatus(`规划失败（${r.stage}）：${r.reason || "没有返回原因"}`, "err")
    }
  }

  const renderNotes = () => {
    const notes = state.settings.notes || []
    $("notes").innerHTML = notes.length
      ? notes
          .map(
            (n, i) =>
              `<div class="note-row"><code>${esc(n.model || "所有模型")}</code><span>${esc(n.note)}</span><label class="nofb"><input type="checkbox" data-nofb="${i}" ${n.noFallback ? "checked" : ""}>不进替补</label><button type="button" data-del="${i}">删</button></div>`,
          )
          .join("")
      : `<div class="note-row muted">还没有备注</div>`
    for (const b of $("notes").querySelectorAll("[data-del]")) {
      b.onclick = () => {
        notes.splice(Number(b.dataset.del), 1)
        renderNotes()
      }
    }
    for (const c of $("notes").querySelectorAll("[data-nofb]")) {
      c.onchange = () => {
        notes[Number(c.dataset.nofb)].noFallback = c.checked
        renderNotes()
      }
    }
  }

  $("plan").onclick = async () => {
    const group = $("group").value
    if (!group) {
      setStatus("先选一个分组", "err")
      return
    }
    $("plan").disabled = true
    $("busy").hidden = false
    $("result").hidden = true
    setStatus("")
    try {
      const res = await fetch("plan", {
        method: "POST",
        headers,
        body: JSON.stringify({
          group,
          request: $("request").value.trim(),
          planner: $("planner").value || undefined,
        }),
      })
      const r = await res.json()
      if (r.error) setStatus(r.error, "err")
      else if (r.ok) renderResult(r)
      else renderFailure(r)
    } catch (e) {
      setStatus(`连不上本地服务：${e.message}`, "err")
    } finally {
      $("plan").disabled = false
      $("busy").hidden = true
    }
  }

  // 规划模型「记住上次选的」：变更即存服务端，App 和 magpie web 两边下次进来都生效。
  $("planner").onchange = async () => {
    const planner = $("planner").value
    if (!planner) return
    try {
      const res = await fetch("settings", { method: "PUT", headers, body: JSON.stringify({ planner }) })
      if (res.ok) state.settings = await res.json()
    } catch {
      // 存不上不挡规划，只是下次进来不记得
    }
  }

  $("note-add").onclick = () => {
    const note = $("note-text").value.trim()
    if (!note) return
    const item = { model: $("note-model").value.trim(), note }
    if ($("note-nofb").checked) item.noFallback = true
    state.settings.notes = [...(state.settings.notes || []), item]
    $("note-model").value = ""
    $("note-text").value = ""
    $("note-nofb").checked = false
    renderNotes()
  }

  $("notes-save").onclick = async () => {
    try {
      const res = await fetch("settings", {
        method: "PUT",
        headers,
        body: JSON.stringify({ notes: state.settings.notes || [] }),
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      state.settings = await res.json()
      setStatus("备注已保存", "ok")
    } catch (e) {
      setStatus(`保存备注失败：${e.message}`, "err")
    }
  }

  $("undo").onclick = async () => {
    const group = $("group").value
    if (!group) return
    $("undo").disabled = true
    try {
      const res = await fetch("undo", { method: "POST", headers, body: JSON.stringify({ group }) })
      const r = await res.json()
      if (r.ok) {
        $("result").hidden = true
        setStatus(`已恢复备份 ${r.restored}，规则回到上一版`, "ok")
      } else {
        setStatus(r.error || "恢复失败", "err")
      }
    } catch (e) {
      setStatus(`恢复失败：${e.message}`, "err")
    } finally {
      $("undo").disabled = false
    }
  }

  ;(async () => {
    try {
      const res = await fetch("state")
      Object.assign(state, await res.json())
    } catch (e) {
      setStatus(`拉取状态失败：${e.message}`, "err")
      return
    }
    fillSelect($("group"), state.groups.map((g) => ({ label: g.name, value: g.id })), "", "没有可选分组")
    fillSelect(
      $("planner"),
      state.models.map((m) => ({ label: m.display_name || m.id, value: m.id })),
      state.settings.planner,
      "没有可选模型",
    )
    renderNotes()
    const missing = [!state.groups.length && "分组", !state.models.length && "模型"].filter(Boolean)
    if (missing.length) {
      $("hint").hidden = false
      $("hint").textContent = `没有可选的${missing.join("和")}，在 magpie 里建好后再刷新页面`
    }
  })()
})()

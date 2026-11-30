// 只能通过 _magpie/bridge.js 和 magpie 说话；magpie.read 只能读 package.json 的 magpie.permissions 里声明过的。
await magpie.ready // the window's theme, painted
const s = await magpie.read("usage:summary", { period: "today" })
document.getElementById("calls").textContent = `${s.calls} calls`

const opts = await magpie.options.get() // this plugin's own options
await magpie.options.set({ ...opts, hideCost: true })

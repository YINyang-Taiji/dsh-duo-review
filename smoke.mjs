import * as wb from "./channels.js";

const say = (o) => console.log(JSON.stringify(o));

const s = await wb.status({});
say({ step: "status", ok: s.ok, pages: (s.pages || []).length });

const sent = await wb.send({}, "只回复两个字符：OK。不要调用任何工具，不要新建文件。", { newTask: true });
say({ step: "send", ok: sent.ok, submitted: sent.submitted, sendDisabled: sent.sendDisabled, settle: sent.settleWaitMs });

const t0 = Date.now();
let last = null;
for (let i = 0; i < 20; i += 1) {
  await new Promise((r) => setTimeout(r, 6000));
  try {
    const rd = await wb.read({});
    const msgs = (rd && rd.messages) || [];
    const roles = msgs.map((m) => (m.role || m.kind || "?") + ":" + String(m.text || "").replace(/\s+/g, " ").slice(0, 40));
    last = { n: msgs.length, roles };
    const hasAssistant = msgs.some((m) => /assistant|bot|ai/i.test(String(m.role || m.kind || "")));
    if (hasAssistant) { say({ step: "read", waitedMs: Date.now() - t0, ...last }); break; }
  } catch (e) {
    last = { err: String((e && e.message) || e).slice(0, 200) };
  }
  if (i === 19) say({ step: "read-timeout", waitedMs: Date.now() - t0, ...last });
}

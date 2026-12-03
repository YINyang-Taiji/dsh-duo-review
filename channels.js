/**
 * channels.js — 自带的执行通道（不依赖 dsh-wb）。
 *
 * 这里只做三件事：探活、把字发进去、把回复读回来。
 * 底下真正做 CDP 的是 vendor/wb-gui.js（dsh-wb 的 MIT 副本，见 vendor/LICENSE-dsh-wb.md）。
 *
 * 边界（写进工具描述里，别让模型误以为这是"读心"）：
 *   - CDP 没有工具调用遥测：只认磁盘产物，模型说什么只算"它说了什么"。
 *   - relaunch 会真的关掉用户正在用的 WorkBuddy，然后再带调试端口拉起。
 *   - 一次只驱动一个对话；换对话前先 new_task。
 */
import { PLATFORM, relaunchWorkbuddy, workbuddyPaths } from "./platform.mjs";
import {
  cdpVersion,
  evaluateOnPage,
  listTargets,
  listModelsViaGui,
  newTaskViaGui,
  openViaGui,
  readViaGui,
  sendViaComposer,
} from "./vendor/wb-gui.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function cdpConfig(cfg = {}) {
  return {
    cdpPort: Number(cfg.cdpPort) || 9223,
    httpTimeoutMs: Number(cfg.httpTimeoutMs) || 4000,
    connectTimeoutMs: Number(cfg.connectTimeoutMs) || 6000,
    evalTimeoutMs: Number(cfg.evalTimeoutMs) || 20000,
    sendSettleMs: Number(cfg.sendSettleMs) || 1200,
  };
}

/** WorkBuddy 装在哪（三平台由 platform.mjs 统一判断）。 */
export { workbuddyPaths };

/** 探活：端口通不通、页面在不在、当前用哪个模型。 */
export async function status(cfg) {
  const c = cdpConfig(cfg);
  const wb = workbuddyPaths();
  const base = { port: c.cdpPort, workbuddy: wb };
  if (!wb.installed) {
    return { ok: false, ...base, reason: "这台机器没装 WorkBuddy", hint: "去 WorkBuddy 官网下载安装后再说；没有它就没有执行方" };
  }
  try {
    const version = await cdpVersion(c.cdpPort, c.httpTimeoutMs);
    const targets = await listTargets(c.cdpPort, c.httpTimeoutMs);
    const pages = targets
      .filter((t) => t.type === "page")
      .map((t) => ({ title: String(t.title || ""), url: String(t.url || "").slice(0, 160) }));
    return { ok: true, ...base, browser: version.Browser, ua: version["User-Agent"], pages };
  } catch (e) {
    return {
      ok: false,
      ...base,
      reason: String((e && e.message) || e),
      hint: "WorkBuddy 没开调试端口（常态，不是故障）：调 duo_wb_relaunch 会关掉它并带 --remote-debugging-port=" + c.cdpPort + " 重新拉起",
    };
  }
}

/** 新建任务，拿一个干净编辑器（换对话/防吞消息时必须先做）。 */
export async function newTask(cfg) {
  const c = cdpConfig(cfg);
  return newTaskViaGui(c);
}

/**
 * 单发锁：同一时刻只允许一个派单在窗口里打字。
 * 两个 send 并发会互相清空输入框（表现为消息被静默吞掉，不报错）。
 */
function lockPath() {
  return path.join(os.tmpdir(), "duo-wb-dispatch.lock");
}

export function lockState() {
  const p = lockPath();
  try {
    const j = JSON.parse(fs.readFileSync(p, "utf8"));
    const age = Date.now() - Number(j.ts || 0);
    return { path: p, holder: j, ageMs: age, stale: age > 15 * 60 * 1000 };
  } catch {
    return { path: p, holder: null, ageMs: 0, stale: true };
  }
}

function acquireLock(owner) {
  const st = lockState();
  if (st.holder && !st.stale) {
    const e = new Error("DISPATCH_BUSY: 另一个派单正在这个窗口里打字（" + (st.holder.owner || "?") + "，" + Math.round(st.ageMs / 1000) + "s 前）。等它结束，或确认它已死掉后删 " + st.path);
    e.code = "DISPATCH_BUSY";
    e.holder = st.holder;
    throw e;
  }
  fs.writeFileSync(lockPath(), JSON.stringify({ owner: String(owner || "duo-wb-send"), pid: process.pid, ts: Date.now() }), "utf8");
}

function releaseLock() {
  try { fs.unlinkSync(lockPath()); } catch {}
}

/** 编辑器回显 vs 原文：只报差异位置，不猜原因。 */
function compareEcho(want, got) {
  const a = String(want);
  const b = String(got == null ? "" : got);
  if (a === b) return { match: true };
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return {
    match: false,
    at: i,
    want: JSON.stringify(a.slice(Math.max(0, i - 30), i + 30)),
    got: JSON.stringify(b.slice(Math.max(0, i - 30), i + 30)),
    hint: "输入框里的字和你要发的不一致——先修字符串，再派单（任务包路径统一用正斜杠最稳）",
  };
}

/** 发一条消息。返回 submitted / 按钮状态 / 编辑器是否被清空 / 回显是否一致。 */
export async function send(cfg, text, options = {}) {
  const c = cdpConfig(cfg);
  const value = String(text || "").trim();
  if (!value) throw new Error("text 为空：要发给 WorkBuddy 的内容不能是空白");
  acquireLock(options.owner);
  try {
    if (options.session) await openViaGui(c, options.session);
    if (options.newTask) await newTaskViaGui(c);
    const r = await sendViaComposer(c, value, { settleMs: Number(options.settleMs) || c.sendSettleMs });
    return { ...r, echo: compareEcho(value, r && (r.typedText || r.text)) };
  } finally {
    releaseLock();
  }
}

/** 打开一个已有对话（按标题或序号），不新建——接着上一轮用。 */
export async function openSession(cfg, by) {
  const c = cdpConfig(cfg);
  if (!by || (!by.title && by.index == null)) throw new Error("openSession 需要 {title} 或 {index}：要接着哪个对话");
  return openViaGui(c, by);
}

/** 读当前对话的全部消息（含 user / assistant 角色）。 */
export async function read(cfg) {
  const c = cdpConfig(cfg);
  return readViaGui(c);
}

/** 当前对话可选的模型与倍率（决定花多少积分）。 */
export async function models(cfg) {
  const c = cdpConfig(cfg);
  return listModelsViaGui(c, { force: true });
}

/**
 * 带调试端口重启 WorkBuddy（会关掉用户当前窗口）。
 * win32 走计划任务；darwin 走 open -na；linux 直接 detached spawn。
 */
export async function relaunch(cfg, options = {}) {
  const c = cdpConfig(cfg);
  return relaunchWorkbuddy(c.cdpPort, { wbHome: cfg && cfg.wbHome, ...options, platform: PLATFORM });
}

/* --------------------------- 分组（WB 侧的任务分组） --------------------------- */

const BASE_MENU = ["置顶", "重命名", "分享任务", "分组", "打开文件夹", "批量操作", "归档", "删除任务"];

const SCRIPT_LIST_GROUPS = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const rows = [...document.querySelectorAll(".conversation-item")];
  if (!rows.length) return { ok: false, reason: "NO_CONVERSATIONS" };
  const more = rows[0].querySelector(".agent-card-more-button");
  if (!more) return { ok: false, reason: "NO_MORE_BUTTON" };
  more.click();
  await sleep(450);
  const items = () => [...document.querySelectorAll('[role="menuitem"],li')].filter((e) => e.offsetParent !== null && (e.innerText || "").trim());
  const entry = items().find((e) => (e.innerText || "").trim() === (argName));
  if (!entry) { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); return { ok: false, reason: "NO_MENU_ENTRY", seen: items().map((e) => (e.innerText || "").trim()).slice(0, 20) }; }
  entry.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  entry.click();
  await sleep(800);
  const base = BASE_MENU_SET;
  const texts = items().map((e) => (e.innerText || "").trim());
  let start = -1;
  texts.forEach((t, i) => { if (t === "分组") start = i; });
  const tail = start >= 0 ? texts.slice(start + 1) : [];
  const groups = [...new Set(tail.filter((t) => t && !base.has(t) && t !== "新建分组" && !["编", "窗", "帮", "关"].includes(t[0])))];
  document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  return { ok: true, groups };
})()`;

/** 列出 WorkBuddy 侧的任务分组（在会话卡的「更多 → 分组」子菜单里读）。 */
export async function groups(cfg) {
  const c = cdpConfig(cfg);
  const expr = SCRIPT_LIST_GROUPS
    .replace("(argName)", JSON.stringify("分组"))
    .replace("BASE_MENU_SET", "new Set(" + JSON.stringify(BASE_MENU) + ")");
  const r = await evaluateOnPage(c, expr);
  return r.value;
}

const SCRIPT_ENSURE_GROUP = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const name = (argName);
  const b = document.querySelector(".conversation-section-add-btn");
  if (!b) return { ok: false, reason: "NO_ADD_BTN" };
  b.click();
  await sleep(600);
  const dlg = [...document.querySelectorAll('[role="dialog"],dialog')].find((d) => d.offsetParent !== null);
  if (!dlg) return { ok: false, reason: "NO_DIALOG" };
  const inp = dlg.querySelector('input[placeholder="输入分组名称"]') || dlg.querySelector("input");
  if (!inp) return { ok: false, reason: "NO_NAME_INPUT" };
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
  setter.call(inp, name);
  inp.dispatchEvent(new Event("input", { bubbles: true }));
  await sleep(200);
  const save = [...dlg.querySelectorAll("button")].find((x) => /保存|确定/.test((x.innerText || "").trim()));
  if (!save) return { ok: false, reason: "NO_SAVE_BUTTON" };
  save.click();
  await sleep(700);
  const still = [...document.querySelectorAll('[role="dialog"]')].filter((d) => d.offsetParent !== null).length;
  return { ok: still === 0, created: name, dialogStillOpen: still };
})()`;

/** 确保存在名为 name 的分组（不存在就建）。建完不会自动整理已有会话。 */
export async function ensureGroup(cfg, name) {
  const c = cdpConfig(cfg);
  const want = String(name || "").trim();
  if (!want) throw new Error("ensureGroup 需要分组名");
  const have = await groups(cfg);
  const list = (have && have.groups) || [];
  if (list.includes(want)) return { ok: true, existed: true, groups: list };
  const r = await evaluateOnPage(c, SCRIPT_ENSURE_GROUP.replace("(argName)", JSON.stringify(want)));
  return { ...(r.value || {}), existed: false, before: list };
}

const SCRIPT_ASSIGN = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const title = (argTitle), group = (argGroup);
  const rows = [...document.querySelectorAll(".conversation-item")];
  let row = rows.find((r) => (r.innerText || "").includes(title));
  if (!row) {
    const show = [...document.querySelectorAll("button")].find((b) => /查看更多/.test(b.innerText || ""));
    if (show) { show.click(); await sleep(500); }
    row = [...document.querySelectorAll(".conversation-item")].find((r) => (r.innerText || "").includes(title));
  }
  if (!row) return { ok: false, reason: "NO_SUCH_CONVERSATION", title };
  row.scrollIntoView({ block: "center" });
  const more = row.querySelector(".agent-card-more-button");
  if (!more) return { ok: false, reason: "NO_MORE_BUTTON" };
  more.click();
  await sleep(450);
  const items = () => [...document.querySelectorAll('[role="menuitem"],li')].filter((e) => e.offsetParent !== null && (e.innerText || "").trim());
  const entry = items().find((e) => (e.innerText || "").trim() === "分组");
  if (!entry) { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); return { ok: false, reason: "NO_GROUP_ENTRY" }; }
  entry.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  entry.click();
  await sleep(700);
  const target = items().find((e) => (e.innerText || "").trim() === group);
  if (!target) { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); return { ok: false, reason: "GROUP_NOT_FOUND", group, saw: items().map((e) => (e.innerText || "").trim()).slice(0, 30) }; }
  target.click();
  await sleep(800);
  document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  return { ok: true, title, group };
})()`;

/** 把一个已有会话移进分组：title 用会话标题（子串匹配），group 为目标分组名。 */
export async function assignGroup(cfg, { title, group }) {
  const c = cdpConfig(cfg);
  if (!title) throw new Error("assignGroup 需要会话标题");
  if (!group) throw new Error("assignGroup 需要分组名");
  const expr = SCRIPT_ASSIGN.replace("(argTitle)", JSON.stringify(String(title))).replace("(argGroup)", JSON.stringify(String(group)));
  const r = await evaluateOnPage(c, expr);
  return r.value;
}

/** 窗口里的页面清单（多开窗口/多页面时才用得上；单窗口只有一个）。 */
export async function tabs(cfg) {
  const c = cdpConfig(cfg);
  const t = await listTargets(c.cdpPort, c.httpTimeoutMs);
  return (t || []).filter((x) => x.type === "page").map((x, i) => ({ index: i, title: String(x.title || ""), url: String(x.url || "").slice(0, 120) }));
}
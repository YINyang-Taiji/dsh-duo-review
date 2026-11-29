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
  listTargets,
  listModelsViaGui,
  newTaskViaGui,
  readViaGui,
  sendViaComposer,
} from "./vendor/wb-gui.js";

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

/** 发一条消息。返回 submitted / 按钮状态 / 编辑器是否被清空。 */
export async function send(cfg, text, options = {}) {
  const c = cdpConfig(cfg);
  const value = String(text || "").trim();
  if (!value) throw new Error("text 为空：要发给 WorkBuddy 的内容不能是空白");
  if (options.newTask) await newTaskViaGui(c);
  return sendViaComposer(c, value, { settleMs: Number(options.settleMs) || c.sendSettleMs });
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

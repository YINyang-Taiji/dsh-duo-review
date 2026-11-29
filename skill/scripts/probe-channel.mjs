#!/usr/bin/env node
/**
 * probe-channel.mjs — 派单前的通道体检（三平台通用：win32 / darwin / linux）。
 *
 * 只读。回答四个问题：机器上有没有 WorkBuddy、它开没开调试端口、
 * 有没有 python 跑台账、两端的技能铺没铺。
 *
 * 用法：
 *   node scripts/probe-channel.mjs            # 人话
 *   node scripts/probe-channel.mjs --json     # 机器可读（派单前存进台账用这个）
 *
 * 退出码：0 = 至少有 CDP 通道可用；2 = WorkBuddy 在但端口没起（跑 relaunch）；
 *         3 = 没装 WorkBuddy（执行方缺位，按 references/channels.md 降级）。
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const PORT = Number(process.env.DUO_CDP_PORT) || 9223;
const JSON_OUT = process.argv.includes("--json");

function workbuddy() {
  const home = process.env.WORKBUDDY_HOME || path.join(os.homedir(), ".workbuddy");
  let exe = "";
  if (process.platform === "win32") {
    exe = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "Programs", "WorkBuddy", "WorkBuddy.exe");
  } else if (process.platform === "darwin") {
    const app = ["/Applications/WorkBuddy.app", path.join(os.homedir(), "Applications", "WorkBuddy.app")].find((p) => existsSync(p)) || "/Applications/WorkBuddy.app";
    exe = path.join(app, "Contents", "MacOS", "WorkBuddy");
  } else {
    exe = ["/opt/WorkBuddy/workbuddy", "/usr/bin/workbuddy", "/usr/local/bin/workbuddy"].find((p) => existsSync(p)) || "";
  }
  return { home, exe, installed: existsSync(home) || Boolean(exe && existsSync(exe)) };
}

function python() {
  const cands = process.platform === "win32" ? ["python", "py"] : ["python3", "python"];
  for (const c of cands) {
    try {
      const out = execFileSync(c, ["-V"], { encoding: "utf8", timeout: 5000, windowsHide: true });
      return { ok: true, cmd: c, version: String(out).trim() };
    } catch { /* 下一个 */ }
  }
  return { ok: false, cmd: "", version: "" };
}

function skillVersion(dir) {
  try {
    const md = readFileSync(path.join(dir, "SKILL.md"), "utf8");
    const m = md.match(/^\s*version:\s*["']?([0-9][0-9.\-a-z]*)/im);
    return m ? m[1] : "unknown";
  } catch { return ""; }
}

function portOpen(port, timeoutMs = 800) {
  return new Promise((resolve) => {
    const sock = net.connect({ host: "127.0.0.1", port });
    let done = false;
    const finish = (v) => { if (!done) { done = true; try { sock.destroy(); } catch { /* ignore */ } resolve(v); } };
    sock.setTimeout(timeoutMs);
    sock.once("connect", () => finish(true));
    sock.once("timeout", () => finish(false));
    sock.once("error", () => finish(false));
  });
}

const wb = workbuddy();
const py = python();
const listening = wb.installed ? await portOpen(PORT) : false;
const home = os.homedir();
const report = {
  platform: process.platform,
  node: process.version,
  port: PORT,
  workbuddy: wb,
  cdp: { listening },
  python: py,
  dshSkill: { dir: path.join(home, ".agents", "skills", "duo-review"), version: skillVersion(path.join(home, ".agents", "skills", "duo-review")) || null },
  wbSkill: { dir: path.join(wb.home, "skills", "duo-review"), version: skillVersion(path.join(wb.home, "skills", "duo-review")) || null },
};
report.verdict = !wb.installed ? "NO_WORKBUDDY" : listening ? "CDP_READY" : "WB_NEEDS_RELAUNCH";
report.next = report.verdict === "CDP_READY"
  ? "直接派单：先 duo_wb_send（newTask=true）再 duo_wb_read 轮询"
  : report.verdict === "WB_NEEDS_RELAUNCH"
    ? "先 duo_wb_relaunch（会关掉当前 WorkBuddy 窗口），再 duo_wb_status"
    : "执行方缺位：按 references/channels.md 降级（codebuddy_ask → 子代理盲审 → 人工）";

if (JSON_OUT) console.log(JSON.stringify(report, null, 2));
else {
  console.log("通道体检  " + report.platform + " / node " + report.node);
  console.log("  WorkBuddy   " + (wb.installed ? "已装  " + (wb.exe || wb.home) : "没装"));
  console.log("  CDP :" + PORT + "    " + (listening ? "已监听" : "未监听"));
  console.log("  python      " + (py.ok ? py.version + "  (" + py.cmd + ")" : "没找到（台账门控需要）"));
  console.log("  复核方技能  " + (report.dshSkill.version ? "v" + report.dshSkill.version : "未装"));
  console.log("  执行方技能  " + (report.wbSkill.version ? "v" + report.wbSkill.version : "未铺"));
  console.log("  结论        " + report.verdict + " — " + report.next);
}
process.exit(report.verdict === "CDP_READY" ? 0 : report.verdict === "WB_NEEDS_RELAUNCH" ? 2 : 3);

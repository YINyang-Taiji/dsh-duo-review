#!/usr/bin/env node
/**
 * duo-review CLI — 三平台同一份入口（win32 / darwin / linux）。
 *
 * 用途有两层：
 *   1) WorkBuddy 连接器（CLI+Skill 方案）要求提供 init / auth / unAuth / status，
 *      这四个动作都由本文件承担；WorkBuddy 会自动装它、托管 Node、调度这几个子命令。
 *   2) 人也能直接用：装完插件想核一遍环境，跑 duo-review doctor 比翻日志快。
 *
 * 设计原则：所有子命令都输出结构化 JSON（--json）或人话（默认），
 * 且 status/doctor 严格只读——连接器规范要求 status 不得有副作用。
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PKG_DIR = path.dirname(HERE);
const VERSION = (() => {
  try { return JSON.parse(readFileSync(path.join(PKG_DIR, "package.json"), "utf8")).version || "0.0.0"; } catch { return "0.0.0"; }
})();

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--json") args.json = true;
    else if (a === "--force") args.force = true;
    else if (a === "--skill-dir") args.skillDir = argv[++i];
    else if (a === "--wb-home") args.wbHome = argv[++i];
    else if (a === "-h" || a === "--help") args.help = true;
    else args._.push(a);
  }
  return args;
}

function skillVersion(dir) {
  try {
    const md = readFileSync(path.join(dir, "SKILL.md"), "utf8");
    const m = md.match(/^\s*version:\s*["']?([0-9][0-9.\-a-z]*)/im);
    return m ? m[1] : "unknown";
  } catch { return ""; }
}

function portOpen(port, timeoutMs = 500) {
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

async function snapshot(opts = {}) {
  const { PLATFORM, findPython, workbuddyPaths } = await import("../platform.mjs");
  const skillDir = path.resolve(opts.skillDir || path.join(os.homedir(), ".agents", "skills", "duo-review"));
  const wbPaths = workbuddyPaths(opts.wbHome);
  const wbSkillsVersion = skillVersion(path.join(wbPaths.home, "skills", "duo-review"));
  const cdpPort = Number(opts.port) || 9223;
  return {
    name: "duo-review",
    version: VERSION,
    platform: PLATFORM,
    node: process.version,
    skill: { dir: skillDir, installed: existsSync(skillDir), version: skillVersion(skillDir) || null },
    workbuddy: {
      installed: wbPaths.installed,
      home: wbPaths.home,
      exe: wbPaths.exe || null,
      skillVersion: wbSkillsVersion || null,
    },
    channel: { kind: "cdp", port: cdpPort, listening: wbPaths.installed ? await portOpen(cdpPort) : false },
    python: findPython(),
  };
}

function human(s) {
  const yn = (b) => (b ? "OK" : "缺");
  return [
    "duo-review v" + s.version + "  (" + s.platform + ", node " + s.node + ")",
    "  复核方技能  " + yn(s.skill.installed) + "  " + (s.skill.dir || "") + (s.skill.version ? "  v" + s.skill.version : ""),
    "   执行方技能  " + yn(Boolean(s.workbuddy.skillVersion)) + "  " + path.join(s.workbuddy.home, "skills", "duo-review") + (s.workbuddy.skillVersion ? "  v" + s.workbuddy.skillVersion : ""),
    "   WorkBuddy   " + yn(s.workbuddy.installed) + "  " + (s.workbuddy.exe || s.workbuddy.home),
    "   CDP 通道    " + (s.channel.listening ? "已监听 :" + s.channel.port : "未监听 :" + s.channel.port + "（需要时跑 duo-review relaunch 或插件里的 duo_wb_relaunch）"),
    "   python      " + s.python.cmd + "  (" + s.python.source + ")",
  ].join("\n");
}

async function cmdStatus(args) {
  const s = await snapshot(args);
  console.log(args.json ? JSON.stringify(s, null, 2) : human(s));
  return 0;
}

async function cmdDoctor(args) {
  const s = await snapshot(args);
  const checks = [];
  const push = (name, ok, detail, fix) => checks.push({ name, ok, detail: detail || "", fix: ok ? "" : fix || "" });
  push("node >= 22.5", Number(process.versions.node.split(".")[0]) >= 22, process.version, "升级 Node（https://nodejs.org）");
  push("复核方技能已装", Boolean(s.skill.version), s.skill.dir, "duo-review install");
  push("WorkBuddy 已装", s.workbuddy.installed, s.workbuddy.exe || "", "去 WorkBuddy 官网下载安装");
  push("执行方技能已铺", Boolean(s.workbuddy.skillVersion), String(s.workbuddy.skillVersion || ""), "装 DSH 插件后会自动铺；也可手动拷到 " + path.join(s.workbuddy.home, "skills", "duo-review"));
  const py = execFileSyncSafe(s.python.cmd, ["-V"]);
  push("python 可用（台账门控需要）", py.ok, (py.out || py.err || "").trim(), "装 python3；或设 DUO_PYTHON 指向解释器");
  const failed = checks.filter((c) => !c.ok);
  if (args.json) console.log(JSON.stringify({ ...s, checks, ok: failed.length === 0 }, null, 2));
  else {
    console.log("duo-review doctor — v" + s.version + "  " + s.platform);
    for (const c of checks) console.log("  [" + (c.ok ? "OK" : "!!") + "] " + c.name + (c.detail ? "  " + c.detail : "") + (c.ok ? "" : "\n       → " + c.fix));
    console.log(failed.length ? "\n有 " + failed.length + " 项要处理。" : "\n全部通过。");
  }
  return failed.length ? 1 : 0;
}

function execFileSyncSafe(cmd, args) {
  try {
    const out = execFileSync(cmd, args, { encoding: "utf8", timeout: 8000, windowsHide: true });
    return { ok: true, out: String(out), err: "" };
  } catch (e) {
    return { ok: false, out: "", err: String((e && (e.stdout || e.message)) || e) };
  }
}

async function cmdInstall(args) {
  const { ensureAll, NOTICES } = await import("../bootstrap.js");
  const r = ensureAll({ skillDir: args.skillDir, wbHome: args.wbHome, force: Boolean(args.force) });
  if (args.json) console.log(JSON.stringify(r, null, 2));
  else {
    for (const side of ["skill", "workbuddy"]) {
      const x = r[side];
      console.log((side === "skill" ? "复核方（DSH）" : "执行方（WorkBuddy）") + "：" + x.action + (x.version ? " v" + x.version : "") + (x.dir ? " -> " + x.dir : "") + (x.files ? "（" + x.files + " 个文件）" : ""));
      for (const n of x.notes || []) console.log("  · " + n);
    }
    console.log("");
    for (const n of NOTICES) console.log("· " + n);
  }
  return r.skill && r.skill.action === "failed" ? 1 : 0;
}

/** 连接器规范里的 auth / unAuth：本工具不需要账号，写清"无需登录"并返回 0。 */
function cmdAuth(args, mode) {
  const body = {
    ok: true,
    auth: mode,
    required: false,
    reason: "duo-review 不连云端、不存凭证：复核在本地跑，执行靠本机 WorkBuddy 窗口或 CodeBuddy CLI。",
    hint: mode === "auth" ? "直接下一步：duo-review status" : "无需清理凭证",
  };
  console.log(args.json ? JSON.stringify(body, null, 2) : body.reason);
  return 0;
}

const HELP = [
  "duo-review v" + VERSION + " — DSH 审定 × WorkBuddy 执行的双人复核",
  "",
  "用法：duo-review <command> [--json] [--skill-dir DIR] [--wb-home DIR]",
  "",
  "  install     把复核方技能铺到 ~/.agents/skills，执行方技能铺到 ~/.workbuddy/skills（--force 覆盖）",
  "  status      只读：两端技能版本、WorkBuddy 位置、CDP 端口、python（连接器 status 用的就是它）",
  "  doctor      只读体检：逐项列出缺什么、怎么补；有缺失时退出码 1",
  "  auth        连接器约定动作（本工具无需登录，恒成功）",
  "  unAuth      同上，反向",
  "  relaunch    带调试端口重启 WorkBuddy（会关掉当前窗口）",
  "  version     打印版本",
  "",
  "示例：",
  "  npx dsh-duo-review install",
  "  npx dsh-duo-review doctor --json",
].join("\n");

async function main() {
  const argv = process.argv.slice(2);
  const args = parseArgs(argv);
  const cmd = args._[0] || (args.help ? "help" : "status");
  switch (cmd) {
    case "help": console.log(HELP); return 0;
    case "version": console.log(VERSION); return 0;
    case "install": return cmdInstall(args);
    case "status": return cmdStatus(args);
    case "doctor": return cmdDoctor(args);
    case "auth": return cmdAuth(args, "auth");
    case "unAuth": case "unauth": return cmdAuth(args, "unAuth");
    case "relaunch": {
      const { relaunchWorkbuddy } = await import("../platform.mjs");
      const r = await relaunchWorkbuddy(Number(args.port) || 9223, { wbHome: args.wbHome, confirm: true });
      console.log(args.json ? JSON.stringify(r, null, 2) : (r.ok ? "已带调试端口重启：" + r.exe : "重启失败：" + r.reason));
      return r.ok ? 0 : 1;
    }
    default:
      console.error("未知命令：" + cmd + "\n\n" + HELP);
      return 2;
  }
}

main().then((code) => process.exit(code)).catch((e) => {
  console.error(String((e && e.stack) || e));
  process.exit(1);
});

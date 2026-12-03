#!/usr/bin/env node
/**
 * install.mjs — 把 duo-review 装到这台机器（win32 / darwin / linux 同一份）。
 *
 * 为什么要有它：WorkBuddy 技能市场的包只带契约，用户还得把 DSH 侧装上。
 * 这个脚本就是那"一步"：找 dsh CLI → 装插件 → 复核方技能落位 → 打印下一步。
 * 装不上不猜、不改系统，只把确切原因和手工命令打出来。
 *
 * 用法：
 *   node scripts/install.mjs             # 自动：有 dsh CLI 就用它装，没有就打印手工步骤
 *   node scripts/install.mjs --check     # 只看环境，不动任何东西
 *   node scripts/install.mjs --dry-run   # 打印将要执行的命令
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const argv = process.argv.slice(2);
const CHECK = argv.includes("--check");
const DRY = argv.includes("--dry-run");
const PLATFORM = process.platform;
const isWin = PLATFORM === "win32";

function readVersion() {
  try {
    const md = readFileSync(new URL("../SKILL.md", import.meta.url), "utf8");
    const m = md.match(/^\s*version:\s*["']?([0-9][0-9.\-a-z]*)/im);
    return m ? m[1] : "?";
  } catch { return "?"; }
}

function findDsh() {
  const names = isWin ? ["dsh.cmd", "dsh.exe", "dsh"] : ["dsh"];
  const dirs = String(process.env.PATH || "").split(path.delimiter).filter(Boolean);
  if (isWin && process.env.APPDATA) dirs.push(path.join(process.env.APPDATA, "npm"));
  for (const d of dirs) for (const n of names) {
    const p = path.join(d, n);
    if (existsSync(p)) return p;
  }
  return "";
}

function findPython() {
  for (const c of isWin ? ["python", "py"] : ["python3", "python"]) {
    try { return { cmd: c, version: String(execFileSync(c, ["-V"], { encoding: "utf8", timeout: 5000, windowsHide: true })).trim() }; } catch { /* next */ }
  }
  return { cmd: "", version: "" };
}

function workbuddy() {
  const home = process.env.WORKBUDDY_HOME || path.join(os.homedir(), ".workbuddy");
  let exe = "";
  if (isWin) exe = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "Programs", "WorkBuddy", "WorkBuddy.exe");
  else if (PLATFORM === "darwin") {
    const app = ["/Applications/WorkBuddy.app", path.join(os.homedir(), "Applications", "WorkBuddy.app")].find((p) => existsSync(p));
    exe = app ? path.join(app, "Contents", "MacOS", "WorkBuddy") : "";
  } else exe = ["/opt/WorkBuddy/workbuddy", "/usr/bin/workbuddy", "/usr/local/bin/workbuddy"].find((p) => existsSync(p)) || "";
  return { home, exe, installed: existsSync(home) || Boolean(exe) };
}

function skillVersion(dir) {
  try {
    const m = readFileSync(path.join(dir, "SKILL.md"), "utf8").match(/^\s*version:\s*["']?([0-9][0-9.\-a-z]*)/im);
    return m ? m[1] : "unknown";
  } catch { return ""; }
}

const flag = (n, d = "") => {
  const i = argv.indexOf(n);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};

const version = readVersion();
const dsh = findDsh();

/* ---- DSH 侧：home / profile / 已装版本（不再假设目录固定 ---- */
function dshHome() {
  const cands = [process.env.DSH_HOME, path.join(os.homedir(), ".dsh"), isWin ? path.join(process.env.APPDATA || "", "dsh") : "", "/opt/dsh/home"];
  return cands.find((p) => p && existsSync(p)) || path.join(os.homedir(), ".dsh");
}

function dshProfiles(home) {
  const dir = path.join(home, "profiles");
  try { return readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); }
  catch { return []; }
}

function installedPlugin(home, profile) {
  const pkg = path.join(home, "profiles", profile, "package.json");
  try {
    const j = JSON.parse(readFileSync(pkg, "utf8"));
    const deps = j.dependencies || {};
    const key = Object.keys(deps).find((k) => /duo-review/.test(k));
    return key ? { key, spec: deps[key] } : null;
  } catch { return null; }
}

const HOME_DSH = dshHome();
const PROFILES = dshProfiles(HOME_DSH);
const PROFILE = flag("--profile", process.env.DSH_PROFILE || (PROFILES.includes("desktop") ? "desktop" : PROFILES[0] || "desktop"));
const HAVE = installedPlugin(HOME_DSH, PROFILE);
const py = findPython();
const wb = workbuddy();
const skillDir = flag("--skill-dir", process.env.DUO_SKILL_DIR || path.join(os.homedir(), ".agents", "skills", "duo-review"));
const wbSkillDir = path.join(wb.home, "skills", "duo-review");

console.log("duo-review 安装器 v" + version + "  (" + PLATFORM + ", node " + process.version + ")");
console.log("  dsh CLI     " + (dsh || "没找到"));
console.log("  python      " + (py.version || "没找到（台账门控用；先装 python3）"));
console.log("  WorkBuddy   " + (wb.installed ? wb.exe || wb.home : "没装（执行方缺位，只能先人工/子代理）"));
console.log("  DSH home    " + HOME_DSH);
console.log("  profile     " + PROFILE + (PROFILES.length ? "（可选：" + PROFILES.join(", ") + "）" : "（这个 home 下没找到 profiles 目录）"));
console.log("  插件        " + (HAVE ? "已装 " + HAVE.key + " " + HAVE.spec : "未装"));
console.log("  复核方技能  " + (skillVersion(skillDir) ? "v" + skillVersion(skillDir) + "  " + skillDir : "未装  " + skillDir));
console.log("  执行方技能  " + (skillVersion(wbSkillDir) ? "v" + skillVersion(wbSkillDir) + "  " + wbSkillDir : "未铺  " + wbSkillDir));

if (CHECK) {
  const ok = Boolean(dsh) && Boolean(py.cmd) && Boolean(skillVersion(skillDir));
  console.log(ok ? "\n--check：可继续（按上表补齐缺项即可）" : "\n--check：有缺项，见上表");
  process.exit(ok ? 0 : 1);
}

const cmd = [dsh || "dsh", "plugin", "--profile", PROFILE, "add", HAVE ? HAVE.spec : "dsh-duo-review"];
const printable = cmd.map((x) => (/\s/.test(x) ? '"' + x + '"' : x)).join(" ");
console.log("\n要执行的安装命令：\n  " + printable);
if (DRY) process.exit(0);

if (HAVE && !CHECK) {
  console.log("\n插件已经在 " + PROFILE + " 里了（" + HAVE.key + "），不重复装。");
  console.log("  插件版本落后就换成：dsh plugin --profile " + PROFILE + " add " + (HAVE.spec.startsWith("link:") || HAVE.spec.startsWith("github:") || HAVE.spec.startsWith("file:") ? HAVE.spec : "dsh-duo-review@latest"));
  console.log("  技能没落位就在 DSH 里调 duo_skill_install（force 可覆盖旧版）");
  console.log("\n下一步：WorkBuddy 窗口保持打开；CDP 端口没起时让复核方跑 duo_wb_relaunch");
  process.exit(0);
}

if (!dsh) {
  console.log("\n没找到 dsh CLI，手工两条路（任选）：");
  console.log("  A. 装好 DSH Desktop 后在它的终端里跑：" + printable);
  console.log("  B. 只手动铺技能：把本包目录复制到 " + skillDir);
  process.exit(1);
}

const r = spawnSync(cmd[0], cmd.slice(1), { stdio: "inherit", shell: isWin, windowsHide: true });
if (r.status !== 0) {
  console.log("\n安装命令返回 " + r.status + "：多半是没登录 npm 或网络问题，重跑一次即可；仍失败就把上面那行贴出来。");
  process.exit(r.status || 1);
}
console.log("\n完成。下一步：");
console.log("  1) 重启 DSH Desktop（插件在启动时注册工具）");
console.log("  2) 在 DSH 里说一句「用 duo-review 接这个任务」，复核方会先审单再派单");
console.log("  3) WorkBuddy 窗口保持打开；CDP 端口没起时让复核方跑 duo_wb_relaunch");
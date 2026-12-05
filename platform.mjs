/**
 * platform.mjs — 三平台（win32 / darwin / linux）事实探测，集中在一处。
 *
 * 为什么要单独一层：这个插件要在 Windows 和 macOS 上都跑得起来，
 * 凡是"路径长什么样""python 叫什么""怎么带参数重启一个 GUI App"这类差异，
 * 全塞在这里，其它文件只调函数，不写 if (process.platform)，避免分叉。
 */
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export const PLATFORM = process.platform;

export function homes() {
  const home = os.homedir();
  return {
    home,
    skillDir: path.join(home, ".agents", "skills", "duo-review"),
    wbSkills: path.join(process.env.WORKBUDDY_HOME || path.join(home, ".workbuddy"), "skills", "duo-review"),
  };
}

export function workbuddyPaths(overrideHome) {
  const home = overrideHome || process.env.WORKBUDDY_HOME || path.join(os.homedir(), ".workbuddy");
  let exe = "";
  let appPath = "";
  if (PLATFORM === "win32") {
    exe = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "Programs", "WorkBuddy", "WorkBuddy.exe");
  } else if (PLATFORM === "darwin") {
    appPath = ["/Applications/WorkBuddy.app", path.join(os.homedir(), "Applications", "WorkBuddy.app")].find((p) => existsSync(p)) || "/Applications/WorkBuddy.app";
    exe = path.join(appPath, "Contents", "MacOS", "WorkBuddy");
  } else {
    exe = ["/opt/WorkBuddy/workbuddy", "/usr/bin/workbuddy", "/usr/local/bin/workbuddy"].find((p) => existsSync(p)) || "/opt/WorkBuddy/workbuddy";
  }
  return { platform: PLATFORM, home, exe, appPath, installed: existsSync(home) || existsSync(exe) };
}

export function findPython(explicit) {
  const candidates = [];
  if (explicit) candidates.push({ cmd: explicit, source: "config" });
  if (process.env.DUO_PYTHON) candidates.push({ cmd: process.env.DUO_PYTHON, source: "env:DUO_PYTHON" });
  if (process.env.DSH_PYTHON) candidates.push({ cmd: process.env.DSH_PYTHON, source: "env:DSH_PYTHON" });
  if (PLATFORM === "win32") {
    candidates.push({ cmd: "python", source: "PATH:python" });
    candidates.push({ cmd: "py", source: "PATH:py" });
  } else {
    candidates.push({ cmd: "python3", source: "PATH:python3" });
    candidates.push({ cmd: "/usr/bin/python3", source: "system:/usr/bin/python3" });
    candidates.push({ cmd: "python", source: "PATH:python" });
  }
  for (const c of candidates) {
    if (path.isAbsolute(c.cmd) && !existsSync(c.cmd)) continue;
    return c;
  }
  return { cmd: PLATFORM === "win32" ? "python" : "python3", source: "default" };
}

export function run(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: opts.timeoutMs || 15000, windowsHide: true, ...opts }, (err, stdout, stderr) => {
      resolve({ ok: !err, code: err && typeof err.code === "number" ? err.code : err ? 1 : 0, stdout: String(stdout || ""), stderr: String(stderr || err || "") });
    });
  });
}

export function spawnDetached(cmd, args) {
  const child = spawn(cmd, args, { detached: true, stdio: "ignore", windowsHide: true });
  child.unref();
  return child.pid;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitCdp(port, timeoutMs) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    try {
      const ac = new AbortController();
      const t = setTimeout(() => ac.abort(), 2500);
      const res = await fetch("http://127.0.0.1:" + port + "/json/version", { signal: ac.signal });
      clearTimeout(t);
      if (res && res.ok) return true;
    } catch (e) {}
    await sleep(800);
  }
  return false;
}

async function quitWorkbuddy(paths) {
  if (PLATFORM === "win32") {
    const ps = [
      "Get-Process WorkBuddy,WorkBuddy-app -ErrorAction SilentlyContinue | ForEach-Object { try { $_.CloseMainWindow() | Out-Null } catch {} }",
      "Start-Sleep -Milliseconds 1200",
      "Get-Process WorkBuddy,WorkBuddy-app -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue",
      "Start-Sleep -Milliseconds 800",
      "if (Get-Process WorkBuddy,WorkBuddy-app -ErrorAction SilentlyContinue) { taskkill /IM WorkBuddy.exe /T /F 2>$null | Out-Null; taskkill /IM WorkBuddy-app.exe /T /F 2>$null | Out-Null }",
      "Start-Sleep -Milliseconds 600",
      "(Get-Process WorkBuddy,WorkBuddy-app -ErrorAction SilentlyContinue | Measure-Object).Count",
    ].join("; ");
    const r = await run("powershell", ["-NoProfile", "-NonInteractive", "-Command", ps], { timeoutMs: 30000 });
    return { killed: true, remaining: String(r.stdout || "").trim() };
  }
  if (PLATFORM === "darwin") {
    await run("osascript", ["-e", 'tell application "WorkBuddy" to quit'], { timeoutMs: 8000 });
    await sleep(1200);
    await run("pkill", ["-f", "WorkBuddy.app/Contents/MacOS/WorkBuddy"], { timeoutMs: 8000 });
    return;
  }
  await run("pkill", ["-f", "workbuddy"], { timeoutMs: 8000 });
}

export async function relaunchWorkbuddy(port = 9223, options = {}) {
  const paths = workbuddyPaths(options.wbHome);
  if (!paths.installed) {
    return { ok: false, platform: PLATFORM, reason: "没找到 WorkBuddy（" + (paths.exe || paths.home) + "）", hint: "先装 WorkBuddy，或用 config.wbHome 指定" };
  }
  const flags = options.flags || [
    "--remote-debugging-port=" + port,
    "--disable-backgrounding-occluded-windows",
    "--disable-renderer-backgrounding",
    "--disable-background-timer-throttling",
  ];
  const wasRunning = PLATFORM === "win32"
    ? (await run("powershell", ["-NoProfile", "-NonInteractive", "-Command", "[bool](Get-Process WorkBuddy,WorkBuddy-app -ErrorAction SilentlyContinue)"], { timeoutMs: 8000 })).stdout.trim() === "True"
    : (await run("pgrep", ["-f", PLATFORM === "darwin" ? "WorkBuddy" : "workbuddy"], { timeoutMs: 8000 })).ok;

  await quitWorkbuddy(paths);
  await sleep(600);

  let pid = 0;
  if (PLATFORM === "win32") {
    // 必须用计划任务脱离 DSH 进程树，否则命令一结束 App 就被回收
    const taskName = options.taskName || "duo-review-relaunch";
    await run("schtasks", ["/delete", "/tn", taskName, "/f"], { timeoutMs: 10000 });
    const created = await run("schtasks", ["/create", "/tn", taskName, "/tr", '"' + paths.exe + '" ' + flags.join(" "), "/sc", "once", "/st", "23:59", "/f"], { timeoutMs: 15000 });
    const started = await run("schtasks", ["/run", "/tn", taskName], { timeoutMs: 15000 });
    if (!created.ok || !started.ok) {
      return { ok: false, platform: PLATFORM, exe: paths.exe, reason: (created.stderr || started.stderr || "").slice(0, 300) };
    }
  } else if (PLATFORM === "darwin") {
    // open -na：交给 LaunchServices 独立拉起，等效用户双击图标
    pid = spawnDetached("open", ["-na", paths.appPath, "--args", ...flags]);
  } else {
    pid = spawnDetached(paths.exe, flags);
  }
  const waitMs = Number(options.waitMs) || 25000;
  let cdpUp = await waitCdp(port, waitMs);
  if (!cdpUp && PLATFORM === "win32") {
    spawnDetached(paths.exe, flags);
    cdpUp = await waitCdp(port, 12000);
  }
  const note = cdpUp ? "" : "CDP 未在等待时间内起来：可能有旧实例没杀干净，单实例转发会丢掉调试端口";
  return { ok: cdpUp, cdpUp, platform: PLATFORM, exe: paths.exe, wasRunning, forced: Boolean(wasRunning), pid, port, note };
}

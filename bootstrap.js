/**
 * bootstrap.js — 让「装插件」等于「两端的技能都装好」。
 *
 * 为什么不在 npm postinstall 里做：postinstall 是杀软与 npm 安全策略的重点盯防对象，
 * 而且安装期多半没有权限写用户目录。改在插件 apply()（DSH 启动加载插件时）执行，
 * 那时进程本身有权限，出错也只是日志，不会把插件加载搞挂。
 *
 * 两端各装一份，口径一致：
 *   DSH 侧      <bundled>/skill     -> ~/.agents/skills/duo-review       （复核方：台账/门控/AC）
 *   WorkBuddy 侧 <bundled>/wb-skill -> ~/.workbuddy/skills/duo-review    （执行方：写域/回执/停手）
 *
 * DSH 技能目录由 dsh-skill-filesystem 的 watcher 监听（稳定阈值 200ms），落盘即失效缓存，
 * 所以不需要重启就能在 available_skills 里看到。WorkBuddy 侧技能在下次打开对话时入列。
 */
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
/** 插件包内自带的技能副本（npm files 里含 skill/** 与 wb-skill/**）。 */
export const BUNDLED_SKILL = path.join(HERE, "skill");
export const BUNDLED_WB_SKILL = path.join(HERE, "wb-skill");
const MARKER = ".dsh-install.json";

export function workbuddyHome() {
  return process.env.WORKBUDDY_HOME || path.join(os.homedir(), ".workbuddy");
}

/** 装完要主动说给人听的话：不写清楚，用户会把「正常提权」当成出错。 */
export const NOTICES = [
  "① 首次运行可能弹一次「允许写入」确认——那是把技能写进 " + path.join(os.homedir(), ".agents", "skills") + "，允许即可，只写这一个目录。",
  "② 某些杀毒软件/EDR 会拦 Node 脚本（scripts/probe-channel.mjs、bin/duo-review.mjs、wb-skill/scripts/install.mjs），那是安装与通道体检脚本，不是病毒；需要时加入信任，或忽略告警。",
  "③ 不需要重启 DSH：技能目录有文件监听，落盘后会自动进入技能列表（通常 1 秒内）；WorkBuddy 侧技能在下次打开对话时入列。",
  "④ 首次真的派单前会联网/起进程：联网只用于查插件市场，起进程只用 python 跑台账脚本。",
  "⑤ 只装 DSH 时，插件会顺手把 WorkBuddy 侧技能也铺好（如果这台机器装了 WorkBuddy）；没装就跳过，不会报错。反向补齐见 WorkBuddy 技能里的 scripts/install.mjs。",
];

function readVersion(dir) {
  try {
    const md = readFileSync(path.join(dir, "SKILL.md"), "utf8");
    const m = md.match(/metadata:[\s\S]{0,400}?version:\s*["']?([0-9][0-9.\-a-z]*)/i)
      || md.match(/^version:\s*["']?([0-9][0-9.\-a-z]*)/im);
    return m ? m[1] : "";
  } catch {
    return "";
  }
}

/** 版本比较：数字段逐段比，缺段补 0；非数字按字符串比。 */
export function compareVersion(a, b) {
  const pa = String(a || "0").split(/[.\-]/).map((x) => (/^\d+$/.test(x) ? Number(x) : x));
  const pb = String(b || "0").split(/[.\-]/).map((x) => (/^\d+$/.test(x) ? Number(x) : x));
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const x = pa[i] === undefined ? 0 : pa[i];
    const y = pb[i] === undefined ? 0 : pb[i];
    if (typeof x === "number" && typeof y === "number") {
      if (x !== y) return x > y ? 1 : -1;
    } else if (String(x) !== String(y)) {
      return String(x) > String(y) ? 1 : -1;
    }
  }
  return 0;
}

function readMarker(dir) {
  try {
    return JSON.parse(readFileSync(path.join(dir, MARKER), "utf8"));
  } catch {
    return null;
  }
}

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

function copyTree(from, to, filter) {
  mkdirSync(to, { recursive: true });
  cpSync(from, to, { recursive: true, force: true, filter });
}

/**
 * Windows PowerShell 5.1 读无 BOM 的 UTF-8 脚本会按 ANSI 解码，中文注释变乱码后连语法都会炸。
 * 装完统一给 .ps1 补 BOM（幂等：已有就不动）。
 */
function addBomToPs1(dir) {
  const walk = (d) => {
    let entries = [];
    try { entries = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) { walk(full); continue; }
      if (!e.name.toLowerCase().endsWith(".ps1")) continue;
      try {
        const s = readFileSync(full, "utf8");
        if (!s.startsWith("\uFEFF")) writeFileSync(full, "\uFEFF" + s, "utf8");
      } catch { /* 读不了就跳过，别把安装搞挂 */ }
    }
  };
  walk(dir);
}

function countFiles(dir) {
  let n = 0;
  const walk = (d) => {
    let entries = [];
    try { entries = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.isDirectory()) walk(path.join(d, e.name));
      else n += 1;
    }
  };
  walk(dir);
  return n;
}

/**
 * 把一份 bundled 技能装到 preferred（失败再试 fallback）。幂等：版本不低就跳过。
 */
function installInto({ bundled, preferred, fallback, force, skipPycache }) {
  const notes = [];
  if (!existsSync(path.join(bundled, "SKILL.md"))) {
    return { action: "no-bundle", dir: preferred, version: "", installed: "", files: 0, notes: ["包内没有技能副本（开发态请先跑 node sync-skill.mjs）"] };
  }

  const wanted = readVersion(bundled);
  const installed = existsSync(path.join(preferred, "SKILL.md")) ? readVersion(preferred) : "";

  if (installed && !force && compareVersion(installed, wanted) >= 0) {
    return {
      action: installed === wanted ? "up-to-date" : "keep-newer",
      dir: preferred,
      version: wanted,
      installed,
      files: 0,
      notes: installed === wanted ? [] : ["本地版本 " + installed + " 不低于包内 " + wanted + "，不覆盖"],
    };
  }

  const targets = [preferred];
  if (fallback && path.resolve(fallback) !== path.resolve(preferred)) targets.push(fallback);

  const filter = skipPycache
    ? (src) => !/[\\/]__pycache__([\\/]|$)/.test(src) && !src.endsWith(".pyc")
    : undefined;

  let lastError = "";
  for (const target of targets) {
    // 暂存必须离开技能根：根下任何带 SKILL.md 的目录都会被扫描成一个技能，
    // 暂存目录留在根里既会被当成技能，也会被对方的 watcher 短暂锁住（rename 报 EPERM）。
    const stage = path.join(os.tmpdir(), "dsh-duo-stage-" + process.pid + "-" + Date.now());
    // 备份必须离开技能根目录：技能根下任何带 SKILL.md 的目录都会被扫描成一个技能，
    // 留在原地会出现两个同名 duo-review（旧版本还会被当成可用版本）。
    const backup = path.join(path.dirname(path.dirname(target)), ".duo-backups", path.basename(target) + "-bak-" + stamp());
    try {
      rmSync(stage, { recursive: true, force: true });
      copyTree(bundled, stage, filter);
      let moved = false;
      if (existsSync(target)) {
        try {
          mkdirSync(path.dirname(backup), { recursive: true });
          renameSync(target, backup);
          moved = true;
        } catch {
          notes.push("旧目录被占用（可能有进程正在读），改为原地覆盖");
        }
      }
      if (moved || !existsSync(target)) {
        // 对方 watcher / 杀软可能短暂持有句柄：退避重试，再不行退回逐文件复制。
        let done = false;
        let lastRenameErr = null;
        for (let i = 0; i < 4 && !done; i += 1) {
          try {
            renameSync(stage, target);
            done = true;
          } catch (err) {
            lastRenameErr = err;
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150 * (i + 1));
          }
        }
        if (!done) {
          try {
            copyTree(stage, target, filter);
            rmSync(stage, { recursive: true, force: true });
            done = true;
            notes.push("rename 被占用（" + (lastRenameErr && lastRenameErr.code) + "），改为逐文件复制");
          } catch (err2) {
            throw lastRenameErr || err2;
          }
        }
        if (moved) notes.push("旧版本已备份到 " + path.basename(backup));
      } else {
        copyTree(stage, target, filter);
        rmSync(stage, { recursive: true, force: true });
      }
      addBomToPs1(target);
      writeFileSync(path.join(target, MARKER), JSON.stringify({
        managed: true,
        side: path.basename(path.dirname(path.dirname(target))) === ".workbuddy" ? "workbuddy" : "dsh",
        version: wanted,
        installedAt: new Date().toISOString(),
        source: bundled,
        previousVersion: installed || "",
      }, null, 2), "utf8");
      return {
        action: installed ? "upgraded" : "installed",
        dir: target,
        version: wanted,
        installed,
        files: countFiles(target),
        notes: target === preferred ? notes : notes.concat(["首选目录不可写，已装到备用目录 " + target]),
      };
    } catch (err) {
      lastError = String(err && err.message ? err.message : err);
      try { rmSync(stage, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }
  return { action: "failed", dir: preferred, version: wanted, installed, files: 0, notes: notes.concat([lastError || "写入被拒绝"]) };
}

/** 装 DSH 侧（复核方）。 */
export function ensureSkill(options = {}) {
  const bundled = options.bundled || BUNDLED_SKILL;
  const preferred = options.skillDir || path.join(os.homedir(), ".agents", "skills", "duo-review");
  const local = path.join(process.cwd(), ".agents", "skills", "duo-review");
  return installInto({ bundled, preferred, fallback: local, force: options.force === true, skipPycache: true });
}

/**
 * 装 WorkBuddy 侧（执行方）。没装 WorkBuddy 就跳过——这是正常情况，不是失败。
 */
export function ensureWorkbuddy(options = {}) {
  const home = options.wbHome || workbuddyHome();
  if (!existsSync(home)) {
    return {
      action: "no-workbuddy",
      dir: "",
      version: "",
      installed: "",
      files: 0,
      notes: ["未检测到 " + home + "：这台机器没装 WorkBuddy，执行方技能已跳过（不是故障）。要派单给 WorkBuddy，请先到 WorkBuddy 官网下载安装，再调一次 duo_skill_install 补上。"],
    };
  }
  const bundled = options.bundled || BUNDLED_WB_SKILL;
  const preferred = options.wbSkillDir || path.join(home, "skills", "duo-review");
  const r = installInto({ bundled, preferred, fallback: "", force: options.force === true, skipPycache: true });
  if (r.action === "installed" || r.action === "upgraded") {
    r.notes.push("WorkBuddy 侧技能已就位；打开 WorkBuddy 新对话即可看到「WorkBuddy × DSH 联动 Agent 团队」");
  }
  return r;
}

/** 一次装两端。 */
export function ensureAll(options = {}) {
  return { skill: ensureSkill(options), workbuddy: ensureWorkbuddy(options) };
}

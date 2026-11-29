#!/usr/bin/env node
/**
 * sync-skill.mjs — 把项目根的 skill 文件复制进插件包（plugin/skill/）。
 * 发 npm / 提市场前必须跑一次，否则用户装的插件里没有技能可自举。
 * 用法：node sync-skill.mjs            同步
 *       node sync-skill.mjs --check    只检查（版本不一致 exit 1，可挂 CI）
 */
import { cpSync, existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(HERE, "..");
const DST = path.join(HERE, "skill");
const ITEMS = ["SKILL.md", "references", "examples", "scripts"];

function version(dir) {
  try {
    const md = readFileSync(path.join(dir, "SKILL.md"), "utf8");
    const m = md.match(/metadata:[\s\S]{0,400}?version:\s*["']?([0-9][0-9.\-a-z]*)/i);
    return m ? m[1] : "0.0.0";
  } catch {
    return "";
  }
}

function count(dir) {
  let n = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) n += count(path.join(dir, e.name));
    else n += 1;
  }
  return n;
}

const want = version(SRC);

if (process.argv.includes("--check")) {
  const have = existsSync(path.join(DST, "SKILL.md")) ? version(DST) : "";
  const ok = Boolean(have) && have === want;
  console.log(JSON.stringify({ ok, src: want, bundled: have || "missing" }));
  process.exit(ok ? 0 : 1);
}

rmSync(DST, { recursive: true, force: true });
for (const item of ITEMS) {
  const from = path.join(SRC, item);
  if (!existsSync(from)) {
    console.error("missing: " + item);
    continue;
  }
  cpSync(from, path.join(DST, item), {
    recursive: true,
    filter: (src) => !/[\\/]__pycache__([\\/]|$)/.test(src) && !src.endsWith(".pyc"),
  });
}
const files = count(DST);
writeFileSync(path.join(DST, ".bundled.json"), JSON.stringify({ version: want, files, syncedAt: new Date().toISOString() }, null, 2));
console.log(JSON.stringify({ ok: true, version: want, files, dir: DST }));

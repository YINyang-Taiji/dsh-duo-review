/**
 * dsh-duo-review — 双人复核的机器门控宿主插件（thin adapter over duo.py）。
 *
 * 设计取舍：状态机只有一份实现（scripts/duo.py）。插件不重写状态机，
 * 只把同一套子命令暴露成模型可调用的工具，避免两份实现慢慢分叉。
 *
 * 兼容性下限：dsh >= 0.2.0-rc.2（package.json engines.dsh）。
 * 为什么能下探到 0.2.0-rc.2：本插件只用 ToolsService.register 的 {name, description,
 * parameters, output:{schema, render}, isConcurrencySafe, execute} 契约与 dsh.bundle.patch
 * 安装机制，两者在 0.2.0-rc.2 的 @deepseek-ai/dsh-tools 与 dsh-plugin-manager 里已定型。
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { NOTICES, ensureAll } from "./bootstrap.js";
import * as wb from "./channels.js";
import { PLATFORM, findPython } from "./platform.mjs";

export const name = "dsh-duo-review";
/** Cordis 等工具注册表就绪后再激活本插件。 */
export const inject = ["tools"];

function resolveConfig(config) {
  const c = config && typeof config === "object" ? config : {};
  // 三平台各自找解释器：显式配置 > DUO_PYTHON / DSH_PYTHON > python3 / python
  const python = c.python || findPython().cmd;
  const skillDir = c.skillDir || path.join(os.homedir(), ".agents", "skills", "duo-review");
  /** 相对路径的解析基准：默认空 = 由 runDuo 按台账目录反推项目根。 */
  const base = typeof c.base === "string" ? c.base : "";
  /** 默认开：装插件即自举 skill，用户不需要再手动装一遍。 */
  const autoInstall = c.autoInstall !== false;
  /** WorkBuddy 家目录：默认 ~/.workbuddy；装了便携版或改了环境变量时可覆盖。 */
  const wbHome = typeof c.wbHome === "string" ? c.wbHome : "";
  /** WorkBuddy 的 CDP 端口：默认 9223，与 relaunch 用的是同一个值。 */
  const cdpPort = Number(c.cdpPort) || 9223;
  return { python, skillDir, root: typeof c.root === "string" ? c.root : "", base, autoInstall, wbHome, cdpPort };
}

/**
 * 自举一次（两端一起），绝不抛：装不上只记日志，别把插件加载搞挂。
 * DSH 侧 = 复核方（台账/门控/AC）；WorkBuddy 侧 = 执行方（写域/回执/停手）。
 */
function bootstrap(settings, force) {
  try {
    const r = ensureAll({ skillDir: settings.skillDir, wbHome: settings.wbHome || undefined, force, helperSkills: settings.helperSkills !== false });
    const s = r.skill;
    const w = r.workbuddy;
    const h = r.helpers || { action: "skipped", items: [] };
    const line = (side, x) => side + "：" + x.action
      + (x.version ? " v" + x.version : "")
      + (x.dir ? " -> " + x.dir : "")
      + (x.files ? "（" + x.files + " 个文件）" : "");
    const notes = []
      .concat((s.installed && s.installed !== s.version) ? ["[DSH] 原版本：" + s.installed] : [])
      .concat((s.notes || []).map((n) => "[DSH] " + n))
      .concat((w.notes || []).map((n) => "[WB] " + n))
      .concat((h.items || []).map((x) =>
        "[HELPER] " + x.slug + "：" + x.action + (x.version ? " v" + x.version : "") + (x.dir ? " -> " + x.dir : "")
        + ((x.action === "failed" && x.note) ? "（装不上：" + String(x.note).slice(0, 140) + "）" : "")));
    return {
      code: s.action === "failed" ? 1 : 0,
      stdout: [line("DSH 侧（复核方）", s), line("WorkBuddy 侧（执行方）", w)].join("\n"),
      stderr: notes.join("\n"),
      result: r,
    };
  } catch (e) {
    return { code: 1, stdout: "", stderr: String(e && e.message ? e.message : e), result: null };
  }
}

/** 当前 profile 目录（与 dsh plugin --profile desktop 同一个）。 */
function profileDir() {
  return path.join(os.homedir(), ".dsh", "profiles", "desktop");
}

/** 读 profile 的 package.json，看某个插件在不在。 */
function hasPlugin(pkgName) {
  try {
    const pj = JSON.parse(readFileSync(path.join(profileDir(), "package.json"), "utf8"));
    const deps = Object.assign({}, pj.dependencies, pj.devDependencies);
    return Object.prototype.hasOwnProperty.call(deps, pkgName);
  } catch {
    return false;
  }
}

function portOpen(port, timeoutMs = 400) {
  return new Promise((resolve) => {
    const sock = net.connect({ host: "127.0.0.1", port });
    let settled = false;
    const done = (v) => { if (!settled) { settled = true; try { sock.destroy(); } catch { /* ignore */ } resolve(v); } };
    sock.setTimeout(timeoutMs);
    sock.once("connect", () => done(true));
    sock.once("timeout", () => done(false));
    sock.once("error", () => done(false));
  });
}

/**
 * 找 CodeBuddy CLI：npm 全局目录、PATH 相邻目录、以及 PATH 本身。
 * 三平台文件名不同（win: codebuddy.cmd / mac·linux: codebuddy），统一按候选名试。
 */
function findCodebuddyCli() {
  const names = PLATFORM === "win32" ? ["codebuddy.cmd", "codebuddy.exe", "codebuddy"] : ["codebuddy"];
  const dirs = [path.dirname(process.execPath)];
  for (const d of String(process.env.PATH || "").split(path.delimiter)) if (d) dirs.push(d);
  if (PLATFORM === "win32" && process.env.APPDATA) dirs.push(path.join(process.env.APPDATA, "npm"));
  if (PLATFORM !== "win32") dirs.push("/usr/local/bin", "/opt/homebrew/bin", path.join(os.homedir(), ".local", "bin"));
  for (const d of dirs) {
    for (const n of names) {
      try { if (existsSync(path.join(d, n))) return path.join(d, n); } catch { /* ignore */ }
    }
  }
  return "";
}

/** 派单前探通道：谁在、谁不在、缺的那个怎么装。 */
async function detectChannels(settings) {
  const port = Number(settings && settings.cdpPort) || 9223;
  const wbPaths = wb.workbuddyPaths(settings && settings.wbHome);
  const workbuddyInstalled = wbPaths.installed;
  const cdpUp = workbuddyInstalled ? await portOpen(port) : false;
  const codebuddyCli = findCodebuddyCli();
  const cli = Boolean(codebuddyCli);
  const rows = [
    {
      channel: "wb-cdp",
      ready: Boolean(workbuddyInstalled),
      detail: workbuddyInstalled
        ? (cdpUp
          ? "自带 CDP 通道可用，" + port + " 已监听，可直接 duo_wb_send"
          : "自带 CDP 通道可用，但 " + port + " 未监听（先 duo_wb_relaunch，或再 duo_wb_status 试一次）")
        : "本机没装 WorkBuddy（装好后再调 duo_wb_status）",
      install: "",
    },
    {
      channel: "codebuddy_ask",
      ready: cli,
      detail: cli ? "CodeBuddy CLI 在 PATH 相邻目录；若首次调用报 no result frame，即登录态过期（需在 CLI 里 /login）" : "没找到 codebuddy CLI",
      install: cli ? "" : "npm i -g @tencent-ai/codebuddy-code（内置 codebuddy_ask 走它）",
    },
  ];
  const first = rows.find((x) => x.ready);
  return {
    workbuddy_installed: workbuddyInstalled,
    channels: rows,
    recommendation: first ? first.channel : "none",
    fallback: first ? "" : "两条通道都不可用：派单前先问用户——装通道 / 改人工执行 / 换个任务。别用子代理假装执行。",
  };
}

/** 跑一次 duo.py，返回退出码与两个流；不抛错，让模型看到真实失败。 */
function runDuo(settings, argv, dir) {
  const script = path.join(settings.skillDir, "scripts", "duo.py");
  const root = dir || settings.root || path.join(process.cwd(), ".duo");
  // 相对路径必须以「项目根」为基准，而不是 DSH 进程的 cwd（那是安装目录 C:\Program Files\DSH Desktop，
  // 拿它当基准会把 "duo-review/**" 解析成 "c:/program files/dsh desktop/duo-review/**"）。
  // 台账目录通常是 <project>/.duo，取它的父目录即项目根；显式配了 base 就用 base。
  const base = settings.base || path.dirname(path.resolve(root));
  // --root 是 argparse 的全局参数，必须放在子命令之前，否则被当成子命令参数拒收。
  const args = [script, "--root", root].concat(argv);
  return new Promise((resolve) => {
    let out = "";
    let err = "";
    const child = spawn(settings.python, args, { cwd: base, windowsHide: true });
    const timer = setTimeout(() => child.kill(), 60000);
    child.stdout.on("data", (b) => { out += b.toString(); });
    child.stderr.on("data", (b) => { err += b.toString(); });
    child.on("error", (e) => { clearTimeout(timer); resolve({ code: -1, stdout: "", stderr: String(e && e.message ? e.message : e) }); });
    child.on("close", (code) => {
      clearTimeout(timer);
      const trimmedErr = err.indexOf("No such file") >= 0 && out === ""
        ? "duo.py 未找到：" + script + "（检查 skillDir 配置）"
        : err;
      resolve({ code: code === null ? -1 : code, stdout: out, stderr: trimmedErr, root, base });
    });
  });
}

const outSchema = { type: "object", properties: { code: { type: "integer" }, stdout: { type: "string" }, stderr: { type: "string" }, root: { type: "string" } }, required: ["code", "stdout", "stderr"] };

function render(_args, value) {
  const v = value || {};
  const head = "exit=" + String(v.code) + (v.root ? " root=" + v.root : "");
  const body = [v.stdout, v.stderr].filter(Boolean).join("\n").trim();
  return [{ type: "text", text: head + (body ? "\n" + body : "") }];
}

function tool(def) {
  return {
    name: def.name,
    description: def.description,
    parameters: def.parameters,
    output: { schema: outSchema, render },
    isConcurrencySafe: () => false,
    execute: async (args) => def.run(args || {}),
  };
}

const dirProp = { type: "string", description: "台账目录，默认用 config.root 或 <cwd>/.duo" };

export function apply(ctx, config) {
  const settings = resolveConfig(config);
  const defs = [
    tool({
      name: "duo_new",
      description: "仅在用户明确要求启用双人复核时才调用；普通任务不要自动新建 run。 开一个复核 run（阶段 INTAKE）。返回 run id 与目录，后续工具默认用它最新的 run。",
      parameters: { type: "object", properties: { title: { type: "string", description: "这次要做的活，一句话" }, dir: dirProp }, required: ["title"] },
      run: (a) => runDuo(settings, ["new", a.title], a.dir),
    }),
    tool({
      name: "duo_ac_add",
      description: "加一条验收标准（AC）。必须是可判定的句子，不接受「做好了」「运行正常」这类无法证伪的写法。",
      parameters: { type: "object", properties: { text: { type: "string" }, dir: dirProp }, required: ["text"] },
      run: (a) => runDuo(settings, ["ac", "add", a.text], a.dir),
    }),
    tool({
      name: "duo_ac_verdict",
      description: "给一条 AC 下定论。pass 必须带 evidence（文件:行 或 命令+输出片段），fail/unknown 必须带 why。结论词会被脚本拒收，verbatim 证据才能过。",
      parameters: {
        type: "object",
        properties: {
          ac: { type: "string", description: "AC 编号，如 AC1" },
          verdict: { type: "string", enum: ["pass", "fail", "unknown"] },
          evidence: { type: "string", description: "pass 必填：具体位置或命令与输出" },
          why: { type: "string", description: "fail/unknown 必填：为什么没通过 / 为什么无法验证" },
          dir: dirProp,
        },
        required: ["ac", "verdict"],
      },
      run: (a) => {
        if (a.verdict === "pass") return runDuo(settings, ["ac", "pass", a.ac, "--evidence", a.evidence || ""], a.dir);
        const verb = a.verdict === "unknown" ? "unknown" : "fail";
        return runDuo(settings, ["ac", verb, a.ac, "--why", a.why || ""], a.dir);
      },
    }),
    tool({
      name: "duo_stage",
      description: "推进阶段。INTAKE→BRIEF→DISPATCHED→REVIEW→REVISE→SIGNED→ACCEPTED；进 SIGNED 需要全部 AC 为 pass。",
      parameters: { type: "object", properties: { stage: { type: "string", enum: ["INTAKE", "BRIEF", "DISPATCHED", "REVIEW", "REVISE", "SIGNED", "ACCEPTED"] }, note: { type: "string" }, dir: dirProp }, required: ["stage"] },
      run: (a) => runDuo(settings, ["stage", a.stage].concat(a.note ? ["--note", a.note] : []), a.dir),
    }),
    tool({
      name: "duo_paths",
      description: "登记/检查本次可写路径集。action=check 时若有别的在途 run 与本次路径重叠，脚本以 exit 4 拒绝（PATHS_LOCKED）——派单前必须过这一关。",
      parameters: { type: "object", properties: { action: { type: "string", enum: ["set", "check"] }, write: { type: "string", description: "逗号分隔的可写路径，action=set 时必填" }, readonly: { type: "string", description: "逗号分隔的只读路径" }, dir: dirProp }, required: ["action"] },
      run: (a) => {
        if (a.action === "check") return runDuo(settings, ["paths", "check"], a.dir);
        const argv = ["paths", "set", "--write", a.write || ""];
        if (a.readonly) argv.push("--readonly", a.readonly);
        return runDuo(settings, argv, a.dir);
      },
    }),
    tool({
      name: "duo_gate",
      description: "门控：只有阶段为 SIGNED/ACCEPTED 且所有 AC 都 pass 时 exit 0。签字前必须过这一关。",
      parameters: { type: "object", properties: { dir: dirProp } },
      run: (a) => runDuo(settings, ["gate"], a.dir),
    }),
    tool({
      name: "duo_status",
      description: "看当前 run 的阶段、AC 表与下一步该做什么；同一个工具也管经验库（action=lessons/recall/promote/stats/lesson_add）——进化能力是 duo-review 的一部分，不是另一个工具。",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["status", "lessons", "recall", "promote", "stats", "lesson_add"], description: "默认 status：看台账；其余动作读写经验库" },
          task: { type: "string", description: "recall：接下来要做的事" },
          title: { type: "string", description: "lesson_add：这次错在什么事上（≥4 字）" },
          fix: { type: "string", description: "lesson_add：下次怎么做（可执行动作，≥6 字）" },
          kind: { type: "string", enum: ["cognitive", "logic", "process", "tool", "spec"] },
          cause: { type: "string", description: "lesson_add：起因/分析" },
          tag: { type: "string", description: "lesson_add：逗号分隔标签" },
          id: { type: "string", description: "promote：经验 id" },
          text: { type: "string", description: "promote：规则正文，缺省用该经验的对策" },
          minHits: { type: "number", description: "promote：批量阈值，默认 3" },
          limit: { type: "number", description: "lessons/recall 条数" },
          dir: dirProp,
        },
      },
      run: (a) => {
        const act = a.action || "status";
        if (act === "status") return runDuo(settings, ["status"], a.dir);
        if (act === "lessons") {
          const argv = ["learn", "list"];
          if (a.kind) argv.push("--kind", a.kind);
          if (a.limit) argv.push("--limit", String(a.limit));
          return runDuo(settings, argv, a.dir);
        }
        if (act === "recall") return runDuo(settings, ["learn", "recall", "--task", a.task || ""].concat(a.limit ? ["--limit", String(a.limit)] : []), a.dir);
        if (act === "lesson_add") {
          const argv = ["learn", "add", "--title", a.title || "", "--fix", a.fix || ""];
          if (a.kind) argv.push("--kind", a.kind);
          if (a.cause) argv.push("--cause", a.cause);
          if (a.tag) argv.push("--tag", a.tag);
          return runDuo(settings, argv, a.dir);
        }
        if (act === "promote") {
          const argv = ["learn", "promote"];
          if (a.id) argv.push("--id", a.id);
          if (a.text) argv.push("--text", a.text);
          if (a.minHits) argv.push("--min-hits", String(a.minHits));
          return runDuo(settings, argv, a.dir);
        }
        return runDuo(settings, ["learn", "stats"], a.dir);
      },
    }),
    tool({
      name: "duo_wb_status",
      description: "自带通道探活（不需要 dsh-wb）：WorkBuddy 装没装、CDP 端口通不通、页面标题、浏览器版本。端口没起是常态——用 duo_wb_relaunch 拉起。",
      parameters: { type: "object", properties: {} },
      run: async () => {
        const r = await wb.status({ cdpPort: settings.cdpPort });
        return { code: r.ok ? 0 : 3, stdout: JSON.stringify(r, null, 2), stderr: "" };
      },
    }),
    tool({
      name: "duo_wb_send",
      description: "把任务包文本发进 WorkBuddy 窗口（自带 CDP，不依赖 dsh-wb）。默认先点「新建任务」再发——不新建会把消息静默吞掉。超过 60 秒没收到回复属正常，用 duo_wb_read 轮询。",
      parameters: {
        type: "object",
        properties: {
          text: { type: "string", description: "要发的内容（完整任务包：目标 / WRITE-ALLOW / AC / 回执格式）" },
          newTask: { type: "boolean", description: "默认 true；false 时发进当前对话（只在明确要接着上一轮时用）" },
          settleMs: { type: "number", description: "发送后等界面稳定的毫秒数，默认 1200" },
          session: { type: "object", description: "接着某个已有对话发（不新建）：{title:\"会话标题\"} 或 {index:0}" },
        },
        required: ["text"],
      },
      run: async (a) => {
        try {
          const r = await wb.send({ cdpPort: settings.cdpPort }, a.text, { newTask: a.newTask !== false && !a.session, session: a.session, settleMs: a.settleMs });
          return { code: r && r.ok ? 0 : 1, stdout: JSON.stringify(r, null, 2), stderr: "" };
        } catch (e) {
          return { code: 1, stdout: "", stderr: String((e && e.message) || e) };
        }
      },
    }),
    tool({
      name: "duo_wb_read",
      description: "读 WorkBuddy 当前对话的消息列表（role + text）。只算「它说了什么」，不算证据；验收要 disk 产物。",
      parameters: { type: "object", properties: {} },
      run: async () => {
        try {
          const r = await wb.read({ cdpPort: settings.cdpPort });
          const msgs = (r && r.messages) || [];
          return {
            code: r && r.ok ? 0 : 1,
            stdout: JSON.stringify({ total: (r && r.total) || msgs.length, messages: msgs.map((m) => ({ role: m.role || m.kind || "", text: String(m.text || "").slice(0, 4000) })) }, null, 2),
            stderr: "",
          };
        } catch (e) {
          return { code: 1, stdout: "", stderr: String((e && e.message) || e) };
        }
      },
    }),
    tool({
      name: "duo_wb_relaunch",
      description: "带 --remote-debugging-port 重启 WorkBuddy。会真的关掉用户正在用的窗口：必须传 confirm:true，且派单前先跟用户说一声。",
      parameters: {
        type: "object",
        properties: { confirm: { type: "boolean", description: "必须为 true 才执行" } },
        required: ["confirm"],
      },
      run: async (a) => {
        if (!a || a.confirm !== true) {
          return { code: 2, stdout: "", stderr: "需要 confirm:true（这会关掉用户当前的 WorkBuddy 窗口）" };
        }
        try {
          const r = await wb.relaunch({ cdpPort: settings.cdpPort });
          return { code: 0, stdout: JSON.stringify(r, null, 2), stderr: "" };
        } catch (e) {
          return { code: 1, stdout: "", stderr: String((e && e.message) || e) };
        }
      },
    }),
    tool({
      name: "duo_wb_group",
      description: "WorkBuddy 侧的任务分组（避免每派一单就多一个散落会话）：action=list 列分组；ensure 让某个分组存在（不存在就建，在 WB 界面里建）；assign 把某个会话移进分组。建分组不花钱、不动任务内容。",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["list", "ensure", "assign"], description: "list / ensure / assign" },
          name: { type: "string", description: "分组名（ensure 必填；建议固定用 DSH 联动）" },
          title: { type: "string", description: "会话标题子串（assign 必填，例如任务卡标题）" },
          group: { type: "string", description: "目标分组名（assign 必填）" },
        },
        required: ["action"],
      },
      run: async (a) => {
        try {
          const cfg = { cdpPort: settings.cdpPort };
          if (a.action === "list") return { code: 0, stdout: JSON.stringify(await wb.groups(cfg), null, 2), stderr: "" };
          if (a.action === "ensure") return { code: 0, stdout: JSON.stringify(await wb.ensureGroup(cfg, a.name), null, 2), stderr: "" };
          if (a.action === "assign") return { code: 0, stdout: JSON.stringify(await wb.assignGroup(cfg, { title: a.title, group: a.group }), null, 2), stderr: "" };
          return { code: 2, stdout: "", stderr: "action 只能是 list / ensure / assign" };
        } catch (e) {
          return { code: 1, stdout: "", stderr: String((e && e.message) || e) };
        }
      },
    }),
    tool({
      name: "duo_wb_open",
      description: "打开一个已有会话（按标题子串或 index），不新建——接着上一轮继续，别每次都开新任务。",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string", description: "会话标题子串" },
          index: { type: "number", description: "会话序号（0 起）" },
        },
      },
      run: async (a) => {
        try {
          const r = await wb.openSession({ cdpPort: settings.cdpPort }, a.title ? { title: a.title } : { index: Number(a.index || 0) });
          return { code: 0, stdout: JSON.stringify(r, null, 2), stderr: "" };
        } catch (e) {
          return { code: 1, stdout: "", stderr: String((e && e.message) || e) };
        }
      },
    }),
    tool({
      name: "duo_channels",
      description: "派单前探通道：WorkBuddy 装没装、自带 CDP（duo_wb_*，只要求 WorkBuddy）与 codebuddy_ask（CodeBuddy CLI）哪条可用、缺的那条用什么命令补。只读探测，不安装。",
      parameters: { type: "object", properties: {} },
      run: async () => {
        const r = await detectChannels(settings);
        return { code: r.recommendation === "none" ? 2 : 0, stdout: JSON.stringify(r, null, 2), stderr: "" };
      },
    }),
    tool({
      name: "duo_skill_status",
      description: "看两端的自举状态：DSH 侧（复核方）与 WorkBuddy 侧（执行方）的技能各装在哪个目录、什么版本、是否与插件内置一致，以及首次使用要提醒用户什么。",
      parameters: { type: "object", properties: {} },
      run: async () => {
        const r = bootstrap(settings, false);
        const body = [
          r.stdout,
          r.stderr,
          "",
          "首次使用请转告用户：",
          ...NOTICES,
        ].filter((x) => x !== undefined && x !== null).join("\n").trim();
        return {
          code: r.code,
          stdout: body,
          stderr: "",
          root: settings.skillDir,
          workbuddy: (r.result && r.result.workbuddy && r.result.workbuddy.dir) || "",
        };
      },
    }),
    tool({
      name: "duo_skill_install",
      description: "强制重装/修复内置技能到技能目录（覆盖本地版本，旧版本自动备份为 .bak-时间戳）。技能文件丢失、版本落后、或用户手动改坏了时用。",
      parameters: { type: "object", properties: { force: { type: "boolean", description: "默认 true；false 时只在不比本地旧的情况下覆盖" } } },
      run: async (a) => {
        const r = bootstrap(settings, a && a.force === false ? false : true);
        return { code: r.code, stdout: r.stdout, stderr: r.stderr, root: settings.skillDir };
      },
    }),
    tool({
      name: "duo_dispatch",
      description: "记录一次派单。必须带 package（任务包绝对路径）：包内要有 'WRITE-ALLOW: <绝对路径>,...' 行且不得越出已登记可写集，否则拒绝（exit 5/6/7）。派单前先把 AC 写完。",
      parameters: {
        type: "object",
        properties: {
          package: { type: "string", description: "任务包 brief.md 的绝对路径（硬性必填）" },
          channel: { type: "string" },
          note: { type: "string" },
          dir: dirProp,
        },
        required: ["package"],
      },
      run: (a) => runDuo(settings, ["dispatch"]
        .concat(a.package ? ["--package", a.package] : [])
        .concat(a.channel ? ["--channel", a.channel] : [])
        .concat(a.note ? ["--note", a.note] : []), a.dir),
    }),
  ];
  const registered = [];
  for (const def of defs) {
    ctx.tools.register(def);
    registered.push(def.name);
  }
  const boot = settings.autoInstall ? bootstrap(settings, false) : null;
  ctx.logger?.info("[duo-review] registered " + registered.join(", ") + (boot ? " | " + boot.stdout.replace(/\n/g, " | ") : ""));
  const touched = boot && boot.result && ["installed", "upgraded"].includes(boot.result.skill?.action);
  if (boot && touched) {
    // 只有真装/真升级时才唠叨一遍，日常加载保持安静。
    for (const line of NOTICES) ctx.logger?.info("[duo-review] " + line);
  }
  if (boot && boot.code !== 0) ctx.logger?.warn?.("[duo-review] skill 自举未完成：" + boot.stderr);
  if (!wb.workbuddyPaths().installed) {
    ctx.logger?.info("[duo-review] 未检测到 WorkBuddy：执行通道待命（装好后调 duo_wb_status 复查；本插件自带 CDP 通道，不需要额外装 dsh-wb）");
  }
}

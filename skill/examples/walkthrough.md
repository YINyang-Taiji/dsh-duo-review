# 演练记录 · walkthrough

两段：**A** 是 `duo.py` 的真实运行输出（脚本真跑，执行方那一环是模拟的）；
**B** 是本机通道体检的真实结果（通道是真跑坏的，修法也是真的）。

---

## A. 台账与门控（真跑）

工作目录 `...\duo-review`，解释器为 DSH 内置 python。

```powershell
$PY scripts\duo.py --root ".duo-demo" new "把报价单导出改成 CSV"
# -> .duo-demo\runs\20261128-230326-把报价单导出改成-csv-4d4d   exit=0

$PY scripts\duo.py --root ".duo-demo" ac add "导出的 CSV 表头为 日期,客户,金额"   # AC1
$PY scripts\duo.py --root ".duo-demo" ac add "空数据时只输出表头且退出码 0"       # AC2
$PY scripts\duo.py --root ".duo-demo" stage BRIEF
$PY scripts\duo.py --root ".duo-demo" stage DISPATCHED
$PY scripts\duo.py --root ".duo-demo" dispatch --channel codebuddy_ask --turns 10 --note "第一轮执行"
# -> dispatch recorded (round 2)
$PY scripts\duo.py --root ".duo-demo" stage REVIEW
```

### 门控真的会拦

```powershell
$PY scripts\duo.py --root ".duo-demo" ac pass AC1 --evidence "ok"
# exit=2  duo: 证据太短。写可复核的产物定位（文件:行 / 命令+输出 / diff 摘要），结论词不算证据

$PY scripts\duo.py --root ".duo-demo" stage SIGNED
# exit=2  duo: SIGNED 被拦：这些 AC 没过 AC1, AC2

$PY scripts\duo.py --root ".duo-demo" ac pass AC1 --evidence "已完成"
# exit=2  （结论词同样被拒）
```

### 走完正路

```powershell
$PY scripts\duo.py --root ".duo-demo" ac pass AC1 --evidence "exports/quote.csv:1 表头 日期,客户,金额；命令 python export.py 输出 3 rows"
# AC1 -> pass
$PY scripts\duo.py --root ".duo-demo" ac fail AC2 --why "空数据抛 ZeroDivisionError，见 logs/run2.txt:88"
# AC2 -> fail
$PY scripts\duo.py --root ".duo-demo" ac pass AC2 --evidence "python export.py --empty -> exit 0, stdout 仅 1 行表头（logs/run3.txt）"
# AC2 -> pass
$PY scripts\duo.py --root ".duo-demo" stage SIGNED --note "第2轮全过"
# stage -> SIGNED
$PY scripts\duo.py --root ".duo-demo" gate
# {"ok": true, "stage": "SIGNED", "ac_total": 2, "failed": []}   exit=0
$PY scripts\duo.py --root ".duo-demo" report
# ...\05-verdict.md
```

`status` 的输出（这就是审单官该看的东西）：

```
run      : 20261128-230326-把报价单导出改成-csv-4d4d
title    : 把报价单导出改成 CSV
stage    : SIGNED   round 2   dispatches 1
AC       : 2/2 pass
  [PASS] AC1 导出的 CSV 表头为 日期,客户,金额  <- exports/quote.csv:1 表头 日期,客户,金额；命令 python export.py 输出 3 rows
  [PASS] AC2 空数据时只输出表头且退出码 0  <- python export.py --empty -> exit 0, stdout 仅 1 行表头（logs/run3.txt）
next     : 审定：写 05-verdict.md，present 给用户，等人工验收 -> stage ACCEPTED
```

---

## B. 通道体检（真坏过）

第一次派单，`codebuddy_ask` 直接返回：

```
error: 没有找到本机安装的 CodeBuddy CLI（已查过 npm/pnpm/yarn/volta 全局目录与 nvm/fnm 的版本目录）…
```

排查结论：WorkBuddy 桌面版（2.176.0）确实装了，内置 CLI 在
`%LOCALAPPDATA%\Programs\WorkBuddy\resources\app.asar.unpacked\cli\bin\codebuddy`，
但它 `require('../dist/codebuddy')`，那份 dist 打在 `app.asar` 里，普通 node 读不到：

```
Error: Cannot find module '../dist/codebuddy'
```

按插件期望装 npm 包（插件按 `@tencent-ai/codebuddy-code/bin/codebuddy` 找）：

```powershell
npm install -g @tencent-ai/codebuddy-code    # added 23 packages in 33s
```

再派单：

```
error: codebuddy exited with code 0 and emitted no result frame
```

跑通道体检把伪装撕掉（当时是 Windows 专用 ps1，v1.4.0 起统一为 `node scripts/probe-channel.mjs`）：

```
ENTRY    ...\npm\node_modules\@tencent-ai\codebuddy-code\bin\codebuddy
VERSION  2.187.0
VERDICT  NO_AUTH
REASON   凭据无效或过期：CLI 起来了但拒绝出结果帧
FIX      在 DSH 的 WorkBuddy 卡片里重新扫码登录；不要改脚本
```

原始帧里写得很清楚：`"errors":["Authentication required. Please use /login command to sign in to your account"]`。
→ 这一步只能用户自己扫码。在此之前，本轮按降级顺序交给 DSH 子代理执行，台账 note 记为
`channel degraded: NO_AUTH`，审定报告里明写"本轮独立性由子代理承担"。

---

## 复盘：这次演练证明了什么

1. **门控有效**：结论词、空证据、跳过 AC 的签字，都被机器挡住（exit≠0），不是靠自觉。
2. **证据可追溯**：每条 AC 的证据都指向 `文件:行` 或 `命令+输出`，换个人也能复核。
3. **通道必须体检**：两次失败的报错都不指向真因（一次说没装 CLI、一次说没出帧），真因分别是路径与认证。
   没有这个体检脚本，很容易去改代码，改一晚上也修不好一个过期的 token。

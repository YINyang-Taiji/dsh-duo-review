# dsh-duo-review

**Duo Review 双人复核** · v1.5.7 · MIT · DSH plugin

> 一个 Agent 干活，另一个 Agent 验收，签字前不合并。

<img src="assets/cover-1600x900.png" width="100%" alt="DSH 复核方与 WorkBuddy 执行方">

<img src="assets/icon-128.png" width="28" align="top" alt="duo-review"> **DSH 审单 · WorkBuddy 施工 · 双人签字**

<img src="assets/shot-1-flow.png" width="820" alt="七段闭环">

<img src="assets/shot-2-workbuddy.png" width="400" alt="派单与回执"> <img src="assets/shot-3-gate.png" width="400" alt="判据未过门不开">

<img src="assets/shot-4-tools.png" width="820" alt="15 个工具">

## 两个版本

| | Full（本仓库插件） | Lite（`lite/` 目录） |
|---|---|---|
| 形态 | DSH 插件，15 个工具 | 纯文本 Skill，无脚本 |
| 台账 / 判据门 | 机器强制（`duo_gate`） | 人工逐条核对 |
| 执行通道 | 内置 CDP 驱动 WorkBuddy | 你自己复制任务包 |
| 安装 | `dsh plugin add github:YINyang-Taiji/dsh-duo-review` | 复制 `lite/` 到 `~/.agents/skills/duo-review-lite` |
| 许可 | MIT | CC BY-NC 4.0 |
| 获取 | 本仓库 / WorkBuddy 市场 | 本仓库 `lite/`、skillhub、clawhub（slug `duo-review-yinyang`） |

---

# dsh-duo-review

**装这个插件 = 两端的技能都装好。** 不需要再手动下载 SKILL.md、不需要改配置、不需要重启 DSH。

```bash
dsh plugin add github:YINyang-Taiji/dsh-duo-review    # 源码安装，无需 npm 账号
```

已进市场后也可以直接 `dsh plugin add dsh-duo-review`。

## 它做什么

1. 插件加载时，把**复核方**技能铺到 `~/.agents/skills/duo-review`（版本一致就跳过；旧版本自动备份成 `bak-<时间戳>`，备份放在技能根之外）。
2. 同时把**执行方**技能铺到 `~/.workbuddy/skills/duo-review`——前提是这台机器装了 WorkBuddy（看 `~/.workbuddy`）；没装就跳过，不报错。这样从 DSH 侧装一次，WorkBuddy 打开新对话就能看到「双人复核（执行方）」。
3. DSH 的技能目录有文件监听（稳定阈值 200ms），落盘后自动进入技能列表——所以装完就能用。
4. 注册 17 个工具：台账门控 `duo_new / duo_ac_add / duo_ac_verdict / duo_stage / duo_paths / duo_gate / duo_dispatch` + 台账与经验库一体 `duo_status`（`action` 缺省看台账，`lessons / recall / promote / stats / lesson_add` 读写经验库）+ 自举 `duo_channels / duo_skill_status / duo_skill_install` + 自带通道 `duo_wb_status / duo_wb_send / duo_wb_read / duo_wb_relaunch / duo_wb_group / duo_wb_open`。经验库是 duo-review 自带的能力，不额外装任何东西。
5. **执行通道内置**：`duo_wb_*` 直接驱动运行中的 WorkBuddy 窗口（CDP 9223），底层是 `vendor/wb-gui.js`（dsh-wb 的 MIT 副本，见 `vendor/LICENSE-dsh-wb.md`）。**不需要另装 dsh-wb 或任何连接插件**——用户只装这一个插件。

## 两个安装场景

| 你从哪装 | 装到什么 | 另一半怎么补齐 | 需要用户做什么 |
|---|---|---|---|
| **DSH 插件市场**（推荐） | 插件 + 复核方技能 + 执行方技能（WorkBuddy 在的话） | 已自动完成；执行通道也已内置 | 装插件时点一次「允许」，其余不用 |
| **WorkBuddy 技能市场** | 执行方技能 | 技能自带 `scripts/install.mjs`，跑一次就把 DSH 插件装好 | 让 WorkBuddy 执行一次脚本（或自己粘一行命令） |
| **WorkBuddy 连接器**（CLI+Skill） | 连接器包里的 `bin/duo-review.mjs`（也可直接用插件自带的同名 CLI） | `duo-review install` 一次装齐两端技能；`duo-review doctor` 五项体检 | 先装 Node 22.5+，其余一条命令 |

反向补齐的命令（WorkBuddy 侧技能已带同名脚本，三平台同一条）：

```bash
node "$HOME/.workbuddy/skills/duo-review/scripts/install.mjs"          # macOS / Linux
node "$env:USERPROFILE\.workbuddy\skills\duo-review\scripts\install.mjs"  # Windows
# 加 --check 只体检，加 --dry-run 只看会执行什么
```

## 三平台

Windows / macOS / Linux 同一份代码。差异全部收在 `platform.mjs` 一处：WorkBuddy 安装位、python 解释器名、带调试端口的拉起方式（win32 计划任务 / macOS `open -na` / Linux detached spawn）。技能目录约定三平台相同。

## 执行通道（装完先用 duo_channels 探）

| 通道 | 靠什么 | 缺了就装 |
|---|---|---|
| `wb-cdp`（自带 `duo_wb_*`） | 本插件内置（vendor 自 dsh-wb）+ WorkBuddy 开 9223 调试端口 | 无需安装；端口没起就跑 `duo_wb_relaunch` |
| `codebuddy_ask` | 内置 cliBridge + CodeBuddy CLI 登录态 | `npm i -g @tencent-ai/codebuddy-code`，再 `/login` |

两条都不通时：派单前问用户，别用子代理假装执行。

状态机只有一份实现（`skill/scripts/duo.py`），插件不重写它，只做适配层。

## 首次使用会看到什么（提前说清楚，免得当成故障）

| 现象 | 是什么 | 怎么办 |
|---|---|---|
| 弹一次「允许写入」 | 把技能写进 `~/.agents/skills` | 允许；只写这一个目录 |
| 杀软/EDR 拦 `probe-channel.mjs` 或 `bin/duo-review.mjs` | 只读体检脚本，不联网不写盘（除 `duo-review install`） | 加入信任或忽略该告警 |
| macOS 首次跑 node 弹「来自互联网的 App」 | Node 首次执行本地脚本 | 允许；或用 Homebrew 的 node |
| 装完立刻能搜到技能 | 技能目录有文件监听 | 什么都不用做 |
| 首次派单起进程 | 用 python 跑台账脚本 `duo.py` | 纯标准库，无需 pip 安装 |
| WorkBuddy 侧技能目录没出现 | 这台机器没装 WorkBuddy（没有 `~/.workbuddy`） | 正常跳过；装了 WorkBuddy 后调一次 `duo_skill_install` 即可补 |

## 用

```text
先 duo_skill_status 看一眼装到哪、什么版本；
然后按技能里的流程走：审单 → 拆单 → 派单 → 核验 → 修正单 → 复验 → 用户终审。
```

技能文件丢了或改坏了：调 `duo_skill_install`（强制重装，旧目录保留备份）。

## 配置（一般不用动）

```yaml
skillDir: ""      # 空 = ~/.agents/skills/duo-review
autoInstall: true # false 则只注册工具，不碰技能目录
wbHome: ""        # 空 = ~/.workbuddy；WorkBuddy 装在别处时填它的家目录
```

## 开发

```bash
node sync-skill.mjs          # 把项目根的 skill 复制进 skill/
node sync-skill.mjs --check  # CI：内置副本与源码版本不一致就 exit 1
node bin/duo-review.mjs doctor   # 本机自查：node / 两端技能 / WorkBuddy / python
```

## 兼容性

dsh >= 0.2.0-rc.2，node >= 22.5。许可 MIT。

## 6. 执行方辅助技能（缺了就补）

插件加载时会检查 WorkBuddy 技能目录里有没有 **find-skills（技能发现）**。没有就自动补：

1. `skillhub --dir <WB技能目录> install find-skills`
2. 退到 `clawhub install find-skills`
3. 两条都不可用 → 跳过，只在 `duo_skill_status` 里记一条 `[HELPER] failed`，不影响插件本身

为什么要有它：v1.5 起执行方被要求"自己选能力执行"。没有技能发现，WB 只能用手头已有的技能，这条就落不了地。
不想让它碰 WorkBuddy 技能目录：插件配置 `helperSkills: false`。

实测（2026-11-30）：真空目录 → `{"action":"installed","version":"1.7.0","via":"skillhub"}`；本机已有 → `{"action":"present","version":"1.7.0"}`。
坑：`skillhub` 的 `--dir` 是**全局参数**，必须排在 `install` 前面，否则直接打 usage 拒收。

## 启用边界

本插件是可选协作模式：只有用户明确要求「双人复核 / duo-review / 派单判卷 / 让 WorkBuddy 干活并由 DSH 验收」时才启用；普通任务不启用，DSH 与 WorkBuddy 各自保留独立使用权。联动过程中双方均可自动或按指定调用任意 skill / MCP / 专家（团）/ 插件，自身能力不受限制。

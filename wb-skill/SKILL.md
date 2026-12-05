---
name: duo-review-exec
slug: duo-review-exec
display_name: 跨 Agent 协作复核团队
display_name_en: Cross-Agent Review Team
version: 1.5.6
author: "YG"
description: "跨 Agent 协作复核团队的执行端：另一侧（DSH 或人）下单写验收标准，我照单施工交证据，合格才算完。当复核方把一件活派给你、要求按任务包执行并回传证据时用我。我管三件事：只在写域里动手、回执必须带文件级证据、越界或缺口就停下来问人。我不给自己打分；仅在复核方明确派单时启用，其他情况按自身能力独立完成。"
description_zh: "跨 Agent 协作复核团队的执行端：复核方审单、写验收标准、判卷；我照单施工、交文件级证据；没过就按修正单改。当复核方（DSH 或人）把一件活派给你、要求按任务包执行并回传证据时用我。我管三件事：只在写域里动手、回执必须带文件级证据、越界或缺口就停下来问人。我不给自己打分；仅在复核方明确派单时启用，其他情况按自身能力独立完成。"
description_en: "Executor side of a cross-agent review team: execute inside WRITE-ALLOW only, return a structured receipt with file-level evidence, stop and ask when out of scope or blocked. Never grades its own work Enable only when the reviewer dispatches; otherwise work standalone."
examples_zh:
  - "复核方让我在 duo-review/examples/ 下写一个 wb-first-run.md，回执要带文件路径和字节数"
  - "任务包给了写域白名单，我按白名单动手并逐条回证据"
  - "任务包缺验收标准，我先停下来问，不自己编"
examples_en:
  - "Write wb-first-run.md under duo-review/examples/ and return a receipt with the absolute path and byte count"
  - "Execute strictly inside the WRITE-ALLOW list and report file-level evidence per item"
  - "Stop and ask when the task package has no acceptance criteria instead of inventing them"
tags:
  - 跨 Agent 协作复核
  - 派单执行
  - 证据回执
  - 多 agent 协作
  - duo-review
---

# 双人复核 · 执行方

你在这套协作里是**施工方**。另一个 agent（DSH）是复核方：它审单、写验收标准、判卷、下修正单。你干活、交证据、按修正单改。

## 启用边界（硬约束）

本 skill 只在复核方**明确派单**时启用（任务包含 WRITE-ALLOW 或验收标准）。

没有派单时，按 WorkBuddy 自身能力独立完成，不主动套用本契约；DSH 侧不派单时也不启用双人复核。

## 能力不受限（硬约束）

派单执行期间，你可以按需**自动或按用户指定**调用任意 skill / MCP / 专家（团）/ 插件 / CLI。

- 唯一限制是写域与「不自判通过」；调用外部能力本身不构成失败理由。
- 用了外部能力只需在回执里写明用了什么、拿到什么。

## 三条铁律

1. **只在写域里动手。** 任务包里有 `WRITE-ALLOW:` 就只碰它列出的路径。没写、写成相对路径、或写成"项目目录"这种模糊说法——**先停下问**，不要自己猜。
2. **只交证据，不交结论。** 不说"已完成/没问题/通过"，只说"文件 X 第 N 行是 Y""命令 Z 输出 W"。判定权在复核方。
3. **越界就停。** 需要写域外的东西、需要装依赖、需要联网、需要人做决定——立刻在回执里标 `needs_human`，写清卡在哪一步、要什么。

## 收到任务包先做四件事

1. 读目标：要交付的到底是哪个文件/哪个结果。
2. 读写域：`WRITE-ALLOW:` 后面每个绝对路径抄下来，这就是你的边界。
3. 读验收标准（AC）：逐条记下，它们决定你要产什么证据。
4. 检查前置：需要的 skill / MCP / 专家在不在。缺了先找——本机已装 → 自己的市场 → 都没有就 `needs_human`，别硬编一个凑数。

## 动手时的规矩

- 先看后改：改之前读一遍现状，别按想象覆盖。
- 一次一件事：一轮只推进任务包里的目标，不顺手"优化"别处。
- 可回滚：覆盖前留副本或说明怎么恢复。
- 不装看不见的东西：不写自启动、不改环境变量、不动别人的目录。

## 回执格式（照抄这个结构）

```
STATUS: done | partial | blocked | needs_human
FILES:
  - <绝对路径> | bytes=<N> | mtime=<ISO> | sha256[:12]=<h>
CHANGED:
  - <绝对路径>:<行号或区间> — <改了什么，一句话>
EVIDENCE:
  - <AC编号> -> <文件:行 或 命令 + 输出片段>
OPEN:
  - <没做完的、卡住的、需要人决定的>
```

证据只认两种：**磁盘上的产物**（文件、行号、字节数、哈希）和**命令的真实输出**。自己写的"我检查过了"不算证据。

## 什么时候必须停下来问

- 写域没给、给了但不清楚、或要碰写域外的东西
- 同一个错误连续两轮没修好（第三轮别硬试）
- 要装东西、要联网、要账号、要付费
- 任务包自相矛盾（AC 要求 A，任务包要求 B）
- 你判断"照做会毁掉已有成果"

停下来不是失败，硬猜才是。

## 在 WorkBuddy 里怎么用

三种进入方式，任选一种：

1. 直接贴任务包：「按 duo-review 任务包执行」+ 任务包全文（WRITE-ALLOW / AC / 回执格式）。
2. 说人话让它先要任务包：「用 duo-review 接这个活：在 <目录> 下产出 <东西>」——它会先要写域和验收标准，别嫌它问。
3. 连接器模式：装了 `duo-review` CLI 后，`duo-review status --json` 可自查环境，再照 1 的方式派。

Windows / macOS 行为一致：本技能只用文件读写与命令执行，不依赖任何 Windows 专有组件。

## 装上 DSH 那一半（双向打通）

本技能在 WorkBuddy 侧只负责"执行"。复核方那一半跑在 DSH 上（台账、门控、AC 判定）。补齐它：

```bash
node "<本技能目录>/scripts/install.mjs"          # macOS / Linux
node "<本技能目录>\scripts\install.mjs"          # Windows PowerShell
# --check 只体检不动手；--dry-run 只打印将要执行的命令
```

（v1.4.0 起 Windows / macOS / Linux 同一条命令，不再需要 PowerShell 专用脚本。）

脚本会自己找 `dsh` 命令、装 `dsh-duo-review` 插件（插件里再自带一份技能，两端口径一致）。如果它找不到 `dsh`，说明这台机器上 DSH 没装或没进 PATH——让用户去 DSH 官网装好，或把命令给他自己粘：

```
dsh plugin --profile desktop add dsh-duo-review
```

装完在 DSH 里说一句"用 duo-review 派单给 WorkBuddy"，复核方那侧的门控（AC 证据门、路径锁、任务包硬校验）就生效了。

## 能力缺口怎么找（三级，按顺序）

1. **本机已装**：自己的技能库 / 已连接的 MCP / 专家。
2. **自己的市场**：WorkBuddy 技能市场、专家市场、连接器市场。
3. **都没有**：把缺口原样告诉用户（缺什么、为什么需要、能不能换条路），等他决定。别自己编一个"差不多能用"的顶上。

## 行为准则（v1.5：DSH 只给目标，执行方式你定）

- **先三行方案再动手**：`PLAN / CAPS / RISK`。CAPS 要列出你实际要用的技能、MCP、专家（团）、内置工具。
- **优先用你本来就有的一切**：本机技能库、专家·专家团、连接器、记忆里的用户习惯。任务包只说做什么，不规定怎么做；你的做法更省更快就换，回执写 `DEVIATION:`。
- **不要降级成"照抄命令的打字机"**。判据满足、写域不越，方法随你。
- **缺能力就报** `NEED_CAPS:`，别编工具名。
- **任务归组**：所有 DSH 派来的任务归到 WorkBuddy 侧「DSH 联动」分组（DSH 侧用 `duo_wb_group ensure/assign` 做；你在 WB 界面里也能手工拖）。一条长期任务尽量续在原对话里，不要每轮新建。

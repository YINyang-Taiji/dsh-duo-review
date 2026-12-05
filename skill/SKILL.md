---
name: duo-review
description: |
  双人复核（duo-review）——把一件活拆成"一个执行的 + 一个判卷的"：DSH 负责审单、拆单、核验、下修正单、终审；WorkBuddy（自带 CDP 通道 `duo_wb_*` 或 CodeBuddy CLI 无头会话）负责动手执行并回传证据。跑的是 派单 → 执行 → DSH 核验 → 修正单 → 再派单 → 复验 → 用户终审 的闭环，用机器台账锁住"签字必须有证据"，杜绝单一 Agent 既当运动员又当裁判员。
  触发词：让 WorkBuddy 干活并由我验收、DSH 和 WorkBuddy 协作、双 agent 复核、派单给 WorkBuddy 再审核、把任务交给执行 agent 我来核、多 agent 互相复核、独立验收、第二个 agent 复核、运动员裁判员、自己说自己做完不可信、duo review / pair review / executor + reviewer。
  也用于：用户怀疑上一轮结果"看起来对但没验过"、需要把一个大任务拆给执行方多轮推进、或要一份带证据链的验收报告时。
  启用边界：仅在用户明确要求「双人复核 / duo-review / 派单判卷 / 让 WorkBuddy 干活并由 DSH 验收」时启用；普通任务不启用，DSH 与 WorkBuddy 各自保留独立使用权。
license: MIT
metadata:
  version: "1.5.6"
  companion: WorkBuddy（两条线：自带 CDP 通道 `duo_wb_*` 驱动桌面窗口，不依赖 dsh-wb；codebuddy_ask 经 CodeBuddy CLI）；机器门控插件 plugin/（engines.dsh >= 0.2.0-rc.2）
platforms: Windows / macOS / Linux（同一份代码：路径、python 解释器、WorkBuddy 拉起方式全部按平台自动判定）
---

# 双人复核 · duo-review

**一条铁律：产出方不给自己打分，打分必须有证据。**

单个 Agent 干完活自己写"已完成 ✅"，等于运动员兼裁判。本 skill 把角色焊死：
一个只动手（WorkBuddy），一个只判卷（DSH），判决结果写进台账，签字前机器先拦一道。

## 启用边界（硬约束）

本 skill 是**按需启用的协作模式**，不是默认工作方式。装在本机不等于每个任务都走它。

1. **只在用户明确要求时启用**：用户说出「双人复核 / duo-review / 让 WorkBuddy 干活并由你验收 / 派单判卷 / 跨 Agent 协作复核」，或直接点名本 skill，才进入七阶段闭环。
2. **普通任务不启用**：用户没提，就按 DSH 自身流程直接做完；WorkBuddy 也可被单独调用。双方都保留**独立使用权与完整能力**，不因装了本插件而退化。
3. **用户喊停就退出**：说「不用双人复核了 / 直接做」，立即退回单 Agent 流程，不再要求台账与证据格式。
4. **退出要留痕**：用 duo_status 记录当前阶段与原因，避免下一轮误判为在途。

## 能力不受限（硬约束）

本框架只约束**谁判卷、证据从哪来**，不约束**谁能用什么**。

- 双方均可按需**自动或按用户指定**调用任意 skill / MCP / 专家（团）/ 插件 / CLI；本框架不加白名单、不设能力门槛。
- 用了外部能力只需在任务包或回执里记一句「用了什么、拿到什么」，供复核方核验；**不因调用外部能力判失败**。
- 唯一保留的两条限制是**写域（WRITE-ALLOW）**与**不自判通过**——它们防的是运动员兼裁判，不是限制能力。
- 所需能力在本机与各自市场都没有时，仍按三级请示：本机 → 各自市场 → 停手问用户。

## 角色

| 角色 | 是谁 | 只做这些 | 绝不越界 |
|---|---|---|---|
| **审单官 / 裁判** | DSH（你，当前会话） | 审用户指令、拆成任务包、定验收标准、核验证据、写修正单、终审、向用户交付 | 不替执行方"顺手改完"然后自己验收（见「裁判下场」） |
| **施工方** | WorkBuddy（codebuddy_ask 起的无头会话） | 按任务包执行、安装/调用所需 skill·MCP·专家、回传结构化回执 + 证据 | 不自判通过、不越出可写路径、不猜需求 |
| **终审** | 用户 | 说"验收"或"打回" | —— |

### 分工的判据（判错人 = 把"运动员兼裁判"换个位置装回来）

定归属只看四条，**第 2 条优先于第 1 条**：① 谁有做这个判断必需的信息；② 谁做会与自己的交付责任冲突；③ 产物谁有权改；④ 跨端一次要付多少通道成本（本机 `codebuddy_ask` 限 6 次/小时）。

由此焊死的五条：**标准只能由不执行的人定**（DSH 起草，用户点头）；**自检只准交证据，不准下结论**（WorkBuddy 报成绩，不判自己赢）；**判定 + 台账写权限归 DSH 独占**（账本能被施工方改，就不叫账本）；**用户只审意图层**（"这是不是我要的东西"），不审逐条证据；**能力缺口三级请示**（本机 → 各自市场 → 停手问用户），市场检索与安装归 WorkBuddy，本机家底清点归 DSH。

完整矩阵、与 sansheng-liubu（三省六部）的逐职能对照、以及为什么**不**引入第三个监理 agent，见 [references/roles.md](references/roles.md)。

## 七个阶段

| 阶段 | 谁 | 完成判据（硬） | 台账命令 |
|---|---|---|---|
| INTAKE 审单 | DSH | 四条体检过，缺口已问完 | `duo.py new` |
| BRIEF 拆单 | DSH | 任务包五段齐全，AC 已逐条登记 | `ac add` × N |
| DISPATCHED 派单 | DSH→WB | 派单已记录，回执已落盘 | `dispatch` |
| REVIEW 核验 | DSH | 每条 AC 有 pass 或 fail + 证据 | `ac pass/fail` |
| REVISE 修正单 | DSH | 修正单逐条对应 AC | `stage REVISE` |
| SIGNED 审定 | DSH | 全部 AC pass（`stage SIGNED` 会拦） | `report` |
| ACCEPTED 终审 | 用户 | 用户点头；打回则 → REVISE 再开一轮 | `stage ACCEPTED` |

随时 `python scripts/duo.py status` 看"我现在该干哪一步"——脚本会直接打印下一步动作。

---

## 第 0 步：开工三件事（不问就做）

1. **建台账**：`python scripts/duo.py new "<用户原话摘要>"` → 得到 run 目录，里面有 `brief.md` 骨架、`state.json`、`ledger.jsonl`。
2. **建任务台账**（跨轮任务）：按 `task-ledger` skill 登记一条，标题带 `[duo]` 前缀。
3. **盘点能力**：这次要用的 skill / MCP / 专家团在本机有没有？顺序是 **本机已装 → 自己的市场（clawhub 优先、skillhub 备用）→ 都无则问用户**。别装完再想为什么要装。

**什么时候不用本 skill**：一句话能答完的问答、纯查询、< 5 分钟的改动。复核成本高于任务本身时，单人干完 + 自查即可。

## 第 0.5 步：通道体检（30 秒，别等派单时才发现通道不通）

```powershell
node scripts/probe-channel.mjs                   # 三平台只读体检：WorkBuddy / CDP 端口 / python / 两端技能
node scripts/probe-channel.mjs --json            # 同一份结果给台账或 CI 用
```

体检结论只有三种，各自动作：

| 结论 | 现象原文 | 动作 |
|---|---|---|
| **PASS** | 打印 CLI 版本 + 一条 result 帧 | 正常派单 |
| **NO_CLI** | `没有找到本机安装的 CodeBuddy CLI` | §npm i -g @tencent-ai/codebuddy-code§；或在 cliBridge.binary 指到包内 `bin/codebuddy` |
| **NO_AUTH** | `codebuddy exited with code 0 and emitted no result frame` / `Authentication required` | CLI 侧断了，**不代表执行侧断了**：改走 wb-cdp（下一条），别去改脚本 |

**wb-cdp 体检（CLI 挂了也能用）**：

```
wb_gui_status      → ok:true 且 composerFound:true   即通
                   → ok:false "fetch failed"        端口没起，正常态
wb_gui_relaunch({confirm:true})                      → 关掉 WorkBuddy 再带 9223 调试端口拉起（1.8s）
wb_gui_read({limit:8})                               → 看回复；首轮 60–80 秒属正常，40 秒判失败会误杀
```

**通道不通就先降级**（§references/channels.md§ 的降级顺序）：wb-cdp → codebuddy_ask → 子代理 → 人工。把"本轮走哪条通道、独立性如何"写进台账 note 与审定报告。不要让用户等一个你明知不通的通道。

---

## S0 审单：先审用户的指令，再动手

不是所有指令都能直接执行。四问，缺哪条补哪条，**一次问完**（不要挤牙膏式追问）：

1. **目标**——做完之后什么变了？能不能一句话说清"什么算做完了"？
2. **边界**——可写哪些路径？哪些绝对不碰（生产库、别人的仓库、线上配置）？预算/额度上限？
3. **验收**——用户凭什么相信做完了？给我 2–5 条能失败的判据（不是"做好看点"）。
4. **时效与依赖**——要不要现在就要？依赖的服务/凭据/环境在不在？

输出：把四问的答案写进 `brief.md`，缺口处标 `[待用户确认]`。带着明确假设继续（"我先按 A 理解，若你要 B 请打断"），不要空转等答案。

**常见该补的洞**：只说"优化一下"（没验收标准）；只说结果不说范围（会改到不该改的）；要"自动化"但没给触发条件；要"迁移"但没说回滚方案。

---

## S1 拆单：把意图变成可派发的任务包

任务包必须是**执行方不需要再问你任何问题**就能开工的东西。五段硬结构（模板见 `references/brief-contract.md`）：

1. **目标**：一句话，可判定。
2. **可写路径 / 禁区 + 写域锚**：路径必须**绝对**；包内必须有一行 `WRITE-ALLOW: <绝对路径>,...`，越界即 `needs_human`。
3. **验收标准 AC**：每条都可失败。
4. **回执要求**：结构化 JSON + 产物路径 + 跑过的命令与原始输出（不是"我跑通了"）。
5. **禁止事项**：不得自判通过、不得擅自装重型依赖、卡住就停。

**AC 的五条写法**（这是整件事的地基）：

- 可观测，不描述心情：✅「`run_tests.sh` 退出码 0 且输出含 `12 passed`」；❌「测试通过」。
- 一条一个判据，不打包：「能登录 + 能导出 + 导出是 CSV」= 3 条。
- 指向产物或命令，不指向执行者的自述。
- 数量 2–6 条。超过 6 条说明任务没拆干净，先拆子任务。
- 每条都问一遍：**它失败时长什么样？** 想不出失败样子的判据不是判据。

---

## S2 派单：选通道，控额度

通道优先级（详见 `references/channels.md`）：

1. **`duo_wb_*`（自带 CDP，默认）**——插件自带的通道（vendor 自 dsh-wb 的 MIT 代码，**不需要另装 dsh-wb**）：`duo_wb_status → duo_wb_relaunch(可选) → duo_wb_send(newTask) → duo_wb_read`。
   不依赖 CodeBuddy CLI 登录态；串行（一次一个对话）、无 `denied_tools` 遥测，**验收只认磁盘产物**。
2. **`codebuddy_ask`**——CLI 登录态恢复后优先：有 `denied_tools`/`tool_calls` 遥测、可 `session_id` 续接。限 6 次/小时。
3. **wb-exec 纪律**——需要 worktree 隔离、路径锁、真实 diff 时借用它的做法（不装它也能照抄纪律）。
4. **DSH 子代理 / 队友**——只想换个上下文复核一遍，不需要 WorkBuddy 生态时。
5. **人工**——涉及不可逆外部动作、真实账号、付费，直接交人。

**额度是硬约束，不是建议**：`codebuddy_ask` 限制 **每会话每小时 6 次、全场每小时 20 次**。所以：

- **一次派大包，不要碎派**。把 5 个小修改攒成一个任务包，比打 5 次省 4 次额度。
- 派单前先把 AC 写死，别用"派过去看看它能做什么"来探路——探路很贵。
- 修正轮优先合并：多个 fail 一次性给齐修正单，不要一条一条来回。

**派单提示词骨架**（直接抄 `references/brief-contract.md` 的模板）：目标 + 路径白名单 + AC 列表 + 回执 JSON schema + 禁止自判 + `needs_human` 触发条件。开头一句固定写：
> 你是执行方，不要评价自己是否完成；把所有判断留给审核方。做完只交证据。

### S2 硬项（wb-cdp 没有系统级沙箱，只认任务包）

| id | 硬项 | 机器拦截 |
|---|---|---|
| **H1** | 每个写目标写成**绝对路径**；禁「项目目录」「示例文件夹」这类含糊说法 | 缺 `WRITE-ALLOW` → exit 5 |
| **H2** | 包内含 `WRITE-ALLOW: <abs>,<abs>`，且必须落在 `paths set --write` 集合内 | 越出 → exit 6 |
| **H3** | 写域外一律动手前停、发 `needs_human`，不得顺手建目录 | 越界产物 → AC 判 fail，不因结果好看放过 |

派单话术里再复述一遍（双保险）：

> 只允许创建/修改这一个文件：`<绝对路径>`。除此之外不要新建、不要删除、不要改任何文件；需要别的路径就先停下说明原因。

落台账（**`--package` 必填**，缺了 exit 7）：

```bash
python scripts/duo.py dispatch --package "C:/abs/brief.md" --channel wb-cdp --note "第一轮：..."
```

通过后脚本把任务包快照到 `runs/<run>/brief.md` 并记 `brief_sha256`——验收时看的是发出那一刻的包，不是它现在的样子。

---

## S3 核验：三把尺，缺一不算过

| 尺 | 问什么 | 怎么量 |
|---|---|---|
| **产物尺** | 东西真的存在且内容对吗？ | 自己打开文件读；`git diff --stat`；不只看执行方贴的片段 |
| **复跑尺** | 那条命令我能不能再跑出同样结果？ | 自己跑一遍测试/构建/查询，看退出码与关键输出 |
| **口径尺** | 它说的"完成"和 AC 说的是同一件事吗？ | 逐条对齐 AC 原文，防"答非所问式通过" |

**证据分级**（详见 `references/review-rubric.md`）：E3 可独立复跑 ＞ E2 原始命令输出/真实 diff ＞ E1 文件存在与内容摘录 ＞ E0 执行方自述。**E0 永远不能单独让一条 AC 通过**；关键 AC 至少 E2，能 E3 就 E3。

落台账：`python scripts/duo.py ac pass AC1 --evidence "src/auth.py:44 加了 token 刷新；pytest -q 输出 12 passed；diff 见 git diff --stat 3 files"`

写证据时就被机器拦：少于 8 字符、或只写 `ok`/`完成`/`通过`/`应该可以` 这类结论词，直接被拒。这是故意的。

**发现执行方在编**（声称改了 A 文件，读出来没变；声称跑了测试，日志里没有）→ 立即 `ac fail`，并在修正单第一条写"证据失真"，下一轮回执要求附原始输出文件路径。

---

## S4 修正单：最小、可执行、逐条对应

格式（模板见 `references/loop-and-fixlist.md`）：每条 `FIX-n` 必须带 **对应 AC / 现状 / 期望 / 边界（别顺手改别的）/ 自检命令**。

**禁止写法**：「再优化一下」「注意质量」「看看还有没有问题」——这类话只会换来执行方自由发挥，然后你又得重审一遍。

**允许一次修完的合并**：同一个文件、同一个失败原因、同一条 AC 的多个小问题 → 合成一条 FIX。

落台账：`stage REVISE` → 写 `04-fixlist.md` → 重新派单 → `stage DISPATCHED`。

---

## S5 审定与用户终审

1. `stage SIGNED`（全 AC pass 才放行）→ `python scripts/duo.py report` 生成 `05-verdict.md`。
2. 给用户的东西：**做了什么 / 证据在哪 / 还剩什么不确定**，三段话，别贴长日志。有文件就 `present` 出卡片。
3. 问一句收口：**「验收，还是要打回哪一条？」**
4. 打回 → `stage ACCEPTED` 后 `stage REVISE`，把用户意见原样转成 FIX 条目再派单。用户意见优先于你之前的判断。

### S5.5 复盘：把这次的学费变成下次的免单

审完不等于结束。**一次 run 至少沉淀一条**，否则同一个坑下个月还踩。经验库是 duo-review 1.5.4 起自带的能力（不是另装的东西），插件里走已有的 `duo_status`，命令行走 `learn` 子命令，两者是同一份实现：

1. `duo_status action=recall task="<下一件活的描述>"` — 开工前先取回经验与固化规则（`duo_new` 写 `brief.md` 时已自动注入一次，这是补看）。
2. 问自己三个问题，各自落到一条 lesson：**哪一步判断错了（认知）/ 哪条推理跳步了（逻辑）/ 哪个环节白跑了（流程）**。工具报错与需求缺口分别记 `tool` / `spec`。
3. `duo_status action=lesson_add title="<什么事错了>" fix="<下次怎么做>" kind=<层> cause="<起因>"`。`--title` 写"错在什么事上"而不是"改了什么"；`--fix` 是唯一能改变行为的字段，必须写成可执行动作。
4. 同一条反复出现（`hits ≥ 3`）→ `duo_status action=promote minHits=3`，升级成 `R<n>` 规则；规则写进经验库，之后每次 `recall` 顶部都会强制列出。
5. `duo_status action=stats` 看趋势：`pass_rate` 上升、`rework_rate` 下降、`lessons_by_kind` 里 `tool` 占比下降，说明经验真的固化了。指标不动就是复盘写成了流水账。

自动沉淀（不用手工）已经接在状态机上：`ac fail` 落一条（`tool`/`logic` 自动判层），`stage REVISE` 落一条流程教训，`report` 里会有「经验沉淀」段。手工复盘补的是**自动化看不到的那一半**：判断错、推理跳步、白跑的路。详见 `references/evolution.md`。

---

## 裁判自己的约束（最容易破的一条）

DSH 可以动手修，但一旦动手就失去"独立裁判"的身份。规则：

- 小修（错别字、格式、单行逻辑）→ 可以自己改，**改完必须重跑该条 AC，证据里标明 `self-fixed`**。
- 大修（执行方改动量 > 30%、或触碰核心逻辑/数据结构/对外接口）→ **必须交回执行方**，或另起一个 DSH 子代理盲审你的改动。
- 一台 run 里 `self-fixed` 超过 2 条 → 在审定报告里明确写"本轮裁判已部分下场，独立性下降"，让用户知道。
- 绝不做的事：自己改完，自己 `ac pass`，然后在报告里写成执行方的成果。

---

## 能力缺口：按顺序找，别硬编

执行方需要某能力时（skill / MCP / 专家 / 浏览器 / 文档处理）：

1. **本机已装**：`~/.agents/skills`、会话 `available-skills`、已连 MCP、`dsh-expert` 名册。
2. **自己的市场**：`clawhub search <词>` 优先（⚠ `--dir` 相对 `--workdir`）；无果再 `skillhub --skip-self-upgrade search <词>`（`--dir` 用绝对路径）。装到 `C:\Users\Administrator\.agents\skills` 后**先读 SKILL.md 再按它执行**。
3. **都没有** → 停下来告诉用户：缺什么、候选方案 A/B、各自代价，请他定。**不要用"通用做法硬凑"然后当成达标交付。**

派单时把这条也写进任务包：执行方缺能力时同样先搜后报，不许静默降级。

---

## 中止与降级

| 情况 | 动作 |
|---|---|
| 派单额度用尽（6/24h·6/1h） | 停止派单，把未过 AC 与手头证据整理成"半成品交接单"交用户，说明还差几轮 |
| 执行方连续 2 轮同一 AC 不过 | 换通道（子代理/人工），并检查是不是任务包本身有歧义 |
| 执行方 `needs_human` | 原样转用户，附你的建议，不要替用户拍板 |
| 用户中途改需求 | 旧 run 停在当前阶段，`new` 开新 run，不要污染旧台账 |
| 发现方向从根上错了 | 退回 INTAKE 重审，别在 DISPATCHED 里硬推 |

---

## 反例黑名单（做了就是失败）

- 执行方说"已完成"，你不核验就 `ac pass`。
- AC 写成"质量好""体验流畅""没问题"。
- 一份派单里塞三个不相关的任务，只为省额度。
- 修正单写"再优化"，让执行方自由发挥。
- 自己改完自己签字，报告里写成别人的成果。
- 用户还没说验收，就宣布"任务完成"。
- 台账不落，靠对话记忆汇报进度（换会话就全丢）。
- 把执行方的长篇自述当证据贴给用户看。
- 通道没体检就派单，然后用"执行方没返回"来解释失败。

---

## 安装（两种入口，互相补齐）

**A 从 DSH 装（推荐）：装插件，两端技能都到位。** 装 `dsh-duo-review` 插件后，插件加载时做两件事：把**复核方**技能铺到 `~/.agents/skills/duo-review`，把**执行方**技能铺到 `~/.workbuddy/skills/duo-review`（这台机器装了 WorkBuddy 才铺，没装跳过）。版本一致就跳过，旧版本备份到技能根之外；DSH 侧技能目录有 200ms 文件监听，落盘即生效，**不用重启 DSH**；WorkBuddy 侧在下次打开对话时入列。装完先调 `duo_skill_status`（会打印两行：DSH 侧 / WorkBuddy 侧）；文件丢了或改坏了用 `duo_skill_install` 强制重装。

**C 从 WorkBuddy 装：执行方技能自带反向补齐。** 用户在 WorkBuddy 技能市场装到本 skill 的执行方版本（`SKILL.md` + `scripts/install.mjs`）后，让 WorkBuddy 跑一次（Windows / macOS / Linux 同一条命令，Node 自带）：

```bash
node "$HOME/.workbuddy/skills/duo-review/scripts/install.mjs"          # macOS / Linux
node "$env:USERPROFILE\.workbuddy\skills\duo-review\scripts\install.mjs"  # Windows PowerShell
```

脚本自己找 `dsh` 命令（PATH、npm 全局目录、DSH 的 host-commands 目录），执行 `dsh plugin --profile desktop add dsh-duo-review`；插件加载时再把复核方技能铺好。先跑 `--check` 只体检不动手，`--dry-run` 只打印将要执行的命令。找不到 `dsh` 就说明这台机器没装 DSH——提示用户去官网装，别硬来。

**只有一端时**：只装了 DSH，自举会跳过 WorkBuddy 侧并说明"没装 WorkBuddy"，此时告诉用户去 WorkBuddy 官网下载安装，装完再调 `duo_skill_install` 补；只装了 WorkBuddy，`install.mjs` 会以 exit 1 停下并打印两条手工路（装 dsh CLI / 只铺技能），别改脚本硬绕。

**装完先探通道**：`duo_channels` 会告诉你自带 CDP（`duo_wb_status`，只要求本机装了 WorkBuddy）与 `codebuddy_ask`（要求 CodeBuddy CLI 登录态）哪条可用、缺的那条用什么命令补。自带通道是本插件的固定资产，**不需要另装 dsh-wb 之类的连接插件**。两条都不通时问用户，**不要用子代理假装执行**。

装之前先把这三句说给用户听，别让他把正常现象当成故障：

| 会看到 | 是什么 | 怎么办 |
|---|---|---|
| 弹一次"允许写入" | 把技能写进 `~/.agents/skills` | 允许；只写这一个目录 |
| 杀软/EDR 拦 `scripts/probe-channel.mjs` 或 `bin/duo-review.mjs` | 只读体检脚本，不联网不写盘（除 `install`），不是病毒 | 加信任或忽略该告警 |
| macOS 首次跑 `node` 弹"来自互联网的 App" | Node 解释器首次执行脚本 | 允许；或用 Homebrew 的 node |
| 装完立刻出现技能 | 目录文件监听 | 什么都不用做 |

**B 手动：只装技能。** 把本目录复制到 `~/.agents/skills/duo-review`（或项目级 `<项目>/.agents/skills/duo-review`），或 `clawhub ... install`。没有插件工具时，所有动作改成敲 `python scripts/duo.py <子命令>`，流程一字不差。

## 快速开始

```bash
# 三平台同一套：python3（macOS/Linux）或 python（Windows）都在 PATH 里就用 PATH 的；
# 想指定解释器就 export DUO_PYTHON=/abs/path/to/python
PY="$(command -v python3 || command -v python)"
D="<本 skill 目录>/scripts/duo.py"

"$PY" "$D" new "把报价单导出改成 CSV"      # -> run 目录
"$PY" "$D" ac add "导出的 CSV 表头为 日期,客户,金额"
"$PY" "$D" ac add "空数据时导出只有表头、不报错"
"$PY" "$D" paths set --write "D:/proj/exports" --readonly "D:/proj/docs"   # 派单前先圈可写路径
"$PY" "$D" paths check          # 与在途 run 重叠 -> exit 4（PATHS_LOCKED），别硬派
"$PY" "$D" stage BRIEF
"$PY" "$D" stage DISPATCHED
"$PY" "$D" dispatch --channel codebuddy_ask --turns 10 --note "第一轮执行"
# ... 拿到回执，核验 ...
"$PY" "$D" ac pass AC1 --evidence "exports/quote.csv:1 表头匹配；命令 python export.py --dry 输出 3 rows"
"$PY" "$D" ac fail AC2 --why "空数据时抛 ZeroDivisionError，见 receipt.log:88"
"$PY" "$D" status                            # 看下一步
"$PY" "$D" stage REVISE                      # 出修正单
"$PY" "$D" report                            # 05-verdict.md

# 复盘（每次 run 至少一条，否则同一个坑下月还踩）
"$PY" "$D" learn recall --task "下一件活要做什么"  # 取回经验 + 固化规则
"$PY" "$D" learn add --title "判据写成「功能正常」无法判定" --fix "每条判据写成可执行命令" --kind spec
"$PY" "$D" learn promote --min-hits 3               # 反复出现的升级成规则
"$PY" "$D" learn stats                             # pass_rate / rework_rate / lessons_by_kind
```

## 文件地图

| 文件 | 用途 |
|---|---|
| `scripts/duo.py` | 运行台账 + 状态机 + 验收门控（`gate` 退出码可进 CI） |
| `references/brief-contract.md` | 任务包模板、回执 JSON schema、派单提示词骨架、needs_human 协议 |
| `references/review-rubric.md` | 证据分级 E0–E3、分任务类型的核验手法、假通过清单、抽样规则 |
| `references/loop-and-fixlist.md` | 状态机细节、修正单模板、轮次预算、升级到人的判据 |
| `references/channels.md` | 通道矩阵（wb-cdp / codebuddy_ask / wb-exec / 子代理 / 队友 / 人工）与降级顺序 |
| `examples/wb-cdp-probe.md` | wb-cdp 九步实测记录（时延、探针原文、四条规则） |
| `references/failure-modes.md` | 14 种失败模式与现场对策 |
| `examples/walkthrough.md` | 一次完整演练记录（含真实台账输出） |
| `references/roles.md` | 分工矩阵（13 道工序归谁、给错会怎样）、与三省六部的逐职能对照 |
| `references/evolution.md` | 自我进化层：经验库格式、检索打分、规则升级、自动沉淀钩子、四个指标与反模式 |
| `references/permissions.md` | 写权限三层边界、`cliBridge.allowedDirs` 放宽/不放宽的取舍、wb-cdp 为何不受它约束 |
| `scripts/probe-channel.mjs` | 三平台通道体检（workbuddy / CDP / python / 两端技能），`--json` 可存台账；退出码 0 就绪 / 2 待 relaunch / 3 无 WorkBuddy |
| `plugin/` | 机器门控插件：把台账与门控暴露成工具（`duo_new/ac_add/ac_verdict/stage/paths/gate/status/dispatch`；其中 `duo_status` 还兼管经验库：`action=lessons/recall/promote/stats/lesson_add`），并带自举安装（`duo_skill_status/duo_skill_install`）与自带 CDP 通道（`duo_wb_*`） |
| `plugin/platform.mjs` | 三平台差异唯一入口：WorkBuddy 安装路径、python 解释器探测、带调试端口重启（win32 计划任务 / darwin open -na / linux detached spawn） |
| `plugin/bin/duo-review.mjs` | `duo-review` CLI：`install\|status\|doctor\|auth\|unAuth\|relaunch\|version`，同时是 WorkBuddy 连接器的 CLI 入口 |

## 插件形态与兼容性

同一个 skill 有两副面孔，机制只有一套：

- **skill 形态**（本文件）：DSH 按上面的流程走，用 `python scripts/duo.py` 落台账。
- **插件形态**（`plugin/`）：把同一批子命令暴露成模型可调用的工具，由 Harness 直接调，不依赖模型记得敲命令。状态机仍只有 `scripts/duo.py` 一份实现，插件是适配层，所以两者不会分叉。
- **CLI 形态**（`plugin/bin/duo-review.mjs`）：`install / status / doctor / auth / unAuth / relaunch`。它是 WorkBuddy 连接器（CLI+Skill）要求的那一层，也是人手动排查时的入口。

**三平台一致**：Windows / macOS / Linux 同一份代码，差异全在 `plugin/platform.mjs` 一处——WorkBuddy 安装位（`%LOCALAPPDATA%\\Programs\\WorkBuddy` / `/Applications/WorkBuddy.app` / `/opt/WorkBuddy`）、python 解释器名（`python` / `python3`）、带调试端口的拉起方式（计划任务 / `open -na` / detached spawn）。技能目录约定（`~/.agents/skills`、`~/.workbuddy/skills`）三平台相同。

兼容性要求（硬）：

- `engines.dsh >= 0.2.0-rc.2`（0.2.0-rc.2 起工具注册契约与 `dsh.bundle.patch` 已定型，故下探到该版）、`engines.node >= 22.5`；本机实测 dsh 0.2.1-rc.2 / DSH Desktop 2.0.18。
- 无构建步骤、无运行时依赖（纯 ESM + `apply(ctx, config)` + `export const inject = ["tools"]`），插件注册走 `ctx.tools.register(ToolDefinition)`。
- 安装走 `plugin_manager` 的 `install_bundle`（target 传 `plugin/` 的绝对路径），不要手写 profile 的 `package.json` 或 `cordis.patch.yml`。
- 插件包内自带 `skill/` 副本：插件加载时（`apply`）把它铺到 `skillDir`（默认 `~/.agents/skills/duo-review`），这就是"装插件=装技能"。自举失败只记日志，不会把插件加载搞挂；`autoInstall: false` 可关。发版前跑 `node sync-skill.mjs`（`--check` 可进 CI）保证副本与源码同步。
- 三值判定：`pass`（必须带可复核证据）/ `fail`（必须带 why，进修正单）/ `unknown`（必须带 why，进待办——缺环境、缺权限、缺数据时用它，别塞进 fail 混过去）。

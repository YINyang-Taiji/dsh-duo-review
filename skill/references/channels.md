# 通道矩阵与降级

## 1. 总表

| 通道 | 是什么 | 适合 | 硬约束 | 失败特征 |
|---|---|---|---|---|
| **codebuddy_ask**（默认） | 会话内置工具，起一个 WorkBuddy/CodeBuddy 无头会话跑一轮 | 绝大多数执行类任务；需要它自己的 skill/MCP 生态时 | **每会话 6 次/小时、全场 20 次/小时**；默认 10 轮、900 秒超时、dontAsk 权限；只在本会话工作区或 allowedDirs 内 | `NOT_LOGGED_IN`、超时被杀、被拒工具（denied_tools 非空） |
| **wb-exec 纪律**（不装也可照抄） | 独立派单脚本的工程做法 | 需要 worktree 隔离、路径锁、真实 diff、防递归 | 要有 git 仓库；分支 `wb-exec/<id8>`，不 commit 不 push | `PATHS_LOCKED`(exit 4)、dispatch.lock 损坏即拒绝 |
| **自带 CDP（`duo_wb_*`）** | 插件自带通道（vendor 自 dsh-wb 的 MIT 代码），用 CDP 驱动**正在运行的 WorkBuddy 桌面窗口**：新建任务、打字、点发送、读回复 | CLI 登录态坏掉时的主力执行通道；要在用户看得见的 WorkBuddy 里跑 | 只要求本机装了 WorkBuddy，**不需要另装 dsh-wb**；需要 9223 调试端口（缺了要重启 App，会关掉当前窗口）；一次只驱动一个对话；**无结构化回执**，一切以磁盘产物为准 | `fetch failed`（端口没起）、`composerFound:false`（UI 没就绪）、发出去了但迟迟没回复 |
| **DSH 子代理 / 队友** | `subagent` / `spawn_teammate` | 只想换上下文盲审；不需要 WorkBuddy 生态；审自己的产物 | 子代理看不到本会话细节，任务描述必须自包含 | 返回泛泛结论、没读文件就下判断 |
| **人工** | 用户自己 | 不可逆、涉钱、涉真实账号、需要外部沟通 | —— | —— |

## 2. codebuddy_ask 使用参数

```
codebuddy_ask({
  message: <自包含任务描述：目标 + 任务包路径 + AC + 回执 schema + 禁止自判>,
  working_dir: <已存在的绝对路径，落在工作区或 allowedDirs 内>,
  permission_mode: "acceptEdits"   // 要它改文件；纯审查用 "plan" 或 "dontAsk"
  max_turns: 10,                   // 默认 10，上限 100；复杂任务给 15–20
  timeout_secs: 900,               // 默认 900，上限 1800
  effort: "high"                   // 复杂任务加推理力度
})
```

**返回值里有用的东西**：`reply`（最终文本）、`session_id`（续接用）、`tools`（它实际用了什么工具）、
`tool_calls`、`denied_tools`（想动但被拒）、`tokens_in/out`、`elapsed_ms`、`truncated`。

核验时必看：
- `denied_tools` 非空 → 它想做的事没做成，回执里的"完成"要打折。
- `tool_calls` 很少却声称做了很多 → 编造嫌疑，直接查产物。
- `truncated: true` → 回执可能被截断，要求它把 JSON 落盘给路径。
- `elapsed_ms` 与任务量级严重不符（30 秒做完本该 10 分钟的活）→ 存疑。

**续接**：同一会话用返回的 `session_id` 续接（默认 auto 也会续），修正轮**优先续接**，省掉重复探索。但一旦发现它在前一轮的错判上自我合理化，就断开续接、重新开一轮冷会话。

## 3. 额度纪律（最重要的一条）

6 次/会话小时 是全流程预算，不是单任务预算。

- **合包**：把同一次改动里的多个小任务合成一个任务包。5 个小改 = 1 次派单，不是 5 次。
- **先定 AC 再派**：探路式派单（"你看着办"）最贵，因为它一定需要第二轮。
- **修正合并**：把所有 fail 一次性给齐，不要一条一条来回。
- **留余量**：任何一次派单前，确认还剩 ≥1 次给补验。
- 额度告急时降级到子代理/队友（不算 codebuddy 额度）做机械核验，把 codebuddy 留给真正需要它生态的活。

## 4. 降级顺序

```
wb-cdp（真实 WorkBuddy 窗口；CLI 登录态坏了也能用）
  → codebuddy_ask（续接）
  → codebuddy_ask（新会话，冷启动，防自我合理化）
  → DSH 子代理盲审 + 人工抽查
  → 人工执行（用户自己动手，DSH 只提供任务包与核验清单）
```

降级不是失败，隐瞒降级才是。每次降级都要记录在台账 `dispatch --channel` 与 `--note` 里，并在审定报告里写明"本轮由 X 通道完成，独立性为 Y"。

## 5. 通道失败的处理

| 症状 | 判断 | 动作 |
|---|---|---|
| `NOT_LOGGED_IN` | 凭据没配（请求未发，不扣额度） | 告诉用户去插件里检查区域登录与"允许模型自主生图/生视频"类开关；不要反复重试 |
| 超时被杀 | 任务太大或卡在交互 | 拆小；`max_turns` 加大；把需要审批的动作提前到任务包里说清 |
| 被拒工具一堆 | 权限模式不合适 | 改 `permission_mode`；或把该动作改成"只输出命令，由 DSH 执行" |
| 回执空洞 | 任务包没写 AC | 回去补 AC，别指望它自觉 |
| 连续 2 轮同一 AC 不过 | 任务包有歧义或能力不匹配 | 换通道或换拆法 |

## 6. 自带 CDP 通道（`duo_wb_*`）：不依赖 CLI 登录态的那条线（实测可用）

> 从 v1.3.0 起这条通道**内置在本插件里**（`plugin/vendor/wb-gui.js`，MIT 副本 + `plugin/channels.js` 薄封装），对外暴露 `duo_wb_status / duo_wb_send / duo_wb_read / duo_wb_relaunch`。装本插件即得，不需要再装 dsh-wb；下面提到的 `wb_gui_*` 是同一套实现的原名，历史上由 dsh-wb 提供。
>
> **三平台（v1.4.0）**：CDP 协议本身跨平台，差异只在两处——WorkBuddy 装在哪、怎么带参数拉起。两者都收在 `plugin/platform.mjs`：win32 用`%LOCALAPPDATA%\Programs\WorkBuddy\WorkBuddy.exe` + 计划任务；macOS 用 `/Applications/WorkBuddy.app` + `open -na ... --args`；Linux 用 `/opt/WorkBuddy/workbuddy`（或 `/usr/bin/workbuddy`）+ detached spawn。端口探测、发消息、读回复三步三平台完全一样。

这是本机目前**唯一**跑通的 WorkBuddy 执行通道。整条链路：DSH → CDP(9223) → WorkBuddy 窗口 → 模型 → 读回文本。

### 6.1 四步固定动作

```
1) wb_gui_status                      // 端口 9223 通不通、composer 有没有
   └ fetch failed → wb_gui_relaunch({confirm:true})   // 会关掉当前 WorkBuddy 再带调试端口拉起
2) wb_gui_new_task                    // 开一张干净的任务卡（别污染用户正在进行的对话）
3) wb_gui_send({text, dryRun:false})  // 真打字 + 真点发送；返回 submitted:true 且 composer 被清空才算发出去
4) wb_gui_read({limit:N})             // 轮询读回复；第一轮 40 秒内没内容很正常
```

**第 2 步不是可选项。** 2026-11-29 00:36 实测：当前打开的对话正在跑别人的长任务时，直接 `wb_gui_send` 会返回 `submitted:true`，但消息**根本不出现**——`wb_gui_read` 里连这条 user 气泡都没有，任务被静默吞掉（等 180 秒也不会有任何进展）。判断方法：send 之后 30 秒内 `wb_gui_read` 必须能看到这条 user 气泡；看不到就是被吞了，`wb_gui_new_task` 后重发。

配套只读工具：`wb_gui_sessions`（侧栏卡片与 index）、`wb_gui_open({title|index})`（切到某个对话）、
`wb_gui_models`（22 个模型 + 积分倍率，只读不点）、`wb_gui_set_model({name})`（切模型，和 App 面板保持一致）。

### 6.2 时延实测（2026-11-29 00:00，WorkBuddy 5.11.3 / Electron 37.10.3）

| 动作 | 实测 |
|---|---|
| `wb_gui_relaunch` | 1.8 秒返回，端口已应答；schedule task 名 `dsh-wb-relaunch` |
| 重启后 UI 就绪（composerFound=true） | 约 2.5 秒 |
| `wb_gui_send` 一轮最小探针 | `submitted:true`、`sendFound:true`、composer 清空 |
| 回复到达 | **约 60–80 秒**（40 秒时仍只有 user 气泡，别在这时候判失败） |
| 单文件落盘（write 型任务，2026-11-29 00:38） | 从点发送到文件出现在磁盘上 **40 秒**；同轮 assistant 文本（DONE + 路径）比文件晚 |
| 落盘编码 | WorkBuddy 写 UTF-8 **无 BOM**（实测 bytes=47、首字节非 0xEF）；PowerShell `Get-Content` 默认按 ANSI 读会显示乱码，核验请用 `node -e fs.readFileSync(p).toString('utf8')` |

轮询纪律：5–10 秒一次，最多 3 分钟；超时先看 App 里是不是弹了登录/积分/报错，再考虑换通道。

### 6.3 证据规则（这条最要紧）

CDP 通道**没有** `denied_tools` / `tool_calls` 这类遥测，它能给的最硬证据只有两样：

1. **磁盘产物**（`git diff` / 文件哈希 / 生成的 `output_path`）—— 最高级，按 `brief-contract.md` §8 判；
2. **读回来的 assistant 文本**（`wb_gui_read`）—— 只算"它说了什么"，不算"它做了什么"。

所以派 wb-cdp 时，任务包必须自己带落盘要求：**产物写到指定路径 + 回执写在指定文件里**，否则这一轮无法验收。
不要因为它"在界面上看起来跑完了"就判 pass。

### 6.4 边界与风险

- **会动用户的机器**：`wb_gui_send` 是真人级点击，任务会在 WorkBuddy 里真实执行、真实扣 WorkBuddy 账号积分。
- **`wb_gui_relaunch` 会关闭正在运行的 WorkBuddy**（会话会持久化，但正在跑的活可能被打断）。共享机器上先问再做。
- **一次只驱动一个对话**：并发派单会互相踩输入框，所以 wb-cdp 天然串行；并行需求走 codebuddy_ask 或子代理。
- **没有 worktree 隔离**：隔离只能写在任务包里让执行方自己建（`git worktree add`），DSH 事后用 diff 核对。
- **并发会静默失败，不报错**：见 §6.1 的吞消息实测。send 之后没有 user 气泡 ≠ 任务在排队，是它压根没进去。
- **模型是按对话记的**：同一台机器上不同对话的 `model` 可能不同（实测见过 快速 / agnes-3.0-flash），倍率也跟着变；重要派单前用 `wb_gui_status` 看一眼当前 model，需要时 `wb_gui_set_model` 锁定。

## 7. 本机实测记录（2026-11-28，Windows / DSH Desktop 2.0.17）

排通道问题时先看这张表，能省半小时。

| 事实 | 细节 |
|---|---|
| WorkBuddy 桌面版已装 | `%LOCALAPPDATA%\Programs\WorkBuddy`（版本 2.176.0）。内置 CLI 在 `resources\app.asar.unpacked\cli\bin\codebuddy` |
| 内置 CLI 不能直接跑 | 它会 `require('../dist/codebuddy')`，而该文件打在 `app.asar` 里，普通 node 读不到 → `Cannot find module '../dist/codebuddy'`。解包目录里只有 `dist\codebuddy-lite-wb.mjs`，必须加 `CODEBUDDY_FORCE_LITE_WB_BUNDLE=1` 才能路由到它 |
| cliBridge 只认 npm 包 | 插件按 `@tencent-ai/codebuddy-code/bin/codebuddy` 找。因此正解是 `npm i -g @tencent-ai/codebuddy-code`（本机已装 2.187.0），而不是指到 WorkBuddy 内置那份 |
| 找不到 CLI 的原文 | `没有找到本机安装的 CodeBuddy CLI（已查过 npm/pnpm/yarn/volta 全局目录与 nvm/fnm 的版本目录）…` |
| 认证失败的伪装 | `codebuddy exited with code 0 and emitted no result frame`。真实原因是 result 帧里 `is_error: true, errors: ["Authentication required. Please use /login command to sign in to your account"]`。**看到这句别改代码，去登录** |
| 登录是用户动作 | 卡片路由 `/plugins/dsh-connect-workbuddy/oauth`（仅 loopback，POST 触发），返回扫描/确认用的 URL，有效期 10 分钟。你没法替用户扫码 |
| 插件源码（排查用） | `~/.dsh/profiles/desktop/node_modules/dsh-connect-workbuddy/lib/index.js`；spawn 参数约在 8309–8331 行：`-p --input-format stream-json --output-format stream-json --verbose --max-turns N --permission-mode X`，env 里塞 `CODEBUDDY_AUTH_TOKEN` |

**结论（2026-11-29 更新）**：`codebuddy_ask` 在用户完成重新登录之前仍是坏的（`NO_AUTH`），但 **wb-cdp 通道已经实测跑通**（见 §6），所以执行侧不必降级到子代理。派单顺序改为：

```
自带 CDP duo_wb_*（真实 WorkBuddy 窗口，串行，无结构化回执）
  → codebuddy_ask（登录态恢复后优先，有 denied_tools/tool_calls 遥测与 session 续接）
  → DSH 子代理 / 队友盲审（不计 WorkBuddy 额度）
  → 人工
```

派单前先跑 `node scripts/probe-channel.mjs`（全平台；旧 Windows 专用的 `probe-channel.ps1` 已并入，不再单独维护）。它判 `NO_AUTH` 时不要改代码去糊，直接走 wb-cdp。
\n### 6.5 视频生成类任务的额外关口（2026-11-30 实测）\n\nWorkBuddy 在真正调用视频模型前会弹一个**积分确认弹窗**（「确认开始生成视频？积分消耗较高 … 每 5 秒约 50-100 积分」），按钮三枚：1 确认 / 2 本次会话始终允许 / 3 拒绝。\n\n- 弹窗出现时输入框 contenteditable=false，duo_wb_send 会直接失败（editor still not editable after clicking）——这不是通道坏了，是在等确认。\n- 此时轮询 duo_wb_read 只会看到一条「视频生成将调用额外模型…」的说明，不会前进；必须由 DSH 点掉确认。\n- CDP 点法（按钮文本带序号，别精确等值匹配）：\n\n`js\nconst bs=[...document.querySelectorAll('button')];\nconst hit=bs.find(b=>b.textContent.includes('本次会话始终允许'));\nhit && hit.click();\n`\n\n- 实测量级：5 秒 720P 竖版 → 生成 12~12.5 分钟（界面显示「生成中 1%」到完成共 17 分钟含排队），扣 **85 积分**；同期用 API 直调（workbuddy_draw_video）每段 **102 积分**、耗时 3~5 分钟。\n- 结论：**耗时与积分都要在派单前告知用户并取得同意**，否则任务会卡在弹窗上，看起来像通道挂了。\n

### 6.6 任务分组（WB 侧「DSH 联动」）

每派一单就新建一个会话 → 十个任务十个会话，WB 侧就乱了。WorkBuddy 自己支持分组，用它的：

- `duo_wb_group action=list` —— 读会话卡「更多 → 分组」子菜单，返回现存分组名。
- `duo_wb_group action=ensure name="DSH 联动"` —— 不存在就在 WB 界面里建（填名字 → 保存），返回 `{existed, created, dialogStillOpen}`。
- `duo_wb_group action=assign title="<会话标题子串>" group="DSH 联动"` —— 把那个会话移进分组。

实测（2026-11-30）：本机 34 个分组，`DSH 联动` 已建；`assign` 把「复述 receipt.md 文件路径」归进去 → `{"ok":true,"title":"...","group":"DSH 联动"}`。
**纪律**：分组是整理手段不是安全边界——写域约束仍在任务包里；`assign` 靠标题子串匹配，标题改了就匹配不到（会返回 `NO_SUCH_CONVERSATION`）。

### 6.7 单发锁与回显校验

- **单发锁**：`%TEMP%/duo-wb-dispatch.lock`。两个 `duo_wb_send` 同时打字会互相清空输入框，表现为消息被静默吞掉、不报错。第二个现在直接返回 `DISPATCH_BUSY`（带持有者与年龄），超过 15 分钟的锁视为残留可忽略。
- **回显校验**：发送后把编辑器里实际的字和原文逐字比对，返回 `echo:{match, at, want, got}`。不一致就**不要派单**，先修字符串。
- **反斜杠真相**：探针实测通道无损（WB 原样回显 `C:\Users\...\duo-market-demo\out\receipt.md`）。以前"被吞"是调用方字符串构造（JS 模板字面量 / PowerShell here-string）造成的。**任务包路径统一用正斜杠**，最省事。

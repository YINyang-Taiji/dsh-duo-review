# 任务包契约（brief contract）

派给执行方的东西必须让执行方 **不需要再问你任何一个问题**。缺一段就是没拆完单。

## 1. 任务包五段

```markdown
# 任务包 T-<今日日期>-<编号>

## 1 目标
<一句话。做完之后什么变了。可判定。>

## 2 可写路径 / 禁区
可写：
- <绝对路径或仓库相对路径，一行一个>
只读（可读不可改）：
- <路径>
禁区（碰了就停）：
- <生产库 / 他人仓库 / 系统目录 / 凭据文件>

写域锚（机器校验；缺这行 dispatch 直接 exit 5，写域越出 paths set 直接 exit 6）：
WRITE-ALLOW: <绝对路径>,<绝对路径>

## 3 验收标准（AC）
| id | 判据 | 怎么验 |
|---|---|---|
| AC1 | <可观测事实> | <命令 / 文件:行 / 查询语句> |
| AC2 | ... | ... |

## 4 回执要求
按下面的 JSON 回，另附：
- 每条 AC 的原始命令与输出（贴进 evidence[].output，不要复述）
- 产物路径清单
- 改了哪些文件（路径 + 行数）

## 5 禁止事项
- 不得自判完成、不得写"已完成/通过"这类结论词
- 不得越出可写路径；需要越界就停下发 needs_human
- 不得擅自安装重型依赖（>50MB、需要管理员、需要编译）
- 卡住 2 次同类失败就停，不要反复试同一招
```

## 2. 回执 JSON schema

```json
{
  "task_id": "T-20261128-01",
  "status": "done | partial | needs_human | failed",
  "ac": [
    {
      "id": "AC1",
      "self_assessment": "pending_judgement",
      "evidence": [
        {"kind": "file", "path": "exports/quote.csv", "line": "1:5", "excerpt": "日期,客户,金额"},
        {"kind": "command", "cmd": "python export.py --dry", "exit": 0, "output_path": "logs/run1.txt"}
      ],
      "notes": "表头按 AC1 写成中文列名；金额保留 2 位小数"
    }
  ],
  "changed_files": [{"path": "export.py", "lines_added": 34, "lines_removed": 6}],
  "blocked_by": null,
  "needs_human": null,
  "next_suggestion": "如果还要支持 Excel，需要装 openpyxl（未装，等你确认）"
}
```

**关键**：`self_assessment` 只允许 `pending_judgement`。执行方不给分，只交证据。
`output_path` 指向落盘的原始输出——审核方要能自己打开核对，而不是信摘要。

## 3. 派单提示词骨架（可直接复制）

```
你是执行方（WorkBuddy）。你自己的完成判断不计分，所有判定权在审核方。

【任务】<目标一句话>
【任务包】<路径>/brief.md（必读全文再动手）
【可写路径】<清单>；【禁区】<清单>
【验收标准】AC1..ACn（见任务包第 3 段）

工作方式：
1. 先复述你对目标与 AC 的理解（3 行以内），再动手。理解有偏差要在这里暴露。
2. 需要能力（skill/MCP/专家/浏览器）时，先查本机已装项，再查市场（clawhub 优先，skillhub 备用），
   都没有就停下发 needs_human，不要用通用做法硬凑。
3. 每完成一条 AC，把"命令 + 原始输出 + 产物路径"记下来，最后填进回执 JSON。
4. 不要写"已完成""通过""没问题"。写事实：改了什么、跑了什么、输出是什么。
5. 遇到需要越权、需要凭据、需要花钱、或同一问题两次修不好 → status 置 needs_human，说明卡点。

【回执】按 brief.md 第 4 段的 JSON schema 输出，最后一个代码块给完整 JSON。
```

## 4. needs_human 协议

执行方卡住时必须停机并给三件信息，缺一不算合规：

1. **卡点**：具体哪一步、什么错误原文（不要转述）。
2. **已试过**：试了几次什么办法，各自结果。
3. **选项**：A/B/C 方案 + 各自代价（时间/风险/需要什么权限）。

审核方收到后：原样转用户，附自己的推荐与理由。**不替用户拍板**，也不把 needs_human 当成"执行失败"直接打回重派（那只会烧额度）。

## 5. 路径白名单的写法

- 用绝对路径，或明确"相对 <仓库根>"，不要用"项目目录"这种含糊说法。
- 目录末尾不带斜杠表示文件本身；`src/` 表示整个子树。
- 只读区单独列出，避免执行方"顺手格式化"。
- 生成物写入专用目录（`out/`、`.duo/runs/<id>/artifacts/`），别混进源码。

## 6. 派单隔离：worktree 与分支

派单前先把执行方的落点隔离出来，否则「谁改的」在事后无法归属。

```bash
# git 仓库：一个任务包一个 worktree，分支 duel/<runid8>，不 commit 不 push
git worktree add ../wt-<runid8> -b duel/<runid8> <BASE_COMMIT>
# 非 git 仓库：快照复制，用文件哈希清单对拍
cp -r <SRC> .duo/worktrees/<runid8>/ && (cd .duo/worktrees/<runid8> && sha256sum **/* > hashes.txt)
```

规矩三条：

1. **主工作树不接收执行方的直接改动**。DSH 只读 diff，验收通过后再应用（或由用户决定 merge）。
2. **派单时记下 base commit / 快照哈希**，回执回来先 diff 再读自述。
3. **worktree 用完不删到验收完**：它是证据现场，删了就无法复核。

## 7. 重叠路径派单锁（PATHS_LOCKED）

两个施工方同时写同一棵树，diff 无法归属，证据链当场断。所以派单前必须过锁：

```bash
duo.py paths set --write "<可写路径1>,<可写路径2>" --readonly "<只读路径>"
duo.py paths check        # 有重叠 -> 打印 conflicts 并 exit 4（PATHS_LOCKED）
duo.py dispatch ...       # 未登记路径时会被拒（exit 2）
```

语义四条：

1. **重叠判定**按路径前缀双向匹配：`src/api` 与 `src/api/handlers` 算重叠，`src/api` 与 `src/web` 不算。
2. **锁的释放**：run 进入 `ACCEPTED`、或被标记 abandoned。半途 `REVISE` 不解锁——它还在写。
3. **fail-closed**：台账 `state.json` 读不动时按"有冲突"处理，先修台账再派单，不猜。
4. 锁只看**可写集**；只读区重叠不拦（同时读没问题）。

## 8. diff 优先于自述

三方对账，顺序固定，前一级推翻后一级：

| 优先级 | 来源 | 说明 |
|---|---|---|
| 1 | `git diff` / 文件哈希清单 | 客观现场，唯一可作为证据的一级 |
| 2 | 回执 JSON 的 `changed_files` | 执行方的记账，用来对账不是用来采信 |
| 3 | 执行方口述 | 最低，只用于解释 1 与 2 的差异 |

不一致时按第 1 级判，并把差异写进核验记录，AC 判 `fail`，理由写"回执与 diff 不符：声明改了 A，diff 只显示 B"。

两条硬边界：**没有 diff 的"改了"不算改；没有 `output_path` 的"跑了"不算跑。**

## 9 硬项：绝对路径锚 + 写域白名单（wb-cdp 专用，不可协商）

### 9.1 为什么必须有这一条

`allowedDirs` 只约束 codebuddy_ask 派出去的进程。走 **wb-cdp** 时是 WorkBuddy 在自己窗口里用它自己的工具写盘 —— 我们的配置碰不到它，也拿不到 `denied_tools` / `tool_calls` 遥测。**它写哪儿，只取决于任务包里写了什么。**

于是任务包从「说明文档」升级成「唯一的沙箱」：写错一句话，就没有第二道闸。

### 9.2 三条硬项

| id | 硬项 | 违反的后果 |
|---|---|---|
| **H1** | 任务包里每个写目标必须是**绝对路径**（`C:/...`）。不准写「项目目录」「当前目录」「示例文件夹」「那个 skill 目录」。 | 执行方按自己理解落点 → 写到别处、或写不出 |
| **H2** | 任务包必须含一行 `WRITE-ALLOW: <绝对路径>,<绝对路径>`，且这些路径**必须落在台账 `paths set --write` 的集合内**。 | 写域与锁脱节 → 路径锁形同虚设 |
| **H3** | 任何不在 `WRITE-ALLOW` 里的路径：**动手前停下**，发 `needs_human`，不得「顺手创建目录」「顺手改一下配置」。 | 污染无关联项，事后无法归属 |

### 9.3 机器怎么拦（不是靠自觉）

```bash
duo.py dispatch --package "C:/abs/path/brief.md" --channel wb-cdp
#  缺 --package        -> exit 7  MISSING_PACKAGE
#  包不存在            -> exit 7  PACKAGE_MISSING
#  缺 WRITE-ALLOW 行   -> exit 5  ANCHOR_MISSING
#  WRITE-ALLOW 有相对路径 -> exit 5 ANCHOR_MISSING（列出坏项）
#  写域越出 paths set  -> exit 6  WRITE_OUTSIDE（列出越界项）
```

通过后，脚本做三件事：把任务包**快照**到 `runs/<run>/brief.md`（验收后任务包被改也不影响取证）、记 `brief_sha256`、把 `write_allow` 列表写进 dispatch 记录。

### 9.4 任务包里该长什么样

```markdown
## 2 可写路径 / 禁区
可写：
- C:/Users/Administrator/Documents/deepseek-harness/Local Projects/duo-review/examples/wb-rule-check.md
禁区（碰了就停）：
- 其余任何路径；需要新建目录先停下发 needs_human

WRITE-ALLOW: C:/Users/Administrator/Documents/deepseek-harness/Local Projects/duo-review/examples/wb-rule-check.md
```

派单话术里再复述一次（双保险，因为 wb-cdp 没有系统级沙箱）：

> 只允许创建/修改这一个文件：`<绝对路径>`。除此之外不要新建、不要删除、不要改任何文件；需要别的路径就先停下说明原因。

### 9.5 出界了怎么办

1. 产物出现在 `WRITE-ALLOW` 之外 → 该 AC 判 `fail`，理由写「越界写入：<路径> 不在写域内」，**不因为结果好看就放过**；
2. 越界内容一律不采信（它可能是从别处读来的旧文件）；
3. 同一 run 出现两次越界 → 停派，退回 BRIEF 重写任务包，把写域收窄到单文件。

## 9. 任务包只写"要什么"，不写"怎么做"

派单文本里**不要**指定工具、脚本、命令行步骤。写这四块就够：

- `GOAL:` 一句话目标
- `WRITE-ALLOW:` 可写路径（逗号分隔，绝对路径）
- `AC:` 可证伪的判据（对方要能拿盘上产物自证）
- `RECEIPT:` 回执格式（默认就用 executor-contract 的 PLAN/CAPS/DEVIATION/NEED_CAPS/DONE+FILE/BYTES/AC）

写了具体做法，等于把执行方的能力上限压到你自己的水平——这正是 duo-review 要避免的"单 Agent 自说自话"。执行方偏离你写的方法但满足判据，**算通过**，只在心里记一条 DEVIATION 供复盘。

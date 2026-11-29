# 写权限边界：cliBridge.allowedDirs 放宽与否（F4 详解）

> 这份文件回答一个问题：**派给 WorkBuddy / CodeBuddy 的活，能不能写到工作区以外？** 以及放开放窄各自换来什么、赔上什么。
> 结论先给：默认**不放宽**。需要改工作区外的文件时，先走「搬进来改完搬回去」，别急着开目录。

## 1. 先分清三层权限，别混着谈

| 层 | 谁在管 | 管的是什么 | 本机现值 |
|---|---|---|---|
| A. DSH 自己的文件策略 | DSH 宿主 | **DSH 本体**能读写哪些路径 | `danger-full-access`（DSH 自己不受限） |
| B. 桥接派单边界 | `cliBridge` 配置 | **codebuddy_ask 派出去的那个进程**能落在哪些目录 | `workingDir=""`、`allowedDirs=""` → 只有会话工作区 |
| C. 执行方自己的权限 | WorkBuddy / CodeBuddy 自身 | 它愿不愿意写、要不要弹确认 | WorkBuddy 有自己的一套；`permissionMode=dontAsk` 时 CLI 侧**写工具直接拒** |

F4 问的是 **B**。A 已经是全开，C 不在我们配置里。

## 2. B 到底怎么算「允许」

codebuddy_ask 每回合要一个 `working_dir`，插件按这个规则判定（`dsh-connect-workbuddy/lib/index.js:8858-8871`）：

```
roots = 会话工作区(primary) + 回退工作区(fallback) + config.workingDir + config.allowedDirs
允许 ⟺ working_dir 落在某个 root 之内（含子目录）
否则 → working_dir "..." 不在本回合允许的范围内。
```

`allowedDirs` 的格式：**逗号分隔的绝对路径**，例：

```yaml
- id: cliBridge
  config:
    allowedDirs: "C:/Users/Administrator/.agents/skills,C:/work/another-project"
```

注意它只是**允许范围的加法**，不改变权限模式：`permissionMode=dontAsk`（当前值）下写工具仍然被拒，要真写还得 `acceptEdits`。

## 3. 不放宽（现状）的实际效果

| 你想干的事 | 不放宽时怎么做 | 代价 |
|---|---|---|
| 改工作区里的文件 | 直接派，`working_dir` 用工作区 | 无 |
| 改 `~/.agents/skills/duo-review` 这种工作区外的位置 | ① DSH 先把要改的文件复制进工作区；② 派单只改工作区副本；③ DSH 校验通过后再复制回去 | 多两次复制；跨盘大文件慢；「安装位」与「源」短暂不一致，要盯住哪份是准的 |
| 让执行方读工作区外的资料 | 同上，先复制进来 | 同上 |

好处很实在：

1. **边界就是工作区** —— `git diff` 一眼看全，备份/回滚只对一处；
2. **审计口径单一** —— DSH 判 pass 只看工作区里的产物，不存在「它偷偷改了别处」这条漏网；
3. **爆炸半径小** —— 派错的活最坏把工作区搞乱，碰不到 `~/.dsh` 配置、碰不到别的项目。

## 4. 放宽之后多了什么、赔上什么

放宽 = 在 `allowedDirs` 里列出额外根目录。效果：`working_dir` 可以直接指到那些目录，执行方原地改，不用搬。

| 维度 | 不放宽 | 放宽 |
|---|---|---|
| 能派单的目录 | 只有会话工作区（+ `workingDir`） | 工作区 + 你列的每个根 |
| 工作区外改文件的步数 | 3 步（搬进-改-搬回） | 1 步 |
| 审计成本 | 只看一个 diff | 每个根都要各自 diff / 备份，产物分散 |
| 路径锁（`duo_paths`）是否还有效 | 有效，锁工作区就够 | **必须把外部根一并写进 `duo_paths`**，否则锁只锁住了半个战场 |
| 最坏情况 | 工作区被搞乱，可整体回滚 | 可能改到 `~/.dsh`（= 改自己的门禁）、改到别的项目、改到 skills 安装位 |
| 适合的场景 | 绝大多数开发/写作/整理 | 装 skill 到固定安装位、跨仓库批量改、必须就地跑的构建 |

一句话：**放宽是拿审计确定性换搬运次数**。省下的是几次复制，赔上的是「一处判定」这个最值钱的性质。

## 5. 第三条路：让 WorkBuddy 自己动手（wb-cdp）

`allowedDirs` 只约束 **codebuddy_ask 派出去的进程**。走 wb-cdp 时，是 WorkBuddy 在自己的窗口里用**它自己的工具和权限**写文件 —— 插件配置管不到它。

实测（2026-11-29 00:38）：WorkBuddy 直接把文件写进了 `Local Projects/duo-review/examples/wb-first-run.md`，DSH 侧只需要验字节。

| | codebuddy_ask | wb-cdp |
|---|---|---|
| 谁能写工作区外 | 要 `allowedDirs` + 写权限模式 | WorkBuddy 自己说了算 |
| 遥测 | 有 `denied_tools` / `tool_calls` | 没有，只认磁盘产物 |
| 可审计性 | 强（有工具账） | 弱（只看结果） |
| 适合 | 需要「它到底动了什么」的活 | 需要「产物落到哪儿都行」的活 |

所以「不想放宽 allowedDirs」并不等于「永远出不了工作区」：要么搬运，要么换 wb-cdp 让执行方自己写、DSH 只认产物。

## 6. 什么时候才真的该放宽

三条同时成立才加目录：

1. 目标路径**必须原地改**（构建产物路径写死、安装位有校验、跨仓库引用）；
2. 搬运会**改变结果**或成本明显高于审计成本（大目录、二进制、软链接）；
3. 你已经准备好把它写进 `duo_paths`，并对那个根单独做 diff/备份。

只满足一条 → 继续搬运。一条都不满足 → 别开。

## 7. 真要放宽时的操作顺序

```yaml
# 1) 备份配置
Copy-Item ~/.dsh/profiles/desktop/cordis.patch.yml ~/.dsh/profiles/desktop/cordis.patch.yml.bak

# 2) 只在 cliBridge 那一节加 allowedDirs（逗号分隔绝对路径，正斜杠）
- id: cliBridge
  config:
    allowedDirs: "C:/Users/Administrator/.agents/skills"

# 3) 立刻在台账里登记，否则路径锁形同虚设
duo_paths set --write "C:/Users/Administrator/.agents/skills/duo-review/**"

# 4) 派单时 working_dir 明确指到那个根，别依赖默认
# 5) 收工后按需撤回 allowedDirs —— 它是常开的口子，不是一次性授权
```

## 8. 本机现状（写这份文件时）

- `cliBridge.allowedDirs = ""`、`workingDir = ""`、`allowUnattended = false`、`permissionMode = dontAsk`；
- 即：codebuddy_ask 只能在会话工作区内跑，且默认不能写；
- 安装位同步（`~/.agents/skills/duo-review`）走的是 **DSH 自己的 robocopy**，属 A 层，不受 B 层限制 —— 所以「不放宽」不影响我们装 skill，只影响「把装 skill 这件事派给别的 agent」。
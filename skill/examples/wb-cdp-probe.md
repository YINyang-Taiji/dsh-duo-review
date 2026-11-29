# 演练记录：wb-cdp 通道（2026-11-29 00:00–00:07，本机实测）

目的：验证「不依赖 CodeBuddy CLI 登录态」的执行通道是否能把 WorkBuddy 真正驱动起来。
背景：`codebuddy_ask` 当时是 `NO_AUTH`（CLI `is_error:true, Authentication required`），执行侧断线。

## 动作与结果

| 步 | 调用 | 结果 |
|---|---|---|
| 1 | `wb_gui_status` | `ok:false, reason:"fetch failed", port:9223` → 端口没起 |
| 2 | `wb_gui_relaunch({confirm:true})` | `ok:true, wasRunning:true, waitedMs:1844`，进程换成带 `--remote-debugging-port=9223` 的实例 |
| 3 | `wb_gui_status` | `ok:true`，`WorkBuddy/5.11.3 Chrome/138.0.7204.251 Electron/37.10.3`，1 个页面 |
| 4 | `wb_gui_status`（等 2.5s） | `composerFound:true, composerEditable:"true", messageListFound:true` |
| 5 | `wb_gui_sessions` | 侧栏 6 张卡（制作科普小视频Skill / Agent-Skills 开发 / 剪映 AI 自动化剪辑 …） |
| 6 | `wb_gui_models` | 22 个模型与积分倍率（快速 0.15x、均衡 0.50x、极致 1.00x、Hy4 0.29x、Hy4 flash 限时免费、DeepSeek-V4.1-Flash 夜间折扣 0.11x …） |
| 7 | `wb_gui_new_task` | 干净任务卡 |
| 8 | `wb_gui_send({dryRun:false})` | `submitted:true, sendFound:true, sendDisabled:false`，输入框被清空回到 placeholder |
| 9 | `wb_gui_read({limit:8})` ×N | 40 秒时只有 1 条 user 气泡；**约 80 秒时 assistant 回「OK」** |

## 探针原文

- 发出：`只回复两个字符：OK。不要调用任何工具，不要新建文件。`
- 读回：`[{"role":"user","text":"只回复两个字符：OK。…"},{"role":"assistant","text":"OK"}]`

## 得到的规则

1. 端口没起不是错误而是常态（App 默认不带调试端口），`wb_gui_relaunch` 是标准动作，但它会关掉当前窗口。
2. 首轮回复 60–80 秒属正常，40 秒判失败会误杀。
3. CDP 只能证明"它说了什么"，**验收必须靠磁盘产物**（`git diff`/哈希/落盘文件），见 `brief-contract.md` §8。
4. 一条通道一次只能驱动一个对话，并发派单会互相踩输入框。
---

## 第二次实跑：F2 校准（2026-11-29 00:34–00:39，write 型任务）

目的：验证 wb-cdp 不只是「会回话」，而是能在指定路径落盘并被 DSH 用磁盘证据判分。

| # | 动作 | 结果 |
|---|---|---|
| 1 | wb_gui_status | ok:true，composer 空，model: Select model: agnes-3.0-flash |
| 2 | 直接 wb_gui_send（没先 new_task） | submitted:true，但 180 秒内 wb_gui_read 看不到这条 user 气泡，文件也没出现；当前打开的对话正在跑别人的长任务 |
| 3 | wb_gui_new_task | 拿到干净任务卡 |
| 4 | wb_gui_send 重发 | submitted:true；10 秒时 user 气泡已在，assistant 还没出 |
| 5 | 轮询磁盘 + wb_gui_read | 40 秒文件落地；assistant 随后回 DONE + 绝对路径 |
| 6 | node -e fs.readFileSync(p,'utf8') | bytes=47 bom=false，内容正好三行：# wb-cdp 首跑 / CHANNEL: wb-cdp / FROM: WorkBuddy |
| 7 | duo_ac_verdict AC1 pass + duo_gate | {"ok": true, "stage": "SIGNED", "ac_total": 1, "failed": []} exit 0 |

任务包原文（可直接复用为模板）：

```
请只做一件事：创建一个文本文件，然后停止。
绝对路径：C:\Users\Administrator\Documents\deepseek-harness\Local Projects\duo-review\examples\wb-first-run.md
文件内容正好三行：
# wb-cdp 首跑
CHANNEL: wb-cdp
FROM: WorkBuddy
要求：只创建这一个文件，不要修改任何其他文件，不要提问，不要执行其他操作。
完成后只回复两行：DONE，以及该文件的绝对路径。
```

补出的规则：

5. wb_gui_new_task 不是可选项：当前对话在忙时 send 会被静默吞掉（返回 true 但不入列、不报错）。判据是 30 秒内能不能读到自己的 user 气泡。
6. 任务包里「只做一件事 + 指定绝对路径 + 指定回执格式」三件套齐全时，40 秒就能验收；缺任何一件都要多轮来回。
7. 落盘是 UTF-8 无 BOM；PowerShell 默认 ANSI 读中文会花，核验用 node 读 utf8。
## 第三次实跑：S2 硬项（绝对路径锚 + 写域白名单）

台账：`.duo-s2/runs/20261129-145017-s2-硬项校准-…-cdd1`；派单通道 wb-cdp；轮次 2。

| 测点 | 输入 | 结果 |
|---|---|---|
| N1 缺 --package | `dispatch --channel wb-cdp` | **exit 7** MISSING_PACKAGE |
| N2 写域是相对路径 | `WRITE-ALLOW: duo-review/examples/x.md` | **exit 5** ANCHOR_MISSING（列出坏项） |
| N3 写域越界 | `WRITE-ALLOW: C:/Windows/Temp/evil.md`（登记集只有 examples/s2-rule-check.md） | **exit 6** `WRITE_OUTSIDE: 写域越出已登记的 paths set --write -> c:/windows/temp/evil.md` |
| N4 包内无 WRITE-ALLOW | 只有正文 | **exit 5** ANCHOR_MISSING |
| 正例 | `--package .duo-s2/brief-T-s2.md` | exit 0，`dispatch recorded (round 2)`，包快照进 run 目录并记 brief_sha256 |
| 真跑 | WorkBuddy 只写 `examples/s2-rule-check.md` | 约 **60 秒**落盘，bytes=141、bom=false、lines=3、line2=`ANCHOR: ok` |
| 污染检查 | `examples/` 目录清单 | 4 个文件，唯一新增就是目标文件；其余 mtime 均早于本次 |

结论：**规矩不是写在文档里等人自觉，而是派单这一步就过不去。** 反例四连全被脚本挡住，正例一次通过，真跑产物与写域严格一致。

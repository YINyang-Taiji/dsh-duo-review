# duo-review 连接器（CLI + Skill）

WorkBuddy 侧的上架包。装进 WorkBuddy 后，用户说一句「用 duo-review 接这个任务」就能进闭环：
**DSH 审单 → 派单 → WorkBuddy 执行 → 证据回执 → DSH 判定 → 用户签字**。

## 包里有什么

```
duo-review/
├── connector-meta.json     # 连接器元信息（name/source/description/examples/type=cli）
├── cli.json                # 三平台的 init / auth / unAuth / status 命令
├── icon.svg                # 64×64 图标
├── skills/duo-review/      # 执行方技能（SKILL.md + references + scripts）
└── README.md
```

## 为什么是 CLI 方案

- WorkBuddy 会**自动执行 `init` 装 CLI**（`npm install -g dsh-duo-review`），并把 npm 隔离到自有目录；
- 需要的 Node 运行时由 WorkBuddy 托管，用户不用自己配环境；
- `status` / `doctor` 是只读的，随时能查这台机器缺什么；
- 完全不需要云端账号：`auth` / `unAuth` 恒成功（本工具不存凭证）。

## 三平台

| 平台 | 命令前缀 | 说明 |
|---|---|---|
| macOS | `duo-review` | WorkBuddy 在 `/Applications/WorkBuddy.app` |
| Linux | `duo-review` | 约定位 `/opt/WorkBuddy/workbuddy`、`/usr/bin/workbuddy` |
| Windows | `duo-review.cmd` | WorkBuddy 在 `%LOCALAPPDATA%\\Programs\\WorkBuddy\\WorkBuddy.exe` |

## 上架前要核的事

1. `cli.json` 的字段名以**开放平台当下文档**为准：这里按 `init / auth / unAuth / status` 四键、
   按 `darwin / linux / win32` 分平台给命令。若后台校验报字段不符，只改这一个文件。
2. `connector-meta.json` 的 `source` 必须全局唯一（kebab-case），这里是 `duo-review`；
   若被占用，改成 `duo-review-cli` 并同步改名包目录。
3. `type` 必须为 `cli`（省略会被当成 MCP）。
4. 图标 64×64，透明背景（`icon.svg` 已满足）。
5. 描述长度：`description` 建议 20~100 字符，`examples_*` 建议 2~5 条（已按要求写）。

## 装完之后

WorkBuddy 侧不需要再配任何东西。DSH 侧要装插件（两个包任选其一，都不强制）：

```bash
dsh plugin --profile desktop add dsh-duo-review   # 插件形态：带 15 个门控工具与自带 CDP 通道
node skills/duo-review/scripts/install.mjs        # 脚本形态：自动找 dsh CLI 并装插件
```

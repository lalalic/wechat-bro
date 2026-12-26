---
name: wechat-bro
description: 安装、检查和管理微信 Agent（wechat-bro），支持一个或多个微信账号。用于添加第二个微信、收发微信消息和文件、关注联系人或群、设置规则与记忆、处理请示，以及编写自定义微信 listener。需要已安装的 WebHelm 来管理 Chrome。
requires:
  skills:
    - daemon-service-manage
---

# wechat-bro — 微信 Agent Skill

## 先选用哪一层

| 需求 | 做法 |
|---|---|
| 安装、添加账号、修复、升级、开机运行 | 先读 [Setup 工作流](references/setup.md) |
| 长期微信 agent：关注列表、每个联系人独立 session/规则、escalation | 内置 orchestrator，用 `start` 运行（默认选择） |
| 一次性发消息、发文件、查联系人 | 直接用下面的 command，不必启动新服务 |
| 自己的 routing 或业务流程 | 连接 `ws://127.0.0.1:9231`，先读 [协议参考](references/protocol.md) |

始终遵守：不安装第二套 Chrome/WebHelm，不导出 Cookie，不代替用户扫码，未经授权不发送微信消息。生产服务只从已发布的 npm 包运行，绝不从 Git worktree 或 `node src/cli.js` 启动；服务故障时按 Setup 工作流用 `daemon-service-manage` 处理。

## 运行

```bash
npx wechat-bro start --harness codex     # 前台运行；长期运行用 Setup 注册服务
```

一个进程包含微信连接（daemon）和 orchestrator。`--harness` 用当前 session 的 AI：`codex`、`claude`、`copilot` 或 `pi`，会覆盖所有 agent 的配置。每个聊天用哪个 AI CLI 可以单独选，见下文「选择回复用的 AI 命令行」。

### 多个微信账号

每个账号对应一个**已存在**的 WebHelm Profile，登录、数据、端口、服务（`wechat-bro/<profile>`）完全隔离。任何命令加 `--profile <name>`，省略即 `default`：

```bash
npx wechat-bro status --profile work
```

- 命名账号的数据目录是 `~/.wechat-bro/profiles/<name>/`；本文的 `~/.wechat-bro/` 对该账号均指此目录。
- Profile 只能由用户在 WebHelm Extension 的 Advance → Profiles 创建，不要代建。
- 有多个账号而用户没说用哪个发送时，先问，不要猜。

## Commands

联系人用精确 `name` 标识；`me` 是账号主人，`filehelper` 即文件传输助手。

| 目的 | Command |
|---|---|
| 登录、联系人就绪、版本和运行状态 | `status`（看 `loggedIn`、`contactsReady`） |
| 显示登录二维码 | `barcode` |
| 联系人 / 群 / 群成员 / 详情 | `contacts`、`rooms`、`room-members --name`、`get-contact --name` |
| 发文本 | `send-text --to --content` |
| 发图片 / 视频 | `send-image --to --path`、`send-video --to --path` |
| 发文件 | `send-file --to --path --filename` |
| 转写音频并以**文本**发送 | `send-voice --to --path` |
| 关注 / 取消关注（持久） | `watch <name> [--agent X] [--mode maintainer\|assistant]`、`unwatch <name>` |
| 临时暂停（重启后失效） | `pause <name> on\|off` |
| 让 agent 主持一次讨论 | `host --to <name> --prompt <背景>` |
| 停止该账号的服务进程 | `exit` |

内容较复杂时用 stdin JSON：

```bash
echo '{"cmd":"send-text","to":"Dev Team","content":"@\"Alice Chen\" 请看一下 PR"}' | npx wechat-bro
```

- 只有返回 `ok:true` 才算已提交；失败或超时不要盲目重发。只有 `send-video` 会等微信服务端确认发送成功。
- 名字匹配 0 个或多个联系人时绝不猜，即使用户说“随便挑一个”；请用户给出唯一的备注名。
- 群里 @ 人必须写 `@"成员名"`（带双引号）。群成员不等于个人联系人，不能因此私聊对方。
- `send-voice` 不会发送原生语音气泡。
- 文本里的 `mermaid` / `marpit` 代码块会自动变成图片 / PDF 发送。

## 关注与模式

主人在 `filehelper` 用自然语言管理，或用上面的 `watch` 命令。关注列表来自 `~/.wechat-bro/agents/*.md` 的 frontmatter：

```markdown
contacts: [Alice]             # maintainer mode（默认）
contacts-assistant: [Bob]     # assistant mode
```

- `关注 Alice` → 加入 `contacts`；`以 assistant 模式关注 Bob` → 加入 `contacts-assistant`。
- 改模式就在两个列表间移动；取消关注则从两个列表都移除。不要破坏其它联系人或 agent 正文。
- 两个列表都有同一名字时按 assistant 处理。
- agent 文件每条消息都会重新加载，**下一次 dispatch 生效，不需要重启**。

**Maintainer**：以主人的自然口吻维护对话，不主动暴露 AI，也不谎称自己是主人。**Assistant**：以 AI 身份回答，回复以 🤖 开头；普通消息只作 context，带 `?!` / `？！` 的才回复。任务文件指定的 mode 为准，agent 不自行推断。

## 选择回复用的 AI 命令行

每条消息由一行「命令行模板」启动 AI CLI。模板按**名称**引用：内置 `pi`、`claude`、`codex`、`copilot`，或主人自己命名的模板。每次 dispatch 按顺序取第一个有效的：

1. 该聊天单独设置；
2. 智能体 frontmatter 的 `cli: <模板名>`；
3. 全局默认；
4. `start --harness`（仍覆盖所有 agent 的 `harness:`）或 agent 的 `harness:`；
5. `pi`。

未定义的名称会被跳过（`status` 里标为 `missing`）。什么都没设时行为不变。修改即时生效（下一条消息），无需重启。

agent 用 `cli` 子命令配置（本地执行，不需要 daemon，输出一行 JSON）：

```bash
npx wechat-bro cli list                     # 当前设置、内置模板、本机已安装的 CLI
npx wechat-bro cli resolve "三人组"          # 某个聊天现在会用什么（可加 --agent-cli / --harness 模拟）
npx wechat-bro cli define claude-fast 'claude -p --model haiku < {task}'
npx wechat-bro cli set "三人组" claude-fast
npx wechat-bro cli set-default codex        # 文件传输助手（总管）也用全局默认
npx wechat-bro cli unset "三人组"   |   cli clear-default   |   cli remove claude-fast
```

- 模板是**一个参数**（要加引号），必须包含 `{task}` 或 `{task-path}`；其他占位符：`{cwd}` `{session-dir}` `{session-id}` `{contact}` `{name}` `{timeout}`，都会自动转义。
- 主人说「给 X 用 Claude」→ `cli set X claude`；「以后默认都用 codex」→ `cli set-default codex`；没有说明范围时先问是全局还是只给这个聊天。
- 设置前先看 `cli list` 的 `detected`：未安装的 CLI 不要设成默认。其他 CLI（如 dsh、gemini、hermes）没有内置模板，要按它的无头模式用 `define` 写一行。
- 智能体要固定用某个模板：在它的 `.md` frontmatter 加 `cli: claude-fast`（名称必须已存在）。
- `resident` 只在最终生效的是内置 `codex` 时可用。主人也可以在微信网页「AI 助手」的「聊天」页（每个聊天）和「命令行」页（默认与命名模板）设置。文件格式见 [协议参考](references/protocol.md)。

## Rules 和 memory

| 内容 | 位置 |
|---|---|
| 对所有人的行为要求 | `~/.wechat-bro/rules.md` |
| 所有联系人共享的长期事实 | `~/.wechat-bro/memory.md` |
| 对某人或某群的行为要求 | `~/.wechat-bro/contacts/<name>/rules.md` |
| 某人或某群的长期事实 | `~/.wechat-bro/contacts/<name>/memory.md` |

“以后怎么做”写 rules，“值得记住的事实”写 memory。contact rules 可以特化 global rules，但不能覆盖 agent 的安全与角色约束。绝不把两个联系人混到同一个 session。

## Escalation

以下情况 contact agent 不得替主人决定，必须请示：新的或变更的承诺、付款或借钱、披露隐私、其它重要决定、关键事实无法确认。rules 或 knowledge 已明确允许的事实直接回答，不要仅因话题涉及时间、金钱或隐私就请示。

流程：agent 可先回一句“我确认一下，稍后回复你” → 返回 `escalated` → orchestrator 在 `filehelper` 请示主人 → 主人的回答进入**同一联系人原有的 session** → agent 用 maintainer 口吻自然转达，不加 🤖。

每个 contact task 的最后一行必须是一个 JSON：

```json
{"status":"addressed"}
{"status":"ignored"}
{"status":"escalated","question":"<主人要决定什么，含必要背景>"}
{"status":"failed","error":"<原因>"}
```

`addressed` 已成功发出回复或动作；`ignored` 没有对外动作（无需回复或 context-only）；`escalated` 等主人决定；`failed` 发送失败或结果不确定。先执行动作，再输出结果。

## 自定义 listener 要点

端口只接受本机程序，拒绝网页来源；命名账号的端口在其数据目录的 `port` 文件中。监听 `message:text` 等事件，自行过滤 `data.from`，再用 JSON command 发送。群消息中 `from` 是群、`sender` 是发言成员、`mentionMe` 表示账号被 @。收到的文件附件和分享（`app`，type 49）、`system`、`recalled` **不会**发出事件，不能依赖。事件字段、agent frontmatter、harness 模板和 resident 模式见 [协议参考](references/protocol.md)。

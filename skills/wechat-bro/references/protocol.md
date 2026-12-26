# wechat-bro 协议与 agent 参考

仅在编写自定义 listener、自定义 agent/harness，或使用 runtime 控制时阅读。命名账号的 `~/.wechat-bro/` 指其自己的数据目录。

## 构建自定义 listener / orchestrator

内置 orchestrator 不是必需的。需要自定义自动化时，直接连接（仅限本机程序，拒绝网页来源；命名账号的端口见其数据目录下的 `port` 文件）：

```text
ws://127.0.0.1:9231
```

自定义 listener 可以：

1. 连接 WebSocket daemon；
2. 接收 event；
3. 自己过滤联系人/消息；
4. 调用任意 agent 或业务逻辑；
5. 再通过 JSON command 调用 `wechat-bro`。

最小 Node.js listener：

```js
const WebSocket = require('ws')
const ws = new WebSocket('ws://127.0.0.1:9231')

ws.on('message', async (raw) => {
  const event = JSON.parse(raw.toString())
  if (event.event !== 'message:text') return
  if (event.data.from !== 'Alice') return

  // custom logic here
})
```

当你需要自定义 routing、不同的 persistence model、业务工作流，或完全不同的 orchestrator 架构时，使用这一层。

## Protocol reference

### WebSocket events

Server event 以 JSON 广播：

```json
{"event":"message:text","data":{...},"ts":1785200000000}
```

重要 lifecycle event 包括：`connected`、`ready`、`scan`、`login`、`logout`、`contacts-ready`。

管理命令 `watch` / `unwatch` / `pause` / `resident` / `status` 先由 daemon relay，
再广播为 `orchestrator-request`；running orchestrator 用 `orchestrator-response`
回传结果。若没有 orchestrator，daemon 返回 timeout error。

文本消息内容在 `data.Content`。

非文本 event 使用简化后的 `data.content`：

| type | `content` | extra |
|---|---|---|
| image | 下载后的图片路径 | |
| voice | Whisper 转写文本；失败时回退到音频路径 | `voiceFile` |
| video / microvideo | 下载后的 `.mp4` 路径 | |
| emoticon | emoji CDN URL | |
| location | 可读位置文本 | |
| card | 可读联系人卡片文本 | |
| verify / status | 可读文本 | |

下载媒体保存在对应 chat 的 `download/` 目录。

目前以下 incoming type 不会发出 event：`app` (49，包括文件附件/分享文章)、`system` (10000)、`recalled` (10002)。自定义 listener 不要假设这些 event 会到达。

### 群消息字段

群消息中：

- `from`：群/chat；
- `sender`：实际发言成员；
- `mentions`：解析后的 @ 列表；
- `mentionMe`：账号是否被 @。

### 内置 agent definitions

默认 agent 位于 `skills/wechat-bro/agents/`，作为 fallback。用户覆盖文件只放在：

```text
~/.wechat-bro/agents/
```

用户 agent 每条新消息都会重新加载，所以修改 frontmatter 或 instructions 后无需重启 orchestrator。

frontmatter 示例：

```markdown
---
name: wechat-alice
contacts: [Alice]
type: contact
harness: codex
session-id: wechat-alice
session-dir: ~/.wechat-bro/contacts/Alice/session
cwd: ~/.wechat-bro/contacts/Alice
timeout: 900
notify: true
---
Alice-specific instructions...
```

常用 frontmatter key：

- `name`：唯一 agent 名称；
- `contacts`：maintainer mode 关注的精确联系人名；
- `contacts-assistant`：assistant-managed mode 关注的精确联系人名；
- `type`：`contact`、`room` 或 `orchestrator`；
- `harness`：内置 harness 名称或 custom command template（会被 `start --harness` 覆盖）；
- `cli`：命名命令行模板的名称，优先于全局默认和 `--harness`；
- `session-id`、`session-dir`、`cwd`、`timeout`、`notify`：dispatch 控制。

`type: orchestrator` 使用 data directory 下固定的 orchestrator cwd/session path。

### Harness template placeholders

custom harness command template 可以使用：

| placeholder | 含义 |
|---|---|
| `{task}` | 相对 cwd 的 task filename |
| `{task-path}` | task absolute path |
| `{session-dir}` | contact session directory |
| `{session-id}` | resumable session id |
| `{cwd}` | task working directory |
| `{contact}` | contact/chat 名称 |
| `{name}` | agent 名称 |
| `{timeout}` | task timeout 秒数 |

例如：

```markdown
harness: codex exec resume {session-id} < {task-path}
```

### 全局默认与每个聊天的命令行模板

主人可以在微信网页的「AI 助手 → 命令行」页设置，或直接编辑
`~/.wechat-bro/cli-templates.json`：

```json
{
  "templates": { "claude-fast": "claude -p --model haiku < {task}" },
  "default": "claude",
  "contacts": { "Alice": "codex", "三人组": "claude-fast", "Work": "dsh run {task-path}" }
}
```

`templates` 里是命名模板（名称：字母、数字、`_ . -`，最多 40 个字符，不能和内置名重名；值必须是含
`{task}` 或 `{task-path}` 的一行命令）。`default` 和 `contacts` 的值可以是内置名称（`pi`、`claude`、
`codex`、`copilot`）、命名模板名，或直接写一行命令。agent frontmatter 的 `cli:` 只能写名称。
每次 dispatch 按以下顺序取第一个有效的：

1. `contacts[<聊天名>]`；
2. agent frontmatter `cli: <名称>`；
3. `default`（也用于文件传输助手的总管任务）；
4. `start --harness`（仍覆盖所有 agent）或 agent frontmatter 的 `harness:`；
5. `pi`。

未定义的名称会被跳过并记入 `missing`，不会当成 shell 命令执行；正被默认或聊天引用的命名模板不能删除。
用 `wechat-bro cli …` 修改（见 SKILL.md），或直接编辑文件。没有这个文件、也没有 `cli:` 时行为与以前完全一致。文件每条消息重新读取，保存后下一条消息生效。`resident`
只在最终生效的是内置 `codex` 时可用。`status` 的每个 context 带 `cli: {name, source, missing}`（source：`contact`、`agent-cli`、`default`、`agent`、`builtin`），`orchestrator.cli.default` 是当前默认，`orchestrator.cli.startHarness` 是 `--harness` 的值。

## Harness dispatch contract

每个 contact task 都应满足：

- cwd = `~/.wechat-bro/contacts/<contact>`；
- 每个联系人/群一个独立、可恢复的 session；
- 当前 agent markdown 通过 contact cwd 下的 `AGENTS.md` 暴露给 harness；
- task file 包含本次微信 event，以及明确的 mode/context-only 指令。

**绝不要把两个联系人混到同一个 session。**

## Runtime watch controls

`watch` 和 `unwatch` 同时修改 assigned agent 的持久 frontmatter 与当前
runtime routing。`watch` 会把 context 放到 routed agent 的 `contacts:`（也就是
默认 maintainer mode），并从重复的 routing 中移除；`unwatch` 会移除配置并取消
pending wake/escalation。两类命令幂等。

`pause <context> on|off` 是 runtime-only，不会修改 `.agent.md`。暂停中的 context
仍会由 daemon 记录 inbound message，但 orchestrator 不会创建/启动 worker，也不
会执行它的 scheduled self-wake；queued continuation 会被跳过。`pause on` 会取消当前
常驻 Codex turn；`pause off` 只在下一条消息或 wake 到来时惰性恢复。重启后 pause 消失，
并按持久 watch 配置恢复路由。

`resident <context> on|off` 也是 runtime-only，只允许最终生效的命令行是 `codex`。启用后，一个
长期存活的 `codex app-server --stdio` 进程只初始化一次；每个 context 复用一个
`thread/start`，每条消息使用一个 `turn/start`。关闭 resident 或 `unwatch` 会释放该
context 的 thread/turn。非 Codex harness 会直接报错。

`status` 需要运行中的 orchestrator。它返回 daemon health、orchestrator uptime、
agent assignments、configured 与 runtime watch、watching/paused、配置/runtime
mismatch、active/queued task、pending wake 和 pending escalation。

账号未登录时，`barcode` 会把当前登录二维码直接渲染到终端，适合 SSH 或系统浏览器未能打开二维码的情况。

`status` 会返回当前 `wechat-bro` 版本；当 orchestrator 正在运行时，结果同时包含顶层 `version`、`orchestrator.version` 和 `daemon.version`，便于 agent 判断自己连接的是哪一版运行时。`send-video` 只有在微信服务端确认视频消息发送成功后才返回 `sent: true`，并返回服务端 `msgId`。

agent action 常用 stdin JSON：

```bash
echo '{"cmd":"send-text","to":"Alice","content":"hello"}' | npx wechat-bro

echo '{"cmd":"send-image","to":"Alice","path":"/tmp/photo.jpg"}' | npx wechat-bro

echo '{"cmd":"send-video","to":"Alice","path":"/tmp/demo.mp4"}' | npx wechat-bro

echo '{"cmd":"send-file","to":"Alice","path":"/tmp/report.pdf","filename":"report.pdf"}' | npx wechat-bro
```

`send-voice` **不会**发送原生微信语音气泡；它会使用 Whisper 转写本地音频，然后把转写文本发送出去。

## Markdown 和生成资产

`send-text` 支持轻量 markdown 转换。以下 fenced block 会自动生成文件：

- `mermaid` → `diagram.png`；
- `marpit` → `slides.pdf`。

block 外文字仍按普通消息发送；多个 block 按出现顺序处理。

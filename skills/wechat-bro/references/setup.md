# wechat-bro Setup 工作流

适用：用户提出“安装 / 初始化 / 修复 / 配置 wechat-bro”。这份文档只定义 Setup 行为；日常聊天任务按主 SKILL.md 执行。**最终目标**是使用现有 WebHelm Chrome 和已发布的 wechat-bro npm 包，得到健康、可长期运行的 daemon + orchestrator；未登录时准确报告 `login_required`。

## A. 安装前检查（只读）

1. 确认目标机器、操作系统和用户账户。检查 `node --version`、`npm --version`，并确认使用的 Skill 来源是 `https://github.com/lalalic/wechat-bro/tree/main/skills/wechat-bro`。
2. 检查 `webhelm status`。WebHelm 是独立安装的前置依赖；如果不存在，先调用已验证的 `webhelm` Skill 的 Setup 流程，然后重新检查，**不要**让 wechat-bro 创建另一套 Chrome 或复制用户 Cookie。
3. 只读运行 `npx --yes wechat-bro@latest doctor`；必须看到 `ok: true`。这是已发布 npm 包的前置条件自检，不要运行开发仓库的 `src/cli.js` 作为生产 daemon。
4. 从已安装的本 Skill 目录运行 `node bin/services.mjs status`，区分 `online`、`missing`、`errored`；缺失时此命令可能非零，不能据此假装已安装成功。询问/检查用户是否已经有其他服务管理器在运行同名服务，绝不创建重复 daemon。

## B. 完成安装（会修改持久服务）

本 Skill 的 frontmatter 声明 `requires.skills: [daemon-service-manage]`。先按该 Skill 检查 PM2 和 `serviceman`，并确定机器、服务名和启动账户。确认用户此次确实授权**长期运行微信服务**后，在已安装的 wechat-bro Skill 目录执行：

```sh
node bin/services.mjs setup                      # 默认账号
node bin/services.mjs setup --profile work       # 另一个微信账号
node bin/services.mjs setup --replace-legacy     # 从旧的双服务迁移
```

每个微信账号只注册**一个** PM2 服务 `wechat-bro/<profile>`，运行发布版 `npx -y wechat-bro@latest start`。未传 `--harness` 时按 codex、claude、copilot、pi 的顺序选用已安装的 CLI。新服务健康后才删除旧的 `daemon` / `orchestrator`；失败会恢复旧服务。迁移会让微信网页重新打开一次，先告知用户。不得从 Git worktree、源码 `node src/cli.js` 或手工后台 `&` 启动生产服务。

额外账号需要用户先在 WebHelm Extension 的 Advance → Profiles 创建同名 Profile；代理不得代建。之后所有命令加 `--profile <name>`。

首次启用开机持久化时，按照 `daemon-service-manage` 的指引检查 PM2 startup hook、保存 process list；`sudo` / 系统级启动授权须交给用户确认，不得自动执行。

## C. 验收与结果契约

```sh
node bin/services.mjs status
npx --yes wechat-bro@latest doctor
npx --yes wechat-bro@latest status
npm view wechat-bro version
```

- 该账号的服务为 `online` 且发布版 version / daemon.version / orchestrator.version 与 `npm view wechat-bro version` 一致时，才称服务 Ready；不同版本先诊断，**不得**直接重启正在服务的实例。
- 未扫描微信登录码时 `login_required` 是需要账号主人扫码的明确状态，不是允许代理突破登录或自动发送消息的理由。只在用户明确要求展示二维码时执行 `npx --yes wechat-bro@latest barcode`。
- 验收时不可向联系人发送测试消息、关注联系人、批量导出聊天或更改账号权限。检查只读状态、服务日志和版本号即可。
- 汇报：目标机器、依赖健康、各账号服务的实际运行状态、发布版版本、登录状态及仍需的**唯一下一步人工操作**；失败时给出具体阻断并保持现有运行服务。

## D. 恢复或升级

优先检查 `serviceman status` / PM2 状态和 `wechat-bro status`，区分 WebHelm 不可用、daemon 断开、微信登录失效、发布版落后。仅在用户授权后经 `daemon-service-manage` 修改对应服务。依据项目 AGENTS.md，发布后的重启必须验证 npm 中的新版本实际可获取，且运行实例从已发布包启动。绝不清理其他 WebHelm Group、其他 Agent Session 或微信登录资料来“修复”Setup。

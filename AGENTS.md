# WeChat Bro Agent Rules

## Release and Runtime

- After pushing a release, verify that the new version is actually available from npm before restarting any runtime process. For example: `npm view wechat-bro version`.
- Run each WeChat account as one service, `wechat-bro/<profile>`, from the published npm package via `npx wechat-bro@latest start`.
- Tests must pass an explicit `--port`: without one, the default account falls back to 9231, the developer's real WeChat.
- Never start or restart a production service from a local repository checkout, worktree, or `node src/cli.js` path.
- Runtime version checks must use `wechat-bro status`; confirm the reported `version`, `orchestrator.version`, and `daemon.version` match the npm version before considering the restart complete.

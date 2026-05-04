# claude-to-codex

[English](README.md) | 简体中文

`claude-to-codex` 是一个独立的 Node/TypeScript CLI，用于把 Claude Code 的配置类资产迁移到 Codex。它不依赖 Codex CLI 或 Codex Rust crate。

v1 只迁移低耦合的纯文件资产：

- `config`：从 Claude `settings.json` 生成 Codex `config.toml` 中缺失的配置。
- `mcp`：从 `.mcp.json`、`.claude.json` 和项目匹配的 MCP 配置生成 Codex `[mcp_servers]`。
- `hooks`：迁移可静态转换的 command hooks，并复制缺失的 hook 脚本。
- `skills`：复制缺失的 Claude skill 目录，并重写 `SKILL.md` 中的 Claude 术语。
- `commands`：把 Claude commands 转成 `source-command-*` Codex skills。
- `subagents`：把 Claude agents 转成 Codex agent TOML。
- `agents-md`：把 `CLAUDE.md` 迁到 `AGENTS.md`，并重写 Claude 术语。

v1 不支持 `plugins` 和 `sessions`。这两类迁移依赖 Codex 插件安装、会话 rollout 和内部状态，应作为单独版本设计。

## 安装

需要 Node.js `>=22`。

```powershell
npm install -g claude-to-codex
```

本地开发时可直接运行编译后的入口：

```powershell
npm install
npm run build
node dist\src\cli.js migrate --json --no-home --no-project
```

## 使用

默认是安全 dry-run，只预览动作，不写入文件：

```powershell
claude-to-codex migrate
```

显式传入 `--apply` 才会写入：

```powershell
claude-to-codex migrate --apply
```

默认扫描两个范围：

- home：`~/.claude` 到 `~/.codex`
- 当前项目：当前目录向上找到的 git/repo root 中的 `.claude` 到 `.codex`

常用参数：

```powershell
claude-to-codex migrate --json
claude-to-codex migrate --apply --include config,mcp,hooks
claude-to-codex migrate --exclude commands,subagents
claude-to-codex migrate --source-home 'D:\tmp\home\.claude' --codex-home 'D:\tmp\home\.codex'
claude-to-codex migrate --cwd 'D:\work\repo-a' --cwd 'D:\work\repo-b'
claude-to-codex migrate --no-home
claude-to-codex migrate --no-project
```

## 安全策略

迁移默认只补缺，不覆盖用户已有内容：

- `config.toml` 只递归补缺失 key；已有值不改。
- `hooks.json` 只有缺失或为空时才写入。
- skill、command skill、subagent 目标已存在时跳过。
- `AGENTS.md` 已存在且非空时跳过。
- 重复执行 `--apply` 应只产生 `skipped` 动作。

遇到会影响判断的 JSON/TOML/YAML 解析错误、IO 错误或写入错误时，命令返回非零退出码并打印具体路径和原因。dry-run 检测到可迁移项仍返回 `0`。

## JSON 输出

`--json` 输出稳定报告结构：

```json
{
  "version": "0.1.0",
  "mode": "dry-run",
  "scopes": [],
  "actions": [],
  "summary": {
    "total": 0,
    "wouldWrite": 0,
    "wouldMerge": 0,
    "written": 0,
    "merged": 0,
    "skipped": 0
  },
  "errors": []
}
```

`actions[]` 中每项包含：

- `type`：迁移类型。
- `scope`：`home` 或 `project`。
- `cwd`：项目范围的 repo root。
- `source` / `target`：源路径和目标路径。
- `status`：dry-run 使用 `wouldWrite`、`wouldMerge`、`skipped`；apply 使用 `written`、`merged`、`skipped`。
- `reason`：跳过或失败原因。
- `details`：迁移项名称、TOML key、MCP server 名等补充信息。

## 开发

```powershell
npm test
npm run typecheck
npm run build
```

测试使用 `node:test`，覆盖纯转换逻辑、MCP 合并、home/project 范围、dry-run/apply、幂等跳过和编译后 bin 入口。

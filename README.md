# claude-to-codex

English | [简体中文](README.zh-CN.md)

`claude-to-codex` is a standalone Node.js/TypeScript CLI for migrating Claude Code configuration assets to Codex. It does not depend on the Codex CLI or the Codex Rust crate.

## What It Migrates

v1 migrates low-coupling, file-based assets only:

- `config`: generates missing Codex `config.toml` settings from Claude `settings.json`.
- `mcp`: generates Codex `[mcp_servers]` entries from `.mcp.json`, `.claude.json`, and matching project MCP configuration.
- `hooks`: migrates command hooks that can be converted statically and copies missing hook scripts.
- `skills`: copies missing Claude skill directories and rewrites Claude-specific wording in `SKILL.md`.
- `commands`: converts Claude commands into `source-command-*` Codex skills.
- `subagents`: converts Claude agents into Codex agent TOML files.
- `agents-md`: migrates `CLAUDE.md` to `AGENTS.md` and rewrites Claude-specific wording.

v1 does not support `plugins` or `sessions`. These migration types depend on Codex plugin installation, session rollout, and internal state, so they should be designed as separate versions.

## Installation

Requires Node.js `>=22`.

```powershell
npm install -g claude-to-codex
```

For local development, run the compiled entry point directly:

```powershell
npm install
npm run build
node dist/src/cli.js migrate --json --no-home --no-project
```

## Usage

The default mode is a safe dry run. It previews actions without writing files:

```powershell
claude-to-codex migrate
```

Pass `--apply` explicitly to write changes:

```powershell
claude-to-codex migrate --apply
```

By default, the CLI scans two scopes:

- `home`: from `~/.claude` to `~/.codex`
- `project`: from `.claude` to `.codex` in the nearest git/repo root found from the current directory

Common options:

```powershell
claude-to-codex migrate --json
claude-to-codex migrate --apply --include config,mcp,hooks
claude-to-codex migrate --exclude commands,subagents
claude-to-codex migrate --source-home 'D:\tmp\home\.claude' --codex-home 'D:\tmp\home\.codex'
claude-to-codex migrate --cwd 'D:\work\repo-a' --cwd 'D:\work\repo-b'
claude-to-codex migrate --no-home
claude-to-codex migrate --no-project
```

## Safety Model

Migration fills missing data by default and does not overwrite existing user content:

- `config.toml` is merged recursively, adding only missing keys.
- `hooks.json` is written only when it is missing or empty.
- Existing skill, command skill, and subagent targets are skipped.
- `AGENTS.md` is skipped when it already exists and is not empty.
- Running `--apply` more than once should produce only `skipped` actions.

When the CLI encounters JSON/TOML/YAML parse errors, I/O errors, or write errors that affect migration decisions, it exits with a non-zero status and prints the path and reason. A dry run that finds migratable items still exits with `0`.

## JSON Output

`--json` emits a stable report structure:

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

Each item in `actions[]` includes:

- `type`: migration type.
- `scope`: `home` or `project`.
- `cwd`: repo root for project scope.
- `source` / `target`: source and target paths.
- `status`: dry-run statuses are `wouldWrite`, `wouldMerge`, and `skipped`; apply statuses are `written`, `merged`, and `skipped`.
- `reason`: skip or failure reason.
- `details`: extra metadata such as item name, TOML key, or MCP server name.

## Development

```powershell
npm test
npm run typecheck
npm run build
```

Tests use `node:test` and cover pure conversion logic, MCP merging, home/project scopes, dry-run/apply behavior, idempotent skips, and the compiled bin entry point.

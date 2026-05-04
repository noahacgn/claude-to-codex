# claude-to-codex

`claude-to-codex` 是一个独立的 Node/TypeScript CLI，用于把 Claude Code 的配置类资产迁移到 Codex。

当前实现处于 v1 初始阶段，默认命令为安全 dry-run：

```powershell
npx claude-to-codex migrate
```

显式传入 `--apply` 才会执行写入。

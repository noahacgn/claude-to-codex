import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, it } from "node:test";

import { parse as parseToml } from "smol-toml";

import { runMigration } from "../src/migration.js";

describe("runMigration", () => {
  it("dry-runs and applies home-scoped config assets without overwriting existing targets", async () => {
    const root = await mkdtemp(join(tmpdir(), "claude-to-codex-"));
    const sourceHome = join(root, "home", ".claude");
    const codexHome = join(root, "home", ".codex");
    await mkdir(join(sourceHome, "commands"), { recursive: true });
    await mkdir(join(sourceHome, "agents"), { recursive: true });
    await mkdir(join(sourceHome, "hooks"), { recursive: true });
    await writeFile(
      join(sourceHome, "settings.json"),
      JSON.stringify({
        env: { FOO: "bar" },
        sandbox: { enabled: true },
        hooks: {
          SessionStart: [
            {
              matcher: "startup",
              hooks: [{ type: "command", command: "python3 .claude/hooks/check.py" }],
            },
          ],
        },
      }),
      { encoding: "utf8", flag: "wx" },
    );
    await writeFile(join(sourceHome, "CLAUDE.md"), "Use Claude Code here.\n", {
      encoding: "utf8",
      flag: "wx",
    });
    await writeFile(join(sourceHome, "commands", "deploy.md"), "---\ndescription: Deploy\n---\nRun Claude deploy.\n", {
      encoding: "utf8",
      flag: "wx",
    });
    await writeFile(
      join(sourceHome, "agents", "reviewer.md"),
      "---\nname: reviewer\ndescription: Review Claude code\neffort: max\npermissionMode: readOnly\n---\nReview Claude carefully.\n",
      { encoding: "utf8", flag: "wx" },
    );
    await writeFile(join(sourceHome, "hooks", "check.py"), "print('ok')\n", {
      encoding: "utf8",
      flag: "wx",
    });

    const dryRun = await runMigration({
      mode: "dry-run",
      includeHome: true,
      includeProject: false,
      sourceHome,
      codexHome,
      cwds: [],
    });

    assert.equal(dryRun.mode, "dry-run");
    assert.equal(dryRun.errors.length, 0);
    assert(dryRun.actions.some((action) => action.type === "config" && action.status === "wouldWrite"));
    assert(dryRun.actions.some((action) => action.type === "hooks" && action.status === "wouldWrite"));
    assert(dryRun.actions.some((action) => action.type === "commands" && action.status === "wouldWrite"));
    assert(dryRun.actions.some((action) => action.type === "subagents" && action.status === "wouldWrite"));
    assert(dryRun.actions.some((action) => action.type === "agents-md" && action.status === "wouldWrite"));

    const applied = await runMigration({
      mode: "apply",
      includeHome: true,
      includeProject: false,
      sourceHome,
      codexHome,
      cwds: [],
    });

    assert.equal(applied.errors.length, 0);
    assert(applied.actions.some((action) => action.type === "config" && action.status === "written"));
    assert.match(await readFile(join(codexHome, "config.toml"), "utf8"), /sandbox_mode = "workspace-write"/);
    assert.match(await readFile(join(codexHome, "AGENTS.md"), "utf8"), /Use Codex here/);
    assert.match(
      await readFile(join(root, "home", ".agents", "skills", "source-command-deploy", "SKILL.md"), "utf8"),
      /Run Codex deploy/,
    );
    assert.match(await readFile(join(codexHome, "agents", "reviewer.toml"), "utf8"), /model_reasoning_effort = "xhigh"/);
    assert.match(await readFile(join(codexHome, "hooks.json"), "utf8"), /hooks[\\]+check\.py|hooks\/check\.py/);

    const secondApply = await runMigration({
      mode: "apply",
      includeHome: true,
      includeProject: false,
      sourceHome,
      codexHome,
      cwds: [],
    });

    assert(secondApply.actions.every((action) => action.status === "skipped"));
  });

  it("migrates project MCP servers from repo and home project configs", async () => {
    const root = await mkdtemp(join(tmpdir(), "claude-to-codex-mcp-"));
    const sourceHome = join(root, "home", ".claude");
    const codexHome = join(root, "home", ".codex");
    const project = join(root, "repo");
    await mkdir(sourceHome, { recursive: true });
    await mkdir(join(project, ".git"), { recursive: true });
    await mkdir(join(project, ".claude"), { recursive: true });
    await writeFile(
      join(sourceHome, "settings.json"),
      JSON.stringify({
        enabledMcpjsonServers: ["enabled", "home-only", "headers"],
        disabledMcpjsonServers: ["explicit-disabled"],
      }),
      "utf8",
    );
    await writeFile(
      join(project, ".mcp.json"),
      JSON.stringify({
        mcpServers: {
          enabled: { command: "repo-server", args: ["--repo"] },
          "explicit-disabled": { command: "disabled-server" },
          skipped: { command: "skipped-server" },
          headers: {
            url: "https://example.invalid/mcp",
            headers: {
              authorization: "Bearer ${MCP_TOKEN}",
              "x-static": "yes",
            },
          },
        },
      }),
      "utf8",
    );
    await writeFile(
      join(root, "home", ".claude.json"),
      JSON.stringify({
        projects: {
          [project]: {
            mcpServers: {
              "home-only": { command: "home-server" },
              enabled: { command: "home-should-not-overwrite" },
            },
          },
        },
      }),
      "utf8",
    );

    const report = await runMigration({
      mode: "apply",
      includeHome: false,
      includeProject: true,
      sourceHome,
      codexHome,
      cwds: [project],
      includeTypes: ["mcp"],
    });

    assert.equal(report.errors.length, 0);
    assert.deepEqual(
      report.actions.map((action) => [action.type, action.status]),
      [["mcp", "written"]],
    );
    const config = parseToml(await readFile(join(project, ".codex", "config.toml"), "utf8")) as {
      mcp_servers: Record<string, Record<string, unknown>>;
    };
    assert.deepEqual(config.mcp_servers.enabled, {
      command: "repo-server",
      args: ["--repo"],
    });
    assert.deepEqual(config.mcp_servers["home-only"], {
      command: "home-server",
    });
    assert.equal(config.mcp_servers["explicit-disabled"], undefined);
    assert.equal(config.mcp_servers.skipped, undefined);
    assert.deepEqual(config.mcp_servers.headers, {
      url: "https://example.invalid/mcp",
      bearer_token_env_var: "MCP_TOKEN",
      http_headers: { "x-static": "yes" },
    });
  });
});

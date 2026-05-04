import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, it } from "node:test";

import { runCli } from "../src/cli.js";

const execFileAsync = promisify(execFile);

describe("runCli", () => {
  it("runs migrate in dry-run mode by default", async () => {
    const root = await mkdtemp(join(tmpdir(), "claude-to-codex-cli-"));
    const result = await runCli([
      "migrate",
      "--no-project",
      "--source-home",
      join(root, ".claude"),
      "--codex-home",
      join(root, ".codex"),
    ]);

    assert.equal(result.exitCode, 0);
    assert.match(result.stdout, /dry-run/);
    assert.equal(result.stderr, "");
  });

  it("prints structured JSON when requested", async () => {
    const root = await mkdtemp(join(tmpdir(), "claude-to-codex-cli-"));
    const result = await runCli([
      "migrate",
      "--json",
      "--no-project",
      "--source-home",
      join(root, ".claude"),
      "--codex-home",
      join(root, ".codex"),
    ]);
    const parsed = JSON.parse(result.stdout) as {
      version: string;
      mode: string;
      actions: unknown[];
      errors: unknown[];
    };

    assert.equal(result.exitCode, 0);
    assert.equal(parsed.version, "0.1.0");
    assert.equal(parsed.mode, "dry-run");
    assert.deepEqual(parsed.actions, []);
    assert.deepEqual(parsed.errors, []);
  });

  it("rejects unsupported v1 migration types", async () => {
    const result = await runCli(["migrate", "--include", "plugins"]);

    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /plugins migration is not supported in v1/);
  });

  it("executes the compiled bin entrypoint", async () => {
    const { stdout, stderr } = await execFileAsync(process.execPath, [
      "dist/src/cli.js",
      "migrate",
      "--json",
      "--no-home",
      "--no-project",
    ]);

    assert.equal(stderr, "");
    const parsed = JSON.parse(stdout) as { mode: string; scopes: unknown[] };
    assert.equal(parsed.mode, "dry-run");
    assert.deepEqual(parsed.scopes, []);
  });
});

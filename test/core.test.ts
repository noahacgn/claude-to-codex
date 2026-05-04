import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { mergeJsonSettings } from "../src/settings.js";
import { parseDocumentContent, rewriteClaudeTerms, slugifyName } from "../src/text.js";
import { mergeMissingTomlValues } from "../src/toml.js";

describe("text helpers", () => {
  it("slugifies names like the existing migration logic", () => {
    assert.equal(slugifyName("source-command-pr/review.md"), "source-command-pr-review-md");
    assert.equal(slugifyName("  ***  "), "migrated");
  });

  it("rewrites Claude terms on word boundaries", () => {
    assert.equal(
      rewriteClaudeTerms("Use CLAUDE.md with Claude Code, claude-code, claudecode and my_claude."),
      "Use AGENTS.md with Codex, Codex, Codex and my_claude.",
    );
  });

  it("parses scalar YAML frontmatter and preserves body text", () => {
    const document = parseDocumentContent(
      "---\r\nname: reviewer\r\ndescription: Review code\r\nskills:\r\n  - runbook\r\n---\r\nReview carefully.\r\n",
    );

    assert.deepEqual(document.frontmatter, {
      name: "reviewer",
      description: "Review code",
      skills: undefined,
    });
    assert.equal(document.body, "Review carefully.\r\n");
    assert.equal(document.frontmatterError, undefined);
  });
});

describe("settings helpers", () => {
  it("merges local settings over base settings recursively", () => {
    const existing = {
      env: { A: "1", B: "2" },
      hooks: { SessionStart: ["base"] },
      enabledPlugins: { "a@market": false },
    };
    const incoming = {
      env: { B: "local", C: "3" },
      hooks: { SessionStart: ["local"] },
      enabledPlugins: { "b@market": true },
    };

    assert.deepEqual(mergeJsonSettings(existing, incoming), {
      env: { A: "1", B: "local", C: "3" },
      hooks: { SessionStart: ["local"] },
      enabledPlugins: { "a@market": false, "b@market": true },
    });
  });
});

describe("TOML helpers", () => {
  it("only fills missing keys when merging TOML-shaped objects", () => {
    const existing = {
      sandbox_mode: "read-only",
      mcp_servers: {
        local: { command: "existing" },
      },
    };
    const incoming = {
      sandbox_mode: "workspace-write",
      shell_environment_policy: { inherit: "core" },
      mcp_servers: {
        local: { command: "incoming", args: ["--new"] },
        remote: { url: "https://example.invalid/mcp" },
      },
    };

    const result = mergeMissingTomlValues(existing, incoming);

    assert.equal(result.changed, true);
    assert.deepEqual(result.value, {
      sandbox_mode: "read-only",
      shell_environment_policy: { inherit: "core" },
      mcp_servers: {
        local: { command: "existing", args: ["--new"] },
        remote: { url: "https://example.invalid/mcp" },
      },
    });
  });
});

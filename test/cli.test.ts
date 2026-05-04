import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { runCli } from "../src/cli.js";

describe("runCli", () => {
  it("runs migrate in dry-run mode by default", () => {
    const result = runCli(["migrate"]);

    assert.equal(result.exitCode, 0);
    assert.match(result.stdout, /dry-run/);
    assert.equal(result.stderr, "");
  });

  it("prints structured JSON when requested", () => {
    const result = runCli(["migrate", "--json"]);

    assert.equal(result.exitCode, 0);
    assert.deepEqual(JSON.parse(result.stdout), {
      version: "0.1.0",
      mode: "dry-run",
      actions: [],
    });
  });
});

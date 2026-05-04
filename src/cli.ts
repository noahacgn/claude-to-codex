#!/usr/bin/env node
import { parseArgs } from "node:util";

export interface CliResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export function runCli(argv: string[]): CliResult {
  const [command, ...args] = argv;
  if (command !== "migrate") {
    return {
      exitCode: 1,
      stdout: "",
      stderr: "Usage: claude-to-codex migrate [--apply] [--json]\n",
    };
  }

  const parsed = parseArgs({
    args,
    options: {
      apply: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
    },
    strict: true,
    allowPositionals: false,
  });

  const mode = parsed.values.apply ? "apply" : "dry-run";
  if (parsed.values.json) {
    return {
      exitCode: 0,
      stdout: `${JSON.stringify({ version: "0.1.0", mode, actions: [] })}\n`,
      stderr: "",
    };
  }

  return {
    exitCode: 0,
    stdout: `claude-to-codex ${mode}: no migration actions detected.\n`,
    stderr: "",
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const result = runCli(process.argv.slice(2));
  if (result.stdout) {
    process.stdout.write(result.stdout);
  }
  if (result.stderr) {
    process.stderr.write(result.stderr);
  }
  process.exitCode = result.exitCode;
}

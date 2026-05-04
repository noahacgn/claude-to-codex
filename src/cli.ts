#!/usr/bin/env node
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";

import {
  MIGRATION_TYPES,
  type MigrationAction,
  type MigrationReport,
  type MigrationType,
  type RunMigrationOptions,
  runMigration,
} from "./migration.js";

export interface CliResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

const UNSUPPORTED_TYPES = new Set(["plugins", "sessions"]);
const VALID_TYPES = new Set<string>(MIGRATION_TYPES);

export async function runCli(argv: string[]): Promise<CliResult> {
  const [command, ...args] = argv;
  if (command !== "migrate") {
    return {
      exitCode: 1,
      stdout: "",
      stderr: usage(),
    };
  }

  try {
    const parsed = parseArgs({
      args,
      options: {
        apply: { type: "boolean", default: false },
        json: { type: "boolean", default: false },
        include: { type: "string" },
        exclude: { type: "string" },
        "source-home": { type: "string" },
        "codex-home": { type: "string" },
        cwd: { type: "string", multiple: true },
        "no-home": { type: "boolean", default: false },
        "no-project": { type: "boolean", default: false },
      },
      strict: true,
      allowPositionals: false,
    });

    const includeTypes = parseMigrationTypeList(parsed.values.include, "--include");
    const excludeTypes = parseMigrationTypeList(parsed.values.exclude, "--exclude");
    const migrationOptions: RunMigrationOptions = {
      mode: parsed.values.apply ? "apply" : "dry-run",
      includeHome: !parsed.values["no-home"],
      includeProject: !parsed.values["no-project"],
    };
    if (parsed.values["source-home"] !== undefined) {
      migrationOptions.sourceHome = parsed.values["source-home"];
    }
    if (parsed.values["codex-home"] !== undefined) {
      migrationOptions.codexHome = parsed.values["codex-home"];
    }
    if (parsed.values.cwd !== undefined) {
      migrationOptions.cwds = parsed.values.cwd;
    }
    if (includeTypes) {
      migrationOptions.includeTypes = includeTypes;
    }
    if (excludeTypes) {
      migrationOptions.excludeTypes = excludeTypes;
    }

    const report = await runMigration(migrationOptions);

    if (parsed.values.json) {
      return {
        exitCode: report.errors.length === 0 ? 0 : 1,
        stdout: `${JSON.stringify(report, null, 2)}\n`,
        stderr: "",
      };
    }

    return {
      exitCode: report.errors.length === 0 ? 0 : 1,
      stdout: formatHumanReport(report),
      stderr: report.errors.map((error) => `error: ${error}`).join("\n") + (report.errors.length > 0 ? "\n" : ""),
    };
  } catch (error) {
    return {
      exitCode: 1,
      stdout: "",
      stderr: `error: ${error instanceof Error ? error.message : String(error)}\n`,
    };
  }
}

function parseMigrationTypeList(value: string | undefined, optionName: string): MigrationType[] | undefined {
  if (value === undefined) {
    return undefined;
  }
  const types = value
    .split(",")
    .map((type) => type.trim())
    .filter((type) => type.length > 0);
  if (types.length === 0) {
    throw new Error(`${optionName} requires at least one migration type`);
  }
  for (const type of types) {
    if (UNSUPPORTED_TYPES.has(type)) {
      throw new Error(`${type} migration is not supported in v1`);
    }
    if (!VALID_TYPES.has(type)) {
      throw new Error(`unknown migration type '${type}'`);
    }
  }
  return types as MigrationType[];
}

function formatHumanReport(report: MigrationReport): string {
  const lines = [`claude-to-codex ${report.mode}`];
  lines.push(`scopes: ${report.scopes.length}`);
  if (report.actions.length === 0) {
    lines.push("no migration actions detected.");
    return `${lines.join("\n")}\n`;
  }

  for (const action of report.actions) {
    lines.push(formatAction(action));
  }
  lines.push(
    `summary: total=${report.summary.total}, written=${report.summary.written}, merged=${report.summary.merged}, wouldWrite=${report.summary.wouldWrite}, wouldMerge=${report.summary.wouldMerge}, skipped=${report.summary.skipped}`,
  );
  return `${lines.join("\n")}\n`;
}

function formatAction(action: MigrationAction): string {
  const scope = action.cwd ? `${action.scope}:${action.cwd}` : action.scope;
  const reason = action.reason ? ` (${action.reason})` : "";
  return `- [${action.status}] ${action.type} ${scope}: ${action.source} -> ${action.target}${reason}`;
}

function usage(): string {
  return [
    "Usage: claude-to-codex migrate [options]",
    "",
    "Options:",
    "  --apply                  write migration changes; default is dry-run",
    "  --json                   print a structured JSON report",
    "  --include <types>        comma-separated migration types",
    "  --exclude <types>        comma-separated migration types to skip",
    "  --source-home <path>     Claude home directory; defaults to ~/.claude",
    "  --codex-home <path>      Codex home directory; defaults to ~/.codex",
    "  --cwd <path>             project working directory; may be repeated",
    "  --no-home                skip home-scoped detection",
    "  --no-project             skip project-scoped detection",
    "",
  ].join("\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await runCli(process.argv.slice(2));
  if (result.stdout) {
    process.stdout.write(result.stdout);
  }
  if (result.stderr) {
    process.stderr.write(result.stderr);
  }
  process.exitCode = result.exitCode;
}

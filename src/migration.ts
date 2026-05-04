import { constants as fsConstants } from "node:fs";
import {
  access,
  copyFile,
  mkdir,
  readFile,
  readdir,
  stat,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

import { parse as parseToml, stringify as stringifyToml } from "smol-toml";

import { type JsonValue, mergeJsonSettings } from "./settings.js";
import { parseDocumentContent, rewriteClaudeTerms, slugifyName } from "./text.js";
import { mergeMissingTomlValues, type TomlValue } from "./toml.js";

export const VERSION = "0.1.0";

export const MIGRATION_TYPES = [
  "config",
  "mcp",
  "hooks",
  "skills",
  "commands",
  "subagents",
  "agents-md",
] as const;

export type MigrationType = (typeof MIGRATION_TYPES)[number];
export type MigrationMode = "dry-run" | "apply";
export type MigrationStatus = "wouldWrite" | "wouldMerge" | "written" | "merged" | "skipped";
export type MigrationScopeKind = "home" | "project";

export interface RunMigrationOptions {
  mode: MigrationMode;
  includeHome: boolean;
  includeProject: boolean;
  sourceHome?: string;
  codexHome?: string;
  cwds?: string[];
  includeTypes?: MigrationType[];
  excludeTypes?: MigrationType[];
}

export interface MigrationScopeReport {
  scope: MigrationScopeKind;
  cwd?: string;
  source: string;
  target: string;
}

export interface MigrationAction {
  type: MigrationType;
  scope: MigrationScopeKind;
  cwd?: string;
  source: string;
  target: string;
  status: MigrationStatus;
  reason?: string;
  details?: Record<string, unknown>;
}

export interface MigrationReport {
  version: string;
  mode: MigrationMode;
  scopes: MigrationScopeReport[];
  actions: MigrationAction[];
  summary: {
    total: number;
    wouldWrite: number;
    wouldMerge: number;
    written: number;
    merged: number;
    skipped: number;
  };
  errors: string[];
}

interface MigrationScope {
  kind: MigrationScopeKind;
  cwd?: string;
  sourceRoot: string;
  sourceHome: string;
  sourceAgentDir: string;
  codexHome: string;
  targetConfigDir: string;
  targetConfigFile: string;
  targetHooksFile: string;
  targetSkillsDir: string;
  targetSubagentsDir: string;
  targetAgentsMd: string;
}

interface PreparedAction {
  action: MigrationAction;
  apply: () => Promise<MigrationAction>;
}

const EXTERNAL_AGENT_DIR = ".claude";
const EXTERNAL_AGENT_DOC = "CLAUDE.md";
const COMMAND_SKILL_PREFIX = "source-command";
const MAX_SKILL_NAME_LEN = 64;
const MAX_SKILL_DESCRIPTION_LEN = 1024;
const HOOK_EVENT_NAMES = [
  "PreToolUse",
  "PermissionRequest",
  "PostToolUse",
  "SessionStart",
  "UserPromptSubmit",
  "Stop",
];
const HOOK_EVENT_NAMES_WITH_MATCHERS = new Set([
  "PreToolUse",
  "PermissionRequest",
  "PostToolUse",
  "SessionStart",
]);

export async function runMigration(options: RunMigrationOptions): Promise<MigrationReport> {
  const selectedTypes = selectedMigrationTypes(options);
  const scopes = await resolveMigrationScopes(options);
  const preparedActions: PreparedAction[] = [];
  const errors: string[] = [];

  for (const scope of scopes) {
    for (const type of selectedTypes) {
      try {
        const prepared = await prepareMigration(type, scope);
        if (prepared) {
          preparedActions.push(prepared);
        }
      } catch (error) {
        errors.push(formatError(error));
      }
    }
  }

  const actions =
    options.mode === "apply" && errors.length === 0
      ? await applyPreparedActions(preparedActions, errors)
      : preparedActions.map((prepared) => prepared.action);

  return {
    version: VERSION,
    mode: options.mode,
    scopes: scopes.map(scopeReport),
    actions,
    summary: summarizeActions(actions),
    errors,
  };
}

async function applyPreparedActions(
  preparedActions: PreparedAction[],
  errors: string[],
): Promise<MigrationAction[]> {
  const actions: MigrationAction[] = [];
  for (const prepared of preparedActions) {
    try {
      actions.push(await prepared.apply());
    } catch (error) {
      errors.push(formatError(error));
      actions.push({ ...prepared.action, status: "skipped", reason: formatError(error) });
    }
  }
  return actions;
}

function selectedMigrationTypes(options: RunMigrationOptions): MigrationType[] {
  const include = new Set(options.includeTypes ?? MIGRATION_TYPES);
  const exclude = new Set(options.excludeTypes ?? []);
  return MIGRATION_TYPES.filter((type) => include.has(type) && !exclude.has(type));
}

async function resolveMigrationScopes(options: RunMigrationOptions): Promise<MigrationScope[]> {
  const userHome = homedir();
  const sourceHome = path.resolve(options.sourceHome ?? path.join(userHome, EXTERNAL_AGENT_DIR));
  const codexHome = path.resolve(options.codexHome ?? path.join(userHome, ".codex"));
  const scopes: MigrationScope[] = [];

  if (options.includeHome) {
    const homeRoot = path.dirname(sourceHome);
    scopes.push({
      kind: "home",
      sourceRoot: homeRoot,
      sourceHome,
      sourceAgentDir: sourceHome,
      codexHome,
      targetConfigDir: codexHome,
      targetConfigFile: path.join(codexHome, "config.toml"),
      targetHooksFile: path.join(codexHome, "hooks.json"),
      targetSkillsDir: path.join(path.dirname(codexHome), ".agents", "skills"),
      targetSubagentsDir: path.join(codexHome, "agents"),
      targetAgentsMd: path.join(codexHome, "AGENTS.md"),
    });
  }

  if (options.includeProject) {
    const cwds = options.cwds && options.cwds.length > 0 ? options.cwds : [process.cwd()];
    const seen = new Set<string>();
    for (const cwd of cwds) {
      const repoRoot = await findRepoRoot(cwd);
      const key = path.resolve(repoRoot).toLowerCase();
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      scopes.push({
        kind: "project",
        cwd: repoRoot,
        sourceRoot: repoRoot,
        sourceHome,
        sourceAgentDir: path.join(repoRoot, EXTERNAL_AGENT_DIR),
        codexHome,
        targetConfigDir: path.join(repoRoot, ".codex"),
        targetConfigFile: path.join(repoRoot, ".codex", "config.toml"),
        targetHooksFile: path.join(repoRoot, ".codex", "hooks.json"),
        targetSkillsDir: path.join(repoRoot, ".agents", "skills"),
        targetSubagentsDir: path.join(repoRoot, ".codex", "agents"),
        targetAgentsMd: path.join(repoRoot, "AGENTS.md"),
      });
    }
  }

  return scopes;
}

async function findRepoRoot(cwd: string): Promise<string> {
  let current = path.resolve(cwd);
  if (await isFile(current)) {
    current = path.dirname(current);
  }
  const fallback = current;
  while (true) {
    if ((await isDirectory(path.join(current, ".git"))) || (await isFile(path.join(current, ".git")))) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return fallback;
    }
    current = parent;
  }
}

async function prepareMigration(
  type: MigrationType,
  scope: MigrationScope,
): Promise<PreparedAction | undefined> {
  switch (type) {
    case "config":
      return prepareConfigMigration(scope);
    case "mcp":
      return prepareMcpMigration(scope);
    case "hooks":
      return prepareHooksMigration(scope);
    case "skills":
      return prepareSkillsMigration(scope);
    case "commands":
      return prepareCommandsMigration(scope);
    case "subagents":
      return prepareSubagentsMigration(scope);
    case "agents-md":
      return prepareAgentsMdMigration(scope);
  }
}

async function prepareConfigMigration(scope: MigrationScope): Promise<PreparedAction | undefined> {
  const sourceSettings = path.join(scope.sourceAgentDir, "settings.json");
  const settings = await readEffectiveSettings(sourceSettings);
  if (!settings) {
    return undefined;
  }
  const migrated = buildConfigFromClaude(settings);
  if (isEmptyTable(migrated)) {
    return undefined;
  }
  return prepareTomlAction({
    type: "config",
    scope,
    source: sourceSettings,
    target: scope.targetConfigFile,
    incoming: migrated,
  });
}

async function prepareMcpMigration(scope: MigrationScope): Promise<PreparedAction | undefined> {
  const sourceSettings = path.join(scope.sourceAgentDir, "settings.json");
  const sourceSettingsValue =
    scope.kind === "project"
      ? (await readEffectiveSettings(sourceSettings)) ??
        (await readEffectiveSettings(path.join(scope.sourceHome, "settings.json")))
      : await readEffectiveSettings(sourceSettings);
  const migrated = await buildMcpConfigFromClaude(
    scope.sourceRoot,
    scope.sourceHome,
    sourceSettingsValue,
  );
  if (isEmptyTable(migrated)) {
    return undefined;
  }
  return prepareTomlAction({
    type: "mcp",
    scope,
    source: scope.sourceRoot,
    target: scope.targetConfigFile,
    incoming: migrated,
  });
}

async function prepareHooksMigration(scope: MigrationScope): Promise<PreparedAction | undefined> {
  const migration = await buildHooksMigration(scope.sourceAgentDir, scope.targetConfigDir);
  if (Object.keys(migration).length === 0) {
    return undefined;
  }
  const source = scope.sourceAgentDir;
  const target = scope.targetHooksFile;
  if (!(await isMissingOrEmptyTextFile(target))) {
    return preparedSkipped("hooks", scope, source, target, "target hooks file already has content", {
      hooks: Object.keys(migration),
    });
  }

  const action = baseAction("hooks", scope, source, target, "wouldWrite", undefined, {
    hooks: Object.keys(migration),
  });
  return {
    action,
    apply: async () => {
      await mkdir(path.dirname(target), { recursive: true });
      await copyHookScripts(scope.sourceAgentDir, scope.targetConfigDir);
      await writeTextFile(target, `${JSON.stringify({ hooks: migration }, null, 2)}\n`);
      return { ...action, status: "written" };
    },
  };
}

async function prepareSkillsMigration(scope: MigrationScope): Promise<PreparedAction | undefined> {
  const source = path.join(scope.sourceAgentDir, "skills");
  if (!(await isDirectory(source))) {
    return undefined;
  }
  const sourceEntries = await readdir(source, { withFileTypes: true });
  const missing: Array<{ name: string; source: string; target: string }> = [];
  for (const entry of sourceEntries) {
    if (!entry.isDirectory()) {
      continue;
    }
    const target = path.join(scope.targetSkillsDir, entry.name);
    if (!(await exists(target))) {
      missing.push({ name: entry.name, source: path.join(source, entry.name), target });
    }
  }
  if (missing.length === 0) {
    return preparedSkipped("skills", scope, source, scope.targetSkillsDir, "all skill directories already exist");
  }

  const action = baseAction("skills", scope, source, scope.targetSkillsDir, "wouldWrite", undefined, {
    skills: missing.map((item) => item.name),
  });
  return {
    action,
    apply: async () => {
      for (const item of missing) {
        await copyDirRecursive(item.source, item.target, { rewriteSkillMd: true, skipExisting: false });
      }
      return { ...action, status: "written" };
    },
  };
}

async function prepareCommandsMigration(scope: MigrationScope): Promise<PreparedAction | undefined> {
  const source = path.join(scope.sourceAgentDir, "commands");
  if (!(await isDirectory(source))) {
    return undefined;
  }
  const commands = await supportedCommandSources(source);
  if (commands.length === 0) {
    return undefined;
  }
  const missing: Array<SupportedCommandSource & { target: string }> = [];
  for (const command of commands) {
    const target = path.join(scope.targetSkillsDir, command.name);
    if (!(await exists(target))) {
      missing.push({ ...command, target });
    }
  }
  if (missing.length === 0) {
    return preparedSkipped("commands", scope, source, scope.targetSkillsDir, "all command skills already exist", {
      commands: commands.map((command) => command.name),
    });
  }

  const action = baseAction("commands", scope, source, scope.targetSkillsDir, "wouldWrite", undefined, {
    commands: missing.map((command) => command.name),
  });
  return {
    action,
    apply: async () => {
      for (const command of missing) {
        await mkdir(command.target, { recursive: true });
        await writeTextFile(
          path.join(command.target, "SKILL.md"),
          renderCommandSkill(command.body, command.name, command.description, command.sourceName),
        );
      }
      return { ...action, status: "written" };
    },
  };
}

async function prepareSubagentsMigration(scope: MigrationScope): Promise<PreparedAction | undefined> {
  const source = path.join(scope.sourceAgentDir, "agents");
  if (!(await isDirectory(source))) {
    return undefined;
  }
  const sourceFiles = await agentSourceFiles(source);
  const missing: Array<AgentMetadata & { sourceFile: string; target: string }> = [];
  for (const sourceFile of sourceFiles) {
    const metadata = await agentMetadataFromFile(sourceFile);
    if (!metadata) {
      continue;
    }
    const target = path.join(scope.targetSubagentsDir, `${path.parse(sourceFile).name}.toml`);
    if (!(await exists(target))) {
      missing.push({ ...metadata, sourceFile, target });
    }
  }
  if (missing.length === 0) {
    return preparedSkipped("subagents", scope, source, scope.targetSubagentsDir, "all subagents already exist");
  }

  const action = baseAction("subagents", scope, source, scope.targetSubagentsDir, "wouldWrite", undefined, {
    subagents: missing.map((agent) => agent.name),
  });
  return {
    action,
    apply: async () => {
      await mkdir(scope.targetSubagentsDir, { recursive: true });
      for (const agent of missing) {
        await writeTextFile(agent.target, renderAgentToml(agent));
      }
      return { ...action, status: "written" };
    },
  };
}

async function prepareAgentsMdMigration(scope: MigrationScope): Promise<PreparedAction | undefined> {
  const source = await findAgentsMdSource(scope);
  if (!source) {
    return undefined;
  }
  const target = scope.targetAgentsMd;
  if (!(await isMissingOrEmptyTextFile(target))) {
    return preparedSkipped("agents-md", scope, source, target, "target AGENTS.md already has content");
  }

  const action = baseAction("agents-md", scope, source, target, "wouldWrite");
  return {
    action,
    apply: async () => {
      const raw = await readTextFile(source);
      await writeTextFile(target, rewriteClaudeTerms(raw));
      return { ...action, status: "written" };
    },
  };
}

async function prepareTomlAction(input: {
  type: MigrationType;
  scope: MigrationScope;
  source: string;
  target: string;
  incoming: TomlValue;
}): Promise<PreparedAction | undefined> {
  const { type, scope, source, target, incoming } = input;
  const targetMissingOrEmpty = await isMissingOrEmptyTextFile(target);
  if (targetMissingOrEmpty) {
    const action = baseAction(type, scope, source, target, "wouldWrite", undefined, tomlDetails(incoming));
    return {
      action,
      apply: async () => {
        await writeTomlFile(target, incoming);
        return { ...action, status: "written" };
      },
    };
  }

  const existing = parseTomlFile(target);
  const merged = mergeMissingTomlValues(await existing, incoming);
  if (!merged.changed) {
    return preparedSkipped(type, scope, source, target, "target config already contains migrated values", tomlDetails(incoming));
  }

  const action = baseAction(type, scope, source, target, "wouldMerge", undefined, tomlDetails(incoming));
  return {
    action,
    apply: async () => {
      await writeTomlFile(target, merged.value);
      return { ...action, status: "merged" };
    },
  };
}

function buildConfigFromClaude(settings: JsonValue): TomlValue {
  if (!isJsonObject(settings)) {
    throw new Error("external agent settings root must be an object");
  }
  const root: Record<string, TomlValue> = {};
  const env = settings.env;
  if (isJsonObject(env) && Object.keys(env).length > 0) {
    const envTable: Record<string, TomlValue> = {};
    for (const [key, value] of Object.entries(env)) {
      const envValue = jsonEnvValueToString(value);
      if (envValue !== undefined) {
        envTable[key] = envValue;
      }
    }
    root.shell_environment_policy = {
      inherit: "core",
      set: envTable,
    };
  }
  const sandbox = settings.sandbox;
  if (isJsonObject(sandbox) && sandbox.enabled === true) {
    root.sandbox_mode = "workspace-write";
  }
  return root;
}

async function buildMcpConfigFromClaude(
  sourceRoot: string,
  sourceAgentDir: string,
  settings: JsonValue | undefined,
): Promise<TomlValue> {
  const mcpServers = await readClaudeMcpServers(sourceRoot, sourceAgentDir);
  const enabledServers = jsonStringVec(isJsonObject(settings) ? settings.enabledMcpjsonServers : undefined);
  const disabledServers = new Set(
    jsonStringVec(isJsonObject(settings) ? settings.disabledMcpjsonServers : undefined),
  );
  const servers: Record<string, TomlValue> = {};
  for (const [serverName, serverConfig] of Object.entries(mcpServers)) {
    const table = mcpServerTomlTable(serverName, serverConfig, enabledServers, disabledServers);
    if (table) {
      servers[serverName] = table;
    }
  }
  return Object.keys(servers).length === 0 ? {} : { mcp_servers: servers };
}

async function readClaudeMcpServers(
  sourceRoot: string,
  sourceAgentDir: string,
): Promise<Record<string, JsonValue>> {
  const servers: Record<string, JsonValue> = {};
  const projectConfigFile = ".claude.json";
  for (const relativePath of [".mcp.json", projectConfigFile]) {
    const sourceFile = path.join(sourceRoot, relativePath);
    const parsed = await readOptionalJsonObject(sourceFile);
    if (!parsed) {
      continue;
    }
    appendMcpServers(parsed, servers, "overwrite");
    if (relativePath === projectConfigFile && isJsonObject(parsed.projects)) {
      for (const [projectPath, projectConfig] of Object.entries(parsed.projects)) {
        if (await projectPathMatchesSourceRoot(projectPath, sourceRoot)) {
          appendMcpServers(projectConfig, servers, "overwrite");
        }
      }
    }
  }

  const externalAgentRoot = path.dirname(sourceAgentDir);
  if (path.resolve(externalAgentRoot) !== path.resolve(sourceRoot)) {
    const homeProjectConfig = await readOptionalJsonObject(path.join(externalAgentRoot, projectConfigFile));
    if (homeProjectConfig && isJsonObject(homeProjectConfig.projects)) {
      for (const [projectPath, projectConfig] of Object.entries(homeProjectConfig.projects)) {
        if (await projectPathMatchesSourceRoot(projectPath, sourceRoot)) {
          appendMcpServers(projectConfig, servers, "preserve");
        }
      }
    }
  }

  return servers;
}

function appendMcpServers(
  value: JsonValue,
  servers: Record<string, JsonValue>,
  merge: "overwrite" | "preserve",
): void {
  if (!isJsonObject(value) || !isJsonObject(value.mcpServers)) {
    return;
  }
  for (const [serverName, serverConfig] of Object.entries(value.mcpServers)) {
    if (merge === "overwrite" || servers[serverName] === undefined) {
      servers[serverName] = serverConfig;
    }
  }
}

async function projectPathMatchesSourceRoot(projectPath: string, sourceRoot: string): Promise<boolean> {
  if (path.resolve(projectPath) === path.resolve(sourceRoot)) {
    return true;
  }
  try {
    const [projectRealPath, sourceRealPath] = await Promise.all([
      realPath(projectPath),
      realPath(sourceRoot),
    ]);
    return projectRealPath === sourceRealPath;
  } catch {
    return false;
  }
}

async function realPath(value: string): Promise<string> {
  return (await import("node:fs/promises")).realpath(value);
}

function mcpServerTomlTable(
  serverName: string,
  serverConfig: JsonValue,
  enabledServers: string[],
  disabledServers: Set<string>,
): TomlValue | undefined {
  if (!isJsonObject(serverConfig) || mcpServerIsDisabled(serverName, serverConfig, enabledServers, disabledServers)) {
    return undefined;
  }
  const transportType = typeof serverConfig.type === "string" ? serverConfig.type : undefined;
  const table: Record<string, TomlValue> = {};
  const command = jsonString(serverConfig.command);
  if (command !== undefined) {
    if (!(transportType === undefined || transportType === "stdio") || containsEnvPlaceholder(command)) {
      return undefined;
    }
    table.command = command;
    const args = jsonStringVec(serverConfig.args);
    if (args.some(containsEnvPlaceholder)) {
      return undefined;
    }
    if (args.length > 0) {
      table.args = args;
    }
    if (isJsonObject(serverConfig.env) && !appendEnvConfig(table, serverConfig.env)) {
      return undefined;
    }
    return table;
  }

  const url = jsonString(serverConfig.url);
  if (url !== undefined) {
    if (
      !(transportType === undefined || transportType === "http" || transportType === "streamable_http") ||
      containsEnvPlaceholder(url)
    ) {
      return undefined;
    }
    table.url = url;
    if (isJsonObject(serverConfig.headers) && !appendHeaderConfig(table, serverConfig.headers)) {
      return undefined;
    }
    return table;
  }
  return undefined;
}

function mcpServerIsDisabled(
  serverName: string,
  serverConfig: Record<string, JsonValue>,
  enabledServers: string[],
  disabledServers: Set<string>,
): boolean {
  return (
    serverConfig.enabled === false ||
    serverConfig.disabled === true ||
    (enabledServers.length > 0 && !enabledServers.includes(serverName)) ||
    disabledServers.has(serverName)
  );
}

function appendEnvConfig(table: Record<string, TomlValue>, env: Record<string, JsonValue>): boolean {
  const staticEnv: Record<string, TomlValue> = {};
  const envVars: string[] = [];
  for (const [key, value] of Object.entries(env)) {
    const envValue = jsonString(value) ?? JSON.stringify(value);
    if (parseEnvPlaceholder(envValue) === key) {
      envVars.push(key);
    } else if (containsEnvPlaceholder(envValue)) {
      return false;
    } else {
      staticEnv[key] = envValue;
    }
  }
  if (envVars.length > 0) {
    table.env_vars = envVars;
  }
  if (Object.keys(staticEnv).length > 0) {
    table.env = staticEnv;
  }
  return true;
}

function appendHeaderConfig(
  table: Record<string, TomlValue>,
  headers: Record<string, JsonValue>,
): boolean {
  const staticHeaders: Record<string, TomlValue> = {};
  const envHeaders: Record<string, TomlValue> = {};
  for (const [key, value] of Object.entries(headers)) {
    const headerValue = jsonString(value) ?? JSON.stringify(value);
    if (key.toLowerCase() === "authorization" && headerValue.startsWith("Bearer ")) {
      const tokenEnv = parseEnvPlaceholder(headerValue.slice("Bearer ".length));
      if (tokenEnv) {
        table.bearer_token_env_var = tokenEnv;
        continue;
      }
    }
    const envVar = parseEnvPlaceholder(headerValue);
    if (envVar) {
      envHeaders[key] = envVar;
    } else if (containsEnvPlaceholder(headerValue)) {
      return false;
    } else {
      staticHeaders[key] = headerValue;
    }
  }
  if (Object.keys(staticHeaders).length > 0) {
    table.http_headers = staticHeaders;
  }
  if (Object.keys(envHeaders).length > 0) {
    table.env_http_headers = envHeaders;
  }
  return true;
}

async function buildHooksMigration(
  sourceAgentDir: string,
  targetConfigDir: string,
): Promise<Record<string, JsonValue[]>> {
  const settingsFiles = [];
  let disableAllHooks: boolean | undefined;
  for (const settingsName of ["settings.json", "settings.local.json"]) {
    const settings = await readOptionalJsonObject(path.join(sourceAgentDir, settingsName));
    if (!settings) {
      continue;
    }
    if (typeof settings.disableAllHooks === "boolean") {
      disableAllHooks = settings.disableAllHooks;
    }
    settingsFiles.push(settings);
  }
  if (disableAllHooks === true) {
    return {};
  }

  const migration: Record<string, JsonValue[]> = {};
  for (const settings of settingsFiles) {
    appendConvertibleHookGroups(settings, migration, targetConfigDir);
  }
  return migration;
}

function appendConvertibleHookGroups(
  settings: Record<string, JsonValue>,
  hooksPayload: Record<string, JsonValue[]>,
  targetConfigDir: string,
): void {
  if (!isJsonObject(settings.hooks)) {
    return;
  }
  for (const eventName of HOOK_EVENT_NAMES) {
    const groups = settings.hooks[eventName];
    if (!Array.isArray(groups)) {
      continue;
    }
    for (const group of groups) {
      if (!isJsonObject(group) || group.if !== undefined || Object.keys(group).some((key) => key !== "matcher" && key !== "hooks")) {
        continue;
      }
      const hookCommands = [];
      const hooks = group.hooks;
      if (Array.isArray(hooks)) {
        for (const hook of hooks) {
          if (!isJsonObject(hook)) {
            continue;
          }
          const hookType = typeof hook.type === "string" ? hook.type : "command";
          if (
            hookType !== "command" ||
            Object.keys(hook).some(
              (key) => !["type", "command", "timeout", "timeoutSec", "statusMessage", "async"].includes(key),
            ) ||
            hook.async === true ||
            hook.asyncRewake !== undefined ||
            hook.shell !== undefined ||
            hook.once !== undefined ||
            typeof hook.command !== "string" ||
            hook.command.trim().length === 0
          ) {
            continue;
          }
          const payload: Record<string, JsonValue> = {
            type: "command",
            command: rewriteHookCommand(hook.command.trim(), targetConfigDir),
          };
          const timeout = jsonU64(hook.timeout ?? hook.timeoutSec);
          if (timeout !== undefined) {
            payload.timeout = timeout;
          }
          if (typeof hook.statusMessage === "string") {
            payload.statusMessage = rewriteClaudeTerms(hook.statusMessage);
          }
          hookCommands.push(payload);
        }
      }
      if (hookCommands.length === 0) {
        continue;
      }
      const groupPayload: Record<string, JsonValue> = { hooks: hookCommands };
      if (HOOK_EVENT_NAMES_WITH_MATCHERS.has(eventName) && typeof group.matcher === "string") {
        groupPayload.matcher = group.matcher;
      }
      hooksPayload[eventName] ??= [];
      hooksPayload[eventName].push(groupPayload);
    }
  }
}

function rewriteHookCommand(command: string, targetConfigDir: string): string {
  if (looksLikeWindowsHookCommand(command)) {
    return command;
  }
  const sourceHookPattern =
    /(?:"\$\{CLAUDE_PROJECT_DIR\}"\/|'\$\{CLAUDE_PROJECT_DIR\}\/'|\$\{CLAUDE_PROJECT_DIR\}\/|\.\/)?\.claude\/hooks\/([^\s'"{}$;|&<>()]+)/g;
  return command.replace(sourceHookPattern, (_match, suffix: string) => {
    if (!isStaticHookPathSuffix(suffix)) {
      return _match as string;
    }
    return shellSingleQuote(path.join(targetConfigDir, "hooks", suffix));
  });
}

async function copyHookScripts(sourceAgentDir: string, targetConfigDir: string): Promise<void> {
  const source = path.join(sourceAgentDir, "hooks");
  const target = path.join(targetConfigDir, "hooks");
  if (await isDirectory(source)) {
    await copyDirRecursive(source, target, { rewriteSkillMd: false, skipExisting: true });
  }
}

interface SupportedCommandSource {
  sourceFile: string;
  name: string;
  description: string;
  body: string;
  sourceName: string;
}

async function supportedCommandSources(sourceCommands: string): Promise<SupportedCommandSource[]> {
  const files = await collectMarkdownFiles(sourceCommands, true);
  const candidates = [];
  for (const sourceFile of files) {
    const document = parseDocumentContent(await readTextFile(sourceFile));
    const sourceName = commandSourceName(sourceCommands, sourceFile);
    const description = commandSkillDescription(document.frontmatter);
    const name = slugifyName(`${COMMAND_SKILL_PREFIX}-${sourceName}`);
    if (
      path.parse(sourceFile).name === "README" ||
      !description ||
      name.length > MAX_SKILL_NAME_LEN ||
      description.length > MAX_SKILL_DESCRIPTION_LEN ||
      hasUnsupportedCommandTemplateFeatures(document.body)
    ) {
      continue;
    }
    candidates.push({ sourceFile, name, description, body: document.body, sourceName });
  }

  const nameCounts = new Map<string, number>();
  for (const candidate of candidates) {
    nameCounts.set(candidate.name, (nameCounts.get(candidate.name) ?? 0) + 1);
  }
  return candidates.filter((candidate) => nameCounts.get(candidate.name) === 1);
}

async function agentSourceFiles(sourceAgents: string): Promise<string[]> {
  const entries = await readdir(sourceAgents, { withFileTypes: true });
  const files = entries
    .filter((entry) => entry.isFile() && path.extname(entry.name) === ".md" && path.parse(entry.name).name !== "README")
    .map((entry) => path.join(sourceAgents, entry.name));
  files.sort();
  return files;
}

interface AgentMetadata {
  name: string;
  description: string;
  permissionMode?: string | undefined;
  effort?: string | undefined;
  body: string;
}

async function agentMetadataFromFile(sourceFile: string): Promise<AgentMetadata | undefined> {
  const document = parseDocumentContent(await readTextFile(sourceFile));
  const name = document.frontmatter.name?.trim();
  const description = document.frontmatter.description?.trim();
  if (document.frontmatterError || !name || !description || document.body.trim().length === 0) {
    return undefined;
  }
  return {
    name,
    description,
    permissionMode: document.frontmatter.permissionMode,
    effort: document.frontmatter.effort,
    body: document.body,
  };
}

function renderAgentToml(metadata: AgentMetadata): string {
  const document: Record<string, TomlValue> = {
    name: metadata.name,
    description: rewriteClaudeTerms(metadata.description),
    developer_instructions: renderAgentBody(metadata.body),
  };
  const effort = metadata.effort ? mapAgentReasoningEffort(metadata.effort) : undefined;
  if (effort) {
    document.model_reasoning_effort = effort;
  }
  const sandboxMode = metadata.permissionMode ? mapAgentPermissionMode(metadata.permissionMode) : undefined;
  if (sandboxMode) {
    document.sandbox_mode = sandboxMode;
  }
  return `${stringifyToml(document).trimEnd()}\n`;
}

function renderAgentBody(body: string): string {
  const rewritten = rewriteClaudeTerms(body.trim());
  return rewritten.length === 0 ? "No subagent instructions were found." : rewritten;
}

function renderCommandSkill(
  body: string,
  name: string,
  description: string,
  sourceName: string,
): string {
  const rewrittenBody = rewriteClaudeTerms(body.trim());
  const templateBody =
    rewrittenBody.length === 0 ? "No command template body was found." : rewrittenBody;
  return `---\nname: ${yamlString(name)}\ndescription: ${yamlString(
    rewriteClaudeTerms(description),
  )}\n---\n\n# ${name}\n\nUse this skill when the user asks to run the migrated source command \`${sourceName}\`.\n\n## Command Template\n\n${templateBody}\n`;
}

function commandSkillDescription(frontmatter: Record<string, string | undefined>): string | undefined {
  const description = frontmatter.description?.trim();
  return description && description.length > 0 ? description : undefined;
}

function commandSourceName(sourceCommands: string, sourceFile: string): string {
  const relative = path.relative(sourceCommands, sourceFile);
  const withoutExtension = path.join(path.dirname(relative), path.parse(relative).name);
  return withoutExtension
    .split(path.sep)
    .filter((component) => component.length > 0 && component !== ".")
    .join("-");
}

function hasUnsupportedCommandTemplateFeatures(template: string): boolean {
  return (
    template.includes("$ARGUMENTS") ||
    /\$\d/.test(template) ||
    (template.includes("{{") && template.includes("}}")) ||
    template.includes("!`") ||
    template.includes("! `") ||
    template.split(/\s+/).some((token) => token.startsWith("@") && token.length > 1)
  );
}

async function findAgentsMdSource(scope: MigrationScope): Promise<string | undefined> {
  const candidates =
    scope.kind === "project"
      ? [path.join(scope.sourceRoot, EXTERNAL_AGENT_DOC), path.join(scope.sourceAgentDir, EXTERNAL_AGENT_DOC)]
      : [path.join(scope.sourceAgentDir, EXTERNAL_AGENT_DOC)];
  for (const candidate of candidates) {
    if (await isNonEmptyTextFile(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

async function readEffectiveSettings(settingsFile: string): Promise<JsonValue | undefined> {
  const base = await readOptionalJsonObject(settingsFile);
  const local = await readOptionalJsonObject(path.join(path.dirname(settingsFile), "settings.local.json"));
  if (base && local) {
    return mergeJsonSettings(base, local);
  }
  return local ?? base;
}

async function readOptionalJsonObject(filePath: string): Promise<Record<string, JsonValue> | undefined> {
  if (!(await isFile(filePath))) {
    return undefined;
  }
  const raw = await readTextFile(filePath);
  try {
    const parsed = JSON.parse(raw) as JsonValue;
    if (!isJsonObject(parsed)) {
      throw new Error("JSON root must be an object");
    }
    return parsed;
  } catch (error) {
    throw new Error(`failed to parse JSON at ${filePath}: ${formatError(error)}`);
  }
}

async function parseTomlFile(filePath: string): Promise<TomlValue> {
  const raw = await readTextFile(filePath);
  try {
    return parseToml(raw) as TomlValue;
  } catch (error) {
    throw new Error(`failed to parse TOML at ${filePath}: ${formatError(error)}`);
  }
}

async function writeTomlFile(filePath: string, value: TomlValue): Promise<void> {
  await writeTextFile(filePath, `${stringifyToml(value).trimEnd()}\n`);
}

async function writeTextFile(filePath: string, contents: string): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, contents, "utf8");
}

async function readTextFile(filePath: string): Promise<string> {
  return readFile(filePath, "utf8");
}

async function copyDirRecursive(
  source: string,
  target: string,
  options: { rewriteSkillMd: boolean; skipExisting: boolean },
): Promise<void> {
  await mkdir(target, { recursive: true });
  for (const entry of await readdir(source, { withFileTypes: true })) {
    const sourcePath = path.join(source, entry.name);
    const targetPath = path.join(target, entry.name);
    if (entry.isDirectory()) {
      await copyDirRecursive(sourcePath, targetPath, options);
      continue;
    }
    if (!entry.isFile() || (options.skipExisting && (await exists(targetPath)))) {
      continue;
    }
    if (options.rewriteSkillMd && entry.name.toLowerCase() === "skill.md") {
      await writeTextFile(targetPath, rewriteClaudeTerms(await readTextFile(sourcePath)));
    } else {
      await mkdir(path.dirname(targetPath), { recursive: true });
      await copyFile(sourcePath, targetPath);
    }
  }
}

async function collectMarkdownFiles(root: string, recursive: boolean): Promise<string[]> {
  const files: string[] = [];
  await collectMarkdownFilesInto(root, recursive, files);
  files.sort();
  return files;
}

async function collectMarkdownFilesInto(root: string, recursive: boolean, files: string[]): Promise<void> {
  if (!(await isDirectory(root))) {
    return;
  }
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const entryPath = path.join(root, entry.name);
    if (entry.isDirectory() && recursive) {
      await collectMarkdownFilesInto(entryPath, recursive, files);
    } else if (entry.isFile() && path.extname(entry.name) === ".md") {
      files.push(entryPath);
    }
  }
}

function baseAction(
  type: MigrationType,
  scope: MigrationScope,
  source: string,
  target: string,
  status: MigrationStatus,
  reason?: string,
  details?: Record<string, unknown>,
): MigrationAction {
  return {
    type,
    scope: scope.kind,
    ...(scope.cwd ? { cwd: scope.cwd } : {}),
    source,
    target,
    status,
    ...(reason ? { reason } : {}),
    ...(details ? { details } : {}),
  };
}

function preparedSkipped(
  type: MigrationType,
  scope: MigrationScope,
  source: string,
  target: string,
  reason: string,
  details?: Record<string, unknown>,
): PreparedAction {
  const action = baseAction(type, scope, source, target, "skipped", reason, details);
  return {
    action,
    apply: async () => action,
  };
}

function scopeReport(scope: MigrationScope): MigrationScopeReport {
  return {
    scope: scope.kind,
    ...(scope.cwd ? { cwd: scope.cwd } : {}),
    source: scope.sourceAgentDir,
    target: scope.targetConfigDir,
  };
}

function summarizeActions(actions: MigrationAction[]): MigrationReport["summary"] {
  return {
    total: actions.length,
    wouldWrite: actions.filter((action) => action.status === "wouldWrite").length,
    wouldMerge: actions.filter((action) => action.status === "wouldMerge").length,
    written: actions.filter((action) => action.status === "written").length,
    merged: actions.filter((action) => action.status === "merged").length,
    skipped: actions.filter((action) => action.status === "skipped").length,
  };
}

function tomlDetails(value: TomlValue): Record<string, unknown> {
  if (!isTomlObject(value)) {
    return {};
  }
  if (isTomlObject(value.mcp_servers)) {
    return { mcpServers: Object.keys(value.mcp_servers) };
  }
  return { keys: Object.keys(value) };
}

async function isMissingOrEmptyTextFile(filePath: string): Promise<boolean> {
  if (!(await exists(filePath))) {
    return true;
  }
  if (!(await isFile(filePath))) {
    return false;
  }
  return (await readTextFile(filePath)).trim().length === 0;
}

async function isNonEmptyTextFile(filePath: string): Promise<boolean> {
  return (await isFile(filePath)) && (await readTextFile(filePath)).trim().length > 0;
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await access(filePath, fsConstants.F_OK);
    return true;
  } catch {
    return false;
  }
}

async function isFile(filePath: string): Promise<boolean> {
  try {
    return (await stat(filePath)).isFile();
  } catch {
    return false;
  }
}

async function isDirectory(filePath: string): Promise<boolean> {
  try {
    return (await stat(filePath)).isDirectory();
  } catch {
    return false;
  }
}

function isJsonObject(value: JsonValue | undefined): value is Record<string, JsonValue> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isTomlObject(value: TomlValue | undefined): value is Record<string, TomlValue> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isEmptyTable(value: TomlValue): boolean {
  return isTomlObject(value) && Object.keys(value).length === 0;
}

function jsonEnvValueToString(value: JsonValue): string | undefined {
  if (typeof value === "string" || typeof value === "boolean" || typeof value === "number") {
    return String(value);
  }
  return undefined;
}

function jsonString(value: JsonValue | undefined): string | undefined {
  if (value === null || value === undefined || Array.isArray(value) || isJsonObject(value)) {
    return undefined;
  }
  return String(value);
}

function jsonStringVec(value: JsonValue | undefined): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((item) => {
      const stringValue = jsonString(item);
      return stringValue === undefined ? [] : [stringValue];
    });
  }
  const stringValue = jsonString(value);
  return stringValue === undefined ? [] : [stringValue];
}

function jsonU64(value: JsonValue | undefined): number | undefined {
  if (typeof value === "boolean" || value === null || value === undefined) {
    return undefined;
  }
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

function parseEnvPlaceholder(value: string): string | undefined {
  const match = /^\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-[^}]*)?\}$/.exec(value);
  return match?.[1];
}

function containsEnvPlaceholder(value: string): boolean {
  return value.includes("${");
}

function yamlString(value: string): string {
  return `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

function mapAgentReasoningEffort(effort: string): string | undefined {
  const mapped = effort === "max" ? "xhigh" : effort;
  return ["none", "minimal", "low", "medium", "high", "xhigh"].includes(mapped) ? mapped : undefined;
}

function mapAgentPermissionMode(permissionMode: string): string | undefined {
  if (permissionMode === "acceptEdits") {
    return "workspace-write";
  }
  if (permissionMode === "readOnly") {
    return "read-only";
  }
  return undefined;
}

function isStaticHookPathSuffix(suffix: string): boolean {
  return !suffix.includes("${") && !suffix.includes("{") && !suffix.includes("}") && !suffix.includes("\\");
}

function looksLikeWindowsHookCommand(command: string): boolean {
  return /(^|[A-Za-z]:|%)\\/.test(command) || command.includes("%CLAUDE_PROJECT_DIR%");
}

function shellSingleQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

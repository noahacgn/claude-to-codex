import { parse as parseYaml } from "yaml";

export interface ParsedDocument {
  frontmatter: Record<string, string | undefined>;
  body: string;
  frontmatterError?: string;
}

const CLAUDE_DOC_FILE = "claude.md";
const CLAUDE_TERM_VARIANTS = [
  "claude code",
  "claude-code",
  "claude_code",
  "claudecode",
  "claude",
];

export function slugifyName(value: string): string {
  let slug = "";
  let lastWasDash = false;
  for (const ch of value) {
    if (isAsciiAlphaNumeric(ch)) {
      slug += ch.toLowerCase();
      lastWasDash = false;
    } else if (!lastWasDash) {
      slug += "-";
      lastWasDash = true;
    }
  }

  const trimmed = slug.replace(/^-+|-+$/g, "");
  return trimmed.length === 0 ? "migrated" : trimmed;
}

export function rewriteClaudeTerms(content: string): string {
  let rewritten = replaceCaseInsensitiveWithBoundaries(content, CLAUDE_DOC_FILE, "AGENTS.md");
  for (const term of CLAUDE_TERM_VARIANTS) {
    rewritten = replaceCaseInsensitiveWithBoundaries(rewritten, term, "Codex");
  }
  return rewritten;
}

export function parseDocumentContent(content: string): ParsedDocument {
  if (!content.startsWith("---")) {
    return { frontmatter: {}, body: content };
  }

  const rest = content.slice(3);
  const end = frontmatterEnd(rest);
  if (!end) {
    return { frontmatter: {}, body: content };
  }

  const [frontmatterEndIndex, bodyStartIndex] = end;
  const rawFrontmatter = rest.slice(0, frontmatterEndIndex);
  const body = rest.slice(bodyStartIndex);
  try {
    const parsed = parseYaml(rawFrontmatter) as unknown;
    if (!isRecord(parsed)) {
      return { frontmatter: {}, body };
    }
    const frontmatter: Record<string, string | undefined> = {};
    for (const [key, value] of Object.entries(parsed)) {
      frontmatter[key] = scalarFrontmatterValue(value);
    }
    return { frontmatter, body };
  } catch (error) {
    return {
      frontmatter: {},
      body,
      frontmatterError: error instanceof Error ? error.message : String(error),
    };
  }
}

function frontmatterEnd(rest: string): [number, number] | undefined {
  for (const delimiter of ["\n---\n", "\n---\r\n", "\r\n---\n", "\r\n---\r\n"]) {
    const position = rest.indexOf(delimiter);
    if (position !== -1) {
      return [position, position + delimiter.length];
    }
  }
  if (rest.endsWith("\n---") || rest.endsWith("\r\n---")) {
    const delimiterStart = rest.endsWith("\r\n---") ? rest.length - 5 : rest.length - 4;
    return [delimiterStart, rest.length];
  }
  return undefined;
}

function scalarFrontmatterValue(value: unknown): string | undefined {
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return undefined;
}

function replaceCaseInsensitiveWithBoundaries(
  input: string,
  needle: string,
  replacement: string,
): string {
  const needleLower = needle.toLowerCase();
  if (needleLower.length === 0) {
    return input;
  }

  const haystackLower = input.toLowerCase();
  let output = "";
  let lastEmitted = 0;
  let searchStart = 0;

  while (searchStart <= input.length) {
    const relativePosition = haystackLower.slice(searchStart).indexOf(needleLower);
    if (relativePosition === -1) {
      break;
    }
    const start = searchStart + relativePosition;
    const end = start + needleLower.length;
    const boundaryBefore = start === 0 || !isWordChar(input[start - 1]);
    const boundaryAfter = end === input.length || !isWordChar(input[end]);

    if (boundaryBefore && boundaryAfter) {
      output += input.slice(lastEmitted, start);
      output += replacement;
      lastEmitted = end;
    }

    searchStart = start + 1;
  }

  if (lastEmitted === 0) {
    return input;
  }
  return output + input.slice(lastEmitted);
}

function isAsciiAlphaNumeric(ch: string): boolean {
  return /^[A-Za-z0-9]$/.test(ch);
}

function isWordChar(ch: string | undefined): boolean {
  return ch !== undefined && /^[A-Za-z0-9_]$/.test(ch);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

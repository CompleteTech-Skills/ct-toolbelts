import type { AgentId } from "./adapter-contract.ts";

export type LeftoverInput = {
  agent: AgentId;
  configs: readonly { path: string; format: "json" | "toml"; text: string }[];
  folders: readonly { path: string; entries: readonly string[] }[];
  copiedSkills: readonly string[];
};

export type Leftover = {
  kind: "server-entry" | "permission" | "skill-copy";
  path: string;
  name: string;
};

const SERVER_NAME = "ct-toolbelts";
const TOML_ROOT_KEY = "mcp_servers";
const PERMISSION_LIST_KEYS = ["allow", "ask", "deny"] as const;
const PERMISSION_PREFIXES = [
  "mcp__ct-toolbelts__",
  "mcp__plugin_ct-toolbelts_ct-toolbelts__",
] as const;
const PERMISSION_SERVER_NAMES = [
  "mcp__ct-toolbelts",
  "mcp__plugin_ct-toolbelts_ct-toolbelts",
] as const;

type MultilineDelimiter = '"""' | "'''";

function compareText(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function addUnique(
  seen: Set<string>,
  leftovers: Leftover[],
  entry: Leftover,
): void {
  const key = `${entry.path}\0${entry.kind}\0${entry.name}`;
  if (seen.has(key)) return;
  seen.add(key);
  leftovers.push(entry);
}

function scanJsonValue(
  value: unknown,
  path: string,
  seen: Set<string>,
  leftovers: Leftover[],
): void {
  if (Array.isArray(value)) {
    for (const item of value) {
      scanJsonValue(item, path, seen, leftovers);
    }
    return;
  }
  if (!isPlainObject(value)) return;

  if (Object.hasOwn(value, "mcpServers")) {
    const servers = value["mcpServers"];
    if (isPlainObject(servers) && Object.hasOwn(servers, SERVER_NAME)) {
      addUnique(seen, leftovers, {
        kind: "server-entry",
        path,
        name: SERVER_NAME,
      });
    }
  }

  if (Object.hasOwn(value, "permissions")) {
    const permissions = value["permissions"];
    if (isPlainObject(permissions)) {
      for (const listKey of PERMISSION_LIST_KEYS) {
        if (!Object.hasOwn(permissions, listKey)) continue;
        const list = permissions[listKey];
        if (!Array.isArray(list)) continue;
        for (const item of list) {
          if (typeof item !== "string") continue;
          if (
            PERMISSION_SERVER_NAMES.includes(
              item as (typeof PERMISSION_SERVER_NAMES)[number],
            ) ||
            PERMISSION_PREFIXES.some((prefix) => item.startsWith(prefix))
          ) {
            addUnique(seen, leftovers, {
              kind: "permission",
              path,
              name: item,
            });
          }
        }
      }
    }
  }

  for (const key of Object.keys(value)) {
    scanJsonValue(value[key], path, seen, leftovers);
  }
}

function skipWhitespace(line: string, index: number): number {
  let i = index;
  while (i < line.length && (line[i] === " " || line[i] === "\t")) {
    i += 1;
  }
  return i;
}

function parseQuotedKey(
  line: string,
  start: number,
  quote: '"' | "'",
): { value: string; next: number } | null {
  let i = start + 1;
  let value = "";
  while (i < line.length) {
    const ch = line[i];
    if (quote === '"' && ch === "\\") {
      if (i + 1 >= line.length) return null;
      const escaped = line[i + 1];
      if (escaped === '"' || escaped === "\\") {
        value += escaped;
      } else {
        value += `\\${escaped}`;
      }
      i += 2;
      continue;
    }
    if (ch === quote) {
      return { value, next: i + 1 };
    }
    value += ch;
    i += 1;
  }
  return null;
}

function parseBareKey(
  line: string,
  start: number,
): { value: string; next: number } | null {
  let i = start;
  while (i < line.length && /[A-Za-z0-9_-]/.test(line[i] ?? "")) {
    i += 1;
  }
  if (i === start) return null;
  return { value: line.slice(start, i), next: i };
}

function parseTomlTableHeader(line: string): string[] | null {
  let i = skipWhitespace(line, 0);
  if (line[i] !== "[") return null;

  const isArrayTable = line[i + 1] === "[";
  i += isArrayTable ? 2 : 1;

  const segments: string[] = [];
  while (i < line.length) {
    i = skipWhitespace(line, i);
    const ch = line[i];
    let parsed: { value: string; next: number } | null;
    if (ch === '"' || ch === "'") {
      parsed = parseQuotedKey(line, i, ch);
    } else {
      parsed = parseBareKey(line, i);
    }
    if (parsed === null) return null;
    segments.push(parsed.value);
    i = skipWhitespace(line, parsed.next);

    if (line[i] === ".") {
      i += 1;
      continue;
    }
    if (line[i] === "]") {
      if (isArrayTable) {
        if (line[i + 1] !== "]") return null;
        i += 2;
      } else {
        i += 1;
      }
      i = skipWhitespace(line, i);
      if (i === line.length || line[i] === "#") {
        return segments;
      }
      return null;
    }
    return null;
  }
  return null;
}

function updateMultilineState(
  line: string,
  current: MultilineDelimiter | null,
): MultilineDelimiter | null {
  let state = current;
  let i = 0;

  while (i < line.length) {
    if (state !== null) {
      if (state === '"""' && line[i] === "\\") {
        i += 2;
        continue;
      }
      if (line.startsWith(state, i)) {
        i += 3;
        state = null;
        continue;
      }
      i += 1;
      continue;
    }

    const ch = line[i];
    if (ch === "#") {
      break;
    }
    if (line.startsWith('"""', i)) {
      state = '"""';
      i += 3;
      continue;
    }
    if (line.startsWith("'''", i)) {
      state = "'''";
      i += 3;
      continue;
    }
    if (ch === '"') {
      i += 1;
      while (i < line.length) {
        if (line[i] === "\\") {
          i += 2;
          continue;
        }
        if (line[i] === '"') {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (ch === "'") {
      i += 1;
      while (i < line.length) {
        if (line[i] === "'") {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    i += 1;
  }

  return state;
}

function parseTomlAssignmentKey(line: string): string[] | null {
  let i = skipWhitespace(line, 0);
  const segments: string[] = [];
  while (i < line.length) {
    i = skipWhitespace(line, i);
    const ch = line[i];
    let parsed: { value: string; next: number } | null;
    if (ch === '"' || ch === "'") {
      parsed = parseQuotedKey(line, i, ch);
    } else {
      parsed = parseBareKey(line, i);
    }
    if (parsed === null) return null;
    segments.push(parsed.value);
    i = skipWhitespace(line, parsed.next);
    if (line[i] === ".") {
      i += 1;
      continue;
    }
    if (line[i] === "=") return segments;
    return null;
  }
  return null;
}

function hasInlineServerKey(line: string): boolean {
  const start = line.indexOf("=");
  if (start < 0) return false;
  let i = start + 1;
  let quoted: '"' | "'" | null = null;
  let tableDepth = 0;
  let arrayDepth = 0;
  let expectsKey = false;
  while (i < line.length) {
    const ch = line[i];
    if (quoted !== null) {
      if (quoted === '"' && ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === quoted) quoted = null;
      i += 1;
      continue;
    }
    if (ch === "#") return false;
    if (ch === '"' || ch === "'") {
      if (expectsKey && tableDepth === 1 && arrayDepth === 0) {
        const parsed = parseQuotedKey(line, i, ch);
        if (parsed === null) return false;
        const next = skipWhitespace(line, parsed.next);
        if (
          parsed.value === SERVER_NAME &&
          (line[next] === "=" || line[next] === ".")
        )
          return true;
        i = parsed.next;
        expectsKey = false;
        continue;
      }
      quoted = ch;
    } else if (ch === "{") {
      tableDepth += 1;
      if (tableDepth === 1) expectsKey = true;
    } else if (ch === "}") {
      tableDepth -= 1;
      if (tableDepth <= 0) return false;
      expectsKey = false;
    } else if (ch === "[") {
      arrayDepth += 1;
    } else if (ch === "]") {
      arrayDepth = Math.max(0, arrayDepth - 1);
    } else if (expectsKey && tableDepth === 1 && arrayDepth === 0) {
      const parsed = parseBareKey(line, i);
      if (parsed !== null) {
        const next = skipWhitespace(line, parsed.next);
        if (
          parsed.value === SERVER_NAME &&
          (line[next] === "=" || line[next] === ".")
        )
          return true;
        i = parsed.next;
        expectsKey = false;
        continue;
      }
    } else if (ch === "," && tableDepth === 1 && arrayDepth === 0) {
      expectsKey = true;
    } else if (ch === "=" && tableDepth === 1 && arrayDepth === 0) {
      expectsKey = false;
    }
    i += 1;
  }
  return false;
}

function hasTomlServerEntry(text: string): boolean {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  let multiline: MultilineDelimiter | null = null;
  let table: string[] = [];

  for (const line of lines) {
    if (multiline === null) {
      const segments = parseTomlTableHeader(line);
      if (segments !== null) {
        table = segments;
        if (
          segments.length >= 2 &&
          segments[0] === TOML_ROOT_KEY &&
          segments[1] === SERVER_NAME
        )
          return true;
      } else {
        const key = parseTomlAssignmentKey(line);
        if (key !== null) {
          const fullKey = [...table, ...key];
          if (
            fullKey.length >= 2 &&
            fullKey[0] === TOML_ROOT_KEY &&
            fullKey[1] === SERVER_NAME
          )
            return true;
          if (
            fullKey.length === 1 &&
            fullKey[0] === TOML_ROOT_KEY &&
            hasInlineServerKey(line)
          )
            return true;
        }
      }
    }
    multiline = updateMultilineState(line, multiline);
  }

  return false;
}

export function findLeftovers(input: LeftoverInput): {
  leftovers: Leftover[];
  unchecked: { path: string; reason: string }[];
} {
  const leftovers: Leftover[] = [];
  const unchecked: { path: string; reason: string }[] = [];
  const seen = new Set<string>();

  for (const config of input.configs) {
    if (config.format === "json") {
      let parsed: unknown;
      try {
        parsed = JSON.parse(config.text);
      } catch {
        unchecked.push({ path: config.path, reason: "invalid-json" });
        continue;
      }
      scanJsonValue(parsed, config.path, seen, leftovers);
    } else {
      if (hasTomlServerEntry(config.text)) {
        addUnique(seen, leftovers, {
          kind: "server-entry",
          path: config.path,
          name: SERVER_NAME,
        });
      }
    }
  }

  const copied = new Set(input.copiedSkills);
  for (const folder of input.folders) {
    for (const entry of folder.entries) {
      if (copied.has(entry)) {
        addUnique(seen, leftovers, {
          kind: "skill-copy",
          path: folder.path,
          name: entry,
        });
      }
    }
  }

  leftovers.sort(
    (a, b) =>
      compareText(a.path, b.path) ||
      compareText(a.kind, b.kind) ||
      compareText(a.name, b.name),
  );
  unchecked.sort(
    (a, b) => compareText(a.path, b.path) || compareText(a.reason, b.reason),
  );

  return { leftovers, unchecked };
}

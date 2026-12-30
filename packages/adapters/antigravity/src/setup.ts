export type ServerCommand = { command: string; args: readonly string[] };

export type ConfigPlan =
  | { status: "change"; before: string | null; after: string; summary: string }
  | { status: "unchanged" }
  | { status: "refused"; reason: string };

const SERVER_KEY = "ct-toolbelts";
const SERVERS_KEY = "mcpServers";

const ADD_SUMMARY =
  "Add ct-toolbelts to mcp_config.json. The search tool becomes always visible and costs about 280 tokens.";
const REMOVE_SUMMARY =
  "Remove ct-toolbelts from mcp_config.json. The search tool is no longer always visible, saving about 280 tokens.";

type ParsedConfig =
  { ok: true; root: Record<string, unknown> } | { ok: false; reason: string };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function skipWhitespace(text: string, index: number): number {
  let i = index;
  while (i < text.length) {
    const ch = text[i];
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      i += 1;
    } else {
      break;
    }
  }
  return i;
}

function scanStringEnd(text: string, start: number): number {
  let i = start + 1;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === '"') {
      return i + 1;
    }
    i += 1;
  }
  return text.length;
}

function readJsonString(
  text: string,
  start: number,
): { value: string; next: number } {
  const end = scanStringEnd(text, start);
  const value: unknown = JSON.parse(text.slice(start, end));
  return { value: String(value), next: end };
}

function skipJsonValue(text: string, start: number): number {
  const ch = text[start];
  if (ch === '"') {
    return scanStringEnd(text, start);
  }
  if (ch === "{" || ch === "[") {
    let depth = 0;
    let i = start;
    while (i < text.length) {
      const current = text[i];
      if (current === '"') {
        i = scanStringEnd(text, i);
        continue;
      }
      if (current === "{" || current === "[") {
        depth += 1;
      } else if (current === "}" || current === "]") {
        depth -= 1;
        if (depth === 0) {
          return i + 1;
        }
      }
      i += 1;
    }
    return text.length;
  }
  let i = start;
  while (i < text.length) {
    const current = text[i];
    if (
      current === " " ||
      current === "\t" ||
      current === "\n" ||
      current === "\r" ||
      current === "," ||
      current === "}" ||
      current === "]"
    ) {
      break;
    }
    i += 1;
  }
  return i;
}

function hasUnsafeJsonNumber(text: string): boolean {
  let i = 0;
  while (i < text.length) {
    if (text[i] === '"') {
      i = scanStringEnd(text, i);
      continue;
    }
    if (text[i] === "-" || (text[i] >= "0" && text[i] <= "9")) {
      const start = i;
      while (i < text.length && /[0-9eE+.-]/.test(text[i])) i += 1;
      const token = text.slice(start, i);
      const value = Number(token);
      const hasNonZeroDigit = /[1-9]/.test(token);
      if (
        !Number.isFinite(value) ||
        (Number.isInteger(value) && !Number.isSafeInteger(value)) ||
        (value === 0 && hasNonZeroDigit)
      ) {
        return true;
      }
      continue;
    }
    i += 1;
  }
  return false;
}

function checkObjectDuplicateKeys(
  text: string,
  start: number,
): { hasDuplicate: boolean; next: number } {
  const seen = new Set<string>();
  let hasDuplicate = false;
  let i = skipWhitespace(text, start + 1);
  while (i < text.length && text[i] !== "}") {
    const keyResult = readJsonString(text, i);
    if (seen.has(keyResult.value)) {
      hasDuplicate = true;
    } else {
      seen.add(keyResult.value);
    }
    i = skipWhitespace(text, keyResult.next);
    if (text[i] === ":") {
      i = skipWhitespace(text, i + 1);
    }
    i = skipJsonValue(text, i);
    i = skipWhitespace(text, i);
    if (text[i] === ",") {
      i = skipWhitespace(text, i + 1);
    }
  }
  return { hasDuplicate, next: i + 1 };
}

function findDuplicateLocation(text: string): "root" | "mcpServers" | null {
  const start = skipWhitespace(text, 0);
  if (text[start] !== "{") {
    return null;
  }
  const seenRoot = new Set<string>();
  let i = skipWhitespace(text, start + 1);
  while (i < text.length && text[i] !== "}") {
    const keyResult = readJsonString(text, i);
    if (seenRoot.has(keyResult.value)) {
      return "root";
    }
    seenRoot.add(keyResult.value);
    i = skipWhitespace(text, keyResult.next);
    if (text[i] === ":") {
      i = skipWhitespace(text, i + 1);
    }
    if (keyResult.value === SERVERS_KEY && text[i] === "{") {
      const nested = checkObjectDuplicateKeys(text, i);
      if (nested.hasDuplicate) {
        return "mcpServers";
      }
      i = nested.next;
    } else {
      i = skipJsonValue(text, i);
    }
    i = skipWhitespace(text, i);
    if (text[i] === ",") {
      i = skipWhitespace(text, i + 1);
    }
  }
  return null;
}

function parseConfig(text: string): ParsedConfig {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, reason: "Invalid JSON in mcp_config.json." };
  }
  if (!isPlainObject(parsed)) {
    return { ok: false, reason: "Root of mcp_config.json must be an object." };
  }
  if (hasUnsafeJsonNumber(text)) {
    return {
      ok: false,
      reason:
        "A number in mcp_config.json cannot be preserved safely by this planner.",
    };
  }
  const duplicate = findDuplicateLocation(text);
  if (duplicate === "root") {
    return {
      ok: false,
      reason: "Duplicate key at the root of mcp_config.json.",
    };
  }
  if (duplicate === "mcpServers") {
    return {
      ok: false,
      reason: "Duplicate key in mcpServers of mcp_config.json.",
    };
  }
  if (
    Object.hasOwn(parsed, SERVERS_KEY) &&
    !isPlainObject(parsed[SERVERS_KEY])
  ) {
    return {
      ok: false,
      reason: "mcpServers in mcp_config.json must be an object.",
    };
  }
  return { ok: true, root: parsed };
}

function isValidServerCommand(server: ServerCommand): boolean {
  return (
    isPlainObject(server) &&
    typeof server.command === "string" &&
    Array.isArray(server.args) &&
    server.args.every((arg) => typeof arg === "string")
  );
}

function sameArgs(left: unknown, right: readonly string[]): boolean {
  if (!Array.isArray(left) || left.length !== right.length) {
    return false;
  }
  return left.every((item, index) => item === right[index]);
}

function buildEntry(server: ServerCommand): Record<string, unknown> {
  return {
    command: server.command,
    args: [...server.args],
    tools: {
      search: {
        eager: true,
      },
    },
  };
}

function isExpectedEntry(
  entry: Record<string, unknown>,
  server: ServerCommand,
): boolean {
  const entryKeys = Object.keys(entry);
  if (
    entryKeys.length !== 3 ||
    !Object.hasOwn(entry, "command") ||
    !Object.hasOwn(entry, "args") ||
    !Object.hasOwn(entry, "tools")
  ) {
    return false;
  }
  if (entry.command !== server.command || !sameArgs(entry.args, server.args)) {
    return false;
  }
  if (!isPlainObject(entry.tools)) {
    return false;
  }
  const toolKeys = Object.keys(entry.tools);
  if (toolKeys.length !== 1 || !Object.hasOwn(entry.tools, "search")) {
    return false;
  }
  const search = entry.tools.search;
  if (!isPlainObject(search)) {
    return false;
  }
  const searchKeys = Object.keys(search);
  return searchKeys.length === 1 && search.eager === true;
}

function collectKeyOrder(
  text: string,
  root: Record<string, unknown>,
): WeakMap<object, string[]> {
  const orders = new WeakMap<object, string[]>();
  const visit = (start: number, value: unknown): number => {
    const i = skipWhitespace(text, start);
    if (Array.isArray(value) && text[i] === "[") {
      let cursor = skipWhitespace(text, i + 1);
      for (const item of value) {
        cursor = visit(cursor, item);
        cursor = skipWhitespace(text, cursor);
        if (text[cursor] === ",") cursor = skipWhitespace(text, cursor + 1);
      }
      return cursor + 1;
    }
    if (isPlainObject(value) && text[i] === "{") {
      const keys: string[] = [];
      const seen = new Set<string>();
      let cursor = skipWhitespace(text, i + 1);
      while (cursor < text.length && text[cursor] !== "}") {
        const key = readJsonString(text, cursor);
        if (!seen.has(key.value)) {
          keys.push(key.value);
          seen.add(key.value);
        }
        cursor = skipWhitespace(text, key.next);
        cursor = skipWhitespace(text, cursor + 1);
        cursor = visit(cursor, value[key.value]);
        cursor = skipWhitespace(text, cursor);
        if (text[cursor] === ",") cursor = skipWhitespace(text, cursor + 1);
      }
      orders.set(value, keys);
      return cursor + 1;
    }
    return skipJsonValue(text, i);
  };
  visit(0, root);
  return orders;
}

function formatConfig(
  root: Record<string, unknown>,
  orders?: WeakMap<object, string[]>,
): string {
  const format = (value: unknown, depth: number): string => {
    if (Array.isArray(value)) {
      if (value.length === 0) return "[]";
      const pad = "  ".repeat(depth + 1);
      return `[\n${value.map((item) => `${pad}${format(item, depth + 1)}`).join(",\n")}\n${"  ".repeat(depth)}]`;
    }
    if (isPlainObject(value)) {
      const keys = (orders?.get(value) ?? Object.keys(value)).filter((key) =>
        Object.hasOwn(value, key),
      );
      for (const key of Object.keys(value)) {
        if (!keys.includes(key)) keys.push(key);
      }
      if (keys.length === 0) return "{}";
      const pad = "  ".repeat(depth + 1);
      return `{\n${keys
        .map(
          (key) =>
            `${pad}${JSON.stringify(key)}: ${format(value[key], depth + 1)}`,
        )
        .join(",\n")}\n${"  ".repeat(depth)}}`;
    }
    return JSON.stringify(value);
  };
  return `${format(root, 0)}\n`;
}

function enableEagerSearch(entry: Record<string, unknown>): boolean {
  if (Object.hasOwn(entry, "tools") && !isPlainObject(entry.tools)) {
    return false;
  }
  const tools = Object.hasOwn(entry, "tools")
    ? (entry.tools as Record<string, unknown>)
    : {};
  if (Object.hasOwn(tools, "search") && !isPlainObject(tools.search)) {
    return false;
  }
  const search = Object.hasOwn(tools, "search")
    ? (tools.search as Record<string, unknown>)
    : {};
  search.eager = true;
  tools.search = search;
  entry.tools = tools;
  return true;
}

export function planAddServer(
  text: string | null,
  server: ServerCommand,
): ConfigPlan {
  if (!isValidServerCommand(server)) {
    return {
      status: "refused",
      reason: "Server command must have a string command and string args.",
    };
  }

  let root: Record<string, unknown>;
  let orders: WeakMap<object, string[]> | undefined;
  if (text === null) {
    root = {};
  } else {
    const parsed = parseConfig(text);
    if (!parsed.ok) {
      return { status: "refused", reason: parsed.reason };
    }
    root = parsed.root;
    orders = collectKeyOrder(text, root);
  }

  const servers: Record<string, unknown> = Object.hasOwn(root, SERVERS_KEY)
    ? (root[SERVERS_KEY] as Record<string, unknown>)
    : {};

  if (Object.hasOwn(servers, SERVER_KEY)) {
    const existing = servers[SERVER_KEY];
    if (!isPlainObject(existing)) {
      return {
        status: "refused",
        reason:
          "An existing ct-toolbelts entry is not an object; a person must decide how to update it.",
      };
    }
    if (
      existing.command !== server.command ||
      !sameArgs(existing.args, server.args)
    ) {
      return {
        status: "refused",
        reason:
          "An existing ct-toolbelts entry has a different command or args; a person must decide how to update it.",
      };
    }
    if (isExpectedEntry(existing, server)) {
      return { status: "unchanged" };
    }
    if (!enableEagerSearch(existing)) {
      return {
        status: "refused",
        reason:
          "An existing ct-toolbelts entry has incompatible tool settings; a person must decide how to update it.",
      };
    }
    return {
      status: "change",
      before: text,
      after: formatConfig(root, orders),
      summary: ADD_SUMMARY,
    };
  }

  servers[SERVER_KEY] = buildEntry(server);
  if (!Object.hasOwn(root, SERVERS_KEY)) {
    root[SERVERS_KEY] = servers;
  }

  return {
    status: "change",
    before: text,
    after: formatConfig(root, orders),
    summary: ADD_SUMMARY,
  };
}

export function planRemoveServer(text: string | null): ConfigPlan {
  if (text === null) {
    return { status: "unchanged" };
  }

  const parsed = parseConfig(text);
  if (!parsed.ok) {
    return { status: "refused", reason: parsed.reason };
  }

  const root = parsed.root;
  const orders = collectKeyOrder(text, root);
  if (!Object.hasOwn(root, SERVERS_KEY)) {
    return { status: "unchanged" };
  }

  const servers = root[SERVERS_KEY] as Record<string, unknown>;
  if (!Object.hasOwn(servers, SERVER_KEY)) {
    return { status: "unchanged" };
  }

  delete servers[SERVER_KEY];

  return {
    status: "change",
    before: text,
    after: formatConfig(root, orders),
    summary: REMOVE_SUMMARY,
  };
}

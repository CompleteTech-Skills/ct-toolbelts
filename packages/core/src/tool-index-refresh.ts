import { checkIndexEntry, type IndexEntry } from "./index-entry.ts";
import type { LocalIndex } from "./local-index.ts";

/** A previously supplied tool description for one server. */
export type SuppliedToolDescription = {
  name: string;
  description?: string;
  fingerprint?: string;
};

/**
 * Result of reading a server's tool inventory.
 *
 * Use `"complete"` (including `tools: []`) only when the full inventory was
 * supplied. Use `"unavailable"` when the inventory could not be obtained so
 * existing indexed entries are preserved.
 */
export type ServerToolInventory =
  | {
      status: "complete";
      tools: readonly SuppliedToolDescription[];
    }
  | {
      status: "unavailable";
      reason?: string;
    };

/** Inputs required to refresh one server's tool entries in the local index. */
export type RefreshServerToolIndexOptions = {
  index: LocalIndex;
  server: string;
  inventory: ServerToolInventory;
  mayBeSaved: boolean;
};

/** Outcome of refreshing one server's tool entries. */
export type RefreshServerToolIndexResult =
  | {
      status: "refreshed";
      scope: string;
      entries: IndexEntry[];
    }
  | {
      status: "preserved";
      scope: string;
      reason?: string;
    };

function requirePlainObject(
  value: unknown,
  field: string,
): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${field} must be an object`);
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError(`${field} must be a plain object`);
  }
  return value as Record<string, unknown>;
}

function requireNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TypeError(`${field} must be a non-empty string`);
  }
  return value;
}

/** Stable local-index scope key for one server's tool descriptions. */
export function toolIndexScope(server: string): string {
  const checked = requireNonEmptyString(server, "server");
  return `server-tools:${JSON.stringify(checked)}`;
}

/** Stable server-qualified local-index entry ID for one tool. */
export function toolEntryId(server: string, toolName: string): string {
  const checkedServer = requireNonEmptyString(server, "server");
  const checkedName = requireNonEmptyString(toolName, "tool.name");
  return `tool:${JSON.stringify([checkedServer, checkedName])}`;
}

function buildToolEntry(
  server: string,
  tool: unknown,
  mayBeSaved: boolean,
  position: number,
): IndexEntry {
  const record = requirePlainObject(tool, `inventory.tools[${position}]`);
  const name = requireNonEmptyString(
    record.name,
    `inventory.tools[${position}].name`,
  );

  const entry: IndexEntry = {
    id: toolEntryId(server, name),
    name,
    kind: { value: "tool", origin: "stated" },
    sources: { value: [server], origin: "stated" },
    private: true,
    mayBeSaved,
  };

  if (record.description !== undefined) {
    if (typeof record.description !== "string") {
      throw new TypeError(
        `inventory.tools[${position}].description must be a string`,
      );
    }
    entry.description = record.description;
  }

  if (record.fingerprint !== undefined) {
    entry.version = requireNonEmptyString(
      record.fingerprint,
      `inventory.tools[${position}].fingerprint`,
    );
  }

  return checkIndexEntry(entry);
}

/**
 * Refresh the local index entries for one server using previously supplied
 * tool descriptions. Never connects to servers or executes tools.
 */
export async function refreshServerToolIndex(
  options: RefreshServerToolIndexOptions,
): Promise<RefreshServerToolIndexResult> {
  const input = requirePlainObject(options, "options");
  const server = requireNonEmptyString(input.server, "server");

  if (
    !Object.hasOwn(input, "mayBeSaved") ||
    typeof input.mayBeSaved !== "boolean"
  ) {
    throw new TypeError("mayBeSaved must be an explicit boolean");
  }
  const mayBeSaved = input.mayBeSaved;

  if (
    input.index === null ||
    typeof input.index !== "object" ||
    typeof (input.index as { replaceScope?: unknown }).replaceScope !==
      "function"
  ) {
    throw new TypeError("index must provide a replaceScope method");
  }
  const index = input.index as LocalIndex;

  const inventory = requirePlainObject(input.inventory, "inventory");
  const scope = toolIndexScope(server);

  if (inventory.status === "unavailable") {
    if (
      inventory.reason !== undefined &&
      typeof inventory.reason !== "string"
    ) {
      throw new TypeError("inventory.reason must be a string");
    }
    return inventory.reason === undefined
      ? { status: "preserved", scope }
      : { status: "preserved", scope, reason: inventory.reason };
  }

  if (inventory.status !== "complete") {
    throw new TypeError('inventory.status must be "complete" or "unavailable"');
  }

  if (!Array.isArray(inventory.tools)) {
    throw new TypeError("inventory.tools must be an array");
  }

  const entries: IndexEntry[] = [];
  const seenIds = new Set<string>();
  for (let i = 0; i < inventory.tools.length; i += 1) {
    if (!Object.hasOwn(inventory.tools, i)) {
      throw new TypeError(`inventory.tools[${i}] is missing`);
    }
    const entry = buildToolEntry(server, inventory.tools[i], mayBeSaved, i);
    if (seenIds.has(entry.id)) {
      throw new TypeError(
        `duplicate tool name "${entry.name}" for server "${server}"`,
      );
    }
    seenIds.add(entry.id);
    entries.push(entry);
  }

  await index.replaceScope(scope, entries);
  return { status: "refreshed", scope, entries };
}

import { checkIndexEntry, type IndexEntry } from "./index-entry.ts";
import type { LocalIndex } from "./local-index.ts";
import type { PublicIndexResult } from "./public-belt-index.ts";

/** Local-index scope for public belts supplied by the public belt index. */
export const PUBLIC_BELTS_SCOPE = "public-belts";

export type PublicBeltRebuildSkipReason = "stale" | "partial";

export type RebuildPublicBeltScopeOptions = {
  index: LocalIndex;
  publicResult: PublicIndexResult;
};

export type RebuildPublicBeltScopeResult =
  | {
      status: "rebuilt";
      scope: string;
      from: "download" | "saved";
      fetchedAt: string;
      skipped: 0;
      entryCount: number;
    }
  | {
      status: "preserved";
      scope: string;
      reason: PublicBeltRebuildSkipReason;
      from: "download" | "saved" | "stale";
      fetchedAt: string;
      skipped: number;
      entryCount: number;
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

function validatePublicResult(value: unknown): PublicIndexResult {
  const record = requirePlainObject(value, "publicResult");

  const from = record.from;
  if (from !== "download" && from !== "saved" && from !== "stale") {
    throw new TypeError(
      'publicResult.from must be "download", "saved", or "stale"',
    );
  }

  const fetchedAt = record.fetchedAt;
  if (
    typeof fetchedAt !== "string" ||
    fetchedAt.trim().length === 0 ||
    !Number.isFinite(Date.parse(fetchedAt))
  ) {
    throw new TypeError("publicResult.fetchedAt must be a valid timestamp");
  }

  const skipped = record.skipped;
  if (
    typeof skipped !== "number" ||
    !Number.isSafeInteger(skipped) ||
    skipped < 0
  ) {
    throw new TypeError(
      "publicResult.skipped must be a non-negative safe integer",
    );
  }

  if (!Array.isArray(record.entries)) {
    throw new TypeError("publicResult.entries must be an array");
  }

  const entries: IndexEntry[] = [];
  const seenIds = new Set<string>();
  for (let i = 0; i < record.entries.length; i += 1) {
    if (!Object.hasOwn(record.entries, i)) {
      throw new TypeError(`publicResult.entries[${i}] is missing`);
    }
    const entry = checkIndexEntry(record.entries[i]);
    if (entry.kind.value !== "belt") {
      throw new TypeError(`publicResult.entries[${i}] must have kind "belt"`);
    }
    if (entry.private) {
      throw new TypeError(`publicResult.entries[${i}] must not be private`);
    }
    if (seenIds.has(entry.id)) {
      throw new TypeError(
        `publicResult.entries contains duplicate id "${entry.id}"`,
      );
    }
    seenIds.add(entry.id);
    entries.push(entry);
  }

  return { entries, from, fetchedAt, skipped };
}

/**
 * Rebuild the public belt scope of a local index from an already obtained
 * `PublicIndexResult`.
 *
 * Replaces old versions and removes missing public entries only when the
 * snapshot is complete and current (`from` is `"download"` or `"saved"` and
 * `skipped === 0`). When the snapshot is stale or partly rejected, returns
 * `status: "preserved"` and leaves existing indexed entries untouched.
 *
 * Never performs network requests, modifies the personal library, or alters
 * personal, tool, or search scopes.
 */
export async function rebuildPublicBeltScope(
  options: RebuildPublicBeltScopeOptions,
): Promise<RebuildPublicBeltScopeResult> {
  const input = requirePlainObject(options, "options");
  if (
    input.index === null ||
    typeof input.index !== "object" ||
    typeof (input.index as { replaceScope?: unknown }).replaceScope !==
      "function"
  ) {
    throw new TypeError("index must provide a replaceScope method");
  }

  const index = input.index as LocalIndex;
  const publicResult = validatePublicResult(input.publicResult);

  if (publicResult.from === "stale" || publicResult.skipped > 0) {
    const reason: PublicBeltRebuildSkipReason =
      publicResult.from === "stale" ? "stale" : "partial";
    return {
      status: "preserved",
      scope: PUBLIC_BELTS_SCOPE,
      reason,
      from: publicResult.from,
      fetchedAt: publicResult.fetchedAt,
      skipped: publicResult.skipped,
      entryCount: publicResult.entries.length,
    };
  }

  await index.replaceScope(PUBLIC_BELTS_SCOPE, publicResult.entries);

  return {
    status: "rebuilt",
    scope: PUBLIC_BELTS_SCOPE,
    from: publicResult.from,
    fetchedAt: publicResult.fetchedAt,
    skipped: 0,
    entryCount: publicResult.entries.length,
  };
}

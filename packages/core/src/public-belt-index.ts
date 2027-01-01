import type { CacheFile } from "./search-cache.ts";
import { checkIndexEntry, type IndexEntry } from "./index-entry.ts";
import { PUBLIC_LIST_MAX_BYTES } from "./public-list-limit.ts";

export type PublicIndexResult = {
  entries: IndexEntry[];
  from: "download" | "saved" | "stale";
  fetchedAt: string;
  skipped: number;
};

type SavedIndex = {
  format: 2;
  url: string;
  fetchedAt: string;
  text: string;
  leftOut: number;
  skipped: number;
};
const DEFAULT_KEEP_MS = 24 * 60 * 60 * 1000;
const DEFAULT_TIMEOUT_MS = 10_000;

function copyResult(result: PublicIndexResult): PublicIndexResult {
  return {
    ...result,
    entries: result.entries.map((entry) => structuredClone(entry)),
  };
}

function parseSaved(
  text: string | undefined,
  url: string,
): SavedIndex | undefined {
  if (text === undefined) return undefined;
  try {
    const value: unknown = JSON.parse(text);
    if (
      typeof value !== "object" ||
      value === null ||
      Array.isArray(value) ||
      (value as SavedIndex).format !== 2 ||
      (value as SavedIndex).url !== url ||
      typeof (value as SavedIndex).fetchedAt !== "string" ||
      !Number.isFinite(Date.parse((value as SavedIndex).fetchedAt)) ||
      typeof (value as SavedIndex).text !== "string" ||
      !Number.isSafeInteger((value as SavedIndex).leftOut) ||
      (value as SavedIndex).leftOut < 0 ||
      !Number.isSafeInteger((value as SavedIndex).skipped) ||
      (value as SavedIndex).skipped < 0
    )
      return undefined;
    return value as SavedIndex;
  } catch {
    return undefined;
  }
}

function checkedEntries(
  parse: (text: string) => readonly unknown[],
  text: string,
) {
  const raw = parse(text);
  if (!Array.isArray(raw))
    throw new TypeError("public belt index must contain a list");
  const entries: IndexEntry[] = [];
  let skipped = 0;
  for (const value of raw) {
    try {
      const entry = checkIndexEntry(value);
      if (entry.kind.value !== "belt" || entry.private) skipped++;
      else entries.push(entry);
    } catch {
      skipped++;
    }
  }
  if (raw.length > 0 && entries.length === 0)
    throw new TypeError("public belt index has no valid public belts");
  return { entries, skipped };
}

async function readBody(response: Response): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > PUBLIC_LIST_MAX_BYTES) {
        await reader.cancel();
        throw new TypeError("public belt index body exceeds 5 MiB");
      }
      // Copy before the next read can overwrite these bytes. Buffer.slice() shares them.
      chunks.push(new Uint8Array(value));
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

export function createPublicBeltIndex(o: {
  url: string;
  file: CacheFile;
  fetch: typeof globalThis.fetch;
  now: () => Date;
  keepMs?: number;
  timeoutMs?: number;
  parse: (text: string) => readonly unknown[];
}): { get(o?: { refresh?: boolean }): Promise<PublicIndexResult> } {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(o.url);
  } catch {
    throw new TypeError("public belt index URL must be a safe HTTPS URL");
  }
  if (
    parsedUrl.protocol !== "https:" ||
    parsedUrl.username ||
    parsedUrl.password ||
    parsedUrl.search ||
    parsedUrl.hash ||
    o.url.includes("?") ||
    o.url.includes("#")
  )
    throw new TypeError("public belt index URL must be a safe HTTPS URL");

  const keepMs = o.keepMs ?? DEFAULT_KEEP_MS;
  const timeoutMs = o.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let pending: Promise<PublicIndexResult> | undefined;
  let downloaded: PublicIndexResult | undefined;

  async function get(options?: {
    refresh?: boolean;
  }): Promise<PublicIndexResult> {
    if (pending) return copyResult(await pending);
    if (downloaded && !options?.refresh) {
      const age = o.now().getTime() - Date.parse(downloaded.fetchedAt);
      if (age >= 0 && age < keepMs)
        return copyResult({ ...downloaded, from: "saved" });
    }
    const operation: Promise<PublicIndexResult> = (async () => {
      let saved: SavedIndex | undefined;
      try {
        saved = parseSaved(await o.file.read(), o.url);
      } catch {
        // A saved copy is optional; continue to the public index when it cannot be read.
      }
      let savedResult: PublicIndexResult | undefined;
      if (saved) {
        try {
          const checked = checkedEntries(JSON.parse, saved.text);
          savedResult = {
            ...checked,
            skipped: saved.skipped,
            from: "stale",
            fetchedAt: saved.fetchedAt,
          };
          if (saved.leftOut > 0 && checked.entries.length === 0)
            savedResult = undefined;
        } catch {
          savedResult = undefined;
        }
      }

      if (saved && savedResult && !options?.refresh && saved.leftOut === 0) {
        const age = o.now().getTime() - Date.parse(saved.fetchedAt);
        if (age >= 0 && age < keepMs) {
          downloaded = { ...savedResult, from: "saved" };
          return downloaded;
        }
      }

      try {
        const response = await o.fetch(o.url, {
          method: "GET",
          redirect: "error",
          credentials: "omit",
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (response.status !== 200)
          throw new Error(`public belt index returned HTTP ${response.status}`);
        const text = await readBody(response);
        const checked = checkedEntries(o.parse, text);
        const fetchedAt = o.now().toISOString();
        try {
          const saveableEntries = checked.entries.filter(
            (entry) => entry.mayBeSaved,
          );
          await o.file.replace(
            JSON.stringify({
              format: 2,
              url: o.url,
              fetchedAt,
              text: JSON.stringify(saveableEntries),
              leftOut: checked.entries.length - saveableEntries.length,
              skipped: checked.skipped,
            }),
          );
        } catch {
          // The fetched result is useful even when the cache is read only.
        }
        downloaded = { ...checked, from: "download", fetchedAt };
        return downloaded;
      } catch (error) {
        if (savedResult) return savedResult;
        const detail = error instanceof Error ? error.message : String(error);
        throw new Error(`Public belt index is unavailable: ${detail}`);
      }
    })();
    pending = operation;
    try {
      return copyResult(await operation);
    } finally {
      if (pending === operation) pending = undefined;
    }
  }

  return { get };
}

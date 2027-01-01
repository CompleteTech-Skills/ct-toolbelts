// Keep the validated public list beside its searchable projection so a match
// can be resolved offline against the exact snapshot that produced it.

import type { CacheFile } from "./search-cache.ts";
import type { BeltList } from "./belt-list.ts";
import type { BeltMatch } from "./belt-search.ts";
import {
  resolveBeltMatch,
  type BeltResolutionResult,
} from "./belt-result-resolution.ts";
import { PUBLIC_LIST_MAX_BYTES } from "./public-list-limit.ts";
import { parsePublicBeltList } from "./public-list-search-entries.ts";

export type CachedPublicBeltResult = {
  entries: ReturnType<typeof parsePublicBeltList>;
  list: BeltList;
  from: "download" | "saved" | "stale";
  fetchedAt: string;
};

type SavedSnapshot = {
  format: 1;
  url: string;
  fetchedAt: string;
  text: string;
};

const DEFAULT_KEEP_MS = 24 * 60 * 60 * 1000;
const DEFAULT_TIMEOUT_MS = 10_000;

function parseSaved(
  text: string | undefined,
  url: string,
): SavedSnapshot | undefined {
  if (text === undefined) return undefined;
  try {
    const value: unknown = JSON.parse(text);
    if (
      value === null ||
      typeof value !== "object" ||
      Array.isArray(value) ||
      (value as SavedSnapshot).format !== 1 ||
      (value as SavedSnapshot).url !== url ||
      typeof (value as SavedSnapshot).fetchedAt !== "string" ||
      !Number.isFinite(Date.parse((value as SavedSnapshot).fetchedAt)) ||
      typeof (value as SavedSnapshot).text !== "string" ||
      new TextEncoder().encode((value as SavedSnapshot).text).byteLength >
        PUBLIC_LIST_MAX_BYTES
    )
      return undefined;
    parsePublicBeltList((value as SavedSnapshot).text);
    return value as SavedSnapshot;
  } catch {
    return undefined;
  }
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
        throw new TypeError("public belt list exceeds 5 MiB");
      }
      chunks.push(value);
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

function fromSnapshot(
  snapshot: SavedSnapshot,
  from: CachedPublicBeltResult["from"],
): CachedPublicBeltResult {
  const entries = parsePublicBeltList(snapshot.text);
  const list = JSON.parse(snapshot.text) as BeltList;
  return {
    entries: structuredClone(entries),
    list: structuredClone(list),
    from,
    fetchedAt: snapshot.fetchedAt,
  };
}

export function createCachedPublicBeltResolver(options: {
  url: string;
  file: CacheFile;
  fetch?: typeof globalThis.fetch;
  now: () => Date;
  keepMs?: number;
  timeoutMs?: number;
}): {
  get(options?: { refresh?: boolean }): Promise<CachedPublicBeltResult>;
  resolve(match: BeltMatch): BeltResolutionResult;
} {
  let url: URL;
  try {
    url = new URL(options.url);
  } catch {
    throw new TypeError("public belt list URL must be a safe HTTPS URL");
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    options.url.includes("?") ||
    options.url.includes("#")
  )
    throw new TypeError("public belt list URL must be a safe HTTPS URL");

  const keepMs = options.keepMs ?? DEFAULT_KEEP_MS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let active: SavedSnapshot | undefined;
  let pending: Promise<CachedPublicBeltResult> | undefined;

  async function get(request?: {
    refresh?: boolean;
  }): Promise<CachedPublicBeltResult> {
    if (pending) return structuredClone(await pending);
    const operation = (async () => {
      let saved: SavedSnapshot | undefined;
      try {
        saved = parseSaved(await options.file.read(), options.url);
      } catch {
        saved = undefined;
      }
      if (saved && !request?.refresh) {
        const age = options.now().getTime() - Date.parse(saved.fetchedAt);
        if (age >= 0 && age < keepMs) {
          active = saved;
          return fromSnapshot(saved, "saved");
        }
      }
      if (!options.fetch) {
        if (saved) {
          active = saved;
          return fromSnapshot(saved, "stale");
        }
        throw new Error(
          "Public belt list is unavailable. Refresh discovery results.",
        );
      }
      try {
        const response = await options.fetch(options.url, {
          method: "GET",
          redirect: "error",
          credentials: "omit",
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (response.status !== 200)
          throw new Error(`public belt list returned HTTP ${response.status}`);
        const text = await readBody(response);
        const entries = parsePublicBeltList(text);
        const snapshot: SavedSnapshot = {
          format: 1,
          url: options.url,
          fetchedAt: options.now().toISOString(),
          text,
        };
        try {
          await options.file.replace(JSON.stringify(snapshot));
        } catch {
          // Keep the validated response in memory when storage is unavailable.
        }
        active = snapshot;
        return {
          entries: structuredClone(entries),
          list: JSON.parse(text) as BeltList,
          from: "download" as const,
          fetchedAt: snapshot.fetchedAt,
        };
      } catch (error) {
        if (saved) {
          active = saved;
          return fromSnapshot(saved, "stale");
        }
        const detail = error instanceof Error ? error.message : String(error);
        throw new Error(`Public belt list is unavailable: ${detail}`);
      }
    })();
    pending = operation;
    try {
      return structuredClone(await operation);
    } finally {
      if (pending === operation) pending = undefined;
    }
  }

  function resolve(match: BeltMatch): BeltResolutionResult {
    return resolveBeltMatch({
      match,
      publicList: active?.text,
    });
  }

  return { get, resolve };
}

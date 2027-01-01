import {
  openLocalIndex,
  type IndexFile,
  type LocalIndex,
} from "./local-index.ts";
import { checkIndexEntry } from "./index-entry.ts";

export type IndexReadSnapshot = Pick<
  LocalIndex,
  "get" | "getOutsideScope" | "all" | "shareable" | "scopedEntries"
>;

export type IndexReaderRefresh =
  { ok: true; published: boolean } | { ok: false; error: unknown };

export interface IndexReader {
  /** Returns the current immutable-by-interface view; retained views stay usable. */
  snapshot(): IndexReadSnapshot;
  /** Reads the latest complete file contents without writing to the index. */
  refresh(): Promise<IndexReaderRefresh>;
}

function readOnly(index: LocalIndex): IndexReadSnapshot {
  return {
    get: (id) => index.get(id),
    getOutsideScope: (scope, id) => index.getOutsideScope(scope, id),
    all: () => index.all(),
    shareable: () => index.shareable(),
    scopedEntries: index.scopedEntries,
  };
}

function validateStoredFile(text: string | undefined): void {
  if (text === undefined) return;
  const parsed: unknown = JSON.parse(text);
  if (
    parsed === null ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    !("version" in parsed) ||
    parsed.version !== 1 ||
    !("records" in parsed) ||
    !Array.isArray(parsed.records)
  )
    throw new TypeError("Invalid index file");
  for (const record of parsed.records as unknown[]) {
    if (
      record === null ||
      typeof record !== "object" ||
      Array.isArray(record) ||
      !("scope" in record) ||
      typeof record.scope !== "string" ||
      record.scope.length === 0 ||
      !("entry" in record)
    )
      throw new TypeError("Invalid index record");
    checkIndexEntry(record.entry);
  }
}

export async function createIndexReader(file: IndexFile): Promise<IndexReader> {
  let current = readOnly(await openLocalIndex(file));
  let generation = 0;
  let publishedGeneration = 0;

  return {
    snapshot: () => current,
    async refresh() {
      const requested = ++generation;
      try {
        const text = await file.read();
        validateStoredFile(text);
        // Parse exactly the contents validated above, even if the file changes.
        const next = readOnly(
          await openLocalIndex({ ...file, read: async () => text }),
        );
        if (requested < publishedGeneration)
          return { ok: true, published: false };
        current = next;
        publishedGeneration = requested;
        return { ok: true, published: true };
      } catch (error) {
        return { ok: false, error };
      }
    },
  };
}

import {
  createLocalIndexReadView,
  decodeStoredIndex,
  openLocalIndex,
  type IndexFile,
  type LocalIndex,
} from "./local-index.ts";

export type IndexReadSnapshot = Pick<
  LocalIndex,
  "get" | "getOutsideScope" | "all" | "shareable"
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
  };
}

function decodeSnapshotStrict(text: string | undefined): IndexReadSnapshot {
  const decoded = decodeStoredIndex(text, { strict: true });
  return createLocalIndexReadView(decoded.scopes);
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
        const next = decodeSnapshotStrict(text);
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

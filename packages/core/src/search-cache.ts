/** A successful source response or a source failure. */
export type SavedAnswer =
  | { ok: true; results: readonly unknown[] }
  | { ok: false; kind: string; message: string; retryAt?: number };

/** Per source cache and request policy. */
export type SourcePolicy = {
  saveToDisk: boolean;
  keepMs: number;
  dailyLimit?: number;
};

/** Minimal storage boundary, useful for tests and alternate stores. */
export type CacheFile = {
  read(): Promise<string | undefined>;
  replace(text: string): Promise<void>;
};

/** Returned when a source cannot be asked until its daily window resets. */
export type LimitReached = {
  ok: false;
  kind: "limit-reached";
  message: string;
  retryAt: number;
};

export type CachedAnswer<A> = (A | LimitReached) & {
  fetchedAt?: number;
  fromCache?: boolean;
};

export interface SearchCache {
  search<A extends SavedAnswer>(
    source: string,
    input: { text: string; owner?: string; limit?: number; page?: number },
    policy: SourcePolicy,
    ask: () => Promise<A>,
  ): Promise<CachedAnswer<A>>;
  clear(): Promise<void>;
}

type StoredResult = {
  fetchedAt: number;
  keepMs: number;
  answer: { ok: true; results: readonly unknown[] };
};

type State = {
  version: 1;
  counts: Record<string, number>;
  results: Record<string, StoredResult>;
  blocks: Record<string, number>;
};

const emptyState = (): State => ({
  version: 1,
  counts: {},
  results: {},
  blocks: {},
});

function searchKey(
  source: string,
  input: { text: string; owner?: string; limit?: number; page?: number },
): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        source,
        input.text.trim(),
        input.owner,
        input.limit,
        input.page,
      ]),
    )
    .digest("hex");
}

function countKey(source: string, now: number): string {
  return JSON.stringify([source, new Date(now).toISOString().slice(0, 10)]);
}

function nextUtcMidnight(now: number): number {
  const date = new Date(now);
  return Date.UTC(
    date.getUTCFullYear(),
    date.getUTCMonth(),
    date.getUTCDate() + 1,
  );
}

function parseState(text: string | undefined): State {
  if (text === undefined) return emptyState();
  try {
    const value: unknown = JSON.parse(text);
    if (
      typeof value !== "object" ||
      value === null ||
      (value as State).version !== 1 ||
      typeof (value as State).counts !== "object" ||
      typeof (value as State).results !== "object" ||
      typeof (value as State).blocks !== "object"
    ) {
      return emptyState();
    }
    const candidate = value as State;
    for (const [key, count] of Object.entries(candidate.counts)) {
      if (!key || !Number.isSafeInteger(count) || count < 0)
        return emptyState();
    }
    for (const [key, result] of Object.entries(candidate.results)) {
      if (
        !/^[a-f\d]{64}$/.test(key) ||
        !Number.isFinite(result?.fetchedAt) ||
        !Number.isFinite(result?.keepMs) ||
        result?.answer?.ok !== true ||
        !Array.isArray(result.answer.results)
      ) {
        return emptyState();
      }
    }
    for (const [source, retryAt] of Object.entries(candidate.blocks)) {
      if (!source || !Number.isFinite(retryAt)) return emptyState();
    }
    return candidate;
  } catch {
    return emptyState();
  }
}

/** Create a cache that keeps source results in memory and selected results on disk. */
export function createSearchCache(options: {
  file: CacheFile;
  now(): number;
}): SearchCache {
  let state = emptyState();
  let loadPromise: Promise<void> | undefined;
  let writes = Promise.resolve();
  const inFlight = new Map<
    string,
    { promise: Promise<CachedAnswer<SavedAnswer>>; diskAllowed: boolean }
  >();
  let generation = 0;
  const memory = new Map<string, StoredResult>();

  async function load(): Promise<void> {
    loadPromise ??= options.file
      .read()
      .then((text) => {
        state = parseState(text);
        for (const [key, value] of Object.entries(state.results)) {
          memory.set(key, value);
          diskKeys.add(key);
        }
      })
      .catch(() => {
        state = emptyState();
      });
    await loadPromise;
  }

  function persist(required = false): Promise<void> {
    const diskResults: State["results"] = {};
    for (const [key, value] of memory) {
      if (diskKeys.has(key)) diskResults[key] = value;
    }
    const snapshot: State = {
      version: 1,
      counts: { ...state.counts },
      results: diskResults,
      blocks: { ...state.blocks },
    };
    const write = writes
      .catch(() => undefined)
      .then(() => options.file.replace(JSON.stringify(snapshot)));
    writes = write.catch(() => undefined);
    return required ? write : writes;
  }

  const diskKeys = new Set<string>();
  const revocations = new Map<string, number>();
  let revocationVersion = 0;

  function revoke(key: string): void {
    if (diskKeys.delete(key)) revocations.set(key, ++revocationVersion);
  }

  return {
    async search<A extends SavedAnswer>(
      source: string,
      input: { text: string; owner?: string; limit?: number; page?: number },
      policy: SourcePolicy,
      ask: () => Promise<A>,
    ): Promise<CachedAnswer<A>> {
      await load();
      const now = options.now();
      const expiredRevocations = new Map<string, number>();
      for (const [key, result] of memory) {
        if (result.fetchedAt + result.keepMs <= now) {
          memory.delete(key);
          const wasOnDisk = diskKeys.has(key);
          revoke(key);
          if (wasOnDisk) {
            const version = revocations.get(key);
            if (version !== undefined) expiredRevocations.set(key, version);
          }
          delete state.results[key];
        }
      }
      if (expiredRevocations.size > 0) {
        await persist(true);
        for (const [key, version] of expiredRevocations) {
          if (revocations.get(key) === version) revocations.delete(key);
        }
      }
      const key = searchKey(source, input);
      if (!policy.saveToDisk) {
        const pending = inFlight.get(key);
        if (pending) pending.diskAllowed = false;
        revoke(key);
        const version = revocations.get(key);
        if (version !== undefined) {
          await persist(true);
          if (revocations.get(key) === version) revocations.delete(key);
        }
      }
      const saved = memory.get(key);
      if (saved && now - saved.fetchedAt < policy.keepMs) {
        return {
          ...saved.answer,
          fetchedAt: saved.fetchedAt,
          fromCache: true,
        } as CachedAnswer<A>;
      }
      const existing = inFlight.get(key);
      if (existing) return (await existing.promise) as CachedAnswer<A>;
      const blockedUntil = state.blocks[source];
      if (blockedUntil !== undefined && blockedUntil > now) {
        return {
          ok: false,
          kind: "limit-reached",
          message: `Search source ${source} asked to wait`,
          retryAt: blockedUntil,
        };
      }
      if (blockedUntil !== undefined) delete state.blocks[source];

      const requestDay = countKey(source, now);
      const count = state.counts[requestDay] ?? 0;
      if (policy.dailyLimit !== undefined && count >= policy.dailyLimit) {
        const limited: LimitReached = {
          ok: false,
          kind: "limit-reached",
          message: `Daily search limit reached for ${source}`,
          retryAt: nextUtcMidnight(now),
        };
        return limited;
      }

      const requestGeneration = generation;
      const pending: {
        promise: Promise<CachedAnswer<SavedAnswer>>;
        diskAllowed: boolean;
      } = {
        promise: Promise.resolve({
          ok: false,
          kind: "pending",
          message: "pending",
        }),
        diskAllowed: policy.saveToDisk,
      };
      const request = (async (): Promise<CachedAnswer<SavedAnswer>> => {
        state.counts[requestDay] = count + 1;
        await persist();
        const answer = await ask();
        const fetchedAt = options.now();
        if (answer.ok) {
          const result: StoredResult = {
            fetchedAt,
            keepMs: policy.keepMs,
            answer,
          };
          if (requestGeneration === generation) {
            memory.set(key, result);
            if (pending.diskAllowed) diskKeys.add(key);
            else diskKeys.delete(key);
            await persist();
          }
          return { ...answer, fetchedAt };
        }
        if (answer.retryAt !== undefined && answer.retryAt > options.now()) {
          state.blocks[source] = Math.max(
            state.blocks[source] ?? 0,
            answer.retryAt,
          );
          await persist();
        }
        return answer;
      })();
      pending.promise = request;
      inFlight.set(key, pending);
      try {
        return (await request) as CachedAnswer<A>;
      } finally {
        if (inFlight.get(key) === pending) inFlight.delete(key);
      }
    },
    async clear() {
      await load();
      generation++;
      inFlight.clear();
      memory.clear();
      const clearedRevocations = new Map<string, number>();
      for (const key of diskKeys) {
        revoke(key);
        const version = revocations.get(key);
        if (version !== undefined) clearedRevocations.set(key, version);
      }
      state.results = {};
      await persist(true);
      for (const [key, version] of clearedRevocations) {
        if (revocations.get(key) === version) revocations.delete(key);
      }
    },
  };
}

/** Create an atomic, owner-only JSON cache file. */
export function nodeCacheFile(path: string): CacheFile {
  return {
    async read() {
      try {
        return await readFile(path, "utf8");
      } catch (error) {
        if ((error as { code?: string }).code === "ENOENT") return undefined;
        throw error;
      }
    },
    async replace(text) {
      await mkdir(dirname(path), { recursive: true });
      const temporary = `${path}.${randomUUID()}.tmp`;
      let handle: Awaited<ReturnType<typeof open>> | undefined;
      try {
        handle = await open(temporary, "wx", 0o600);
        await handle.writeFile(text, "utf8");
        await handle.chmod(0o600);
        await handle.sync();
        await handle.close();
        handle = undefined;
        await rename(temporary, path);
      } catch (error) {
        if (handle) await handle.close().catch(() => undefined);
        await rm(temporary, { force: true }).catch(() => undefined);
        throw error;
      }
    },
  };
}

const { createHash, randomUUID } = process.getBuiltinModule("node:crypto");
const { mkdir, open, readFile, rename, rm } =
  process.getBuiltinModule("node:fs/promises");
const { dirname } = process.getBuiltinModule("node:path");

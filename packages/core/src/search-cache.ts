import {
  openLockFile,
  retryWindowsFileOperation,
  type LockFileOptions,
} from "./lock-file.ts";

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
  /** Shared stores must serialize read/modify/replace across all their handles. */
  withLock?<T>(operation: () => Promise<T>): Promise<T>;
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

type SavedFailure = Extract<SavedAnswer, { ok: false }>;

type CacheMetadata = {
  fetchedAt?: number;
  fromCache?: boolean;
};

// A failure can carry keys declared only on other members, even "results".
type AnswerKeys<A> = A extends unknown ? keyof A : never;

// Cloning may omit a detail or strip methods from its value.
type FailureDetails<A> = {
  [
    K in Exclude<AnswerKeys<A>, keyof SavedFailure | keyof CacheMetadata>
  ]?: unknown;
};

// Even a success-only callback can join another caller's failed request.
// Connector deadlines can be unreadable even when declared as required.
type CopiedFailure<A> = [A] extends [never]
  ? SavedFailure
  : A extends SavedFailure
    ? SavedFailure & Pick<A, "kind" | "message">
    : never;

// Split a widened boolean before making failure details optional.
type CopiedAnswer<A> =
  (A & { ok: true }) | (CopiedFailure<A & { ok: false }> & FailureDetails<A>);

export type CachedAnswer<A> = (CopiedAnswer<A> | LimitReached) & CacheMetadata;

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
  generation?: string;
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Redirect references to the failure without letting structuredClone read
// getters. Only share completed copies with other details if this one passes.
function prepareFailureDetail(
  value: unknown,
  copies: Map<object, object>,
): unknown {
  const pending = new Map<object, object>();

  function visit(item: unknown): unknown {
    if (typeof item !== "object" || item === null) return item;
    const known = copies.get(item) ?? pending.get(item);
    if (known) return known;
    // Error cloning can read inherited names and non-enumerable stacks.
    if (types.isProxy(item) || types.isNativeError(item))
      throw new TypeError("Unreadable failure detail");
    // These are cloned by their internal value, ignoring custom properties.
    if (
      ArrayBuffer.isView(item) ||
      types.isAnyArrayBuffer(item) ||
      types.isDate(item) ||
      types.isRegExp(item) ||
      types.isBoxedPrimitive(item)
    )
      return item;
    if (types.isMap(item)) {
      const map = new Map<unknown, unknown>();
      pending.set(item, map);
      for (const [key, entry] of Map.prototype.entries.call(item))
        map.set(visit(key), visit(entry));
      return map;
    }
    if (types.isSet(item)) {
      const set = new Set<unknown>();
      pending.set(item, set);
      for (const entry of Set.prototype.values.call(item))
        set.add(visit(entry));
      return set;
    }

    const record = Array.isArray(item) ? new Array(item.length) : {};
    pending.set(item, record);
    let changed = false;
    for (const key of Object.keys(item)) {
      const field = Object.getOwnPropertyDescriptor(item, key);
      if (!field || !("value" in field))
        throw new TypeError("Unreadable failure detail");
      const child = visit(field.value);
      if (!Object.is(child, field.value)) changed = true;
      Object.defineProperty(record, key, { enumerable: true, value: child });
    }
    if (changed) return record;
    // Keep unchanged objects subject to structuredClone's own checks.
    pending.set(item, item);
    return item;
  }

  const detail = visit(value);
  checkFailureDetail(detail);
  for (const [original, copy] of pending) copies.set(original, copy);
  return detail;
}

function checkFailureDetail(value: unknown): void {
  const copy = structuredClone(value);
  if (typeof copy === "object" && copy !== null) {
    // structuredClone retains shared bytes. V8's base serializer rejects shared
    // buffers even behind nested views.
    new Serializer().writeValue(copy);
  }
}

function readRetryAt(answer: SavedFailure): number | undefined {
  try {
    return answer.retryAt;
  } catch {
    // An unreadable optional deadline still leaves a usable failure.
    return undefined;
  }
}

function copyFailure(
  answer: SavedFailure,
  retryAt: number | undefined,
): SavedFailure {
  // Read the contract directly, including inherited fields and Error.message.
  const failure: SavedFailure = {
    ok: false,
    kind: answer.kind,
    message: answer.message,
  };
  if (retryAt !== undefined) failure.retryAt = retryAt;

  // Even enumerating a proxy can run getters via its descriptor trap.
  if (types.isProxy(answer)) return failure;

  let keys: string[];
  try {
    keys = Object.keys(answer);
  } catch {
    return failure;
  }
  const copies = new Map<object, object>([[answer, failure]]);
  for (const key of keys) {
    if (
      key === "retryAt" ||
      key === "fetchedAt" ||
      key === "fromCache" ||
      Object.hasOwn(failure, key)
    )
      continue;
    try {
      const field = Object.getOwnPropertyDescriptor(answer, key);
      if (!field || !("value" in field)) continue;
      Object.defineProperty(failure, key, {
        enumerable: true,
        value: prepareFailureDetail(field.value, copies),
      });
    } catch {
      // An unreadable or uncloneable detail must not hide the source failure.
    }
  }
  // Clone the accepted values together so references across fields, such as
  // a detail used as a Map key, survive in each caller's copy.
  return structuredClone(failure);
}

function parseState(text: string | undefined): State {
  if (text === undefined) return emptyState();
  try {
    const value: unknown = JSON.parse(text);
    if (
      typeof value !== "object" ||
      value === null ||
      (value as State).version !== 1 ||
      !isRecord((value as State).counts) ||
      !isRecord((value as State).results) ||
      !isRecord((value as State).blocks)
    ) {
      return emptyState();
    }
    const candidate = value as State;
    if (
      candidate.generation !== undefined &&
      typeof candidate.generation !== "string"
    )
      return emptyState();
    for (const [key, count] of Object.entries(candidate.counts)) {
      if (!key || !Number.isSafeInteger(count) || count < 0)
        return emptyState();
    }
    for (const [source, retryAt] of Object.entries(candidate.blocks)) {
      if (!source || !Number.isFinite(retryAt)) return emptyState();
    }
    const results: Record<string, StoredResult> = {};
    for (const [key, result] of Object.entries(candidate.results)) {
      if (
        /^[a-f\d]{64}$/.test(key) &&
        isRecord(result) &&
        Number.isFinite(result.fetchedAt) &&
        Number.isFinite(result.keepMs) &&
        isRecord(result.answer) &&
        result.answer.ok === true &&
        Array.isArray(result.answer.results)
      ) {
        results[key] = result as StoredResult;
      }
    }
    return { ...candidate, results };
  } catch {
    return emptyState();
  }
}

// Serialize users of the same adapter, including stores without a file lock.
const queues = new WeakMap<CacheFile, Promise<void>>();

function serialized<T>(
  file: CacheFile,
  operation: () => Promise<T>,
): Promise<T> {
  const ready = queues.get(file) ?? Promise.resolve();
  const result = ready.then(operation);
  queues.set(
    file,
    result.then(
      () => undefined,
      () => undefined,
    ),
  );
  return result;
}

function snapshotPolicy(policy: SourcePolicy): SourcePolicy {
  if (typeof policy !== "object" || policy === null) {
    throw new TypeError("Search cache policy must be an object");
  }
  const { saveToDisk, keepMs, dailyLimit } = policy;
  if (typeof saveToDisk !== "boolean") {
    throw new TypeError("Search cache saveToDisk must be a boolean");
  }
  if (typeof keepMs !== "number" || !Number.isFinite(keepMs) || keepMs < 0) {
    throw new RangeError(
      "Search cache keepMs must be a finite nonnegative number",
    );
  }
  if (
    dailyLimit !== undefined &&
    (typeof dailyLimit !== "number" ||
      !Number.isSafeInteger(dailyLimit) ||
      dailyLimit < 0)
  ) {
    throw new RangeError(
      "Search cache dailyLimit must be a nonnegative safe integer",
    );
  }
  return {
    saveToDisk,
    keepMs: keepMs === 0 ? 0 : keepMs,
    dailyLimit: dailyLimit === 0 ? 0 : dailyLimit,
  };
}

/** Create a cache that keeps source results in memory and selected results on disk. */
export function createSearchCache(options: {
  file: CacheFile;
  now(): number;
}): SearchCache {
  const { file } = options;
  type Pending = {
    promise: Promise<CachedAnswer<SavedAnswer>>;
    diskAllowed: boolean;
  };
  const inFlight = new Map<string, Pending>();
  let generation: string | undefined;
  // Only private answers and failed writes live here. Disk results always come
  // from the locked snapshot, so an unrelated write cannot revive a deletion.
  const memory = new Map<string, StoredResult>();
  const unsavedCounts = new Map<string, number>();
  const unsavedBlocks = new Map<string, number>();

  function withState<T>(operation: (state: State) => Promise<T>): Promise<T> {
    async function update() {
      // Only a missing file is empty. A read error must not reset a budget.
      const state = parseState(await file.read());
      if (generation !== state.generation) {
        generation = state.generation;
        memory.clear();
        inFlight.clear();
      }
      for (const [day, count] of unsavedCounts)
        state.counts[day] = (state.counts[day] ?? 0) + count;
      for (const [source, deadline] of unsavedBlocks)
        state.blocks[source] = Math.max(state.blocks[source] ?? 0, deadline);
      return operation(state);
    }
    return file.withLock ? file.withLock(update) : update();
  }

  async function persist(state: State, required = false): Promise<boolean> {
    try {
      await file.replace(JSON.stringify(state));
      unsavedCounts.clear();
      unsavedBlocks.clear();
      return true;
    } catch (error) {
      if (required) throw error;
      return false;
    }
  }

  async function reserve(
    state: State,
    source: string,
    key: string,
    policy: SourcePolicy,
  ): Promise<CachedAnswer<SavedAnswer> | undefined> {
    const now = options.now();
    let removed = false;
    for (const [id, result] of memory) {
      if (result.fetchedAt > now || result.fetchedAt + result.keepMs <= now)
        memory.delete(id);
    }
    for (const [id, result] of Object.entries(state.results)) {
      if (result.fetchedAt > now || result.fetchedAt + result.keepMs <= now) {
        delete state.results[id];
        removed = true;
      }
    }
    const pending = inFlight.get(key);
    const memoryEntry = memory.get(key);
    const storedEntry = state.results[key];
    const saved =
      memoryEntry && storedEntry
        ? storedEntry.fetchedAt > memoryEntry.fetchedAt
          ? storedEntry
          : memoryEntry
        : (memoryEntry ?? storedEntry);
    if (!policy.saveToDisk) {
      if (pending) pending.diskAllowed = false;
      if (storedEntry) {
        if (saved === storedEntry) memory.set(key, storedEntry);
        delete state.results[key];
        removed = true;
      }
    } else if (memoryEntry && storedEntry && saved === storedEntry) {
      memory.delete(key);
    }
    if (removed) await persist(state, true);
    if (saved && now - saved.fetchedAt < policy.keepMs)
      return { ...saved.answer, fetchedAt: saved.fetchedAt, fromCache: true };
    if (pending) return undefined;

    const blockedUntil = state.blocks[source];
    if (blockedUntil !== undefined && blockedUntil > now) {
      return {
        ok: false,
        kind: "limit-reached",
        message: `Search source ${source} asked to wait`,
        retryAt: blockedUntil,
      };
    }
    delete state.blocks[source];

    const requestDay = countKey(source, now);
    const count = state.counts[requestDay] ?? 0;
    if (policy.dailyLimit !== undefined && count >= policy.dailyLimit) {
      return {
        ok: false,
        kind: "limit-reached",
        message: `Daily search limit reached for ${source}`,
        retryAt: nextUtcMidnight(now),
      };
    }

    // A shared reservation must be visible to the next lock holder before ask.
    state.counts[requestDay] = count + 1;
    if (!(await persist(state, !!file.withLock)))
      unsavedCounts.set(requestDay, (unsavedCounts.get(requestDay) ?? 0) + 1);
  }

  // Keep answers and retry deadlines locally until their writes succeed.
  async function recordSuccess(
    key: string,
    keepMs: number,
    pending: Pending,
    answer: StoredResult["answer"],
    fetchedAt: number,
  ): Promise<void> {
    if (inFlight.get(key) !== pending) return;
    const result: StoredResult = {
      fetchedAt,
      keepMs,
      answer,
    };
    memory.set(key, result);
    if (!pending.diskAllowed) return;
    await withState(async (state) => {
      if (inFlight.get(key) !== pending) return;
      state.results[key] = result;
      if (await persist(state)) memory.delete(key);
    }).catch(() => undefined);
  }

  async function recordBlock(source: string, retryAt: number): Promise<void> {
    unsavedBlocks.set(
      source,
      Math.max(unsavedBlocks.get(source) ?? 0, retryAt),
    );
    await withState((state) => persist(state)).catch(() => undefined);
  }

  return {
    async search<A extends SavedAnswer>(
      source: string,
      input: { text: string; owner?: string; limit?: number; page?: number },
      policy: SourcePolicy,
      ask: () => Promise<A>,
    ): Promise<CachedAnswer<A>> {
      const snapshot = snapshotPolicy(policy);
      const key = searchKey(source, input);
      const { promise } = await serialized(file, async () => {
        const immediate = await withState((state) =>
          reserve(state, source, key, snapshot),
        );
        if (immediate) return { promise: Promise.resolve(immediate) };
        const existing = inFlight.get(key);
        if (existing) return existing;

        // Return the pending promise inside an object so neither the queue nor
        // the file lock waits for the upstream response.
        const pending: Pending = {
          diskAllowed: snapshot.saveToDisk,
          promise: request().finally(() =>
            serialized(file, async () => {
              if (inFlight.get(key) === pending) inFlight.delete(key);
            }),
          ),
        };
        inFlight.set(key, pending);
        return pending;

        async function request(): Promise<CachedAnswer<SavedAnswer>> {
          const answer = await ask();
          const fetchedAt = options.now();
          if (answer.ok) {
            const copied = structuredClone<StoredResult["answer"]>(answer);
            await serialized(file, () =>
              recordSuccess(key, snapshot.keepMs, pending, copied, fetchedAt),
            );
            return { ...copied, fetchedAt };
          }

          const retryAt = readRetryAt(answer);
          try {
            return copyFailure(answer, retryAt);
          } finally {
            // Honor a readable deadline even if kind or message throws.
            if (retryAt !== undefined && retryAt > fetchedAt)
              await serialized(file, () => recordBlock(source, retryAt));
          }
        }
      });
      return structuredClone(await promise) as CachedAnswer<A>;
    },
    async clear() {
      await serialized(file, () =>
        withState(async (state) => {
          inFlight.clear();
          memory.clear();
          state.generation = randomUUID();
          state.results = {};
          await persist(state, true);
          generation = state.generation;
        }),
      );
    },
  };
}

/**
 * Create an atomic, owner-only JSON cache file. Cache instances sharing this
 * path reserve each request under a sibling .lock file. If a process dies while
 * holding the lock, remove it only after confirming no writer is active.
 */
export function nodeCacheFile(
  path: string,
  lockOptions?: Pick<
    LockFileOptions,
    | "open"
    | "platform"
    | "delay"
    | "delayMs"
    | "maxAttempts"
    | "maxTransientAttempts"
  > & { rename?: typeof rename; remove?: typeof rm },
): CacheFile {
  const renameFile = lockOptions?.rename ?? rename;
  const removeFile = lockOptions?.remove ?? rm;
  const retry = <T>(operation: () => Promise<T>) =>
    retryWindowsFileOperation(operation, lockOptions);
  return {
    async withLock(operation) {
      await mkdir(dirname(path), { recursive: true });
      const lock = path + ".lock";
      // Never steal a live writer's lock. Bound the wait if a writer crashed.
      const handle = await openLockFile(lock, lockOptions);
      let failed = false;
      let originalError: unknown;
      let result!: Awaited<ReturnType<typeof operation>>;
      try {
        await handle.close();
        result = await operation();
      } catch (error) {
        failed = true;
        originalError = error;
      }
      if (failed) {
        await retry(() => removeFile(lock, { force: true })).catch(
          () => undefined,
        );
        throw originalError;
      }
      await retry(() => removeFile(lock, { force: true }));
      return result;
    },
    async read() {
      try {
        return await retry(() => readFile(path, "utf8"));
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
        await retry(() => renameFile(temporary, path));
      } catch (error) {
        if (handle) await handle.close().catch(() => undefined);
        await retry(() => rm(temporary, { force: true })).catch(
          () => undefined,
        );
        throw error;
      }
    },
  };
}

const { createHash, randomUUID } = process.getBuiltinModule("node:crypto");
const { mkdir, open, readFile, rename, rm } =
  process.getBuiltinModule("node:fs/promises");
const { dirname } = process.getBuiltinModule("node:path");
const { types } = process.getBuiltinModule("node:util");
const { Serializer } = process.getBuiltinModule("node:v8");

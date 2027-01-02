export type SourceFailureKind =
  | "offline"
  | "limit-reached"
  | "sign-in-needed"
  | "bad-response"
  | "not-installed";

export type SourceAnswer<R> =
  | { ok: true; results: readonly R[]; more?: boolean }
  | {
      ok: false;
      kind: SourceFailureKind;
      message: string;
      retryAt?: number;
    };

export interface SearchSource<I, R> {
  readonly source: string;
  search(input: I, signal?: AbortSignal): Promise<SourceAnswer<R>>;
}

export type SkippedSource = {
  source: string;
  reason: SourceFailureKind | "timeout" | "error";
  message: string;
  retryAt?: number;
};

export type FoundSource<R> = { source: string; results: R[]; more: boolean };

export type SourceOutcome<R> =
  | { status: "found"; source: string; results: R[]; more: boolean }
  | {
      status: "skipped";
      source: string;
      reason: SourceFailureKind | "timeout" | "error";
      message: string;
      retryAt?: number;
    };

export type SearchAllResult<R> = {
  found: FoundSource<R>[];
  skipped: SkippedSource[];
};

export type StartTimer = (callback: () => void, ms: number) => () => void;

export type ConnectorSearchInput = {
  text: string;
  owner?: string;
  limit?: number;
  page?: number;
};

export function copyConnectorSearchInput(
  input: ConnectorSearchInput,
): ConnectorSearchInput {
  if (!isRecord(input) || typeof input.text !== "string") {
    throw new TypeError("search input must be an object with a text string");
  }
  const copy: ConnectorSearchInput = { text: input.text };
  if (input.owner !== undefined) copy.owner = input.owner;
  if (input.limit !== undefined) copy.limit = input.limit;
  if (input.page !== undefined) copy.page = input.page;
  return copy;
}

const ERROR_MESSAGE = "Source search failed.";
const BAD_RESPONSE_MESSAGE = "Source returned an invalid response.";
const TIMEOUT_MESSAGE = "Source search timed out.";
const FAILURE_MESSAGES: Record<SourceFailureKind, string> = {
  offline: "Source is offline.",
  "limit-reached": "Source rate limit reached.",
  "sign-in-needed": "Source requires sign-in.",
  "bad-response": BAD_RESPONSE_MESSAGE,
  "not-installed": "Source is not installed.",
};
const FAILURE_KINDS = new Set<string>(Object.keys(FAILURE_MESSAGES));
const MAX_TIMER_MS = 2_147_483_647;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isPlainObject(value: object): value is Record<PropertyKey, unknown> {
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function snapshotObserverValue<T>(
  value: T,
  seen = new WeakMap<object, unknown>(),
): T {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (seen.has(value)) {
    return seen.get(value) as T;
  }
  if (Array.isArray(value)) {
    const copy: unknown[] = new Array(value.length);
    seen.set(value, copy);
    for (let index = 0; index < value.length; index++) {
      if (Object.prototype.hasOwnProperty.call(value, index)) {
        copy[index] = snapshotObserverValue(value[index], seen);
      }
    }
    return copy as T;
  }
  if (value instanceof Date) {
    return new Date(value.getTime()) as T;
  }
  if (value instanceof Map) {
    const copy = new Map<unknown, unknown>();
    seen.set(value, copy);
    for (const [key, entry] of value.entries()) {
      copy.set(
        snapshotObserverValue(key, seen),
        snapshotObserverValue(entry, seen),
      );
    }
    return copy as T;
  }
  if (value instanceof Set) {
    const copy = new Set<unknown>();
    seen.set(value, copy);
    for (const entry of value.values()) {
      copy.add(snapshotObserverValue(entry, seen));
    }
    return copy as T;
  }
  if (isPlainObject(value)) {
    const copy: Record<PropertyKey, unknown> =
      Object.getPrototypeOf(value) === null ? Object.create(null) : {};
    seen.set(value, copy);
    for (const key of Object.keys(value)) {
      Object.defineProperty(copy, key, {
        value: snapshotObserverValue(value[key], seen),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return copy as T;
  }
  return value;
}

function readAnswer<R>(
  answer: unknown,
):
  | { ok: true; results: R[]; more: boolean }
  | { ok: false; kind: SourceFailureKind; message: string; retryAt?: number }
  | undefined {
  if (!isRecord(answer)) return undefined;

  const ok = answer.ok;
  if (ok === true) {
    const results = answer.results;
    const more = answer.more;
    if (
      !Array.isArray(results) ||
      (more !== undefined && typeof more !== "boolean")
    ) {
      return undefined;
    }
    return {
      ok: true,
      results: [...(results as R[])],
      more: more ?? false,
    };
  }

  const kind = answer.kind;
  const message = answer.message;
  const retryAt = answer.retryAt;
  if (
    ok !== false ||
    typeof kind !== "string" ||
    !FAILURE_KINDS.has(kind) ||
    typeof message !== "string" ||
    (retryAt !== undefined &&
      (typeof retryAt !== "number" || !Number.isFinite(retryAt)))
  ) {
    return undefined;
  }

  return {
    ok: false,
    kind: kind as SourceFailureKind,
    message: FAILURE_MESSAGES[kind as SourceFailureKind],
    ...(retryAt === undefined ? {} : { retryAt }),
  };
}

export function searchAllSources<I, R>(
  sources: readonly SearchSource<I, R>[],
  input: I,
  options: {
    timeLimitMs: number;
    startTimer?: StartTimer;
    signal?: AbortSignal;
    onSource?: (outcome: SourceOutcome<R>) => void;
    copyInput?: (input: I) => I;
  },
): Promise<SearchAllResult<R>> {
  const callerSignal = options.signal;
  if (
    !Number.isFinite(options.timeLimitMs) ||
    options.timeLimitMs < 1 ||
    options.timeLimitMs > MAX_TIMER_MS
  ) {
    throw new RangeError(
      "timeLimitMs must be between 1 and 2147483647 milliseconds",
    );
  }
  if (
    options.onSource !== undefined &&
    typeof options.onSource !== "function"
  ) {
    throw new TypeError("onSource must be a function");
  }
  if (
    options.copyInput !== undefined &&
    typeof options.copyInput !== "function"
  ) {
    throw new TypeError("copyInput must be a function");
  }
  const onSource = options.onSource;
  const copyInput = options.copyInput;

  const entries: {
    name: string;
    target: SearchSource<I, R>;
    search: SearchSource<I, R>["search"] | undefined;
    captureFailed: boolean;
  }[] = [];
  const names = new Set<string>();
  for (const source of sources) {
    const name = source.source;
    if (names.has(name)) {
      throw new RangeError("source names must be unique");
    }
    names.add(name);
    let search: SearchSource<I, R>["search"] | undefined;
    let captureFailed = false;
    try {
      search = source.search;
    } catch {
      captureFailed = true;
    }
    entries.push({ name, target: source, search, captureFailed });
  }

  if (entries.length === 0) return Promise.resolve({ found: [], skipped: [] });

  return new Promise<SearchAllResult<R>>((resolve, reject) => {
    const states: (
      SearchAllResult<R>["found"][number] | SkippedSource | undefined
    )[] = Array(entries.length).fill(undefined);
    const controllers = entries.map(() => new AbortController());
    const pending = new Set(entries.map((_, index) => index));
    let clearTimer: (() => void) | undefined;
    let finished = false;

    const removeAbortListener = () => {
      callerSignal?.removeEventListener("abort", onCallerAbort);
    };
    const clearResources = () => {
      const cleanup = clearTimer;
      clearTimer = undefined;
      try {
        cleanup?.();
      } catch {
        // Isolate timer disposal errors so listener removal and settlement still run.
      }
      removeAbortListener();
    };
    const finish = () => {
      if (finished) return;
      finished = true;
      clearResources();
      const found: SearchAllResult<R>["found"] = [];
      const skipped: SkippedSource[] = [];
      states.forEach((state) => {
        if (!state) return;
        if ("results" in state) found.push(state);
        else skipped.push(state);
      });
      resolve({ found, skipped });
    };
    const onCallerAbort = () => {
      if (finished) return;
      finished = true;
      const reason = callerSignal?.reason;
      for (const index of pending) controllers[index]!.abort(reason);
      clearResources();
      reject(reason);
    };
    const notify = (state: FoundSource<R> | SkippedSource) => {
      if (!onSource) return;
      try {
        const outcome: SourceOutcome<R> =
          "results" in state
            ? {
                status: "found",
                source: state.source,
                results: snapshotObserverValue(state.results) as R[],
                more: state.more,
              }
            : {
                status: "skipped",
                source: state.source,
                reason: state.reason,
                message: state.message,
                ...(state.retryAt === undefined
                  ? {}
                  : { retryAt: state.retryAt }),
              };
        void Promise.resolve(onSource(outcome)).catch(() => {});
      } catch {
        // Leave the deadline and remaining sources intact if the observer throws.
      }
    };
    const mark = (index: number, state: FoundSource<R> | SkippedSource) => {
      if (finished || !pending.delete(index)) return;
      states[index] = state;
      notify(state);
      if (pending.size === 0) finish();
    };
    const onTimeout = () => {
      if (finished) return;
      const timedOut: SkippedSource[] = [];
      for (const index of pending) {
        const state: SkippedSource = {
          source: entries[index]!.name,
          reason: "timeout",
          message: TIMEOUT_MESSAGE,
        };
        states[index] = state;
        timedOut.push(state);
        controllers[index]!.abort();
      }
      pending.clear();
      for (const state of timedOut) {
        if (finished) break;
        notify(state);
      }
      finish();
    };

    if (callerSignal?.aborted) {
      onCallerAbort();
      return;
    }
    callerSignal?.addEventListener("abort", onCallerAbort, { once: true });

    const startTimer =
      options.startTimer ??
      ((callback: () => void, ms: number) => {
        const timer = setTimeout(callback, ms);
        return () => clearTimeout(timer);
      });
    try {
      const disposeTimer = startTimer(onTimeout, options.timeLimitMs);
      if (finished) {
        try {
          disposeTimer();
        } catch {
          // Leave the already settled outcome intact if timer disposal throws.
        }
      } else {
        clearTimer = disposeTimer;
      }
    } catch (error) {
      if (!finished) {
        finished = true;
        clearResources();
        reject(error);
      }
      return;
    }

    entries.forEach((entry, index) => {
      if (finished) return;
      if (entry.captureFailed) {
        mark(index, {
          source: entry.name,
          reason: "error",
          message: ERROR_MESSAGE,
        });
        return;
      }
      try {
        const sourceInput = copyInput ? copyInput(input) : input;
        if (finished) return;
        Promise.resolve(
          Reflect.apply(entry.search!, entry.target, [
            sourceInput,
            controllers[index]!.signal,
          ]),
        ).then(
          (answer) => {
            if (finished || !pending.has(index)) return;
            let parsed: ReturnType<typeof readAnswer<R>>;
            try {
              parsed = readAnswer<R>(answer);
            } catch {
              parsed = undefined;
            }
            if (!parsed) {
              mark(index, {
                source: entry.name,
                reason: "bad-response",
                message: BAD_RESPONSE_MESSAGE,
              });
            } else if (parsed.ok) {
              mark(index, {
                source: entry.name,
                results: parsed.results,
                more: parsed.more,
              });
            } else {
              mark(index, {
                source: entry.name,
                reason: parsed.kind,
                message: parsed.message,
                ...(parsed.retryAt === undefined
                  ? {}
                  : { retryAt: parsed.retryAt }),
              });
            }
          },
          () =>
            mark(index, {
              source: entry.name,
              reason: "error",
              message: ERROR_MESSAGE,
            }),
        );
      } catch {
        mark(index, {
          source: entry.name,
          reason: "error",
          message: ERROR_MESSAGE,
        });
      }
    });
  });
}

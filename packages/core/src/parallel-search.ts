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

export type SearchAllResult<R> = {
  found: { source: string; results: R[]; more: boolean }[];
  skipped: SkippedSource[];
};

export type StartTimer = (callback: () => void, ms: number) => () => void;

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
  },
): Promise<SearchAllResult<R>> {
  if (
    !Number.isFinite(options.timeLimitMs) ||
    options.timeLimitMs < 1 ||
    options.timeLimitMs > MAX_TIMER_MS
  ) {
    throw new RangeError(
      "timeLimitMs must be between 1 and 2147483647 milliseconds",
    );
  }

  const names = new Set<string>();
  for (const source of sources) {
    if (names.has(source.source)) {
      throw new RangeError("source names must be unique");
    }
    names.add(source.source);
  }

  if (sources.length === 0) return Promise.resolve({ found: [], skipped: [] });

  return new Promise<SearchAllResult<R>>((resolve, reject) => {
    const states: (
      SearchAllResult<R>["found"][number] | SkippedSource | undefined
    )[] = Array(sources.length).fill(undefined);
    const controllers = sources.map(() => new AbortController());
    const pending = new Set(sources.map((_, index) => index));
    let clearTimer: (() => void) | undefined;
    let finished = false;

    const removeAbortListener = () => {
      options.signal?.removeEventListener("abort", onCallerAbort);
    };
    const clearResources = () => {
      clearTimer?.();
      clearTimer = undefined;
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
      for (const index of pending)
        controllers[index]!.abort(options.signal?.reason);
      clearResources();
      reject(options.signal?.reason);
    };
    const mark = (
      index: number,
      state: SearchAllResult<R>["found"][number] | SkippedSource,
    ) => {
      if (finished || !pending.delete(index)) return;
      states[index] = state;
      if (pending.size === 0) finish();
    };
    const onTimeout = () => {
      if (finished) return;
      for (const index of pending) {
        states[index] = {
          source: sources[index]!.source,
          reason: "timeout",
          message: TIMEOUT_MESSAGE,
        };
        controllers[index]!.abort();
      }
      pending.clear();
      finish();
    };

    if (options.signal?.aborted) {
      onCallerAbort();
      return;
    }
    options.signal?.addEventListener("abort", onCallerAbort, { once: true });

    const startTimer =
      options.startTimer ??
      ((callback: () => void, ms: number) => {
        const timer = setTimeout(callback, ms);
        return () => clearTimeout(timer);
      });
    clearTimer = startTimer(onTimeout, options.timeLimitMs);

    sources.forEach((source, index) => {
      if (finished) return;
      try {
        Promise.resolve(source.search(input, controllers[index]!.signal)).then(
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
                source: source.source,
                reason: "bad-response",
                message: BAD_RESPONSE_MESSAGE,
              });
            } else if (parsed.ok) {
              mark(index, {
                source: source.source,
                results: parsed.results,
                more: parsed.more,
              });
            } else {
              mark(index, {
                source: source.source,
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
              source: source.source,
              reason: "error",
              message: ERROR_MESSAGE,
            }),
        );
      } catch {
        mark(index, {
          source: source.source,
          reason: "error",
          message: ERROR_MESSAGE,
        });
      }
    });
  });
}

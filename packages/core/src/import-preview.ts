import { readBelt, type Belt, type BeltProblem } from "./belt-reader.ts";

export type ImportSource =
  { kind: "file"; path: string } | { kind: "link"; url: string };

export type ImportRow =
  | {
      kind: "skill";
      name: string;
      provider: string;
      repo: string;
      path: string;
      commit: string;
    }
  | {
      kind: "tool";
      server: string;
      tool: string;
      fingerprint: string;
      address: string | null;
    };

export type ImportFailureReason =
  | "not-https"
  | "too-large"
  | "timed-out"
  | "cancelled"
  | "not-found"
  | "not-text"
  | "unreachable"
  | "bad-redirect";

export type ImportResult =
  | {
      status: "preview";
      belt: Belt;
      text: string;
      description: string | null;
      rows: ImportRow[];
    }
  | { status: "invalid"; problems: BeltProblem[] }
  | { status: "failed"; reason: ImportFailureReason; message: string };

export type ImportDeps = {
  openFile: (path: string) => Promise<{
    isFile: boolean;
    chunks: AsyncIterable<Uint8Array>;
  }>;
  fetch: typeof fetch;
};

const DEFAULT_MAX_BYTES = 256 * 1024;
const DEFAULT_TIMEOUT_MS = 10_000;
const INITIAL_BUFFER_BYTES = 1024;
const READ_YIELD_INTERVAL = 64;
const MAX_REDIRECTS = 3;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const UNSAFE_TEXT =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;
const ABORTED = Symbol("aborted");

type DeadlineState = {
  signal: AbortSignal;
  reason: () => "cancelled" | "timed-out";
  cleanup: () => void;
};

function createDeadline(
  timeoutMs: number,
  callerSignal?: AbortSignal,
): DeadlineState {
  const controller = new AbortController();
  let abortReason: "cancelled" | "timed-out" = "timed-out";

  const onCallerAbort = () => {
    abortReason = "cancelled";
    controller.abort();
  };

  if (callerSignal) {
    if (callerSignal.aborted) {
      onCallerAbort();
    } else {
      callerSignal.addEventListener("abort", onCallerAbort, { once: true });
    }
  }

  const timer = setTimeout(() => {
    if (!controller.signal.aborted) {
      abortReason = "timed-out";
      controller.abort();
    }
  }, timeoutMs);

  return {
    signal: controller.signal,
    reason: () => abortReason,
    cleanup: () => {
      clearTimeout(timer);
      callerSignal?.removeEventListener("abort", onCallerAbort);
    },
  };
}

function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    promise.catch(() => {});
    return Promise.reject(ABORTED);
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(ABORTED);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

async function settleCancel(action: () => unknown): Promise<void> {
  try {
    const result = action();
    if (
      result &&
      typeof result === "object" &&
      "then" in result &&
      typeof (result as PromiseLike<unknown>).then === "function"
    ) {
      await Promise.race([
        Promise.resolve(result).catch(() => {}),
        new Promise<void>((resolve) => {
          const t = setTimeout(resolve, 0);
          t.unref?.();
        }),
      ]);
    }
  } catch {
    // Ignore errors from best-effort cancellation.
  }
}

function cancelBody(body: ReadableStream<Uint8Array> | null): Promise<void> {
  if (!body) return Promise.resolve();
  return settleCancel(() => body.cancel());
}

function cancelReader(
  reader: ReadableStreamDefaultReader<Uint8Array>,
): Promise<void> {
  return settleCancel(() => reader.cancel());
}

function cancelIterator(iterator: AsyncIterator<Uint8Array>): Promise<void> {
  if (typeof iterator.return !== "function") return Promise.resolve();
  return settleCancel(() => iterator.return!());
}

function hasUserinfoInAuthority(raw: string): boolean {
  const reference = raw.trim();
  const scheme = /^[A-Za-z][A-Za-z0-9+.-]*:/.exec(reference)?.[0];
  const afterScheme = scheme ? reference.slice(scheme.length) : reference;
  if (!afterScheme.startsWith("//")) return false;
  const authorityText = afterScheme.slice(2);
  const authority = authorityText.split(/[/?#]/, 1)[0] ?? "";
  return authority.includes("@");
}

function parseHttpsUrl(
  raw: string,
  base?: URL,
): { ok: true; url: URL } | { ok: false; message: string } {
  let parsed: URL;
  try {
    parsed = base ? new URL(raw, base) : new URL(raw);
  } catch {
    return {
      ok: false,
      message: "Link must be a valid HTTPS URL without username or password.",
    };
  }
  if (parsed.protocol !== "https:") {
    return { ok: false, message: "Link must use HTTPS." };
  }
  if (
    parsed.username !== "" ||
    parsed.password !== "" ||
    hasUserinfoInAuthority(raw)
  ) {
    return {
      ok: false,
      message: "Link must not include a username or password.",
    };
  }
  return { ok: true, url: parsed };
}

function yieldTurn(signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.reject(ABORTED);
  }
  return raceAbort(
    new Promise<void>((resolve) => {
      setImmediate(resolve);
    }),
    signal,
  );
}

type ByteAccumulator = {
  append: (chunk: Uint8Array) => boolean;
  bytes: () => Uint8Array;
};

function createByteAccumulator(maxBytes: number): ByteAccumulator {
  let buffer = new Uint8Array(0);
  let length = 0;

  return {
    append(chunk: Uint8Array): boolean {
      const size = chunk.byteLength;
      if (size > maxBytes - length) {
        return false;
      }
      if (size === 0) {
        return true;
      }
      const needed = length + size;
      if (needed > buffer.byteLength) {
        const grown = Math.max(
          needed,
          buffer.byteLength === 0
            ? INITIAL_BUFFER_BYTES
            : buffer.byteLength * 2,
        );
        const nextCapacity = Math.min(maxBytes, grown);
        const next = new Uint8Array(nextCapacity);
        if (length > 0) {
          next.set(buffer.subarray(0, length), 0);
        }
        buffer = next;
      }
      buffer.set(chunk, length);
      length = needed;
      return true;
    },
    bytes(): Uint8Array {
      return length === buffer.byteLength ? buffer : buffer.subarray(0, length);
    },
  };
}

function failed(reason: ImportFailureReason, message: string): ImportResult {
  return { status: "failed", reason, message };
}

function cleanDescription(value: string): string | null {
  const cleaned = value.replace(UNSAFE_TEXT, "");
  return cleaned.length > 0 ? cleaned : null;
}

function abortResult(deadline: DeadlineState): ImportResult {
  const reason = deadline.reason();
  return failed(
    reason,
    reason === "cancelled" ? "Import was cancelled." : "Import timed out.",
  );
}

async function readFileBytes(
  path: string,
  deps: ImportDeps,
  maxBytes: number,
  deadline: DeadlineState,
): Promise<
  { ok: true; bytes: Uint8Array } | { ok: false; result: ImportResult }
> {
  let handle: { isFile: boolean; chunks: AsyncIterable<Uint8Array> };
  const opening = deps.openFile(path);
  try {
    handle = await raceAbort(opening, deadline.signal);
  } catch (error) {
    if (error === ABORTED || deadline.signal.aborted) {
      void opening.then(
        (lateHandle) => {
          let iterator: AsyncIterator<Uint8Array>;
          try {
            iterator = lateHandle.chunks[Symbol.asyncIterator]();
          } catch {
            return;
          }
          return cancelIterator(iterator);
        },
        () => {},
      );
      return { ok: false, result: abortResult(deadline) };
    }
    const code =
      error && typeof error === "object" && "code" in error
        ? String((error as { code: unknown }).code)
        : "";
    if (code === "ENOENT" || code === "ENOTDIR") {
      return {
        ok: false,
        result: failed("not-found", "Belt file was not found."),
      };
    }
    return {
      ok: false,
      result: failed("unreachable", "Could not open the belt file."),
    };
  }

  const iterator = handle.chunks[Symbol.asyncIterator]();
  if (!handle.isFile) {
    await cancelIterator(iterator);
    return {
      ok: false,
      result: failed("not-found", "Belt path is not a regular file."),
    };
  }

  const accumulator = createByteAccumulator(maxBytes);
  let readsSinceYield = 0;
  try {
    while (true) {
      if (readsSinceYield >= READ_YIELD_INTERVAL) {
        readsSinceYield = 0;
        await yieldTurn(deadline.signal);
      }
      const step = await raceAbort(iterator.next(), deadline.signal);
      if (step.done) break;
      readsSinceYield++;
      if (!accumulator.append(step.value)) {
        await cancelIterator(iterator);
        return {
          ok: false,
          result: failed(
            "too-large",
            `Belt exceeds the ${maxBytes}-byte limit.`,
          ),
        };
      }
    }
  } catch (error) {
    await cancelIterator(iterator);
    if (error === ABORTED || deadline.signal.aborted) {
      return { ok: false, result: abortResult(deadline) };
    }
    return {
      ok: false,
      result: failed("unreachable", "Could not read the belt file."),
    };
  }

  return { ok: true, bytes: accumulator.bytes() };
}

async function readLinkBytes(
  initialUrl: URL,
  deps: ImportDeps,
  maxBytes: number,
  deadline: DeadlineState,
): Promise<
  { ok: true; bytes: Uint8Array } | { ok: false; result: ImportResult }
> {
  let currentUrl = initialUrl;

  for (let redirects = 0; ; redirects++) {
    let response: Response;
    try {
      response = await raceAbort(
        deps.fetch(currentUrl.href, {
          redirect: "manual",
          credentials: "omit",
          signal: deadline.signal,
        }),
        deadline.signal,
      );
    } catch (error) {
      if (error === ABORTED || deadline.signal.aborted) {
        return { ok: false, result: abortResult(deadline) };
      }
      return {
        ok: false,
        result: failed("unreachable", "Could not reach the belt link."),
      };
    }

    if (REDIRECT_STATUSES.has(response.status)) {
      await cancelBody(response.body);
      if (redirects >= MAX_REDIRECTS) {
        return {
          ok: false,
          result: failed("bad-redirect", "Too many redirects (maximum 3)."),
        };
      }
      const location = response.headers.get("location");
      if (!location) {
        return {
          ok: false,
          result: failed(
            "bad-redirect",
            "Redirect response is missing a Location header.",
          ),
        };
      }
      const checked = parseHttpsUrl(location, currentUrl);
      if (!checked.ok) {
        return { ok: false, result: failed("not-https", checked.message) };
      }
      currentUrl = checked.url;
      continue;
    }

    if (response.status === 404 || response.status === 410) {
      await cancelBody(response.body);
      return { ok: false, result: failed("not-found", "Belt was not found.") };
    }

    if (response.status !== 200) {
      await cancelBody(response.body);
      return {
        ok: false,
        result: failed(
          "unreachable",
          `Server returned status ${response.status}.`,
        ),
      };
    }

    if (!response.body) {
      return { ok: true, bytes: new Uint8Array(0) };
    }

    const reader = response.body.getReader();
    const accumulator = createByteAccumulator(maxBytes);
    let readsSinceYield = 0;
    try {
      while (true) {
        if (readsSinceYield >= READ_YIELD_INTERVAL) {
          readsSinceYield = 0;
          await yieldTurn(deadline.signal);
        }
        const step = await raceAbort(reader.read(), deadline.signal);
        if (step.done) break;
        readsSinceYield++;
        if (!accumulator.append(step.value)) {
          await cancelReader(reader);
          return {
            ok: false,
            result: failed(
              "too-large",
              `Belt exceeds the ${maxBytes}-byte limit.`,
            ),
          };
        }
      }
    } catch (error) {
      await cancelReader(reader);
      if (error === ABORTED || deadline.signal.aborted) {
        return { ok: false, result: abortResult(deadline) };
      }
      return {
        ok: false,
        result: failed("unreachable", "Could not read the belt response."),
      };
    }

    return { ok: true, bytes: accumulator.bytes() };
  }
}

export function projectImportRows(belt: Belt): ImportRow[] {
  const rows: ImportRow[] = [];
  for (const item of belt.items) {
    if (item.kind === "skill") {
      const provider = item.repo.split("/")[1] ?? "";
      rows.push({
        kind: "skill",
        name: item.name,
        provider,
        repo: item.repo,
        path: item.path,
        commit: item.commit,
      });
    } else {
      const address = item.package ?? item.url ?? null;
      for (const tool of item.tools) {
        rows.push({
          kind: "tool",
          server: item.server,
          tool: tool.name,
          fingerprint: tool.fingerprint,
          address,
        });
      }
    }
  }
  return rows;
}

export async function previewImport(
  source: ImportSource,
  deps: ImportDeps,
  o?: { maxBytes?: number; timeoutMs?: number; signal?: AbortSignal },
): Promise<ImportResult> {
  if (o?.signal?.aborted) {
    return failed("cancelled", "Import was cancelled.");
  }

  let initialUrl: URL | undefined;
  if (source.kind === "link") {
    const checked = parseHttpsUrl(source.url);
    if (!checked.ok) {
      return failed("not-https", checked.message);
    }
    initialUrl = checked.url;
  }

  const maxBytes = o?.maxBytes ?? DEFAULT_MAX_BYTES;
  const timeoutMs = o?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const deadline = createDeadline(timeoutMs, o?.signal);

  let bytesResult:
    { ok: true; bytes: Uint8Array } | { ok: false; result: ImportResult };
  try {
    bytesResult =
      source.kind === "file"
        ? await readFileBytes(source.path, deps, maxBytes, deadline)
        : await readLinkBytes(initialUrl!, deps, maxBytes, deadline);
  } finally {
    deadline.cleanup();
  }

  if (!bytesResult.ok) {
    return bytesResult.result;
  }

  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytesResult.bytes);
  } catch {
    return failed("not-text", "Belt content is not valid UTF-8 text.");
  }

  const parsed = readBelt(text, "local");
  if (!parsed.ok) {
    return { status: "invalid", problems: parsed.problems };
  }

  const { belt } = parsed;
  const rows = projectImportRows(belt);

  const description =
    belt.description === undefined ? null : cleanDescription(belt.description);

  return {
    status: "preview",
    belt,
    text,
    description,
    rows,
  };
}

import {
  GitHubSnapshotError,
  type FetchLike,
  type FetchResponseLike,
} from "./github-snapshot.ts";

export type GitPacket =
  | { kind: "data"; data: Uint8Array }
  | { kind: "flush" | "delimiter" | "response-end" };

export type GitHead = {
  commit: string;
  branch: string | null;
};

const FLUSH = Buffer.from("0000", "ascii");
const DELIMITER = Buffer.from("0001", "ascii");
const ERR_PREFIX = Buffer.from("ERR ", "ascii");
const DEFAULT_KEEP_MS = 5 * 60 * 1000;
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_LS_REFS_BYTES = 1024 * 1024;
const REPO_PATTERN =
  /^(?:github\.com\/)?([a-z0-9][a-z0-9-]*)\/([a-z0-9_.-]+)$/i;

export function packet(line: string): Uint8Array {
  const bytes = Buffer.from(line, "utf8");
  const length = bytes.length + 4;
  if (length > 0xffff)
    throw new RangeError("Git protocol packet exceeds maximum length");
  return Buffer.concat([
    Buffer.from(length.toString(16).padStart(4, "0"), "ascii"),
    bytes,
  ]);
}

export function readPackets(bytes: Uint8Array): GitPacket[] {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const packets: GitPacket[] = [];
  let offset = 0;
  while (offset < buf.length) {
    if (offset + 4 > buf.length)
      throw new GitHubSnapshotError(
        "bad-response",
        "Truncated Git protocol packet header",
      );
    const prefix = buf.toString("ascii", offset, offset + 4);
    if (!/^[0-9a-f]{4}$/i.test(prefix))
      throw new GitHubSnapshotError(
        "bad-response",
        "Invalid Git protocol packet length",
      );
    const length = parseInt(prefix, 16);
    if (length === 0) {
      packets.push({ kind: "flush" });
      offset += 4;
    } else if (length === 1) {
      packets.push({ kind: "delimiter" });
      offset += 4;
    } else if (length === 2) {
      packets.push({ kind: "response-end" });
      offset += 4;
    } else if (length < 4 || offset + length > buf.length) {
      throw new GitHubSnapshotError(
        "bad-response",
        "Malformed or truncated Git protocol packet",
      );
    } else {
      packets.push({
        kind: "data",
        data: bytes.subarray(offset + 4, offset + length),
      });
      offset += length;
    }
  }
  return packets;
}

function startsWithErr(data: Uint8Array): boolean {
  return (
    data.length >= ERR_PREFIX.length &&
    ERR_PREFIX.every((byte, index) => data[index] === byte)
  );
}

function protocolError(data: Uint8Array): GitHubSnapshotError {
  const text = new TextDecoder().decode(data).trim();
  const kind = /not our ref/i.test(text) ? "not-found" : "bad-response";
  return new GitHubSnapshotError(kind, `Git transport error: ${text}`);
}

export function commitRequest(commit: string): Uint8Array {
  const id = commit.toLowerCase();
  if (!/^[a-f\d]{40}$/.test(id))
    throw new GitHubSnapshotError(
      "bad-response",
      "Invalid Git commit object id",
    );
  return Buffer.concat([
    packet("command=fetch\n"),
    packet("object-format=sha1\n"),
    DELIMITER,
    packet("no-progress\n"),
    packet(`want ${id}\n`),
    packet("deepen 1\n"),
    packet("filter tree:0\n"),
    packet("done\n"),
    FLUSH,
  ]);
}

export function packFromResponse(bytes: Uint8Array): Uint8Array {
  const packets = readPackets(bytes);
  const packChunks: Uint8Array[] = [];
  let section: "none" | "shallow-info" | "packfile" | "other" = "none";
  let sawPackfile = false;
  for (const item of packets) {
    if (item.kind === "delimiter") {
      section = "none";
      continue;
    }
    if (item.kind !== "data") break;
    const { data } = item;
    if (section === "packfile") {
      if (data.length === 0)
        throw new GitHubSnapshotError(
          "bad-response",
          "Empty Git packfile packet",
        );
      const channel = data[0];
      if (channel === 1) {
        packChunks.push(data.subarray(1));
      } else if (channel === 2) {
        continue;
      } else if (channel === 3) {
        throw protocolError(data.subarray(1));
      } else if (startsWithErr(data)) {
        throw protocolError(data);
      } else {
        throw new GitHubSnapshotError(
          "bad-response",
          "Invalid Git packfile sideband channel",
        );
      }
      continue;
    }
    if (startsWithErr(data)) throw protocolError(data);
    if (section === "none") {
      const heading = new TextDecoder().decode(data).trim();
      if (heading === "shallow-info") section = "shallow-info";
      else if (heading === "packfile") {
        section = "packfile";
        sawPackfile = true;
      } else section = "other";
    }
  }
  if (!sawPackfile || packChunks.length === 0)
    throw new GitHubSnapshotError(
      "bad-response",
      "Git response contains no packfile",
    );
  return Buffer.concat(packChunks);
}

export async function raceAbort<T>(
  promise: Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    void promise.catch(() => {});
    throw new GitHubSnapshotError("offline", "GitHub request timed out");
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () =>
      reject(new GitHubSnapshotError("offline", "GitHub request timed out"));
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

export async function cancelReader(
  reader: { cancel(): Promise<void> },
  signal?: AbortSignal,
): Promise<void> {
  let cancelPromise: Promise<void>;
  try {
    cancelPromise = Promise.resolve(reader.cancel()).catch(() => {});
  } catch {
    return;
  }
  if (signal?.aborted) return;
  if (!signal) {
    await cancelPromise;
    return;
  }
  await new Promise<void>((resolve) => {
    const done = () => {
      signal.removeEventListener("abort", done);
      resolve();
    };
    signal.addEventListener("abort", done, { once: true });
    void cancelPromise.then(done);
  });
}

export async function readBoundedBody(
  response: FetchResponseLike,
  limit: number,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  if (signal?.aborted)
    throw new GitHubSnapshotError("offline", "GitHub request timed out");
  if (!response.body)
    throw new GitHubSnapshotError("bad-response", "Git transport has no body");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      if (signal?.aborted)
        throw new GitHubSnapshotError("offline", "GitHub request timed out");
      const chunk = await raceAbort(reader.read(), signal);
      if (chunk.done) break;
      if (!(chunk.value instanceof Uint8Array))
        throw new GitHubSnapshotError(
          "bad-response",
          "Invalid Git transport body",
        );
      if (chunk.value.byteLength > limit - size)
        throw new GitHubSnapshotError(
          "too-large",
          "Git commit transport exceeds limit",
        );
      size += chunk.value.byteLength;
      chunks.push(new Uint8Array(chunk.value));
    }
  } catch (error) {
    await cancelReader(reader, signal);
    throw error;
  }
  return Buffer.concat(chunks, size);
}

function parseHeadResponse(bytes: Uint8Array): GitHead {
  const packets = readPackets(bytes);
  for (const item of packets) {
    if (item.kind !== "data") {
      if (item.kind === "flush" || item.kind === "response-end") break;
      continue;
    }
    if (startsWithErr(item.data)) throw protocolError(item.data);
    const line = new TextDecoder().decode(item.data).replace(/\r?\n$/, "");
    const parts = line.split(" ");
    if (parts.length < 2 || parts[1] !== "HEAD") continue;
    const commit = parts[0]!.toLowerCase();
    if (!/^[a-f\d]{40}$/.test(commit))
      throw new GitHubSnapshotError(
        "bad-response",
        "Invalid HEAD commit object id",
      );
    let branch: string | null = null;
    for (const attr of parts.slice(2)) {
      if (attr.startsWith("symref-target:refs/heads/")) {
        const name = attr.slice("symref-target:refs/heads/".length);
        branch = name.length > 0 ? name : null;
      }
    }
    return { commit, branch };
  }
  throw new GitHubSnapshotError(
    "not-found",
    "GitHub repository HEAD not found",
  );
}

function rateLimitError(response: FetchResponseLike): GitHubSnapshotError {
  const reset = response.headers.get("x-ratelimit-reset");
  let resetTime: string | undefined;
  if (reset && /^\d+$/.test(reset)) {
    const date = new Date(Number(reset) * 1000);
    if (!Number.isNaN(date.getTime())) resetTime = date.toISOString();
  }
  return new GitHubSnapshotError(
    "rate-limited",
    "GitHub rate limit reached",
    resetTime,
  );
}

function cloneHead(head: GitHead): GitHead {
  return { commit: head.commit, branch: head.branch };
}

export function createHeadReader(o: {
  fetch: FetchLike;
  now(): number;
  keepMs?: number;
  timeoutMs?: number;
}): (repo: string) => Promise<GitHead> {
  const keepMs = o.keepMs ?? DEFAULT_KEEP_MS;
  const timeoutMs = o.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (
    !Number.isSafeInteger(keepMs) ||
    keepMs < 0 ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs <= 0
  )
    throw new TypeError("Invalid Git head reader limits");

  const cache = new Map<string, { value: GitHead; expiresAt: number }>();
  const pending = new Map<string, Promise<GitHead>>();
  const lsRefsBody = Buffer.concat([
    packet("command=ls-refs\n"),
    packet("object-format=sha1\n"),
    DELIMITER,
    packet("symrefs\n"),
    packet("ref-prefix HEAD\n"),
    FLUSH,
  ]);

  return async (repo: string): Promise<GitHead> => {
    const match = REPO_PATTERN.exec(repo);
    if (!match)
      throw new GitHubSnapshotError(
        "bad-response",
        "Invalid GitHub repository",
      );
    const [, owner, repository] = match;
    const key = `${owner!.toLowerCase()}/${repository!.toLowerCase()}`;
    const cached = cache.get(key);
    if (cached && o.now() < cached.expiresAt) return cloneHead(cached.value);
    const inflight = pending.get(key);
    if (inflight) return cloneHead(await inflight);

    let resolveTask!: (head: GitHead) => void;
    let rejectTask!: (error: unknown) => void;
    const task = new Promise<GitHead>((resolve, reject) => {
      resolveTask = resolve;
      rejectTask = reject;
    });
    pending.set(key, task);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    void (async () => {
      try {
        let response: FetchResponseLike;
        try {
          response = await o.fetch(
            `https://github.com/${encodeURIComponent(owner!)}/${encodeURIComponent(repository!)}.git/git-upload-pack`,
            {
              method: "POST",
              headers: {
                accept: "application/x-git-upload-pack-result",
                "content-type": "application/x-git-upload-pack-request",
                "Git-Protocol": "version=2",
              },
              signal: controller.signal,
              body: lsRefsBody,
            },
          );
        } catch {
          throw new GitHubSnapshotError("offline", "GitHub request failed");
        }
        if (
          (response.status >= 300 && response.status < 400) ||
          (response as { redirected?: boolean }).redirected === true
        )
          throw new GitHubSnapshotError(
            "bad-response",
            "GitHub returned a redirect",
          );
        if (response.status === 404)
          throw new GitHubSnapshotError("not-found", "GitHub object not found");
        if (response.status === 403 || response.status === 429)
          throw rateLimitError(response);
        if (!response.ok)
          throw new GitHubSnapshotError(
            "bad-response",
            "GitHub returned an unsuccessful response",
          );
        const bytes = await readBoundedBody(response, MAX_LS_REFS_BYTES);
        const head = parseHeadResponse(bytes);
        if (keepMs > 0)
          cache.set(key, {
            value: cloneHead(head),
            expiresAt: o.now() + keepMs,
          });
        resolveTask(head);
      } catch (error) {
        if (error instanceof GitHubSnapshotError) rejectTask(error);
        else
          rejectTask(
            new GitHubSnapshotError(
              controller.signal.aborted ? "offline" : "bad-response",
              controller.signal.aborted
                ? "GitHub request timed out"
                : "GitHub response could not be read",
            ),
          );
      } finally {
        clearTimeout(timer);
        if (pending.get(key) === task) pending.delete(key);
      }
    })();

    return cloneHead(await task);
  };
}

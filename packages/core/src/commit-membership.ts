export type CommitMembership =
  | { status: "member"; branch: string; tip: string }
  | { status: "not-member"; branch: string; tip: string }
  | {
      status: "unknown";
      reason:
        "offline" | "rate-limited" | "not-found" | "moved" | "invalid-response";
      retryAt?: number;
    };

export function isTrustedCommit(result: CommitMembership): boolean {
  return result.status === "member";
}

type MembershipOptions = {
  fetch: typeof fetch;
  now: () => number;
  tipMaxAgeMs?: number;
  timeoutMs?: number;
};

type Tip = { branch: string; tip: string; savedAt: number };
type RequestResult =
  | { ok: true; data: unknown }
  | { ok: false; result: Extract<CommitMembership, { status: "unknown" }> };

const API = "https://api.github.com";
const FULL_SHA = /^(?:[a-f\d]{40}|[a-f\d]{64})$/i;

function parseRepository(value: string): string {
  if (typeof value !== "string") throw new TypeError("Invalid repository");
  const normalized = value.replace(/^github\.com\//i, "").toLowerCase();
  if (
    !/^[a-z\d](?:[a-z\d-]*[a-z\d])?\/[a-z\d._-]+$/i.test(normalized) ||
    /\/(?:\.|\.\.)$/.test(normalized)
  ) {
    throw new TypeError("Repository must be owner/name");
  }
  return normalized;
}

function validObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function retryTime(response: Response, now: () => number): number | undefined {
  const retryAfter = response.headers.get("retry-after");
  if (retryAfter !== null) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds >= 0) return now() + seconds * 1000;
    const date = Date.parse(retryAfter);
    if (Number.isFinite(date)) return date;
  }
  const reset = response.headers.get("x-ratelimit-reset");
  if (reset !== null && /^\d+$/.test(reset)) return Number(reset) * 1000;
  return undefined;
}

function unknown(
  reason: Extract<CommitMembership, { status: "unknown" }>["reason"],
  retryAt?: number,
): Extract<CommitMembership, { status: "unknown" }> {
  return retryAt === undefined
    ? { status: "unknown", reason }
    : { status: "unknown", reason, retryAt };
}

export function createMembershipCheck({
  fetch: fetcher,
  now,
  tipMaxAgeMs = 5 * 60 * 1000,
  timeoutMs = 10_000,
}: MembershipOptions): (
  repository: string,
  commit: string,
) => Promise<CommitMembership> {
  const tips = new Map<string, Tip>();
  const refreshSequences = new Map<string, number>();

  async function request(url: string): Promise<RequestResult> {
    const controller = new AbortController();
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const timed = new Promise<never>((_, reject) => {
      timeout = setTimeout(() => {
        controller.abort();
        reject(new Error("Request timed out"));
      }, timeoutMs);
    });
    try {
      const operation = async (): Promise<RequestResult> => {
        const response = await fetcher(url, {
          headers: { Accept: "application/vnd.github+json" },
          redirect: "manual",
          signal: controller.signal,
        });
        if (response.status >= 300 && response.status < 400)
          return { ok: false, result: unknown("moved") };
        if (response.status === 404)
          return { ok: false, result: unknown("not-found") };
        if (
          response.status === 429 ||
          (response.status === 403 &&
            (response.headers.get("x-ratelimit-remaining") === "0" ||
              response.headers.has("retry-after")))
        ) {
          return {
            ok: false,
            result: unknown("rate-limited", retryTime(response, now)),
          };
        }
        if (!response.ok)
          return { ok: false, result: unknown("invalid-response") };
        try {
          return { ok: true, data: await response.json() };
        } catch (error) {
          return {
            ok: false,
            result: unknown(
              error instanceof SyntaxError ? "invalid-response" : "offline",
            ),
          };
        }
      };
      return await Promise.race([operation(), timed]);
    } catch {
      return { ok: false, result: unknown("offline") };
    } finally {
      if (timeout !== undefined) clearTimeout(timeout);
    }
  }

  async function readTip(
    repository: string,
  ): Promise<Tip | Extract<CommitMembership, { status: "unknown" }>> {
    const repositoryResult = await request(`${API}/repos/${repository}`);
    if (!repositoryResult.ok) return repositoryResult.result;
    const data = repositoryResult.data;
    if (
      !validObject(data) ||
      typeof data.full_name !== "string" ||
      typeof data.default_branch !== "string" ||
      data.default_branch.length === 0
    ) {
      return unknown("invalid-response");
    }
    if (data.full_name.toLowerCase() !== repository) return unknown("moved");
    const branch = data.default_branch;
    const branchResult = await request(
      `${API}/repos/${repository}/branches/${encodeURIComponent(branch)}`,
    );
    if (!branchResult.ok) return branchResult.result;
    const branchData = branchResult.data;
    if (
      !validObject(branchData) ||
      !validObject(branchData.commit) ||
      typeof branchData.commit.sha !== "string" ||
      !FULL_SHA.test(branchData.commit.sha)
    ) {
      return unknown("invalid-response");
    }
    return { branch, tip: branchData.commit.sha.toLowerCase(), savedAt: now() };
  }

  async function refreshTip(
    repository: string,
  ): Promise<Tip | Extract<CommitMembership, { status: "unknown" }>> {
    const sequence = (refreshSequences.get(repository) ?? 0) + 1;
    refreshSequences.set(repository, sequence);
    const refreshed = await readTip(repository);
    if ("status" in refreshed) return refreshed;
    if (refreshSequences.get(repository) === sequence) {
      tips.set(repository, refreshed);
    }
    return refreshed;
  }

  return async (repositoryInput, commitInput) => {
    const repository = parseRepository(repositoryInput);
    if (typeof commitInput !== "string" || !FULL_SHA.test(commitInput))
      throw new TypeError("Commit must be a full 40 or 64 character SHA");
    const commit = commitInput.toLowerCase();
    let remembered = tips.get(repository);
    if (remembered) {
      const age = now() - remembered.savedAt;
      if (!Number.isFinite(age) || age < 0 || age > tipMaxAgeMs) {
        tips.delete(repository);
        remembered = undefined;
      }
    }
    if (!remembered || now() - remembered.savedAt > tipMaxAgeMs) {
      const loaded = await refreshTip(repository);
      if ("status" in loaded) return loaded;
      remembered = loaded;
    }

    if (commit === remembered.tip)
      return {
        status: "member",
        branch: remembered.branch,
        tip: remembered.tip,
      };

    async function compare(tip: Tip): Promise<CommitMembership> {
      const result = await request(
        `${API}/repos/${repository}/compare/${commit}...${tip.tip}?per_page=1`,
      );
      if (!result.ok) return result.result;
      const data = result.data;
      if (
        !validObject(data) ||
        typeof data.status !== "string" ||
        !Number.isSafeInteger(data.behind_by) ||
        !Number.isSafeInteger(data.ahead_by) ||
        typeof data.behind_by !== "number" ||
        data.behind_by < 0 ||
        typeof data.ahead_by !== "number" ||
        data.ahead_by < 0 ||
        !validObject(data.merge_base_commit) ||
        typeof data.merge_base_commit.sha !== "string" ||
        !FULL_SHA.test(data.merge_base_commit.sha) ||
        data.merge_base_commit.sha.length !== commit.length ||
        tip.tip.length !== commit.length
      ) {
        return unknown("invalid-response");
      }
      const mergeBase = data.merge_base_commit.sha.toLowerCase();
      if (
        (data.status === "behind" &&
          data.behind_by > 0 &&
          data.ahead_by === 0 &&
          mergeBase === tip.tip) ||
        (data.status === "diverged" &&
          data.behind_by > 0 &&
          data.ahead_by > 0 &&
          mergeBase !== commit &&
          mergeBase !== tip.tip)
      ) {
        return { status: "not-member", branch: tip.branch, tip: tip.tip };
      }
      if (
        data.status === "ahead" &&
        data.behind_by === 0 &&
        data.ahead_by > 0 &&
        mergeBase === commit
      ) {
        return { status: "member", branch: tip.branch, tip: tip.tip };
      }
      return unknown("invalid-response");
    }

    const first = await compare(remembered);
    if (first.status !== "not-member") return first;

    const refreshed = await refreshTip(repository);
    if ("status" in refreshed) return refreshed;
    if (commit === refreshed.tip)
      return { status: "member", branch: refreshed.branch, tip: refreshed.tip };
    return compare(refreshed);
  };
}

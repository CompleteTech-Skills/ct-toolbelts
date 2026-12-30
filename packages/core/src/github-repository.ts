export type RepositoryOwner =
  | {
      status: "found";
      fullName: string;
      owner: string;
      ownerId: number;
      ownerKind: "organization" | "user";
    }
  | { status: "not-found" | "unavailable" };

type RepositoryLookupOptions = {
  fetch: typeof fetch;
  timeoutMs?: number;
};

type FetchResult =
  | { kind: "ok"; data: unknown }
  | { kind: "redirect"; status: number; location: string | null }
  | { kind: "not-found" }
  | { kind: "unavailable" };

const API = "https://api.github.com";
const REPOSITORY_PATTERN = /^[a-z\d](?:[a-z\d-]*[a-z\d])?\/[a-z\d._-]+$/i;
const REDIRECT_STATUSES = new Set([301, 302, 307, 308]);
const REDIRECT_PATH_REPOSITORIES = /^\/repositories\/\d+$/;
const REDIRECT_PATH_REPOS =
  /^\/repos\/([a-z\d](?:[a-z\d-]*[a-z\d])?\/[a-z\d._-]+)$/i;

function isValidRepositoryName(value: string): boolean {
  return REPOSITORY_PATTERN.test(value) && !/\/(?:\.|\.\.)$/.test(value);
}

function parseRepository(value: string): string {
  if (typeof value !== "string") throw new TypeError("Invalid repository");
  const normalized = value.replace(/^github\.com\//i, "").toLowerCase();
  if (!isValidRepositoryName(normalized)) {
    throw new TypeError("Repository must be owner/name");
  }
  return normalized;
}

function validObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function resolveRedirectUrl(
  location: string | null,
  baseUrl: string,
): string | null {
  if (location === null || location.length === 0) return null;
  if (location.includes("?") || location.includes("#")) return null;
  const authorityMatch = /^(?:[a-z][a-z\d+.-]*:)?\/\/([^/]*)/i.exec(location);
  if (authorityMatch !== null) {
    const authority = authorityMatch[1];
    if (authority !== "api.github.com") return null;
  }
  let resolved: URL;
  try {
    resolved = new URL(location, baseUrl);
  } catch {
    return null;
  }
  if (
    resolved.protocol !== "https:" ||
    resolved.host !== "api.github.com" ||
    resolved.hostname !== "api.github.com" ||
    resolved.port !== "" ||
    resolved.username !== "" ||
    resolved.password !== "" ||
    resolved.search !== "" ||
    resolved.hash !== ""
  ) {
    return null;
  }
  const path = resolved.pathname;
  if (REDIRECT_PATH_REPOSITORIES.test(path)) return resolved.href;
  const reposMatch = REDIRECT_PATH_REPOS.exec(path);
  if (reposMatch !== null && isValidRepositoryName(reposMatch[1])) {
    return resolved.href;
  }
  return null;
}

function parseRepositoryOwner(data: unknown): RepositoryOwner {
  if (!validObject(data) || typeof data.full_name !== "string") {
    return { status: "unavailable" };
  }
  const fullName = data.full_name;
  if (!isValidRepositoryName(fullName)) {
    return { status: "unavailable" };
  }
  const slashIndex = fullName.indexOf("/");
  const fullNameOwner = fullName.slice(0, slashIndex);
  const owner = data.owner;
  if (
    !validObject(owner) ||
    typeof owner.login !== "string" ||
    owner.login.toLowerCase() !== fullNameOwner.toLowerCase() ||
    typeof owner.id !== "number" ||
    !Number.isSafeInteger(owner.id) ||
    owner.id <= 0 ||
    (owner.type !== "Organization" && owner.type !== "User")
  ) {
    return { status: "unavailable" };
  }
  return {
    status: "found",
    fullName,
    owner: owner.login,
    ownerId: owner.id,
    ownerKind: owner.type === "Organization" ? "organization" : "user",
  };
}

export function createRepositoryLookup({
  fetch: fetcher,
  timeoutMs = 10_000,
}: RepositoryLookupOptions): (repo: string) => Promise<RepositoryOwner> {
  async function request(url: string): Promise<FetchResult> {
    const controller = new AbortController();
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const timed = new Promise<never>((_, reject) => {
      timeout = setTimeout(() => {
        controller.abort();
        reject(new Error("Request timed out"));
      }, timeoutMs);
    });
    try {
      const operation = async (): Promise<FetchResult> => {
        const response = await fetcher(url, {
          headers: { Accept: "application/vnd.github+json" },
          redirect: "manual",
          signal: controller.signal,
        });
        if (response.status >= 300 && response.status < 400) {
          return {
            kind: "redirect",
            status: response.status,
            location: response.headers.get("location"),
          };
        }
        if (response.status === 404) return { kind: "not-found" };
        if (
          response.status === 429 ||
          (response.status === 403 &&
            (response.headers.get("x-ratelimit-remaining") === "0" ||
              response.headers.has("retry-after"))) ||
          !response.ok
        ) {
          return { kind: "unavailable" };
        }
        try {
          return { kind: "ok", data: await response.json() };
        } catch {
          return { kind: "unavailable" };
        }
      };
      return await Promise.race([operation(), timed]);
    } catch {
      return { kind: "unavailable" };
    } finally {
      if (timeout !== undefined) clearTimeout(timeout);
    }
  }

  return async (repoInput) => {
    const repository = parseRepository(repoInput);
    const firstUrl = `${API}/repos/${repository}`;
    let result = await request(firstUrl);
    if (result.kind === "redirect") {
      if (!REDIRECT_STATUSES.has(result.status)) {
        return { status: "unavailable" };
      }
      const nextUrl = resolveRedirectUrl(result.location, firstUrl);
      if (nextUrl === null) return { status: "unavailable" };
      result = await request(nextUrl);
      if (result.kind === "redirect") return { status: "unavailable" };
    }
    if (result.kind === "not-found") return { status: "not-found" };
    if (result.kind !== "ok") return { status: "unavailable" };
    return parseRepositoryOwner(result.data);
  };
}

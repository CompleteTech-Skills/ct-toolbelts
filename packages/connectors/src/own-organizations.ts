import {
  checkListing,
  checkSearchInput,
  requestJson,
  type Connector,
  type ConnectorFailure,
  type ConnectorResult,
  type FetchLike,
  type SourceListing,
} from "./connector-contract.ts";

export type OwnListing = SourceListing & { private: boolean };

const GITHUB_API_ORIGIN = "https://api.github.com";
const GITHUB_LOGIN_RE =
  /^(?!.*--)[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const DEFAULT_MAX_REPOSITORIES = 20;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function sanitizeSearchText(text: string): string {
  return text
    .replace(/["']/g, " ")
    .replace(/[+-]?[A-Za-z0-9_-]+:[^\s]*/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function splitSkillPath(
  rawPath: string,
): { folder: string; fileName: string; name: string } | null {
  if (typeof rawPath !== "string" || rawPath.length === 0) return null;
  const parts = rawPath.split("/");
  if (parts.some((part) => part === "" || part === "." || part === ".."))
    return null;
  const fileName = parts[parts.length - 1];
  if (fileName !== "SKILL.md") return null;
  if (parts.length === 1) return { folder: ".", fileName, name: "" };
  const folderParts = parts.slice(0, -1);
  return {
    folder: folderParts.join("/"),
    fileName,
    name: folderParts[folderParts.length - 1],
  };
}

function splitFullName(
  fullName: string,
): { owner: string; repoName: string } | null {
  const parts = fullName.split("/");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  return { owner: parts[0], repoName: parts[1] };
}

function encodePathSegments(segments: string[]): string | null {
  try {
    return segments.map(encodeURIComponent).join("/");
  } catch (error) {
    if (error instanceof URIError) return null;
    throw error;
  }
}

function redactToken(value: string, token: string | null): string {
  if (!token) return value;
  return value.split(token).join("");
}

function sanitizeListing(
  listing: SourceListing,
  isPrivate: boolean,
  token: string | null,
): OwnListing {
  const clean: OwnListing = {
    source: listing.source,
    name: redactToken(listing.name, token),
    listingUrl: redactToken(listing.listingUrl, token),
    scores: listing.scores,
    private: isPrivate,
  };
  if (listing.description !== undefined)
    clean.description = redactToken(listing.description, token);
  if (listing.provider !== undefined)
    clean.provider = redactToken(listing.provider, token);
  if (listing.repo !== undefined) clean.repo = redactToken(listing.repo, token);
  if (listing.path !== undefined) clean.path = redactToken(listing.path, token);
  if (listing.refAndPath !== undefined)
    clean.refAndPath = redactToken(listing.refAndPath, token);
  if (listing.sourceVersion !== undefined)
    clean.sourceVersion = redactToken(listing.sourceVersion, token);
  if (listing.contentHash !== undefined)
    clean.contentHash = listing.contentHash;
  if (listing.official !== undefined) clean.official = listing.official;
  if (listing.tags !== undefined)
    clean.tags = listing.tags.map((tag) => redactToken(tag, token));
  if (listing.categories !== undefined)
    clean.categories = listing.categories.map((cat) => redactToken(cat, token));
  return clean;
}

function parseRetryAt(
  headers: { get(name: string): string | null },
  now: () => number,
): number | undefined {
  const retryAfter = headers.get("retry-after");
  if (retryAfter !== null && retryAfter.trim() !== "") {
    const seconds = Number(retryAfter);
    const parsed =
      Number.isFinite(seconds) && retryAfter.trim() !== ""
        ? now() + Math.max(0, seconds) * 1000
        : Date.parse(retryAfter);
    if (Number.isFinite(parsed)) return parsed;
  }
  const reset = headers.get("x-ratelimit-reset");
  if (reset !== null && reset.trim() !== "") {
    const resetSeconds = Number(reset);
    if (Number.isFinite(resetSeconds) && resetSeconds >= 0) {
      return resetSeconds * 1000;
    }
  }
  return undefined;
}

function createGitHubFetch(
  baseFetch: FetchLike,
  now: () => number,
): { fetch: FetchLike; takeRetryAt: () => number | undefined } {
  let pendingRetryAt: number | undefined;
  const wrapped: FetchLike = async (url, init) => {
    pendingRetryAt = undefined;
    let origin = "";
    try {
      origin = new URL(url).origin;
    } catch {
      origin = "";
    }
    const headers: Record<string, string> = { ...init.headers };
    if (origin !== GITHUB_API_ORIGIN) {
      for (const key of Object.keys(headers)) {
        if (key.toLowerCase() === "authorization") delete headers[key];
      }
    }
    const response = await baseFetch(url, { ...init, headers });
    if (response.status === 403) {
      const remaining = response.headers.get("x-ratelimit-remaining");
      const retryAfter = response.headers.get("retry-after");
      const hasRetryAfter = retryAfter !== null && retryAfter.trim() !== "";
      if ((remaining !== null && remaining.trim() === "0") || hasRetryAfter) {
        pendingRetryAt = parseRetryAt(response.headers, now);
        return {
          status: 429,
          headers: {
            get(name: string): string | null {
              if (name.toLowerCase() === "retry-after") return retryAfter;
              return response.headers.get(name);
            },
          },
          text: async () => "",
        };
      }
    }
    return response;
  };
  return {
    fetch: wrapped,
    takeRetryAt: () => {
      const value = pendingRetryAt;
      pendingRetryAt = undefined;
      return value;
    },
  };
}

function finishFailure(
  failure: ConnectorFailure,
  takeRetryAt: () => number | undefined,
): ConnectorFailure {
  const retryAt = takeRetryAt();
  if (failure.kind === "limit-reached" && retryAt !== undefined) {
    return { ...failure, retryAt };
  }
  return failure;
}

function buildHeaders(
  url: string,
  token: string | null,
): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
  };
  if (token !== null) {
    try {
      if (new URL(url).origin === GITHUB_API_ORIGIN) {
        headers.Authorization = `Bearer ${token}`;
      }
    } catch {
      // Never attach authorization if the URL cannot be parsed.
    }
  }
  return headers;
}

function addCandidate(
  candidate: {
    owner: string;
    repoName: string;
    path: string;
    name: string;
    listingUrl: string;
    description?: string;
    isPrivate: boolean;
  },
  token: string | null,
  seen: Set<string>,
  results: OwnListing[],
): boolean {
  const checked = checkListing({
    source: "github",
    name: candidate.name,
    listingUrl: candidate.listingUrl,
    ...(candidate.description !== undefined
      ? { description: candidate.description }
      : {}),
    provider: candidate.owner,
    repo: `github.com/${candidate.owner.toLowerCase()}/${candidate.repoName.toLowerCase()}`,
    path: candidate.path,
    scores: [],
  });
  if (!checked || !checked.repo || !checked.path) return false;
  const clean = sanitizeListing(checked, candidate.isPrivate, token);
  const key = `${clean.repo}#${clean.path}`;
  if (seen.has(key)) return true;
  seen.add(key);
  results.push(clean);
  return true;
}

export function createOwnOrganizationConnector(o: {
  fetch: FetchLike;
  now: () => number;
  organizations: () => Promise<readonly { login: string }[]>;
  token: () => Promise<string | null>;
  maxRepositories?: number;
}): Connector {
  const maxRepositories = o.maxRepositories ?? DEFAULT_MAX_REPOSITORIES;
  if (!Number.isInteger(maxRepositories) || maxRepositories < 0) {
    throw new RangeError("Invalid maxRepositories.");
  }

  return {
    source: "github",
    async search(rawInput, signal): Promise<ConnectorResult> {
      const input = checkSearchInput(rawInput);
      const limit = input.limit ?? 10;
      const page = input.page ?? 1;

      const rawOrganizations = await o.organizations();
      const seenLogins = new Set<string>();
      const targetLogins: string[] = [];
      for (const entry of rawOrganizations) {
        if (!entry || typeof entry.login !== "string") continue;
        const login = entry.login.trim();
        if (!GITHUB_LOGIN_RE.test(login)) continue;
        const lower = login.toLowerCase();
        if (seenLogins.has(lower)) continue;
        if (input.owner !== undefined && lower !== input.owner.toLowerCase())
          continue;
        seenLogins.add(lower);
        targetLogins.push(login);
      }

      if (targetLogins.length === 0) {
        return { ok: true, results: [], more: false, dropped: 0 };
      }

      const rawToken = await o.token();
      const token =
        typeof rawToken === "string" && rawToken.trim().length > 0
          ? rawToken.trim()
          : null;

      const { fetch: githubFetch, takeRetryAt } = createGitHubFetch(
        o.fetch,
        o.now,
      );
      const results: OwnListing[] = [];
      const seen = new Set<string>();
      let dropped = 0;
      let more = false;

      if (token !== null) {
        const cleanText = sanitizeSearchText(input.text);
        for (const login of targetLogins) {
          const url = new URL(`${GITHUB_API_ORIGIN}/search/code`);
          const q = cleanText
            ? `${cleanText} filename:SKILL.md org:${login}`
            : `filename:SKILL.md org:${login}`;
          url.searchParams.set("q", q);
          url.searchParams.set("per_page", String(limit));
          url.searchParams.set("per_page", String(limit));

          const lastOrgPage = Math.ceil(1000 / limit);
          const neededForPage = page * limit;
          let acceptedForOrg = 0;
          let orgHasMore = false;
          for (let orgPage = 1; orgPage <= lastOrgPage; orgPage += 1) {
            url.searchParams.set("page", String(orgPage));
            const response = await requestJson(githubFetch, url.href, {
              headers: buildHeaders(url.href, token),
              signal,
              now: o.now,
            });
            if (!response.ok) return finishFailure(response, takeRetryAt);
            if (
              !isRecord(response.body) ||
              !Array.isArray(response.body.items)
            ) {
              return {
                ok: false,
                kind: "bad-response",
                message: "The source returned an invalid response.",
              };
            }
            if (response.body.incomplete_results === true) more = true;

            for (const item of response.body.items) {
              if (
                !isRecord(item) ||
                typeof item.path !== "string" ||
                typeof item.html_url !== "string" ||
                !isRecord(item.repository) ||
                typeof item.repository.full_name !== "string"
              ) {
                dropped += 1;
                continue;
              }
              const parsedRepo = splitFullName(item.repository.full_name);
              const parsedPath = splitSkillPath(item.path);
              if (
                !parsedRepo ||
                !parsedPath ||
                parsedRepo.owner.toLowerCase() !== login.toLowerCase()
              ) {
                dropped += 1;
                continue;
              }
              const description =
                typeof item.repository.description === "string"
                  ? item.repository.description
                  : undefined;
              const resultsBefore = results.length;
              const added = addCandidate(
                {
                  owner: parsedRepo.owner,
                  repoName: parsedRepo.repoName,
                  path: parsedPath.folder,
                  name:
                    parsedPath.folder === "."
                      ? parsedRepo.repoName
                      : parsedPath.name,
                  listingUrl: item.html_url,
                  description,
                  isPrivate: item.repository.private === true,
                },
                token,
                seen,
                results,
              );
              if (!added) dropped += 1;
              else if (results.length > resultsBefore) acceptedForOrg += 1;
            }
            orgHasMore = response.body.items.length >= limit;
            if (acceptedForOrg >= neededForPage) {
              orgHasMore =
                response.body.items.length >= limit &&
                !(
                  typeof response.body.total_count === "number" &&
                  Number.isFinite(response.body.total_count) &&
                  orgPage * limit >= response.body.total_count
                );
              break;
            }
            if (
              response.body.items.length < limit ||
              (typeof response.body.total_count === "number" &&
                Number.isFinite(response.body.total_count) &&
                orgPage * limit >= response.body.total_count)
            ) {
              orgHasMore = false;
              break;
            }
          }
          if (orgHasMore) more = true;
        }
      } else {
        const words = input.text
          .toLowerCase()
          .split(/\s+/)
          .filter((word) => word.length > 0);
        let scannedRepos = 0;
        const seenRepositories = new Set<string>();

        for (const login of targetLogins) {
          if (scannedRepos >= maxRepositories) {
            more = true;
            break;
          }
          const reposUrl = new URL(
            `${GITHUB_API_ORIGIN}/orgs/${encodeURIComponent(login)}/repos`,
          );
          reposUrl.searchParams.set("type", "public");
          reposUrl.searchParams.set("sort", "pushed");
          reposUrl.searchParams.set("per_page", "100");

          const reposResponse = await requestJson(githubFetch, reposUrl.href, {
            headers: buildHeaders(reposUrl.href, null),
            signal,
            now: o.now,
          });
          if (!reposResponse.ok)
            return finishFailure(reposResponse, takeRetryAt);
          if (!Array.isArray(reposResponse.body)) {
            return {
              ok: false,
              kind: "bad-response",
              message: "The source returned an invalid response.",
            };
          }
          if (reposResponse.body.length >= 100) more = true;

          for (const repo of reposResponse.body) {
            if (scannedRepos >= maxRepositories) {
              more = true;
              break;
            }
            if (
              !isRecord(repo) ||
              typeof repo.full_name !== "string" ||
              typeof repo.default_branch !== "string" ||
              repo.default_branch.length === 0
            ) {
              dropped += 1;
              continue;
            }
            if (repo.private === true) continue;
            const parsedRepo = splitFullName(repo.full_name);
            if (
              !parsedRepo ||
              parsedRepo.owner.toLowerCase() !== login.toLowerCase()
            ) {
              dropped += 1;
              continue;
            }
            const repositoryKey = `${parsedRepo.owner.toLowerCase()}/${parsedRepo.repoName.toLowerCase()}`;
            if (seenRepositories.has(repositoryKey)) continue;
            const encodedRepo = encodePathSegments([
              parsedRepo.owner,
              parsedRepo.repoName,
            ]);
            const encodedBranch = encodePathSegments([repo.default_branch]);
            if (encodedRepo === null || encodedBranch === null) {
              dropped += 1;
              continue;
            }
            seenRepositories.add(repositoryKey);
            scannedRepos += 1;

            const treeUrl = new URL(
              `${GITHUB_API_ORIGIN}/repos/${encodedRepo}/git/trees/${encodedBranch}`,
            );
            treeUrl.searchParams.set("recursive", "1");

            const treeFetch: FetchLike = async (url, init) => {
              const response = await githubFetch(url, init);
              const empty = response.status === 409;
              return {
                status: empty ? 200 : response.status,
                headers: response.headers,
                async text() {
                  if (empty) return JSON.stringify({ tree: [] });
                  const raw = await response.text();
                  if (
                    new TextEncoder().encode(raw).byteLength >
                    2 * 1024 * 1024
                  ) {
                    return JSON.stringify({ truncated: true, tree: [] });
                  }
                  return raw;
                },
              };
            };
            const treeResponse = await requestJson(treeFetch, treeUrl.href, {
              headers: buildHeaders(treeUrl.href, null),
              signal,
              now: o.now,
            });
            if (!treeResponse.ok)
              return finishFailure(treeResponse, takeRetryAt);
            if (
              !isRecord(treeResponse.body) ||
              !Array.isArray(treeResponse.body.tree)
            ) {
              return {
                ok: false,
                kind: "bad-response",
                message: "The source returned an invalid response.",
              };
            }
            if (treeResponse.body.truncated === true) more = true;

            const description =
              typeof repo.description === "string"
                ? repo.description
                : undefined;

            for (const entry of treeResponse.body.tree) {
              if (!isRecord(entry) || typeof entry.path !== "string") continue;
              if (entry.type !== undefined && entry.type !== "blob") continue;
              const parsedPath = splitSkillPath(entry.path);
              if (!parsedPath) continue;

              const haystack =
                `${parsedRepo.repoName} ${description ?? ""} ${parsedPath.folder === "." ? "" : parsedPath.folder}`.toLowerCase();
              if (!words.every((word) => haystack.includes(word))) continue;

              const encodedPath = encodePathSegments(entry.path.split("/"));
              if (encodedPath === null) {
                dropped += 1;
                continue;
              }
              const listingUrl = `https://github.com/${encodedRepo}/blob/${encodedBranch}/${encodedPath}`;
              const added = addCandidate(
                {
                  owner: parsedRepo.owner,
                  repoName: parsedRepo.repoName,
                  path: parsedPath.folder,
                  name:
                    parsedPath.folder === "."
                      ? parsedRepo.repoName
                      : parsedPath.name,
                  listingUrl,
                  description,
                  isPrivate: false,
                },
                null,
                seen,
                results,
              );
              if (!added) dropped += 1;
            }
          }
        }
      }

      const offset = (page - 1) * limit;
      const pageResults = results.slice(offset, offset + limit);
      if (results.length > offset + limit) more = true;
      return { ok: true, results: pageResults, more, dropped };
    },
  };
}

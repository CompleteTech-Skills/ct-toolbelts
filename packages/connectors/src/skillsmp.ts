import {
  checkListing,
  checkSearchInput,
  requestJson,
  type Connector,
  type ConnectorResult,
  type FetchLike,
  type SearchInput,
  type SourceListing,
} from "./connector-contract.ts";

const SEARCH_URL = "https://skillsmp.com/api/v1/skills/search";
const SOURCE = "skillsmp";
const MAX_REACHABLE_RESULTS = 1_000;
const LIMIT_CODES = ["RATE_LIMITED", "DAILY_QUOTA_EXCEEDED"] as const;

// Note: No keyed SkillsMP response has been recorded in fixtures yet.
// Keyed requests follow the documented Bearer header format.

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function validateApiKey(apiKey: string | undefined): string | undefined {
  if (apiKey === undefined) return undefined;
  if (
    typeof apiKey !== "string" ||
    apiKey.length === 0 ||
    /[\s\u0000-\u001f\u007f-\u009f]/.test(apiKey)
  ) {
    throw new RangeError("Invalid API key.");
  }
  return apiKey;
}

function isSkillsmpListingUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const parsed = new URL(value);
    return (
      parsed.protocol === "https:" &&
      parsed.host === "skillsmp.com" &&
      parsed.username === "" &&
      parsed.password === ""
    );
  } catch {
    return false;
  }
}

function parseGithubUrl(value: unknown): {
  repo?: string;
  refAndPath?: string;
} {
  if (typeof value !== "string") return {};
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return {};
  }
  if (
    parsed.protocol !== "https:" ||
    parsed.host !== "github.com" ||
    parsed.username !== "" ||
    parsed.password !== ""
  ) {
    return {};
  }
  const match = /^\/([^/]+)\/([^/]+)(?:\/(.*))?$/.exec(parsed.pathname);
  if (!match) return {};
  const owner = match[1].toLowerCase();
  const name = match[2].toLowerCase();
  const result: { repo?: string; refAndPath?: string } = {
    repo: `github.com/${owner}/${name}`,
  };
  const rest = match[3];
  if (rest !== undefined && rest.startsWith("tree/")) {
    const encoded = rest.slice("tree/".length);
    if (encoded.length > 0) {
      try {
        const decoded = decodeURIComponent(encoded);
        if (decoded.length > 0) result.refAndPath = decoded;
      } catch {
        // Ignore malformed percent-encoding.
      }
    }
  }
  return result;
}

function mapSkill(
  item: unknown,
  ownerFilter: string | undefined,
): SourceListing | null {
  if (!isRecord(item)) return null;
  if (!isSkillsmpListingUrl(item.skillUrl)) return null;
  const author = typeof item.author === "string" ? item.author : undefined;
  const github = parseGithubUrl(item.githubUrl);
  const scores =
    typeof item.stars === "number" &&
    Number.isSafeInteger(item.stars) &&
    item.stars >= 0
      ? [{ label: "GitHub stars", value: item.stars }]
      : [];
  const listing = checkListing({
    source: SOURCE,
    name: item.name,
    description: item.description,
    provider: author,
    listingUrl: item.skillUrl,
    repo: github.repo,
    refAndPath: github.refAndPath,
    scores,
  });
  if (!listing) return null;
  if (
    ownerFilter !== undefined &&
    listing.provider?.toLowerCase() !== ownerFilter.toLowerCase()
  ) {
    return null;
  }
  return listing;
}

export function createSkillsmpConnector(options: {
  fetch: FetchLike;
  now: () => number;
  apiKey?: string;
}): Connector {
  const apiKey = validateApiKey(options.apiKey);
  return {
    source: SOURCE,
    async search(
      input: SearchInput,
      signal?: AbortSignal,
    ): Promise<ConnectorResult> {
      const checked = checkSearchInput(input);
      const limit = checked.limit ?? 10;
      const page = checked.page ?? 1;
      const lastPage = Math.ceil(MAX_REACHABLE_RESULTS / limit);
      if (page > lastPage) {
        return { ok: true, results: [], more: false, dropped: 0 };
      }

      const params = new URLSearchParams();
      params.set("q", checked.text);
      params.set("limit", String(limit));
      if (checked.owner !== undefined) params.set("creator", checked.owner);
      if (page > 1) params.set("page", String(page));
      const url = `${SEARCH_URL}?${params.toString()}`;
      const headers: Record<string, string> =
        apiKey === undefined ? {} : { Authorization: `Bearer ${apiKey}` };
      const response = await requestJson(options.fetch, url, {
        headers,
        signal,
        now: options.now,
        limitCodes: LIMIT_CODES,
      });
      if (!response.ok) return response;
      const body = response.body;
      if (
        !isRecord(body) ||
        body.success !== true ||
        !isRecord(body.data) ||
        !Array.isArray(body.data.skills)
      ) {
        return {
          ok: false,
          kind: "bad-response",
          message: "The source returned an invalid response.",
        };
      }
      const results: SourceListing[] = [];
      let dropped = 0;
      for (const item of body.data.skills) {
        const listing = mapSkill(item, checked.owner);
        if (listing === null) dropped += 1;
        else results.push(listing);
      }
      const pagination = isRecord(body.data.pagination)
        ? body.data.pagination
        : undefined;
      const more = page < lastPage && pagination?.hasNext === true;
      const total =
        pagination !== undefined &&
        typeof pagination.total === "number" &&
        Number.isSafeInteger(pagination.total) &&
        pagination.total >= 0
          ? { count: pagination.total, exact: pagination.totalIsExact === true }
          : undefined;
      return {
        ok: true,
        results,
        more,
        ...(total === undefined ? {} : { total }),
        dropped,
      };
    },
  };
}

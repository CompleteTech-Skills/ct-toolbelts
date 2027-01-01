import {
  checkListing,
  checkSearchInput,
  requestJson,
  type Connector,
  type FetchLike,
  type SearchInput,
} from "./connector-contract.ts";

const ENDPOINT = "https://agentskill.sh/api/skills";
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function stringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((item): item is string => typeof item === "string");
}

function encodeSlugSegment(segment: string): string | null {
  for (let i = 0; i < segment.length; i += 1) {
    const code = segment.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = segment.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        i += 1;
        continue;
      }
      return null;
    }
    if (code >= 0xdc00 && code <= 0xdfff) return null;
  }
  try {
    return encodeURIComponent(segment);
  } catch {
    return null;
  }
}

function toListingUrl(slug: string): string | null {
  const encoded: string[] = [];
  for (const part of slug.split("/")) {
    const value = encodeSlugSegment(part);
    if (value === null) return null;
    encoded.push(value);
  }
  return `https://agentskill.sh/${encoded.join("/")}`;
}

export function createAgentskillShConnector(options: {
  fetch: FetchLike;
  now: () => number;
}): Connector {
  return {
    source: "agentskill.sh",
    async search(input: SearchInput, signal?: AbortSignal) {
      const checked = checkSearchInput(input);
      const limit = checked.limit ?? 10;
      const page = checked.page ?? 1;
      const url = new URL(ENDPOINT);
      url.searchParams.set("q", checked.text);
      url.searchParams.set("limit", String(limit));
      if (page > 1) url.searchParams.set("page", String(page));

      // This endpoint can be unreachable; requestJson reports that as an offline source.
      const response = await requestJson(options.fetch, url.href, {
        now: options.now,
        signal,
      });
      if (!response.ok) return response;
      if (!isRecord(response.body) || !Array.isArray(response.body.data)) {
        return {
          ok: false,
          kind: "bad-response",
          message: "The source returned an invalid response.",
        };
      }

      const results = [];
      let dropped = 0;
      for (const item of response.body.data) {
        if (!isRecord(item)) {
          dropped += 1;
          continue;
        }
        const slug = typeof item.slug === "string" ? item.slug : "";
        if (!slug.trim()) {
          dropped += 1;
          continue;
        }
        const listingUrl = toListingUrl(slug);
        if (!listingUrl) {
          dropped += 1;
          continue;
        }
        const candidate: Record<string, unknown> = {
          source: "agentskill.sh",
          name: item.name,
          listingUrl,
          scores: [],
        };
        if (typeof item.description === "string")
          candidate.description = item.description;
        if (typeof item.githubOwner === "string")
          candidate.provider = item.githubOwner;
        if (
          typeof item.githubOwner === "string" &&
          typeof item.githubRepo === "string"
        ) {
          candidate.repo =
            `github.com/${item.githubOwner}/${item.githubRepo}`.toLowerCase();
          if (typeof item.githubPath === "string") {
            candidate.path = /^SKILL\.md$/i.test(item.githubPath)
              ? "."
              : item.githubPath.replace(/\/SKILL\.md$/i, "");
          }
        }
        const scores: { label: string; value: number; max?: number }[] = [];
        if (
          typeof item.securityScore === "number" &&
          Number.isFinite(item.securityScore) &&
          item.securityScore >= 0 &&
          item.securityScore <= 100
        )
          scores.push({
            label: "agentskill.sh security score",
            value: item.securityScore,
            max: 100,
          });
        for (const key of ["installCount", "githubStars"] as const) {
          const count = item[key];
          if (
            typeof count === "number" &&
            Number.isSafeInteger(count) &&
            count >= 0
          )
            scores.push({
              label: key,
              value: count,
            });
        }
        candidate.scores = scores;
        const tags = stringArray(item.tags);
        if (tags) candidate.tags = tags;
        const categories = stringArray(item.jobCategories);
        if (categories) candidate.categories = categories;

        const listing = checkListing(candidate);
        if (
          !listing ||
          (checked.owner &&
            listing.provider?.toLowerCase() !== checked.owner.toLowerCase())
        ) {
          dropped += 1;
          continue;
        }
        results.push(listing);
      }

      const total = response.body.total;
      return {
        ok: true,
        results,
        more: response.body.hasMore === true,
        ...(typeof total === "number" &&
        Number.isSafeInteger(total) &&
        total >= 0
          ? {
              total: {
                count: total,
                exact: response.body.totalExact === true,
              },
            }
          : {}),
        dropped,
      };
    },
  };
}

import {
  checkListing,
  type ConnectorFailure,
  type ConnectorResult,
  type SourceListing,
  type SourceScore,
} from "./connector-contract.ts";

const SOURCE = "skills-directory";
const PUBLIC_SKILL_BASE_URL = "https://www.skillsdirectory.com/skills/";
const BAD_RESPONSE: ConnectorFailure = {
  ok: false,
  kind: "bad-response",
  message: "The source returned an invalid response.",
};
const SIGN_IN_NEEDED: ConnectorFailure = {
  ok: false,
  kind: "sign-in-needed",
  message: "Skills Directory was skipped because it needs a user API key.",
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function cleanSlug(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (
    !trimmed ||
    trimmed === "." ||
    trimmed === ".." ||
    trimmed.includes("/") ||
    trimmed.includes("\\") ||
    /[\u0000-\u001f\u007f-\u009f]/.test(trimmed) ||
    /\p{Cs}/u.test(trimmed)
  ) {
    return undefined;
  }
  return trimmed;
}

function toGithubRepo(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  const match =
    /^([A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?)\/([A-Za-z0-9._-]+)$/.exec(
      trimmed,
    );
  if (!match) return undefined;
  const owner = match[1];
  const repo = match[2];
  if (repo === "." || repo === "..") return undefined;
  return `github.com/${owner.toLowerCase()}/${repo.toLowerCase()}`;
}

function mapRegistrySkill(item: unknown): SourceListing | null {
  if (!isRecord(item)) return null;
  const slug = cleanSlug(item.slug);
  if (!slug) return null;

  const scores: SourceScore[] = [];
  if (
    typeof item.stars === "number" &&
    Number.isFinite(item.stars) &&
    item.stars >= 0
  ) {
    scores.push({ label: "GitHub stars", value: item.stars });
  }

  const candidate: Record<string, unknown> = {
    source: SOURCE,
    name: item.name,
    listingUrl: `${PUBLIC_SKILL_BASE_URL}${encodeURIComponent(slug)}`,
    scores,
  };

  if (typeof item.description === "string" && item.description.trim() !== "") {
    candidate.description = item.description;
  }
  if (typeof item.author === "string" && item.author.trim() !== "") {
    candidate.provider = item.author;
  }
  const repo = toGithubRepo(item.repository);
  if (repo !== undefined) {
    candidate.repo = repo;
  }
  if (Array.isArray(item.tags)) {
    candidate.tags = item.tags.filter(
      (tag): tag is string => typeof tag === "string",
    );
  }
  if (typeof item.category === "string" && item.category.trim() !== "") {
    candidate.categories = [item.category];
  }

  // Unavailable grades, paths, commits, and official markers are left absent.
  // Never interpret `verified` as official.
  return checkListing(candidate);
}

export function mapSkillsDirectoryMainApiResponse(response: {
  status: number;
  body: unknown;
}): ConnectorFailure {
  if (
    !isRecord(response) ||
    response.status !== 401 ||
    !isRecord(response.body) ||
    !isRecord(response.body.error) ||
    response.body.error.code !== "MISSING_API_KEY"
  ) {
    return BAD_RESPONSE;
  }
  return SIGN_IN_NEEDED;
}

export function mapSkillsDirectoryRegistryResponse(
  body: unknown,
): ConnectorResult {
  if (
    !isRecord(body) ||
    body.registry !== "skillsdirectory" ||
    !Array.isArray(body.skills)
  ) {
    return BAD_RESPONSE;
  }

  const results: SourceListing[] = [];
  let dropped = 0;
  for (const item of body.skills) {
    const listing = mapRegistrySkill(item);
    if (listing === null) dropped += 1;
    else results.push(listing);
  }

  const pagination = isRecord(body.pagination) ? body.pagination : undefined;
  const more = pagination?.hasMore === true;
  const total =
    pagination !== undefined &&
    typeof pagination.total === "number" &&
    Number.isInteger(pagination.total) &&
    pagination.total >= 0
      ? { count: pagination.total, exact: false }
      : undefined;

  return {
    ok: true,
    results,
    more,
    ...(total === undefined ? {} : { total }),
    dropped,
  };
}

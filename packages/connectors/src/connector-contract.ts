export type SearchInput = {
  text: string;
  owner?: string;
  limit?: number;
  page?: number;
};
export type SourceScore = {
  label: string;
  value: number | string;
  max?: number;
};
export type SourceListing = {
  source: string;
  name: string;
  /** Full cleaned name for shared home results at or beyond the display boundary. */
  identityName?: string;
  listingUrl: string;
  description?: string;
  provider?: string;
  repo?: string;
  path?: string;
  refAndPath?: string;
  sourceVersion?: string;
  contentHash?: string;
  scores: SourceScore[];
  official?: { basis: string };
  tags?: string[];
  categories?: string[];
};
export type FailureKind =
  | "offline"
  | "limit-reached"
  | "sign-in-needed"
  | "bad-response"
  | "not-installed";
export type ConnectorFailure = {
  ok: false;
  kind: FailureKind;
  message: string;
  retryAt?: number;
};
export type ConnectorResult =
  | {
      ok: true;
      results: SourceListing[];
      more: boolean;
      total?: { count: number; exact: boolean };
      dropped: number;
    }
  | ConnectorFailure;
export interface Connector {
  readonly source: string;
  search(input: SearchInput, signal?: AbortSignal): Promise<ConnectorResult>;
}
export type FetchLike = (
  url: string,
  init: {
    method: "GET";
    headers: Record<string, string>;
    redirect: "error";
    signal?: AbortSignal;
  },
) => Promise<{
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}>;

export class UnexpectedRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnexpectedRequestError";
  }
}

export const stripUnsafe = (value: string): string =>
  value.replace(
    /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u206f\ufeff]/g,
    "",
  );
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function checkSearchInput(input: SearchInput): SearchInput {
  if (!isRecord(input) || typeof input.text !== "string")
    throw new RangeError("Invalid search input.");
  const text = input.text.trim();
  if (text.length < 1 || text.length > 200)
    throw new RangeError("Invalid search input.");
  if (
    input.owner !== undefined &&
    (typeof input.owner !== "string" ||
      !/^(?!.*--)[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/.test(
        input.owner,
      ))
  ) {
    throw new RangeError("Invalid search input.");
  }
  const limit = input.limit ?? 10;
  const page = input.page ?? 1;
  if (
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 50 ||
    !Number.isInteger(page) ||
    page < 1
  ) {
    throw new RangeError("Invalid search input.");
  }
  return {
    text,
    ...(input.owner === undefined ? {} : { owner: input.owner }),
    limit,
    page,
  };
}

function cleanString(value: unknown, maxLength?: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const clean = stripUnsafe(value).trim();
  return maxLength === undefined ? clean : displayPrefix(clean, maxLength);
}

function displayPrefix(clean: string, maxLength: number): string {
  if (clean.length <= maxLength) return clean;
  const prefix = clean.slice(0, maxLength);
  return /[\uD800-\uDBFF]$/.test(prefix) ? prefix.slice(0, -1) : prefix;
}

/** Reuse a carried name only if it produced this display prefix. */
export function fullListingName(name: string, identityName?: unknown): string {
  const clean = stripUnsafe(name).trim();
  const full = cleanString(identityName);
  return full &&
    full.length > 200 &&
    displayPrefix(full, 200).trimEnd() === clean
    ? full
    : clean;
}

// Older connectors kept only the display, sometimes stopping one code unit
// early for a surrogate pair. Check before trimming any trailing whitespace.
export function unconfirmedHomeDisplay(
  name: string,
  identityName?: unknown,
): boolean {
  return (
    name.length >= 199 &&
    name.length <= 200 &&
    (typeof identityName !== "string" ||
      cleanString(identityName) !== identityName ||
      displayPrefix(identityName, 200) !== name)
  );
}

export function isUnconfirmedHomeListing(value: unknown): boolean {
  return (
    isRecord(value) &&
    value.listingUrl === "https://skills.sh/" &&
    !(value.repo && value.path) &&
    typeof value.name === "string" &&
    unconfirmedHomeDisplay(value.name, value.identityName)
  );
}

export function checkListing(value: unknown): SourceListing | null {
  if (!isRecord(value)) return null;
  const source = cleanString(value.source);
  const name = cleanString(value.name);
  const listingUrl = cleanString(value.listingUrl);
  if (
    !source ||
    !/^[a-z0-9][a-z0-9.-]{0,63}$/.test(source) ||
    !name ||
    !listingUrl ||
    !Array.isArray(value.scores)
  )
    return null;
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(listingUrl);
  } catch {
    return null;
  }
  if (
    parsedUrl.protocol !== "https:" ||
    parsedUrl.username ||
    parsedUrl.password
  )
    return null;
  const scores: SourceScore[] = [];
  for (const item of value.scores) {
    if (!isRecord(item)) return null;
    const label = cleanString(item.label);
    if (
      !label ||
      !(
        typeof item.value === "string" ||
        (typeof item.value === "number" && Number.isFinite(item.value))
      )
    )
      return null;
    const score: SourceScore = {
      label,
      value:
        typeof item.value === "string"
          ? stripUnsafe(item.value).trim()
          : item.value,
    };
    if (item.max !== undefined) {
      if (typeof item.max !== "number" || !Number.isFinite(item.max))
        return null;
      score.max = item.max;
    }
    scores.push(score);
  }
  const sharedHome =
    source === "skills.sh" && parsedUrl.href === "https://skills.sh/";
  const fullName = sharedHome
    ? fullListingName(name, value.identityName)
    : name;
  const result: SourceListing = {
    source,
    name: displayPrefix(fullName, 200),
    listingUrl: parsedUrl.href,
    scores,
  };
  const description = cleanString(value.description, 2000);
  if (description !== undefined) result.description = description;
  for (const field of ["provider", "refAndPath", "sourceVersion"] as const) {
    const item = cleanString(value[field]);
    if (item !== undefined) result[field] = item;
  }
  const repo = cleanString(value.repo);
  if (
    repo !== undefined &&
    repo.length <= 200 &&
    /^github\.com\/[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?\/(?!\.{1,2}$)[a-z0-9._-]+$/.test(
      repo,
    )
  )
    result.repo = repo;
  const path = cleanString(value.path);
  if (
    path !== undefined &&
    (path === "." ||
      (path.length <= 240 &&
        /^[A-Za-z0-9._/-]+$/.test(path) &&
        path
          .split("/")
          .every((part) => part !== "" && part !== "." && part !== "..")))
  ) {
    result.path = path;
  }
  if (sharedHome && !(result.repo && result.path)) {
    // Only the source has the original name. Rechecking a bounded display
    // cannot establish that it was complete.
    if (
      typeof value.name === "string" &&
      unconfirmedHomeDisplay(value.name, value.identityName)
    )
      return null;
    // An input longer than the display limit is itself the raw name.
    if (
      name.length > 200 ||
      (fullName.length >= 199 && value.identityName === fullName)
    )
      result.identityName = fullName;
  }
  const contentHash = cleanString(value.contentHash);
  if (contentHash !== undefined && /^[a-fA-F0-9]{64}$/.test(contentHash))
    result.contentHash = contentHash;
  if (isRecord(value.official)) {
    const basis = cleanString(value.official.basis);
    if (basis) result.official = { basis };
  }
  for (const field of ["tags", "categories"] as const) {
    if (Array.isArray(value[field])) {
      const entries = value[field]
        .map((item) => cleanString(item))
        .filter(
          (item): item is string => item !== undefined && item.length > 0,
        );
      if (entries.length) result[field] = entries;
    }
  }
  return result;
}

export async function requestJson(
  fetch: FetchLike,
  url: string,
  options: {
    headers?: Record<string, string>;
    signal?: AbortSignal;
    now: () => number;
    limitCodes?: readonly string[];
  },
): Promise<{ ok: true; body: unknown } | ConnectorFailure> {
  let response: Awaited<ReturnType<FetchLike>>;
  try {
    response = await fetch(url, {
      method: "GET",
      headers: options.headers ?? {},
      redirect: "error",
      signal: options.signal,
    });
  } catch (error) {
    if (error instanceof UnexpectedRequestError) throw error;
    return {
      ok: false,
      kind: "offline",
      message: "The source could not be reached.",
    };
  }
  let raw = "";
  let bodyReadFailed = false;
  try {
    raw = await response.text();
  } catch {
    bodyReadFailed = true;
  }
  const oversized = new TextEncoder().encode(raw).byteLength > 2 * 1024 * 1024;
  let body: unknown;
  if (!oversized) {
    try {
      body = JSON.parse(raw);
    } catch {
      body = undefined;
    }
  }
  const error = isRecord(body) ? body.error : undefined;
  const code =
    typeof error === "string"
      ? error
      : isRecord(error) && typeof error.code === "string"
        ? error.code
        : undefined;
  const isLimitCode =
    code !== undefined && options.limitCodes?.includes(code) === true;
  if (response.status === 429 || isLimitCode) {
    const retry = response.headers.get("retry-after");
    let retryAt: number | undefined;
    if (retry) {
      const seconds = Number(retry);
      const parsed =
        Number.isFinite(seconds) && retry.trim() !== ""
          ? options.now() + Math.max(0, seconds) * 1000
          : Date.parse(retry);
      if (Number.isFinite(parsed)) retryAt = parsed;
    }
    return {
      ok: false,
      kind: "limit-reached",
      message: "The source rate limit was reached.",
      ...(retryAt === undefined ? {} : { retryAt }),
    };
  }
  if (response.status === 401)
    return {
      ok: false,
      kind: "sign-in-needed",
      message: "The source requires sign-in.",
    };
  if (response.status >= 500)
    return {
      ok: false,
      kind: "offline",
      message: "The source could not be reached.",
    };
  if (bodyReadFailed)
    return {
      ok: false,
      kind: "offline",
      message: "The source could not be reached.",
    };
  if (
    response.status < 200 ||
    response.status >= 300 ||
    oversized ||
    body === undefined
  ) {
    return {
      ok: false,
      kind: "bad-response",
      message: "The source returned an invalid response.",
    };
  }
  return { ok: true, body };
}

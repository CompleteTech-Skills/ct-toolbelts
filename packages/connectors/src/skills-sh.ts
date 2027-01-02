import {
  type Connector,
  type SearchInput,
  checkListing,
  checkSearchInput,
} from "./connector-contract.ts";

// The searchSkills call signature and item shape (name, source, installs) come
// from reading the code of skills 1.13.1 and have not been confirmed live.
export type SearchSkills = (
  query: string,
  options: { owner?: string; limit: number },
) => Promise<unknown>;

export type OfficialList = {
  owners: readonly string[];
  repos: readonly string[];
};

const SOURCE_NAME = "skills.sh";
const LISTING_HOME = "https://skills.sh/";
const OFFICIAL_BASIS = "skills.sh official list";
const SCORE_LABEL = "skills.sh installs";
const NOT_INSTALLED_MESSAGE = "The skills package is not installed.";
const OFFLINE_MESSAGE = "The source could not be reached.";
const BAD_RESPONSE_MESSAGE = "The source returned an invalid response.";

const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const REPO_NAME_RE = /^(?!\.{1,2}$)[A-Za-z0-9._-]+$/;
const DOMAIN_RE =
  /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$/;

const ABORTED = Symbol("aborted");

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const normalizeRepo = (value: string): string => {
  const lower = value.trim().toLowerCase();
  return lower.startsWith("github.com/") ? lower : `github.com/${lower}`;
};

function raceAbort<T>(
  promise: Promise<T>,
  signal?: AbortSignal,
): Promise<T | typeof ABORTED> {
  if (!signal) return promise;
  if (signal.aborted) {
    promise.catch(() => {});
    return Promise.resolve(ABORTED);
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      promise.catch(() => {});
      resolve(ABORTED);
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

type ParsedSource =
  | {
      kind: "github";
      provider: string;
      repo: string;
      listingUrl: string;
    }
  | {
      kind: "domain";
      listingUrl: string;
    };

function parseItemSource(rawSource: string, name: string): ParsedSource | null {
  const source = rawSource.trim();
  if (!source) return null;

  if (!source.includes("/") && !source.includes("@")) {
    if (!DOMAIN_RE.test(source)) return null;
    return { kind: "domain", listingUrl: LISTING_HOME };
  }

  const atIndex = source.indexOf("@");
  const repoPart = atIndex === -1 ? source : source.slice(0, atIndex);
  const skillPart = atIndex === -1 ? undefined : source.slice(atIndex + 1);
  if (atIndex !== -1 && !skillPart) return null;

  const segments = repoPart.split("/");
  if (segments.length !== 2) return null;
  const [owner, repoName] = segments;
  if (!owner || !repoName) return null;
  if (!OWNER_RE.test(owner) || !REPO_NAME_RE.test(repoName)) return null;

  const repo = `github.com/${owner.toLowerCase()}/${repoName.toLowerCase()}`;
  const skill = skillPart ?? name;
  let encodedSkill: string;
  try {
    encodedSkill = encodeURIComponent(skill);
  } catch {
    return null;
  }
  const listingUrl = `${LISTING_HOME}${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}/${encodedSkill}`;
  return { kind: "github", provider: owner, repo, listingUrl };
}

export function createSkillsShConnector(options: {
  loadSearch: () => Promise<SearchSkills | undefined>;
  official?: OfficialList;
}): Connector {
  const officialOwners = new Set(
    (options.official?.owners ?? [])
      .map((entry) => entry.trim().toLowerCase())
      .filter(Boolean),
  );
  const officialRepos = new Set(
    (options.official?.repos ?? [])
      .map((entry) => entry.trim())
      .filter(Boolean)
      .map(normalizeRepo),
  );

  let loadedSearch: SearchSkills | undefined;

  return {
    source: SOURCE_NAME,
    async search(input: SearchInput, signal?: AbortSignal) {
      const checked = checkSearchInput(input);
      const limit = checked.limit ?? 10;
      const page = checked.page ?? 1;

      if (page > 1) {
        return { ok: true, results: [], more: false, dropped: 0 };
      }

      if (signal?.aborted) {
        return { ok: false, kind: "offline", message: OFFLINE_MESSAGE };
      }

      if (!loadedSearch) {
        let candidate: SearchSkills | undefined;
        try {
          const result = await raceAbort(options.loadSearch(), signal);
          if (result === ABORTED) {
            return { ok: false, kind: "offline", message: OFFLINE_MESSAGE };
          }
          candidate = result;
        } catch {
          return {
            ok: false,
            kind: "not-installed",
            message: NOT_INSTALLED_MESSAGE,
          };
        }
        if (typeof candidate !== "function") {
          return {
            ok: false,
            kind: "not-installed",
            message: NOT_INSTALLED_MESSAGE,
          };
        }
        loadedSearch = candidate;
      }

      if (signal?.aborted) {
        return { ok: false, kind: "offline", message: OFFLINE_MESSAGE };
      }

      const searchOptions: { owner?: string; limit: number } = {
        limit,
        ...(checked.owner === undefined ? {} : { owner: checked.owner }),
      };

      let raw: unknown;
      try {
        const result = await raceAbort(
          loadedSearch(checked.text, searchOptions),
          signal,
        );
        if (result === ABORTED) {
          return { ok: false, kind: "offline", message: OFFLINE_MESSAGE };
        }
        raw = result;
      } catch {
        return { ok: false, kind: "offline", message: OFFLINE_MESSAGE };
      }

      if (!Array.isArray(raw)) {
        return {
          ok: false,
          kind: "bad-response",
          message: BAD_RESPONSE_MESSAGE,
        };
      }

      const requestedOwner = checked.owner?.toLowerCase();
      const results = [];
      let dropped = 0;

      for (const item of raw) {
        if (!isRecord(item)) {
          dropped += 1;
          continue;
        }
        const name = typeof item.name === "string" ? item.name.trim() : "";
        const rawSource = typeof item.source === "string" ? item.source : "";
        const installs = item.installs;
        if (
          !name ||
          !rawSource ||
          typeof installs !== "number" ||
          !Number.isSafeInteger(installs) ||
          installs < 0
        ) {
          dropped += 1;
          continue;
        }

        const parsed = parseItemSource(rawSource, name);
        if (!parsed) {
          dropped += 1;
          continue;
        }
        if (
          requestedOwner !== undefined &&
          (parsed.kind !== "github" ||
            parsed.provider.toLowerCase() !== requestedOwner)
        ) {
          dropped += 1;
          continue;
        }

        const isOfficial =
          parsed.kind === "github" &&
          (officialOwners.has(parsed.provider.toLowerCase()) ||
            officialRepos.has(parsed.repo));

        const listing = checkListing({
          source: SOURCE_NAME,
          name,
          listingUrl: parsed.listingUrl,
          scores: [{ label: SCORE_LABEL, value: installs }],
          ...(parsed.kind === "github"
            ? { provider: parsed.provider, repo: parsed.repo }
            : {}),
          ...(isOfficial ? { official: { basis: OFFICIAL_BASIS } } : {}),
        });

        if (!listing) {
          dropped += 1;
          continue;
        }
        results.push(listing);
      }

      return {
        ok: true,
        results,
        more: raw.length >= limit,
        dropped,
      };
    },
  };
}

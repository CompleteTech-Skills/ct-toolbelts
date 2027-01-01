import type { OwnOrganization } from "./own-organization.ts";
import type { SessionEvent } from "./session-events.ts";
import {
  chooseAuthor,
  type AuthorChoice,
  type LoadedSkill,
} from "./star-author.ts";

export type AuthorSkillOrigin = {
  readonly repo: string;
  readonly path: string;
};

export type AuthorSkillMetadata = {
  readonly repo: string;
  readonly path: string;
  readonly visibility: LoadedSkill["visibility"];
  readonly openFlag: boolean;
  readonly overridden: boolean;
};

export type AuthorHistoryCommand = {
  readonly events: readonly SessionEvent[];
  readonly origins: Readonly<
    Record<string, AuthorSkillOrigin | null | undefined>
  >;
};

const GITHUB_PREFIX = "github.com/";
const OWNER_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const REPO_NAME_PATTERN = /^[a-z0-9._-]+$/;
const VALID_VISIBILITIES = new Set<LoadedSkill["visibility"]>([
  "public",
  "private",
  "unknown",
]);

function normalizeRepo(repo: unknown): string | null {
  if (typeof repo !== "string" || repo.length === 0 || repo.length > 200) {
    return null;
  }
  const lowered = repo.toLowerCase();
  const withoutPrefix = lowered.startsWith(GITHUB_PREFIX)
    ? lowered.slice(GITHUB_PREFIX.length)
    : lowered;
  const parts = withoutPrefix.split("/");
  if (parts.length !== 2) {
    return null;
  }
  const [owner, name] = parts;
  if (
    owner.length < 1 ||
    owner.length > 39 ||
    !OWNER_PATTERN.test(owner) ||
    name.length < 1 ||
    name.length > 100 ||
    name === "." ||
    name === ".." ||
    !REPO_NAME_PATTERN.test(name)
  ) {
    return null;
  }
  return `${owner}/${name}`;
}

function validPath(path: unknown): string | null {
  if (
    typeof path !== "string" ||
    path.length === 0 ||
    path.trim().length === 0
  ) {
    return null;
  }
  if (/[\u0000-\u001f\u007f]/u.test(path)) {
    return null;
  }
  return path;
}

function skillKey(repo: string, path: string): string {
  return `${repo}\0${path}`;
}

function compareCodeUnit(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function indexMetadata(
  metadata: readonly AuthorSkillMetadata[],
): Map<string, AuthorSkillMetadata> {
  if (!Array.isArray(metadata)) {
    throw new TypeError("Skill metadata must be an array.");
  }
  const byKey = new Map<string, AuthorSkillMetadata>();
  for (const entry of metadata) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new TypeError("Skill metadata entry must be an object.");
    }
    const repo = normalizeRepo(entry.repo);
    if (repo === null) {
      throw new TypeError("Skill metadata entry has an invalid repository.");
    }
    const path = validPath(entry.path);
    if (path === null) {
      throw new TypeError("Skill metadata entry has an invalid path.");
    }
    if (!VALID_VISIBILITIES.has(entry.visibility)) {
      throw new TypeError("Skill metadata entry has an invalid visibility.");
    }
    if (
      typeof entry.openFlag !== "boolean" ||
      typeof entry.overridden !== "boolean"
    ) {
      throw new TypeError(
        "Skill metadata entry openFlag and overridden must be booleans.",
      );
    }
    const key = skillKey(repo, path);
    if (byKey.has(key)) {
      throw new TypeError(`Duplicate skill metadata for ${repo}:${path}.`);
    }
    byKey.set(key, {
      repo,
      path,
      visibility: entry.visibility,
      openFlag: entry.openFlag,
      overridden: entry.overridden,
    });
  }
  return byKey;
}

function lookupOrigin(
  origins: AuthorHistoryCommand["origins"],
  itemId: string,
): { repo: string; path: string } | null {
  if (!origins || typeof origins !== "object" || Array.isArray(origins)) {
    return null;
  }
  if (!Object.hasOwn(origins, itemId)) {
    return null;
  }
  const origin = origins[itemId];
  if (!origin || typeof origin !== "object" || Array.isArray(origin)) {
    return null;
  }
  const repo = normalizeRepo(origin.repo);
  const path = validPath(origin.path);
  if (repo === null || path === null) {
    return null;
  }
  return { repo, path };
}

function collectAuthorLoadedSkills(
  history: readonly AuthorHistoryCommand[],
  metadataByKey: Map<string, AuthorSkillMetadata>,
): LoadedSkill[] {
  const counts = new Map<
    string,
    { repo: string; path: string; loads: number }
  >();

  for (const command of history) {
    if (!command || typeof command !== "object" || Array.isArray(command)) {
      throw new TypeError("Command history entry must be an object.");
    }
    if (!Array.isArray(command.events)) {
      throw new TypeError("Command history entry events must be an array.");
    }
    for (const event of command.events) {
      if (!event || typeof event !== "object" || Array.isArray(event)) {
        continue;
      }
      if (event.type !== "load" || event.cause !== "user") {
        continue;
      }
      if (
        !event.item ||
        typeof event.item !== "object" ||
        event.item.kind !== "skill" ||
        typeof event.item.id !== "string"
      ) {
        continue;
      }
      const origin = lookupOrigin(command.origins, event.item.id);
      if (origin === null) {
        continue;
      }
      const key = skillKey(origin.repo, origin.path);
      const existing = counts.get(key);
      if (existing) {
        existing.loads += 1;
      } else {
        counts.set(key, { repo: origin.repo, path: origin.path, loads: 1 });
      }
    }
  }

  const loaded: LoadedSkill[] = [];
  for (const [key, entry] of counts) {
    const meta = metadataByKey.get(key);
    if (!meta) {
      continue;
    }
    loaded.push({
      repo: meta.repo,
      path: meta.path,
      loads: entry.loads,
      visibility: meta.visibility,
      openFlag: meta.openFlag,
      overridden: meta.overridden,
    });
  }

  loaded.sort(
    (a, b) =>
      compareCodeUnit(a.repo, b.repo) || compareCodeUnit(a.path, b.path),
  );
  return loaded;
}

/**
 * Build LoadedSkill inputs for chooseAuthor from local command history and
 * currently supplied skill metadata.
 *
 * Each qualifying user skill load event is matched to the repository and path
 * known at that command, keeping separate histories when the same display name
 * refers to different skills over time. Belt records themselves, automatic
 * reloads, non-load events, and unresolved identities are ignored. Visibility
 * and eligibility facts from metadata are passed through unchanged.
 */
export function buildAuthorLoadedSkills(o: {
  history: readonly AuthorHistoryCommand[];
  metadata: readonly AuthorSkillMetadata[];
}): LoadedSkill[] {
  if (!o || typeof o !== "object") {
    throw new TypeError("Input must be an object.");
  }
  if (!Array.isArray(o.history)) {
    throw new TypeError("Command history must be an array.");
  }
  const metadataByKey = indexMetadata(o.metadata);
  return collectAuthorLoadedSkills(o.history, metadataByKey);
}

/**
 * Derive LoadedSkill inputs from local command history and supplied metadata,
 * then delegate author selection to chooseAuthor without altering eligibility.
 */
export function chooseAuthorFromHistory(o: {
  history: readonly AuthorHistoryCommand[];
  metadata: readonly AuthorSkillMetadata[];
  starred: readonly string[];
  notNow: readonly string[];
  ownOrganizations: readonly OwnOrganization[];
}): AuthorChoice | null {
  if (!o || typeof o !== "object") {
    throw new TypeError("Input must be an object.");
  }
  if (!Array.isArray(o.history)) {
    throw new TypeError("Command history must be an array.");
  }
  const metadataByKey = indexMetadata(o.metadata);
  const nonPublicRepos = new Set<string>();
  for (const meta of metadataByKey.values()) {
    if (meta.visibility !== "public") {
      nonPublicRepos.add(meta.repo);
    }
  }
  const skills = collectAuthorLoadedSkills(o.history, metadataByKey).filter(
    (skill) => !nonPublicRepos.has(skill.repo),
  );
  return chooseAuthor({
    skills,
    starred: o.starred,
    notNow: o.notNow,
    ownOrganizations: o.ownOrganizations,
  });
}

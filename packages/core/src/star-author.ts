import type { OwnOrganization } from "./own-organization.ts";

export type LoadedSkill = {
  repo: string;
  path: string;
  loads: number;
  visibility: "public" | "private" | "unknown";
  openFlag: boolean;
  overridden: boolean;
};

export type AuthorChoice = {
  repo: string;
  loads: number;
};

const GITHUB_PREFIX = "github.com/";
const OWNER_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const REPO_NAME_PATTERN = /^[a-z0-9._-]+$/;
const SELF_REPO = "completetech-skills/ct-toolbelts";

function normalizeRepo(repo: string): string | null {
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

function compareCodeUnit(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalizeNotNow(notNow: readonly string[]): string[] {
  const result: string[] = [];
  for (const entry of notNow) {
    const normalized = normalizeRepo(entry);
    if (normalized === null) {
      continue;
    }
    const existing = result.indexOf(normalized);
    if (existing !== -1) {
      result.splice(existing, 1);
    }
    result.push(normalized);
  }
  return result;
}

export function sayNotNow(notNow: readonly string[], repo: string): string[] {
  const target = normalizeRepo(repo);
  if (target === null) {
    throw new TypeError("Invalid repository name.");
  }
  const next = normalizeNotNow(notNow).filter((entry) => entry !== target);
  next.push(target);
  return next;
}

function authorChoice(repo: string, loads: bigint): AuthorChoice {
  if (loads > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new TypeError(
      `Author load count for ${repo} is out of range (${loads}).`,
    );
  }
  return { repo, loads: Number(loads) };
}

export function chooseAuthor(o: {
  skills: readonly LoadedSkill[];
  starred: readonly string[];
  notNow: readonly string[];
  ownOrganizations: readonly OwnOrganization[];
}): AuthorChoice | null {
  const ownOwners = new Set<string>();
  for (const org of o.ownOrganizations) {
    if (typeof org.login === "string") {
      ownOwners.add(org.login.toLowerCase());
    }
  }

  const blockedRepos = new Set<string>();
  for (const repo of o.starred) {
    const normalized = normalizeRepo(repo);
    if (normalized !== null) {
      blockedRepos.add(normalized);
    }
  }

  const totals = new Map<string, bigint>();

  for (const skill of o.skills) {
    const repo = normalizeRepo(skill.repo);
    if (repo === null) {
      continue;
    }
    if (skill.visibility !== "public") {
      blockedRepos.add(repo);
      totals.delete(repo);
      continue;
    }
    if (repo === SELF_REPO) {
      blockedRepos.add(repo);
      totals.delete(repo);
      continue;
    }
    const owner = repo.slice(0, repo.indexOf("/"));
    if (ownOwners.has(owner)) {
      blockedRepos.add(repo);
      totals.delete(repo);
      continue;
    }
    if (blockedRepos.has(repo)) {
      continue;
    }
    if (skill.openFlag || skill.overridden) {
      continue;
    }
    if (!Number.isSafeInteger(skill.loads) || skill.loads <= 0) {
      continue;
    }
    totals.set(repo, (totals.get(repo) ?? 0n) + BigInt(skill.loads));
  }

  if (totals.size === 0) {
    return null;
  }

  const deferred = normalizeNotNow(o.notNow);
  const deferredSet = new Set<string>(deferred);

  let bestFresh: { repo: string; loads: bigint } | null = null;
  for (const [repo, loads] of totals) {
    if (deferredSet.has(repo)) {
      continue;
    }
    if (
      bestFresh === null ||
      loads > bestFresh.loads ||
      (loads === bestFresh.loads && compareCodeUnit(repo, bestFresh.repo) < 0)
    ) {
      bestFresh = { repo, loads };
    }
  }

  if (bestFresh !== null) {
    return authorChoice(bestFresh.repo, bestFresh.loads);
  }

  for (const repo of deferred) {
    const loads = totals.get(repo);
    if (loads !== undefined) {
      return authorChoice(repo, loads);
    }
  }

  return null;
}

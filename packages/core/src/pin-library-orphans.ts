import { isAbsolute, resolve } from "node:path";
import type { LibraryEntry } from "./belt-library.ts";
import type { PinAgent, SavedPin } from "./pin-store.ts";

export type PinLibraryScope = {
  agent: PinAgent;
  project: string | null;
};

export type PinLibraryEntryRef = Pick<
  LibraryEntry,
  "id" | "origin" | "name" | "version"
>;

export type PinLibraryListing = {
  entries: readonly PinLibraryEntryRef[];
  unreadable: readonly string[];
};

export type FoundPinnedBelt = {
  belt: string;
  scopes: PinLibraryScope[];
  entries: PinLibraryEntryRef[];
};

export type UnmatchedPinnedBelt = {
  belt: string;
  scopes: PinLibraryScope[];
};

export type InconclusivePinnedBelt = {
  belt: string;
  scopes: PinLibraryScope[];
  unreadable: string[];
};

export type PinLibraryOrphanReport = {
  found: FoundPinnedBelt[];
  unmatched: UnmatchedPinnedBelt[];
  inconclusive: InconclusivePinnedBelt[];
  unreadable: string[];
};

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalizeProject(project: string | null): string | null {
  if (project === null) return null;
  if (
    typeof project !== "string" ||
    project.includes("\0") ||
    !isAbsolute(project)
  ) {
    throw new TypeError("project must be null or an absolute path");
  }
  return resolve(project);
}

function projectKey(project: string | null): string | null {
  return project !== null && process.platform === "win32"
    ? project.toLowerCase()
    : project;
}

function compareScopes(a: PinLibraryScope, b: PinLibraryScope): number {
  const byAgent = compareStrings(a.agent, b.agent);
  if (byAgent !== 0) return byAgent;
  if (a.project === b.project) return 0;
  if (a.project === null) return -1;
  if (b.project === null) return 1;
  return compareStrings(a.project, b.project);
}

function compareEntries(a: PinLibraryEntryRef, b: PinLibraryEntryRef): number {
  const byOrigin = compareStrings(a.origin, b.origin);
  if (byOrigin !== 0) return byOrigin;
  const byName = compareStrings(a.name, b.name);
  if (byName !== 0) return byName;
  const byId = compareStrings(a.id, b.id);
  if (byId !== 0) return byId;
  return compareStrings(a.version, b.version);
}

function groupScopesByBelt(
  pins: readonly SavedPin[],
): Map<string, PinLibraryScope[]> {
  const grouped = new Map<string, PinLibraryScope[]>();
  const seenProjects = new Map<string, Map<PinAgent, Set<string | null>>>();
  for (const pin of pins) {
    const project = normalizeProject(pin.project);
    const { belt, agent } = pin;
    let byAgent = seenProjects.get(belt);
    if (!byAgent) {
      byAgent = new Map();
      seenProjects.set(belt, byAgent);
    }
    let projects = byAgent.get(agent);
    if (!projects) {
      projects = new Set();
      byAgent.set(agent, projects);
    }
    const key = projectKey(project);
    if (projects.has(key)) continue;
    projects.add(key);

    const scopes = grouped.get(belt) ?? [];
    scopes.push({ agent, project });
    grouped.set(belt, scopes);
  }
  for (const scopes of grouped.values()) {
    scopes.sort(compareScopes);
  }
  return grouped;
}

function indexEntriesByExactName(
  entries: readonly PinLibraryEntryRef[],
): Map<string, PinLibraryEntryRef[]> {
  const byName = new Map<string, PinLibraryEntryRef[]>();
  const seenIds = new Map<string, Set<string>>();
  for (const entry of entries) {
    let ids = seenIds.get(entry.name);
    if (!ids) {
      ids = new Set<string>();
      seenIds.set(entry.name, ids);
    }
    if (ids.has(entry.id)) continue;
    ids.add(entry.id);
    const list = byName.get(entry.name) ?? [];
    list.push({
      id: entry.id,
      origin: entry.origin,
      name: entry.name,
      version: entry.version,
    });
    byName.set(entry.name, list);
  }
  for (const list of byName.values()) {
    list.sort(compareEntries);
  }
  return byName;
}

export function checkPinnedBeltsAgainstLibrary(
  pins: readonly SavedPin[],
  listing: PinLibraryListing,
): PinLibraryOrphanReport {
  const scopesByBelt = groupScopesByBelt(pins);
  const entriesByName = indexEntriesByExactName(listing.entries);
  const unreadable = Array.from(new Set(listing.unreadable)).sort(
    compareStrings,
  );

  const found: FoundPinnedBelt[] = [];
  const unmatched: UnmatchedPinnedBelt[] = [];
  const inconclusive: InconclusivePinnedBelt[] = [];

  const beltNames = Array.from(scopesByBelt.keys()).sort(compareStrings);
  for (const belt of beltNames) {
    const scopes = scopesByBelt.get(belt)!.map((scope) => ({ ...scope }));
    const matches = entriesByName.get(belt);
    if (matches && matches.length > 0) {
      found.push({
        belt,
        scopes,
        entries: matches.map((entry) => ({ ...entry })),
      });
    } else if (unreadable.length > 0) {
      inconclusive.push({
        belt,
        scopes,
        unreadable: [...unreadable],
      });
    } else {
      unmatched.push({ belt, scopes });
    }
  }

  return { found, unmatched, inconclusive, unreadable };
}

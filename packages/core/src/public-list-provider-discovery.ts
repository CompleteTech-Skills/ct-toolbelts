// Compares skill repository owners in the generated public list with provider
// labels on public search entries. These labels are discovery evidence only.

import type { IndexEntry } from "./index-entry.ts";
import type { Belt, SkillItem } from "./belt-reader.ts";
import { parsePublicBeltList } from "./public-list-search-entries.ts";

export type PublicListSkillProviderEvidence = {
  repo: string;
  owner: string;
  path: string;
  providers: { value: string; origin: "stated" | "worked-out" }[];
  providerMatchesOwner: boolean;
  foundOn: string[];
};

export type PublicListBeltProviderEvidence = {
  file: string;
  beltName: string;
  owners: string[];
  skills: PublicListSkillProviderEvidence[];
};

export type PublicListProviderDiscovery = {
  belts: PublicListBeltProviderEvidence[];
  spanningOwners: { file: string; beltName: string; owners: string[] }[];
  repeatedFolders: {
    file: string;
    beltName: string;
    owner: string;
    folders: { repo: string; path: string }[];
  }[];
  withoutSkillPins: { file: string; beltName: string }[];
};

type SerializedBelt = { file: string; belt: Belt };
type SearchPin = { repo: string; path: string };

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function ownerFromRepo(repo: string): string {
  const match = /^github\.com\/([^/]+)\/[^/]+$/.exec(repo);
  if (!match) throw new TypeError(`Invalid skill repository: ${repo}`);
  return match[1]!;
}

function searchPinFromEntry(entry: IndexEntry): SearchPin | undefined {
  if (entry.kind.value !== "skill" || !entry.id.startsWith("skill:")) {
    return undefined;
  }
  let identity: unknown;
  try {
    identity = JSON.parse(entry.id.slice("skill:".length));
  } catch {
    return undefined;
  }
  if (
    !Array.isArray(identity) ||
    identity.length !== 3 ||
    identity[0] !== "repo" ||
    typeof identity[1] !== "string" ||
    typeof identity[2] !== "string"
  ) {
    return undefined;
  }
  return { repo: identity[1], path: identity[2] };
}

function pinKey(repo: string, path: string): string {
  return JSON.stringify([repo, path]);
}

function skillPins(belt: Belt): SkillItem[] {
  return belt.items.filter((item): item is SkillItem => item.kind === "skill");
}

/**
 * Report which pinned skill repository owners are represented by provider
 * fields in public search entries. Repository and folder identity are both
 * required to associate a provider with a pin.
 */
export function analyzePublicListProviderDiscovery(
  publicListText: string,
  searchEntries: readonly IndexEntry[],
): PublicListProviderDiscovery {
  if (typeof publicListText !== "string") {
    throw new TypeError("Public belt list input must be a string");
  }
  if (!Array.isArray(searchEntries)) {
    throw new TypeError("Public search entries must be an array");
  }

  parsePublicBeltList(publicListText);
  const decoded = JSON.parse(publicListText) as { belts: SerializedBelt[] };
  const providersByPin = new Map<
    string,
    Map<string, Set<"stated" | "worked-out">>
  >();

  for (const entry of searchEntries) {
    const pin = searchPinFromEntry(entry);
    if (pin === undefined || entry.provider === undefined) continue;
    const key = pinKey(pin.repo, pin.path);
    const providers =
      providersByPin.get(key) ??
      new Map<string, Set<"stated" | "worked-out">>();
    const origins = providers.get(entry.provider.value) ?? new Set();
    origins.add(entry.provider.origin);
    providers.set(entry.provider.value, origins);
    providersByPin.set(key, providers);
  }

  const belts: PublicListBeltProviderEvidence[] = [];
  const spanningOwners: PublicListProviderDiscovery["spanningOwners"] = [];
  const repeatedFolders: PublicListProviderDiscovery["repeatedFolders"] = [];
  const withoutSkillPins: PublicListProviderDiscovery["withoutSkillPins"] = [];

  for (const row of decoded.belts) {
    const pins = skillPins(row.belt);
    if (pins.length === 0) {
      withoutSkillPins.push({ file: row.file, beltName: row.belt.name });
      continue;
    }

    const foldersByOwner = new Map<
      string,
      Map<string, { repo: string; path: string }>
    >();
    const skills = pins.map((pin) => {
      const owner = ownerFromRepo(pin.repo);
      const folders = foldersByOwner.get(owner) ?? new Map();
      folders.set(pinKey(pin.repo, pin.path), {
        repo: pin.repo,
        path: pin.path,
      });
      foldersByOwner.set(owner, folders);
      const providers = [
        ...(providersByPin.get(pinKey(pin.repo, pin.path)) ?? new Map()),
      ]
        .flatMap(([value, origins]) =>
          [...origins].map((origin) => ({ value, origin })),
        )
        .sort(
          (a, b) =>
            compareStrings(a.value, b.value) ||
            compareStrings(a.origin, b.origin),
        );
      return {
        repo: pin.repo,
        owner,
        path: pin.path,
        providers,
        providerMatchesOwner: providers.some(
          (provider) => provider.value.toLowerCase() === owner.toLowerCase(),
        ),
        foundOn: [...(pin.found_on ?? [])],
      };
    });
    skills.sort(
      (a, b) =>
        compareStrings(a.repo, b.repo) || compareStrings(a.path, b.path),
    );
    const owners = [...foldersByOwner.keys()].sort(compareStrings);
    const evidence = {
      file: row.file,
      beltName: row.belt.name,
      owners,
      skills,
    };
    belts.push(evidence);

    if (owners.length > 1) {
      spanningOwners.push({ file: row.file, beltName: row.belt.name, owners });
    }
    for (const owner of owners) {
      const folders = [...foldersByOwner.get(owner)!.values()].sort(
        (a, b) =>
          compareStrings(a.repo, b.repo) || compareStrings(a.path, b.path),
      );
      if (folders.length > 1) {
        repeatedFolders.push({
          file: row.file,
          beltName: row.belt.name,
          owner,
          folders,
        });
      }
    }
  }

  return { belts, spanningOwners, repeatedFolders, withoutSkillPins };
}

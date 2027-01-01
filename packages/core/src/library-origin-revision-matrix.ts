import type { BeltOrigin } from "./belt-library.ts";
import type { Belt, SkillItem } from "./belt-reader.ts";
import { readBelt } from "./belt-reader.ts";
import type { DetailedLibraryListing, LibraryEntry } from "./belt-library.ts";

export type LibraryOriginRevisionMatrixHandle = {
  listDetailed(): Promise<DetailedLibraryListing>;
  get(id: string): Promise<LibraryEntry | undefined>;
};

export type LibraryRevisionOccurrence = {
  entryId: string;
  origin: BeltOrigin;
  beltName: string;
  beltVersion: string;
  itemPosition: number;
  skillName: string;
};

export type LibraryOriginRevision = {
  repository: string;
  folder: string;
  commit: string;
  status: "saved-only" | "imported-only" | "both";
  provisional: boolean;
  saved: LibraryRevisionOccurrence[];
  imported: LibraryRevisionOccurrence[];
};

export type LibraryOriginRevisionProblem = {
  file: string;
  entryId?: string;
  origin?: BeltOrigin;
  reason: "unreadable" | "rejected" | "read-failed" | "changed-during-read";
};

export type LibraryOriginRevisionMatrix = {
  revisions: LibraryOriginRevision[];
  problems: LibraryOriginRevisionProblem[];
  provisional: boolean;
};

type SelectedEntry = DetailedLibraryListing["entries"][number];
type OccurrenceGroup = {
  saved: LibraryRevisionOccurrence[];
  imported: LibraryRevisionOccurrence[];
};

function revisionKey(item: SkillItem): string {
  return JSON.stringify([item.repo, item.path, item.commit]);
}

function occurrence(
  entry: SelectedEntry,
  item: SkillItem,
  itemPosition: number,
): LibraryRevisionOccurrence {
  return {
    entryId: entry.id,
    origin: entry.origin,
    beltName: entry.name,
    beltVersion: entry.version,
    itemPosition,
    skillName: item.name,
  };
}

function read(text: string, origin: BeltOrigin): Belt | undefined {
  const parsed = readBelt(text, origin === "saved" ? "local" : "portable");
  return parsed.ok ? parsed.belt : undefined;
}

function matchesSelection(
  entry: LibraryEntry,
  selected: SelectedEntry,
): boolean {
  return entry.id === selected.id && entry.origin === selected.origin;
}

/** Compare pinned skill revisions in saved and imported copies without changing the library. */
export async function compareLibraryOriginRevisionMatrix(
  library: LibraryOriginRevisionMatrixHandle,
): Promise<LibraryOriginRevisionMatrix> {
  const listing = await library.listDetailed();
  // A library can reuse any of its listing objects during the first get().
  const selectedEntries = listing.entries.map((entry) => ({ ...entry }));
  const groups = new Map<string, OccurrenceGroup>();
  const problems: LibraryOriginRevisionProblem[] = [
    ...listing.unreadable.map((entry) => ({
      file: entry.file,
      ...(entry.origin ? { origin: entry.origin } : {}),
      reason: "unreadable" as const,
    })),
    ...listing.rejected.map((entry) => ({
      file: entry.file,
      origin: entry.origin,
      reason: "rejected" as const,
    })),
  ];
  const parsedEntries: Array<{
    selected: SelectedEntry;
    text: string;
    belt: Belt;
  }> = [];

  // Fetch every selected document separately: detailed listings deliberately omit text.
  for (const selected of selectedEntries) {
    let entry: LibraryEntry | undefined;
    try {
      entry = await library.get(selected.id);
    } catch {
      entry = undefined;
    }
    if (!entry || !matchesSelection(entry, selected)) {
      problems.push({
        file: `${selected.id}.json`,
        entryId: selected.id,
        origin: selected.origin,
        reason: "read-failed",
      });
      continue;
    }
    const belt = read(entry.text, entry.origin);
    if (
      !belt ||
      belt.name !== selected.name ||
      belt.version !== selected.version
    ) {
      problems.push({
        file: `${selected.id}.json`,
        entryId: selected.id,
        origin: selected.origin,
        reason: "read-failed",
      });
      continue;
    }
    parsedEntries.push({ selected, text: entry.text, belt });
  }

  // A replacement can keep the same ID, and a different copy can have identical text.
  for (const parsed of parsedEntries) {
    try {
      const current = await library.get(parsed.selected.id);
      if (
        !current ||
        !matchesSelection(current, parsed.selected) ||
        current.text !== parsed.text
      ) {
        problems.push({
          file: `${parsed.selected.id}.json`,
          entryId: parsed.selected.id,
          origin: parsed.selected.origin,
          reason: "changed-during-read",
        });
      }
    } catch {
      problems.push({
        file: `${parsed.selected.id}.json`,
        entryId: parsed.selected.id,
        origin: parsed.selected.origin,
        reason: "changed-during-read",
      });
    }
    parsed.belt.items.forEach((item, itemPosition) => {
      if (item.kind !== "skill") return;
      const key = revisionKey(item);
      let group = groups.get(key);
      if (!group) {
        group = { saved: [], imported: [] };
        groups.set(key, group);
      }
      group[parsed.selected.origin].push(
        occurrence(parsed.selected, item, itemPosition),
      );
    });
  }

  problems.sort(
    (a, b) => a.file.localeCompare(b.file) || a.reason.localeCompare(b.reason),
  );
  const provisional = problems.length > 0;
  const revisions = [...groups.entries()].map(([key, group]) => {
    const [repository, folder, commit] = JSON.parse(key) as [
      string,
      string,
      string,
    ];
    const status =
      group.saved.length && group.imported.length
        ? "both"
        : group.saved.length
          ? "saved-only"
          : "imported-only";
    const sortOccurrences = (items: LibraryRevisionOccurrence[]) =>
      items.sort(
        (a, b) =>
          a.beltName.localeCompare(b.beltName) ||
          a.entryId.localeCompare(b.entryId) ||
          a.itemPosition - b.itemPosition,
      );
    sortOccurrences(group.saved);
    sortOccurrences(group.imported);
    return {
      repository,
      folder,
      commit,
      status,
      provisional,
      saved: group.saved,
      imported: group.imported,
    } satisfies LibraryOriginRevision;
  });
  revisions.sort(
    (a, b) =>
      a.repository.localeCompare(b.repository) ||
      a.folder.localeCompare(b.folder) ||
      a.commit.localeCompare(b.commit),
  );
  return { revisions, problems, provisional };
}

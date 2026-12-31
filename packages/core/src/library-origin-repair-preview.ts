import type { BeltOrigin, DetailedLibraryListing } from "./belt-library.ts";

type ReadableMetadata = DetailedLibraryListing["entries"][number];

export type LibraryOriginRepairPreview = {
  listingComplete: boolean;
  confirmedReadable: ReadableMetadata[];
  previouslyReadableNowProblem: Array<{
    entry: ReadableMetadata;
    problem: "unreadable" | "rejected";
  }>;
  newlyUnreadable: Array<{
    id: string;
    origin?: BeltOrigin;
    problem: "unreadable" | "rejected";
  }>;
  absentFromCompletedListing: ReadableMetadata[];
};

const entryIdPattern = /^[a-f0-9]{64}$/;

function idFromFile(file: string): string | undefined {
  if (!file.endsWith(".json")) return undefined;
  const id = file.slice(0, -5);
  return entryIdPattern.test(id) ? id : undefined;
}

/** Compare a prior readable listing with a later listing without carrying old text forward. */
export function previewLibraryOriginRepair(
  previous: DetailedLibraryListing,
  current: DetailedLibraryListing | undefined,
): LibraryOriginRepairPreview {
  const previousById = new Map(
    previous.entries.map((entry) => [entry.id, entry]),
  );
  if (!current) {
    return {
      listingComplete: false,
      confirmedReadable: [],
      previouslyReadableNowProblem: [],
      newlyUnreadable: [],
      absentFromCompletedListing: [],
    };
  }

  const currentById = new Map(
    current.entries.map((entry) => [entry.id, entry]),
  );
  const problemsById = new Map<
    string,
    { origin?: BeltOrigin; problem: "unreadable" | "rejected" }
  >();
  for (const item of current.unreadable) {
    const id = idFromFile(item.file);
    if (id)
      problemsById.set(id, { origin: item.origin, problem: "unreadable" });
  }
  for (const item of current.rejected) {
    const id = idFromFile(item.file);
    if (id) problemsById.set(id, { origin: item.origin, problem: "rejected" });
  }

  const previouslyReadableNowProblem: LibraryOriginRepairPreview["previouslyReadableNowProblem"] =
    [];
  const newlyUnreadable: LibraryOriginRepairPreview["newlyUnreadable"] = [];
  for (const [id, issue] of problemsById) {
    const previousEntry = previousById.get(id);
    if (previousEntry) {
      previouslyReadableNowProblem.push({
        entry: previousEntry,
        problem: issue.problem,
      });
    } else {
      newlyUnreadable.push({ id, ...issue });
    }
  }

  const absentFromCompletedListing = previous.entries.filter(
    (entry) => !currentById.has(entry.id) && !problemsById.has(entry.id),
  );
  const byId = <T extends { id: string }>(a: T, b: T) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  return {
    listingComplete: true,
    confirmedReadable: [...current.entries].sort(byId),
    previouslyReadableNowProblem: previouslyReadableNowProblem.sort((a, b) =>
      byId(a.entry, b.entry),
    ),
    newlyUnreadable: newlyUnreadable.sort(byId),
    absentFromCompletedListing: absentFromCompletedListing.sort(byId),
  };
}

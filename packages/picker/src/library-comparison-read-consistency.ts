import type { LibraryEntry } from "../../core/src/belt-library.ts";
import { readBelt } from "../../core/src/belt-reader.ts";

export type LibraryComparisonReader = {
  get(id: string): Promise<LibraryEntry | undefined>;
};

export type LibraryComparisonRead =
  | { status: "ready"; saved: LibraryEntry; imported: LibraryEntry }
  | {
      status: "refresh";
      reason: "replaced" | "disappeared" | "unreadable";
      side: "saved" | "imported";
    };

function sameRecord(a: LibraryEntry, b: LibraryEntry): boolean {
  return (
    a.id === b.id &&
    a.origin === b.origin &&
    a.storedAt === b.storedAt &&
    a.name === b.name &&
    a.version === b.version &&
    a.text === b.text
  );
}

function readable(
  entry: LibraryEntry,
  id: string,
  origin: "saved" | "imported",
) {
  if (
    entry.id !== id ||
    entry.origin !== origin ||
    typeof entry.text !== "string"
  )
    return false;
  try {
    return readBelt(entry.text, origin === "saved" ? "local" : "portable").ok;
  } catch {
    return false;
  }
}

/** Read both selected records, recheck them, and retry once if either changed. */
export async function readConsistentLibraryComparison(
  library: LibraryComparisonReader,
  savedId: string,
  importedId: string,
): Promise<LibraryComparisonRead> {
  let changedSide: "saved" | "imported" = "saved";
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let saved: LibraryEntry | undefined;
    let imported: LibraryEntry | undefined;
    const firstReads = await Promise.allSettled([
      library.get(savedId),
      library.get(importedId),
    ]);
    if (firstReads[0].status === "rejected")
      return { status: "refresh", reason: "unreadable", side: "saved" };
    if (firstReads[1].status === "rejected")
      return { status: "refresh", reason: "unreadable", side: "imported" };
    saved = firstReads[0].value;
    imported = firstReads[1].value;
    if (!saved)
      return { status: "refresh", reason: "disappeared", side: "saved" };
    if (!imported)
      return { status: "refresh", reason: "disappeared", side: "imported" };
    if (!readable(saved, savedId, "saved"))
      return { status: "refresh", reason: "unreadable", side: "saved" };
    if (!readable(imported, importedId, "imported"))
      return { status: "refresh", reason: "unreadable", side: "imported" };

    let savedAgain: LibraryEntry | undefined;
    let importedAgain: LibraryEntry | undefined;
    const followUpReads = await Promise.allSettled([
      library.get(savedId),
      library.get(importedId),
    ]);
    if (followUpReads[0].status === "rejected")
      return { status: "refresh", reason: "unreadable", side: "saved" };
    if (followUpReads[1].status === "rejected")
      return { status: "refresh", reason: "unreadable", side: "imported" };
    savedAgain = followUpReads[0].value;
    importedAgain = followUpReads[1].value;
    if (!savedAgain)
      return { status: "refresh", reason: "disappeared", side: "saved" };
    if (!importedAgain)
      return { status: "refresh", reason: "disappeared", side: "imported" };
    if (!readable(savedAgain, savedId, "saved"))
      return { status: "refresh", reason: "unreadable", side: "saved" };
    if (!readable(importedAgain, importedId, "imported"))
      return { status: "refresh", reason: "unreadable", side: "imported" };
    if (sameRecord(saved, savedAgain) && sameRecord(imported, importedAgain))
      return { status: "ready", saved: savedAgain, imported: importedAgain };
    changedSide = sameRecord(saved, savedAgain) ? "imported" : "saved";
  }
  return { status: "refresh", reason: "replaced", side: changedSide };
}

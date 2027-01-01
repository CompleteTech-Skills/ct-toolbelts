import type {
  BeltOrigin,
  DetailedLibraryListing,
  LibraryReadProblem,
} from "./belt-library.ts";

export type LibraryProblemKind = "unreadable" | "rejected";
export type LibraryOriginCertainty = "matched" | "uncertain";
export type LibraryLineageStatus = "compared" | "incomplete";
export type LibraryLineageMissingSide = "previous" | "current";

export type LibraryErrorLineageSnapshot = {
  kind: LibraryProblemKind;
  file: string;
  id?: string;
  origin?: BeltOrigin;
  originKnown: boolean;
  problems: LibraryReadProblem[];
};

export type LibraryErrorFirstAppearance = {
  file: string;
  id?: string;
  origin?: BeltOrigin;
  originKnown: boolean;
  originCertainty: LibraryOriginCertainty;
  previousKind: "absent" | "entry";
  kind: LibraryProblemKind;
  problems: LibraryReadProblem[];
};

export type LibraryErrorRecovery = {
  file: string;
  id: string;
  origin: BeltOrigin;
  previousOrigin?: BeltOrigin;
  originKnown: boolean;
  originCertainty: LibraryOriginCertainty;
  previousKind: LibraryProblemKind;
  previousProblems: LibraryReadProblem[];
  name: string;
  version: string;
  storedAt: string;
};

export type LibraryErrorChangedProblem = {
  file: string;
  id?: string;
  origin?: BeltOrigin;
  previousOrigin?: BeltOrigin;
  originKnown: boolean;
  originCertainty: LibraryOriginCertainty;
  previous: LibraryErrorLineageSnapshot;
  current: LibraryErrorLineageSnapshot;
};

export type LibraryErrorUnchangedProblem = {
  file: string;
  id?: string;
  origin?: BeltOrigin;
  originKnown: boolean;
  originCertainty: LibraryOriginCertainty;
  kind: LibraryProblemKind;
  problems: LibraryReadProblem[];
};

export type LibraryErrorNoLongerReturned = {
  file: string;
  id?: string;
  origin?: BeltOrigin;
  originKnown: boolean;
  previousKind: LibraryProblemKind;
  problems: LibraryReadProblem[];
  reason: "missing" | "origin-mismatch";
};

export type LibraryOriginErrorLineage = {
  status: LibraryLineageStatus;
  missing: LibraryLineageMissingSide[];
  firstAppearances: LibraryErrorFirstAppearance[];
  recoveries: LibraryErrorRecovery[];
  changedProblems: LibraryErrorChangedProblem[];
  unchangedProblems: LibraryErrorUnchangedProblem[];
  noLongerReturned: LibraryErrorNoLongerReturned[];
  summary: string;
};

const VALID_ID_FILE = /^([a-f0-9]{64})\.json$/;

function isValidOrigin(value: unknown): value is BeltOrigin {
  return value === "saved" || value === "imported";
}

function fileId(file: string): string | undefined {
  const match = VALID_ID_FILE.exec(file);
  return match ? match[1] : undefined;
}

function normalizeProblem(problem: LibraryReadProblem): LibraryReadProblem {
  return {
    ...(typeof problem.field === "string" ? { field: problem.field } : {}),
    ...(typeof problem.line === "number" && Number.isFinite(problem.line)
      ? { line: problem.line }
      : {}),
    ...(typeof problem.message === "string"
      ? { message: problem.message }
      : {}),
    ...(typeof problem.fix === "string" ? { fix: problem.fix } : {}),
  };
}

function problemSignature(problems: readonly LibraryReadProblem[]): string {
  return JSON.stringify(
    problems.map((problem) => ({
      field: problem.field ?? null,
      hasField: problem.field !== undefined,
      line: problem.line ?? null,
      hasLine: problem.line !== undefined,
      message: problem.message ?? null,
      hasMessage: problem.message !== undefined,
      fix: problem.fix ?? null,
      hasFix: problem.fix !== undefined,
    })),
  );
}

type IndexedEntry = DetailedLibraryListing["entries"][number];

type IndexedListing = {
  entries: Map<string, IndexedEntry>;
  problems: Map<string, LibraryErrorLineageSnapshot>;
};

function storageKey(file: string): string {
  return fileId(file) ?? file;
}

function indexListing(listing: DetailedLibraryListing): IndexedListing {
  const entries = new Map<string, IndexedEntry>();
  const problems = new Map<string, LibraryErrorLineageSnapshot>();

  for (const entry of listing.entries) {
    if (!isValidOrigin(entry.origin)) continue;
    entries.set(entry.id, { ...entry });
  }

  for (const item of listing.unreadable) {
    const id = fileId(item.file);
    const origin = isValidOrigin(item.origin) ? item.origin : undefined;
    problems.set(storageKey(item.file), {
      kind: "unreadable",
      file: item.file,
      ...(id !== undefined ? { id } : {}),
      ...(origin !== undefined ? { origin } : {}),
      originKnown: origin !== undefined,
      problems: [],
    });
  }

  for (const item of listing.rejected) {
    const id = fileId(item.file);
    const origin = isValidOrigin(item.origin) ? item.origin : undefined;
    problems.set(storageKey(item.file), {
      kind: "rejected",
      file: item.file,
      ...(id !== undefined ? { id } : {}),
      ...(origin !== undefined ? { origin } : {}),
      originKnown: origin !== undefined,
      problems: item.problems.map(normalizeProblem),
    });
  }

  return { entries, problems };
}

function compareByFileAndOrigin(
  a: { file: string; origin?: BeltOrigin },
  b: { file: string; origin?: BeltOrigin },
): number {
  if (a.file < b.file) return -1;
  if (a.file > b.file) return 1;
  const oa = a.origin ?? "";
  const ob = b.origin ?? "";
  return oa < ob ? -1 : oa > ob ? 1 : 0;
}

function originCertainty(
  previousOrigin: BeltOrigin | undefined,
  currentOrigin: BeltOrigin | undefined,
): LibraryOriginCertainty {
  return previousOrigin !== undefined &&
    currentOrigin !== undefined &&
    previousOrigin === currentOrigin
    ? "matched"
    : "uncertain";
}

function knownOriginConflict(
  previousOrigin: BeltOrigin | undefined,
  currentOrigin: BeltOrigin | undefined,
): boolean {
  return (
    previousOrigin !== undefined &&
    currentOrigin !== undefined &&
    previousOrigin !== currentOrigin
  );
}

function summarize(result: Omit<LibraryOriginErrorLineage, "summary">): string {
  if (result.status === "incomplete") {
    return `Cannot compare error lineage: missing ${result.missing.join(" and ")} listing.`;
  }
  return (
    [
      `${result.firstAppearances.length} first appearance(s)`,
      `${result.recoveries.length} recovery/recoveries`,
      `${result.changedProblems.length} changed problem(s)`,
      `${result.unchangedProblems.length} unchanged problem(s)`,
      `${result.noLongerReturned.length} no longer returned`,
    ].join(", ") + "."
  );
}

/** Compare two detailed library listings to track problem lineage without modifying storage. */
export function compareLibraryOriginErrorLineage(
  previous: DetailedLibraryListing | null | undefined,
  current: DetailedLibraryListing | null | undefined,
): LibraryOriginErrorLineage {
  const missing: LibraryLineageMissingSide[] = [];
  if (previous == null) missing.push("previous");
  if (current == null) missing.push("current");

  if (missing.length > 0) {
    const incomplete: Omit<LibraryOriginErrorLineage, "summary"> = {
      status: "incomplete",
      missing,
      firstAppearances: [],
      recoveries: [],
      changedProblems: [],
      unchangedProblems: [],
      noLongerReturned: [],
    };
    return { ...incomplete, summary: summarize(incomplete) };
  }

  const prev = indexListing(previous!);
  const curr = indexListing(current!);

  const firstAppearances: LibraryErrorFirstAppearance[] = [];
  const recoveries: LibraryErrorRecovery[] = [];
  const changedProblems: LibraryErrorChangedProblem[] = [];
  const unchangedProblems: LibraryErrorUnchangedProblem[] = [];
  const noLongerReturned: LibraryErrorNoLongerReturned[] = [];

  for (const [key, prevProblem] of prev.problems) {
    const currProblem = curr.problems.get(key);
    if (currProblem) {
      if (knownOriginConflict(prevProblem.origin, currProblem.origin)) {
        noLongerReturned.push({
          file: prevProblem.file,
          ...(prevProblem.id !== undefined ? { id: prevProblem.id } : {}),
          ...(prevProblem.origin !== undefined
            ? { origin: prevProblem.origin }
            : {}),
          originKnown: prevProblem.originKnown,
          previousKind: prevProblem.kind,
          problems: prevProblem.problems.map(normalizeProblem),
          reason: "origin-mismatch",
        });
        continue;
      }

      const certainty = originCertainty(prevProblem.origin, currProblem.origin);
      const sameKind = prevProblem.kind === currProblem.kind;
      const sameOrigin = prevProblem.origin === currProblem.origin;
      const sameProblems =
        problemSignature(prevProblem.problems) ===
        problemSignature(currProblem.problems);

      if (sameKind && sameOrigin && sameProblems) {
        unchangedProblems.push({
          file: currProblem.file,
          ...(currProblem.id !== undefined ? { id: currProblem.id } : {}),
          ...(currProblem.origin !== undefined
            ? { origin: currProblem.origin }
            : {}),
          originKnown: currProblem.originKnown,
          originCertainty: certainty,
          kind: currProblem.kind,
          problems: currProblem.problems.map(normalizeProblem),
        });
      } else {
        changedProblems.push({
          file: currProblem.file,
          ...(currProblem.id !== undefined ? { id: currProblem.id } : {}),
          ...(currProblem.origin !== undefined
            ? { origin: currProblem.origin }
            : {}),
          ...(prevProblem.origin !== undefined
            ? { previousOrigin: prevProblem.origin }
            : {}),
          originKnown: currProblem.originKnown,
          originCertainty: certainty,
          previous: {
            ...prevProblem,
            problems: prevProblem.problems.map(normalizeProblem),
          },
          current: {
            ...currProblem,
            problems: currProblem.problems.map(normalizeProblem),
          },
        });
      }
      continue;
    }

    const currEntry = curr.entries.get(key);
    if (currEntry) {
      if (knownOriginConflict(prevProblem.origin, currEntry.origin)) {
        noLongerReturned.push({
          file: prevProblem.file,
          ...(prevProblem.id !== undefined ? { id: prevProblem.id } : {}),
          ...(prevProblem.origin !== undefined
            ? { origin: prevProblem.origin }
            : {}),
          originKnown: prevProblem.originKnown,
          previousKind: prevProblem.kind,
          problems: prevProblem.problems.map(normalizeProblem),
          reason: "origin-mismatch",
        });
        continue;
      }

      recoveries.push({
        file: prevProblem.file,
        id: currEntry.id,
        origin: currEntry.origin,
        ...(prevProblem.origin !== undefined
          ? { previousOrigin: prevProblem.origin }
          : {}),
        originKnown: currEntry.origin !== undefined,
        originCertainty: originCertainty(prevProblem.origin, currEntry.origin),
        previousKind: prevProblem.kind,
        previousProblems: prevProblem.problems.map(normalizeProblem),
        name: currEntry.name,
        version: currEntry.version,
        storedAt: currEntry.storedAt,
      });
      continue;
    }

    noLongerReturned.push({
      file: prevProblem.file,
      ...(prevProblem.id !== undefined ? { id: prevProblem.id } : {}),
      ...(prevProblem.origin !== undefined
        ? { origin: prevProblem.origin }
        : {}),
      originKnown: prevProblem.originKnown,
      previousKind: prevProblem.kind,
      problems: prevProblem.problems.map(normalizeProblem),
      reason: "missing",
    });
  }

  for (const [key, currProblem] of curr.problems) {
    const prevProblem = prev.problems.get(key);
    if (
      prevProblem &&
      !knownOriginConflict(prevProblem.origin, currProblem.origin)
    ) {
      continue;
    }
    const prevEntry = prev.entries.get(key);
    const sameEntryOrigin =
      prevEntry && !knownOriginConflict(prevEntry.origin, currProblem.origin);
    firstAppearances.push({
      file: currProblem.file,
      ...(currProblem.id !== undefined ? { id: currProblem.id } : {}),
      ...(currProblem.origin !== undefined
        ? { origin: currProblem.origin }
        : {}),
      originKnown: currProblem.originKnown,
      originCertainty: sameEntryOrigin
        ? originCertainty(prevEntry.origin, currProblem.origin)
        : currProblem.originKnown
          ? "matched"
          : "uncertain",
      previousKind: sameEntryOrigin ? "entry" : "absent",
      kind: currProblem.kind,
      problems: currProblem.problems.map(normalizeProblem),
    });
  }

  firstAppearances.sort(compareByFileAndOrigin);
  recoveries.sort(compareByFileAndOrigin);
  changedProblems.sort(compareByFileAndOrigin);
  unchangedProblems.sort(compareByFileAndOrigin);
  noLongerReturned.sort(compareByFileAndOrigin);

  const result: Omit<LibraryOriginErrorLineage, "summary"> = {
    status: "compared",
    missing: [],
    firstAppearances,
    recoveries,
    changedProblems,
    unchangedProblems,
    noLongerReturned,
  };
  return { ...result, summary: summarize(result) };
}

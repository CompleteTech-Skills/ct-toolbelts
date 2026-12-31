import type {
  BeltOrigin,
  DetailedLibraryListing,
  LibraryReadProblem,
} from "./belt-library.ts";

export type DetailedLibraryReader = {
  listDetailed(): Promise<DetailedLibraryListing>;
};

export type LibraryVersionCopy = {
  id: string;
  origin: BeltOrigin;
  storedAt: string;
  name: string;
  version: string;
};

export type LibraryUnreadableProblem = {
  file: string;
  origin?: BeltOrigin;
};

export type LibraryRejectedProblem = {
  file: string;
  origin: BeltOrigin;
  problems: LibraryReadProblem[];
};

export type LibraryListingProblems = {
  unreadable: LibraryUnreadableProblem[];
  rejected: LibraryRejectedProblem[];
};

export type LibraryVersionGroup = {
  name: string;
  version: string;
  copies: LibraryVersionCopy[];
};

export type LibraryNameVersions = {
  name: string;
  versions: LibraryVersionGroup[];
};

export type LibraryVersionLookupStatus = "found" | "absent" | "incomplete";

export type LibraryVersionLookup = {
  name: string;
  version: string;
  copies: LibraryVersionCopy[];
  complete: boolean;
  status: LibraryVersionLookupStatus;
  problems: LibraryListingProblems;
};

export type LibraryVersionDirectory = {
  readonly complete: boolean;
  readonly problems: LibraryListingProblems;
  readonly names: LibraryNameVersions[];
  find(name: string, version: string): LibraryVersionLookup;
};

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function cloneReadProblem(problem: LibraryReadProblem): LibraryReadProblem {
  return {
    ...(problem.field !== undefined ? { field: problem.field } : {}),
    ...(problem.line !== undefined ? { line: problem.line } : {}),
    ...(problem.message !== undefined ? { message: problem.message } : {}),
    ...(problem.fix !== undefined ? { fix: problem.fix } : {}),
  };
}

function cloneProblems(
  problems: LibraryListingProblems,
): LibraryListingProblems {
  return {
    unreadable: problems.unreadable.map((item) => ({
      file: item.file,
      ...(item.origin !== undefined ? { origin: item.origin } : {}),
    })),
    rejected: problems.rejected.map((item) => ({
      file: item.file,
      origin: item.origin,
      problems: item.problems.map(cloneReadProblem),
    })),
  };
}

function cloneCopy(copy: LibraryVersionCopy): LibraryVersionCopy {
  return {
    id: copy.id,
    origin: copy.origin,
    storedAt: copy.storedAt,
    name: copy.name,
    version: copy.version,
  };
}

function compareCopies(a: LibraryVersionCopy, b: LibraryVersionCopy): number {
  return (
    compareText(a.origin, b.origin) ||
    compareText(a.id, b.id) ||
    compareText(a.storedAt, b.storedAt)
  );
}

/** Build a read-only directory grouped by exact belt name and exact version. */
export function buildLibraryVersionDirectory(
  listing: DetailedLibraryListing,
): LibraryVersionDirectory {
  const byName = new Map<string, Map<string, LibraryVersionCopy[]>>();

  for (const entry of listing.entries) {
    let byVersion = byName.get(entry.name);
    if (!byVersion) {
      byVersion = new Map<string, LibraryVersionCopy[]>();
      byName.set(entry.name, byVersion);
    }
    let copies = byVersion.get(entry.version);
    if (!copies) {
      copies = [];
      byVersion.set(entry.version, copies);
    }
    copies.push(cloneCopy(entry));
  }

  for (const byVersion of byName.values()) {
    for (const copies of byVersion.values()) {
      copies.sort(compareCopies);
    }
  }

  const storedProblems: LibraryListingProblems = {
    unreadable: listing.unreadable
      .map((item): LibraryUnreadableProblem => ({
        file: item.file,
        ...(item.origin !== undefined ? { origin: item.origin } : {}),
      }))
      .sort((a, b) => compareText(a.file, b.file)),
    rejected: listing.rejected
      .map((item): LibraryRejectedProblem => ({
        file: item.file,
        origin: item.origin,
        problems: item.problems.map(cloneReadProblem),
      }))
      .sort((a, b) => compareText(a.file, b.file)),
  };

  const complete =
    storedProblems.unreadable.length === 0 &&
    storedProblems.rejected.length === 0;

  function snapshotNames(): LibraryNameVersions[] {
    const names = [...byName.keys()].sort(compareText);
    return names.map((name) => {
      const byVersion = byName.get(name)!;
      const versions = [...byVersion.keys()].sort(compareText);
      return {
        name,
        versions: versions.map((version) => ({
          name,
          version,
          copies: byVersion.get(version)!.map(cloneCopy),
        })),
      };
    });
  }

  function find(name: string, version: string): LibraryVersionLookup {
    const storedCopies = byName.get(name)?.get(version);
    const copies = storedCopies ? storedCopies.map(cloneCopy) : [];
    const status: LibraryVersionLookupStatus =
      copies.length > 0 ? "found" : complete ? "absent" : "incomplete";
    return {
      name,
      version,
      copies,
      complete,
      status,
      problems: cloneProblems(storedProblems),
    };
  }

  return {
    get complete(): boolean {
      return complete;
    },
    get problems(): LibraryListingProblems {
      return cloneProblems(storedProblems);
    },
    get names(): LibraryNameVersions[] {
      return snapshotNames();
    },
    find,
  };
}

/** Read one detailed library listing and build its read-only version directory. */
export async function readLibraryVersionDirectory(
  library: DetailedLibraryReader,
): Promise<LibraryVersionDirectory> {
  const listing = await library.listDetailed();
  return buildLibraryVersionDirectory(listing);
}

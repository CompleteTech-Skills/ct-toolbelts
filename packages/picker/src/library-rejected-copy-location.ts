/** Read-only inspector for validation locations of a rejected personal library file. */

import { createHash } from "node:crypto";
import {
  readBeltWithDiagnosticColumns,
  type LocatedBeltProblem,
} from "../../core/src/belt-diagnostic-column-locator.ts";
import type {
  BeltOrigin,
  DetailedLibraryListing,
  LibraryReadProblem,
} from "../../core/src/belt-library.ts";
import {
  actionForm,
  el,
  type PickerView,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";

export const LIBRARY_REJECTED_REFRESH_ACTION =
  "library-rejected-copy-refresh-listing";

export type RejectedCopyTarget = {
  readonly origin: BeltOrigin;
  readonly file: string;
};

export type RejectedCopySnapshot = {
  readonly origin: BeltOrigin;
  readonly file: string;
  readonly text: string;
};

export type UsableCompanionCopy = {
  readonly id: string;
  readonly origin: BeltOrigin;
  readonly name: string;
  readonly version: string;
  readonly storedAt: string;
};

export type VerifiedRejectedProblemLocation = {
  readonly line: number;
  readonly column?: number;
  readonly field: string;
  readonly message: string;
  readonly fix: string;
  readonly lineText?: string;
};

export type RejectedCopyRefreshReason =
  | "not-listed"
  | "ambiguous-listing"
  | "snapshot-mismatch"
  | "unreadable"
  | "recovered"
  | "changed";

export type LibraryRejectedCopyLocationResult =
  | {
      readonly status: "ready";
      readonly target: RejectedCopyTarget;
      readonly mode: "local" | "portable";
      readonly usableCopy: UsableCompanionCopy | null;
      readonly unrelatedUnreadableCount: number;
      readonly locations: readonly VerifiedRejectedProblemLocation[];
      readonly refreshOffered: false;
      readonly view: PickerView;
      readonly element: ViewElement;
    }
  | {
      readonly status: "refresh";
      readonly reason: RejectedCopyRefreshReason;
      readonly target: RejectedCopyTarget;
      readonly usableCopy: UsableCompanionCopy | null;
      readonly unrelatedUnreadableCount: number;
      readonly locations: readonly [];
      readonly refreshOffered: true;
      readonly view: PickerView;
      readonly element: ViewElement;
    };

function beltId(origin: BeltOrigin, name: string): string {
  return createHash("sha256").update(`${origin}\0${name}`).digest("hex");
}

function isValidOrigin(value: unknown): value is BeltOrigin {
  return value === "saved" || value === "imported";
}

function isPlainFilename(file: string): boolean {
  return (
    file.length > 0 &&
    !file.includes("/") &&
    !file.includes("\\") &&
    !file.includes("\0") &&
    file !== "." &&
    file !== ".."
  );
}

function readMode(origin: BeltOrigin): "local" | "portable" {
  return origin === "saved" ? "local" : "portable";
}

function cleanDisplayText(value: string): string {
  return value.replace(
    /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu,
    "",
  );
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function findUsableCompanionCopy(
  listing: DetailedLibraryListing,
  target: RejectedCopyTarget,
): UsableCompanionCopy | null {
  for (const entry of listing.entries) {
    if (entry.origin === target.origin) continue;
    const expectedFile = `${beltId(target.origin, entry.name)}.json`;
    if (expectedFile === target.file) {
      return {
        id: entry.id,
        origin: entry.origin,
        name: entry.name,
        version: entry.version,
        storedAt: entry.storedAt,
      };
    }
  }
  return null;
}

function countUnrelatedUnreadable(
  listing: DetailedLibraryListing,
  target: RejectedCopyTarget,
): number {
  let count = 0;
  for (const entry of listing.unreadable) {
    if (
      entry.file !== target.file ||
      (entry.origin !== undefined && entry.origin !== target.origin)
    ) {
      count += 1;
    }
  }
  return count;
}

function matchListedProblems(
  listed: readonly LibraryReadProblem[],
  revalidated: readonly LocatedBeltProblem[],
): LocatedBeltProblem[] | null {
  if (listed.length === 0 || listed.length !== revalidated.length) {
    return null;
  }

  const used = new Set<number>();
  const matched: LocatedBeltProblem[] = [];

  for (const reported of listed) {
    if (
      typeof reported.field !== "string" ||
      reported.field.length === 0 ||
      typeof reported.line !== "number" ||
      !Number.isInteger(reported.line) ||
      reported.line < 1 ||
      typeof reported.message !== "string"
    ) {
      return null;
    }

    let foundIndex = -1;
    for (let i = 0; i < revalidated.length; i += 1) {
      if (used.has(i)) continue;
      const candidate = revalidated[i]!;
      if (
        candidate.line === reported.line &&
        candidate.field === reported.field &&
        candidate.message === reported.message &&
        (reported.fix === undefined || candidate.fix === reported.fix)
      ) {
        foundIndex = i;
        break;
      }
    }

    if (foundIndex === -1) return null;
    used.add(foundIndex);
    matched.push(revalidated[foundIndex]!);
  }

  return matched;
}

function refreshMessage(reason: RejectedCopyRefreshReason): string {
  switch (reason) {
    case "not-listed":
      return "This file is no longer listed as rejected. Previously reported problem locations are hidden; request a fresh listing.";
    case "ambiguous-listing":
      return "The detailed listing contains duplicate entries for this origin and filename. Previously reported problem locations are hidden; request a fresh listing.";
    case "snapshot-mismatch":
      return "The supplied file snapshot does not match the selected origin and filename. Previously reported problem locations are hidden; request a fresh listing.";
    case "unreadable":
      return "The rejected file snapshot could not be read. Previously reported problem locations are hidden; request a fresh listing.";
    case "recovered":
      return "This file now validates and may have recovered since the listing. Stale problem locations are hidden; request a fresh listing.";
    case "changed":
      return "The file changed or its reported fields and lines no longer match the detailed listing. Stale problem locations are hidden; request a fresh listing.";
  }
}

function renderUsableCopyNotice(
  usableCopy: UsableCompanionCopy | null,
): ViewNode | null {
  if (!usableCopy) return null;
  return el(
    "p",
    { "data-usable-copy": usableCopy.id },
    `A usable ${usableCopy.origin} copy of ${cleanDisplayText(usableCopy.name)} (version `,
    el("code", {}, cleanDisplayText(usableCopy.version)),
    `) remains available in the library.`,
  );
}

function renderUnrelatedUnreadableNotice(count: number): ViewNode | null {
  if (count <= 0) return null;
  return el(
    "p",
    {},
    count === 1
      ? "1 unrelated unreadable file is also present in the library."
      : `${count} unrelated unreadable files are also present in the library.`,
  );
}

function buildRefreshResult(
  reason: RejectedCopyRefreshReason,
  target: RejectedCopyTarget,
  usableCopy: UsableCompanionCopy | null,
  unrelatedUnreadableCount: number,
): LibraryRejectedCopyLocationResult {
  const safeFile = cleanDisplayText(target.file);
  const message = refreshMessage(reason);
  const nodes: ViewNode[] = [
    el("h2", {}, `Rejected ${target.origin} library file`),
    el(
      "p",
      {},
      "Read-only view. Inspecting this file does not change the library.",
    ),
    el("p", {}, "File: ", el("code", {}, safeFile)),
    el("p", { role: "status" }, message),
  ];

  const usableNotice = renderUsableCopyNotice(usableCopy);
  if (usableNotice) nodes.push(usableNotice);

  const unrelatedNotice = renderUnrelatedUnreadableNotice(
    unrelatedUnreadableCount,
  );
  if (unrelatedNotice) nodes.push(unrelatedNotice);

  nodes.push(
    actionForm(
      LIBRARY_REJECTED_REFRESH_ACTION,
      { origin: target.origin, file: target.file },
      el("button", { type: "submit" }, "Request a fresh listing"),
    ),
  );

  const element = el(
    "section",
    { "aria-label": `Rejected ${target.origin} library file ${safeFile}` },
    ...nodes,
  );

  const view: PickerView = {
    title: "Rejected library file needs refresh",
    body: [element],
    announcement: message,
  };

  return {
    status: "refresh",
    reason,
    target,
    usableCopy,
    unrelatedUnreadableCount,
    locations: [],
    refreshOffered: true,
    view,
    element,
  };
}

function formatLocationLabel(
  location: VerifiedRejectedProblemLocation,
): string {
  return location.column === undefined
    ? `line ${location.line}`
    : `line ${location.line}, column ${location.column}`;
}

/**
 * Inspect precise validation problem locations for one rejected personal
 * library file matched by origin and filename against a detailed listing and
 * a supplied file snapshot. Read-only: never modifies library state.
 */
export function inspectRejectedLibraryCopyLocations(
  listing: DetailedLibraryListing,
  target: RejectedCopyTarget,
  snapshot: RejectedCopySnapshot | null | undefined,
): LibraryRejectedCopyLocationResult {
  if (!isValidOrigin(target.origin) || !isPlainFilename(target.file)) {
    throw new TypeError(
      "target must specify a valid origin and plain filename",
    );
  }

  const normalizedTarget: RejectedCopyTarget = {
    origin: target.origin,
    file: target.file,
  };
  const usableCopy = findUsableCompanionCopy(listing, normalizedTarget);
  const unrelatedUnreadableCount = countUnrelatedUnreadable(
    listing,
    normalizedTarget,
  );

  const matchingRejected = listing.rejected.filter(
    (entry) =>
      entry.origin === normalizedTarget.origin &&
      entry.file === normalizedTarget.file,
  );
  if (matchingRejected.length === 0) {
    return buildRefreshResult(
      "not-listed",
      normalizedTarget,
      usableCopy,
      unrelatedUnreadableCount,
    );
  }
  if (matchingRejected.length > 1) {
    return buildRefreshResult(
      "ambiguous-listing",
      normalizedTarget,
      usableCopy,
      unrelatedUnreadableCount,
    );
  }

  if (snapshot === null || snapshot === undefined) {
    return buildRefreshResult(
      "unreadable",
      normalizedTarget,
      usableCopy,
      unrelatedUnreadableCount,
    );
  }
  if (
    snapshot.origin !== normalizedTarget.origin ||
    snapshot.file !== normalizedTarget.file
  ) {
    return buildRefreshResult(
      "snapshot-mismatch",
      normalizedTarget,
      usableCopy,
      unrelatedUnreadableCount,
    );
  }
  if (typeof snapshot.text !== "string") {
    return buildRefreshResult(
      "unreadable",
      normalizedTarget,
      usableCopy,
      unrelatedUnreadableCount,
    );
  }

  const mode = readMode(normalizedTarget.origin);
  let revalidated: ReturnType<typeof readBeltWithDiagnosticColumns>;
  try {
    revalidated = readBeltWithDiagnosticColumns(snapshot.text, mode);
  } catch {
    return buildRefreshResult(
      "unreadable",
      normalizedTarget,
      usableCopy,
      unrelatedUnreadableCount,
    );
  }

  if (revalidated.ok) {
    return buildRefreshResult(
      "recovered",
      normalizedTarget,
      usableCopy,
      unrelatedUnreadableCount,
    );
  }

  const listed = matchingRejected[0]!;
  const matched = matchListedProblems(listed.problems, revalidated.problems);
  if (!matched) {
    return buildRefreshResult(
      "changed",
      normalizedTarget,
      usableCopy,
      unrelatedUnreadableCount,
    );
  }

  const sourceLines = snapshot.text.replace(/^\uFEFF/, "").split(/\r\n|\n|\r/);
  const locations: VerifiedRejectedProblemLocation[] = matched
    .map((problem): VerifiedRejectedProblemLocation => {
      const rawLine =
        problem.line >= 1 && problem.line <= sourceLines.length
          ? sourceLines[problem.line - 1]
          : undefined;
      return {
        line: problem.line,
        ...(problem.column !== undefined ? { column: problem.column } : {}),
        field: problem.field,
        message: problem.message,
        fix: problem.fix,
        ...(rawLine !== undefined ? { lineText: rawLine } : {}),
      };
    })
    .sort(
      (a, b) =>
        a.line - b.line ||
        (a.column ?? 0) - (b.column ?? 0) ||
        compareText(a.field, b.field) ||
        compareText(a.message, b.message) ||
        compareText(a.fix, b.fix),
    );

  const safeFile = cleanDisplayText(normalizedTarget.file);
  const summaryText =
    locations.length === 1
      ? `1 verified validation problem in rejected ${normalizedTarget.origin} file.`
      : `${locations.length} verified validation problems in rejected ${normalizedTarget.origin} file.`;

  const listItems = locations.map((location) => {
    const items: ViewNode[] = [
      el(
        "p",
        {},
        el("strong", {}, formatLocationLabel(location)),
        " — ",
        el("code", {}, cleanDisplayText(location.field)),
        `: ${cleanDisplayText(location.message)}`,
      ),
      el("p", {}, `Fix: ${cleanDisplayText(location.fix)}`),
    ];
    if (location.lineText !== undefined) {
      items.push(el("pre", {}, cleanDisplayText(location.lineText)));
    }
    return el("li", {}, ...items);
  });

  const nodes: ViewNode[] = [
    el("h2", {}, `Rejected ${normalizedTarget.origin} library file`),
    el(
      "p",
      {},
      "Read-only view. Inspecting this file does not change the library.",
    ),
    el("p", {}, "File: ", el("code", {}, safeFile)),
    el("p", {}, summaryText),
  ];

  const usableNotice = renderUsableCopyNotice(usableCopy);
  if (usableNotice) nodes.push(usableNotice);

  const unrelatedNotice = renderUnrelatedUnreadableNotice(
    unrelatedUnreadableCount,
  );
  if (unrelatedNotice) nodes.push(unrelatedNotice);

  nodes.push(el("ol", {}, ...listItems));

  const element = el(
    "section",
    {
      "aria-label": `Rejected ${normalizedTarget.origin} library file ${safeFile}`,
    },
    ...nodes,
  );

  const view: PickerView = {
    title: "Rejected library file locations",
    body: [element],
    announcement: summaryText,
  };

  return {
    status: "ready",
    target: normalizedTarget,
    mode,
    usableCopy,
    unrelatedUnreadableCount,
    locations,
    refreshOffered: false,
    view,
    element,
  };
}

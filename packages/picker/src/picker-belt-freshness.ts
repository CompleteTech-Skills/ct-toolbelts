import type { PublicDataFreshness } from "../../core/src/offline-belt-discovery.ts";
import type { UnreadableLibraryBelt } from "../../core/src/library-search-snapshot.ts";
import { el, type ViewNode } from "./picker-view.ts";

export type PickerBeltFreshnessInput = {
  publicData: PublicDataFreshness;
  unreadable: readonly UnreadableLibraryBelt[];
};

function unavailableCounts(unreadable: readonly UnreadableLibraryBelt[]): {
  records: number;
  libraries: number;
} {
  let records = 0;
  let libraries = 0;
  for (const entry of unreadable) {
    if (entry.kind === "record") records += 1;
    else libraries += 1;
  }
  return { records, libraries };
}

/** Build a concise notice using freshness facts without exposing local details. */
export function pickerBeltFreshnessNotice(
  input: PickerBeltFreshnessInput,
): ViewNode | null {
  const lines: string[] = [];
  if (input.publicData.status === "stale") {
    const fetchedAt = new Date(input.publicData.fetchedAt);
    const dateLabel = Number.isFinite(fetchedAt.getTime())
      ? fetchedAt.toISOString()
      : "date unavailable";
    lines.push(`Public belt list is stale; last fetched ${dateLabel}.`);
    if (input.publicData.skipped > 0) {
      lines.push(
        `${input.publicData.skipped} public ${input.publicData.skipped === 1 ? "entry was" : "entries were"} skipped.`,
      );
    }
  } else if (input.publicData.status === "unavailable") {
    lines.push("Public belt list is unavailable.");
  }

  const counts = unavailableCounts(input.unreadable);
  if (counts.records > 0) {
    lines.push(
      `${counts.records} local ${counts.records === 1 ? "record is" : "records are"} unavailable.`,
    );
  }
  if (counts.libraries > 0) {
    lines.push(
      `${counts.libraries} local ${counts.libraries === 1 ? "library is" : "libraries are"} unavailable.`,
    );
  }
  if (lines.length === 0) return null;
  return el(
    "section",
    { "aria-label": "Belt search availability" },
    el("p", {}, lines.join(" ")),
  );
}

/** Compose the status notice with an existing picker selection preview. */
export function pickerBeltFreshnessView(
  input: PickerBeltFreshnessInput,
  selectionPreview: readonly ViewNode[],
): ViewNode[] {
  const notice = pickerBeltFreshnessNotice(input);
  return notice === null
    ? [...selectionPreview]
    : [notice, ...selectionPreview];
}

import {
  reconcileLibraryRevisionSelection,
  type LibraryRevisionReader,
} from "../../core/src/library-revision-selection.ts";
import type { LibraryEntry } from "../../core/src/belt-library.ts";
import { readBelt } from "../../core/src/belt-reader.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

export type LibraryRevisionTextReview = {
  status:
    | "unchanged"
    | "text-only"
    | "definition-changed"
    | "alternative"
    | "missing"
    | "incomplete"
    | "invalid-comparison";
  selectedOrigin: LibraryEntry["origin"];
  selectedVersion: string;
  current?: LibraryEntry;
  alternative?: LibraryEntry;
  unreadable?: readonly string[];
  view: PickerView;
};

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function screen(title: string, ...body: ViewNode[]): PickerView {
  return { title, body, announcement: null };
}

/** Reopen one selected library copy against one read-only listing snapshot. */
export async function reviewLibraryRevisionText(
  selected: LibraryEntry,
  library: LibraryRevisionReader,
): Promise<LibraryRevisionTextReview> {
  const reconciliation = await reconcileLibraryRevisionSelection(
    selected,
    library,
  );
  const identity = `Selected copy: ${selected.origin}, version ${selected.version}.`;

  if (reconciliation.status === "missing") {
    return {
      status: "missing",
      selectedOrigin: selected.origin,
      selectedVersion: selected.version,
      view: screen(
        "Saved belt revision",
        el("p", {}, identity),
        el("p", {}, "This selected copy is missing from the library."),
      ),
    };
  }
  if (reconciliation.status === "alternative") {
    return {
      status: "alternative",
      selectedOrigin: selected.origin,
      selectedVersion: selected.version,
      alternative: reconciliation.alternative,
      view: screen(
        "Saved belt revision",
        el("p", {}, identity),
        el(
          "p",
          {},
          `A separate ${reconciliation.alternative.origin} copy exists at version ${reconciliation.alternative.version}. It is an alternative; the selected copy was not replaced.`,
        ),
      ),
    };
  }
  if (reconciliation.status === "incomplete") {
    const detail =
      reconciliation.reason === "read-failed"
        ? "The library could not be read, so this comparison is incomplete."
        : `Some library records could not be read (${reconciliation.unreadable.join(", ")}), so this comparison is incomplete.`;
    return {
      status: "incomplete",
      selectedOrigin: selected.origin,
      selectedVersion: selected.version,
      unreadable: reconciliation.unreadable,
      view: screen(
        "Saved belt revision",
        el("p", {}, identity),
        el("p", {}, detail),
      ),
    };
  }

  const current = reconciliation.entry;
  const base = {
    selectedOrigin: selected.origin,
    selectedVersion: selected.version,
    current,
  };
  if (reconciliation.status === "unchanged") {
    return {
      ...base,
      status: "unchanged",
      view: screen(
        "Saved belt revision",
        el("p", {}, identity),
        el("p", {}, "The stored file is unchanged."),
      ),
    };
  }

  const previous = readBelt(
    selected.text,
    selected.origin === "saved" ? "local" : "portable",
  );
  const latest = readBelt(
    current.text,
    current.origin === "saved" ? "local" : "portable",
  );
  if (!previous.ok || !latest.ok) {
    return {
      ...base,
      status: "invalid-comparison",
      view: screen(
        "Saved belt revision",
        el("p", {}, identity),
        el(
          "p",
          {},
          `The current copy is ${current.origin}, version ${current.version}. One copy could not be parsed, so equivalence cannot be determined.`,
        ),
      ),
    };
  }

  const textOnly = stableJson(previous.belt) === stableJson(latest.belt);
  return {
    ...base,
    status: textOnly ? "text-only" : "definition-changed",
    view: screen(
      "Saved belt revision",
      el("p", {}, identity),
      el(
        "p",
        {},
        `Current copy: ${current.origin}, version ${current.version}.`,
      ),
      el(
        "p",
        {},
        textOnly
          ? "The stored text changed, but it parses to the same belt definition."
          : "The stored belt definition changed. Review the changed definition before using it.",
      ),
    ),
  };
}

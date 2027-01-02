import {
  el,
  type PickerView,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";
import { searchView, type ResultRow, type SearchState } from "./search-view.ts";

const SECTION_TITLE = "Stated need coverage across selected results";

export type NeedWitnessParticipant = {
  id: string;
  name: string;
  kind: ResultRow["kind"];
  provider: string | null;
};

export type NeedWitnessEntry = {
  need: string;
  matchedBy: readonly NeedWitnessParticipant[];
  missingBy: readonly NeedWitnessParticipant[];
  soleWitness: NeedWitnessParticipant | null;
  status: "sole-witness" | "shared" | "missing-only";
};

export type SelectionCoverageStatus =
  "complete" | "partial" | "no-coverage-facts" | "incomplete";

export type SelectionRemovalImpact = {
  id: string;
  name: string;
  kind: ResultRow["kind"];
  provider: string | null;
  covers: boolean | null;
  matchedNeeds: readonly string[];
  missingNeeds: readonly string[];
  uniqueMatchedNeeds: readonly string[];
  sharedMatchedNeeds: readonly string[];
  coverageStatus: SelectionCoverageStatus;
  incompleteReasons: readonly string[];
};

export type SelectionNeedWitnessSummary = {
  state: "results" | "offline";
  selectedIds: readonly string[];
  needs: readonly NeedWitnessEntry[];
  uniqueNeeds: readonly NeedWitnessEntry[];
  selections: readonly SelectionRemovalImpact[];
  noCoverageIds: readonly string[];
  incompleteIds: readonly string[];
  missingIds: readonly string[];
  ambiguousIds: readonly string[];
  hasIncompleteData: boolean;
};

function participantLabel(entry: NeedWitnessParticipant): string {
  return `${entry.name} (${entry.kind}, ${entry.id})`;
}

function toParticipant(row: ResultRow): NeedWitnessParticipant {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    provider: row.provider,
  };
}

function extractNeeds(values: readonly string[]): {
  needs: string[];
  blankCount: number;
} {
  const needs: string[] = [];
  const seen = new Set<string>();
  let blankCount = 0;

  for (const raw of values) {
    if (typeof raw !== "string") {
      blankCount += 1;
      continue;
    }
    const trimmed = raw.trim();
    if (trimmed === "") {
      blankCount += 1;
      continue;
    }
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      needs.push(trimmed);
    }
  }

  return { needs, blankCount };
}

function countLabel(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function idListSection(heading: string, ids: readonly string[]): ViewElement {
  return el(
    "div",
    {},
    el("h3", {}, heading),
    el("ul", {}, ...ids.map((id) => el("li", {}, id))),
  );
}

/**
 * Analyze which stated needs from existing ResultRow `beltMatch` fields are
 * reported by only one selected result, and which reported matches would
 * disappear if a given selection were removed. Never infers coverage from
 * descriptions, never mutates inputs, and never initiates a load.
 */
export function analyzeSelectionNeedWitnesses(
  state: SearchState,
): SelectionNeedWitnessSummary | null {
  if (state.state !== "results" && state.state !== "offline") return null;

  const selectedIds: string[] = [];
  const selectedSet = new Set<string>();
  for (const id of state.selectedIds ?? []) {
    if (!selectedSet.has(id)) {
      selectedSet.add(id);
      selectedIds.push(id);
    }
  }

  const rowsById = new Map<string, ResultRow | null>();
  for (const row of state.rows) {
    if (selectedSet.has(row.id)) {
      rowsById.set(row.id, rowsById.has(row.id) ? null : row);
    }
  }

  const missingIds: string[] = [];
  const ambiguousIds: string[] = [];
  const noCoverageIds: string[] = [];
  const incompleteIds: string[] = [];

  type AnalyzedRow = {
    row: ResultRow;
    participant: NeedWitnessParticipant;
    covers: boolean | null;
    matchedNeeds: string[];
    missingNeeds: string[];
    coverageStatus: SelectionCoverageStatus;
    incompleteReasons: string[];
  };

  const analyzedRows: AnalyzedRow[] = [];
  const needBuckets = new Map<
    string,
    {
      matchedBy: NeedWitnessParticipant[];
      missingBy: NeedWitnessParticipant[];
    }
  >();

  function getBucket(need: string) {
    let bucket = needBuckets.get(need);
    if (!bucket) {
      bucket = { matchedBy: [], missingBy: [] };
      needBuckets.set(need, bucket);
    }
    return bucket;
  }

  for (const id of selectedIds) {
    const row = rowsById.get(id);
    if (row === undefined) {
      missingIds.push(id);
      continue;
    }
    if (row === null) {
      ambiguousIds.push(id);
      continue;
    }

    const participant = toParticipant(row);

    if (row.beltMatch === undefined) {
      noCoverageIds.push(row.id);
      analyzedRows.push({
        row,
        participant,
        covers: null,
        matchedNeeds: [],
        missingNeeds: [],
        coverageStatus: "no-coverage-facts",
        incompleteReasons: ["No beltMatch coverage facts recorded."],
      });
      continue;
    }

    const matched = extractNeeds(row.beltMatch.matched);
    const missing = extractNeeds(row.beltMatch.missing);
    const incompleteReasons: string[] = [];

    if (matched.blankCount > 0) {
      incompleteReasons.push(
        `${countLabel(matched.blankCount, "blank matched entry", "blank matched entries")} ignored.`,
      );
    }
    if (missing.blankCount > 0) {
      incompleteReasons.push(
        `${countLabel(missing.blankCount, "blank missing entry", "blank missing entries")} ignored.`,
      );
    }
    if (matched.needs.length === 0 && missing.needs.length === 0) {
      incompleteReasons.push("No stated needs listed in match data.");
    }
    if (row.beltMatch.covers && missing.needs.length > 0) {
      incompleteReasons.push(
        "Marked as complete coverage while also listing missing needs.",
      );
    }
    if (!row.beltMatch.covers && missing.needs.length === 0) {
      incompleteReasons.push(
        "Marked as partial coverage without listing missing needs.",
      );
    }

    const overlap = matched.needs.filter((need) =>
      missing.needs.includes(need),
    );
    if (overlap.length > 0) {
      incompleteReasons.push(
        `Listed as both matched and missing: ${overlap.join(", ")}.`,
      );
    }

    const coverageStatus: SelectionCoverageStatus =
      incompleteReasons.length > 0
        ? "incomplete"
        : row.beltMatch.covers
          ? "complete"
          : "partial";

    if (coverageStatus === "incomplete") {
      incompleteIds.push(row.id);
    }

    for (const need of matched.needs) {
      getBucket(need).matchedBy.push(participant);
    }
    for (const need of missing.needs) {
      getBucket(need).missingBy.push(participant);
    }

    analyzedRows.push({
      row,
      participant,
      covers: row.beltMatch.covers,
      matchedNeeds: matched.needs,
      missingNeeds: missing.needs,
      coverageStatus,
      incompleteReasons,
    });
  }

  const needs: NeedWitnessEntry[] = [];
  const soleWitnessByNeed = new Map<string, string | null>();
  for (const [need, bucket] of needBuckets) {
    const soleWitness =
      bucket.matchedBy.length === 1 ? bucket.matchedBy[0] : null;
    soleWitnessByNeed.set(need, soleWitness ? soleWitness.id : null);
    const status: NeedWitnessEntry["status"] =
      bucket.matchedBy.length === 1
        ? "sole-witness"
        : bucket.matchedBy.length > 1
          ? "shared"
          : "missing-only";
    needs.push({
      need,
      matchedBy: bucket.matchedBy,
      missingBy: bucket.missingBy,
      soleWitness,
      status,
    });
  }

  const uniqueNeeds = needs.filter((entry) => entry.status === "sole-witness");

  const selections: SelectionRemovalImpact[] = analyzedRows.map((entry) => {
    const uniqueMatchedNeeds: string[] = [];
    const sharedMatchedNeeds: string[] = [];
    for (const need of entry.matchedNeeds) {
      if (soleWitnessByNeed.get(need) === entry.row.id) {
        uniqueMatchedNeeds.push(need);
      } else {
        sharedMatchedNeeds.push(need);
      }
    }
    return {
      id: entry.row.id,
      name: entry.row.name,
      kind: entry.row.kind,
      provider: entry.row.provider,
      covers: entry.covers,
      matchedNeeds: entry.matchedNeeds,
      missingNeeds: entry.missingNeeds,
      uniqueMatchedNeeds,
      sharedMatchedNeeds,
      coverageStatus: entry.coverageStatus,
      incompleteReasons: entry.incompleteReasons,
    };
  });

  const hasIncompleteData =
    noCoverageIds.length > 0 ||
    incompleteIds.length > 0 ||
    missingIds.length > 0 ||
    ambiguousIds.length > 0;

  return {
    state: state.state,
    selectedIds,
    needs,
    uniqueNeeds,
    selections,
    noCoverageIds,
    incompleteIds,
    missingIds,
    ambiguousIds,
    hasIncompleteData,
  };
}

function coverageLabel(item: SelectionRemovalImpact): string {
  switch (item.coverageStatus) {
    case "complete":
      return "Complete match reported";
    case "partial":
      return "Partial match reported";
    case "no-coverage-facts":
      return "No coverage facts recorded";
    case "incomplete":
      return "Incomplete match data";
  }
}

function renderNeedEntry(entry: NeedWitnessEntry): ViewElement {
  const witnessSummary =
    entry.status === "sole-witness"
      ? `Only reported by ${participantLabel(entry.soleWitness!)}`
      : entry.status === "shared"
        ? `Reported by ${entry.matchedBy.length} selected results`
        : "Not reported as matched by any selected result";

  const details: ViewNode[] = [
    el("dt", {}, "Witness status"),
    el("dd", {}, witnessSummary),
    el("dt", {}, "Matched by"),
    el(
      "dd",
      {},
      entry.matchedBy.length > 0
        ? entry.matchedBy.map(participantLabel).join("; ")
        : "None reported",
    ),
  ];

  if (entry.missingBy.length > 0) {
    details.push(
      el("dt", {}, "Reported missing by"),
      el("dd", {}, entry.missingBy.map(participantLabel).join("; ")),
    );
  }

  return el("li", {}, el("h4", {}, entry.need), el("dl", {}, ...details));
}

function renderRemovalImpact(item: SelectionRemovalImpact): ViewElement {
  const participant: NeedWitnessParticipant = {
    id: item.id,
    name: item.name,
    kind: item.kind,
    provider: item.provider,
  };

  const details: ViewNode[] = [
    el("dt", {}, "Coverage data"),
    el("dd", {}, coverageLabel(item)),
  ];

  if (item.coverageStatus === "no-coverage-facts") {
    details.push(
      el("dt", {}, "If removed"),
      el(
        "dd",
        {},
        "No reported matches would disappear (coverage is not recorded for this selection).",
      ),
    );
  } else {
    details.push(
      el("dt", {}, "If removed, reported matches disappearing"),
      el(
        "dd",
        {},
        item.uniqueMatchedNeeds.length > 0
          ? item.uniqueMatchedNeeds.join(", ")
          : "None (all reported matches remain covered by another selected result or none were reported).",
      ),
    );

    if (item.sharedMatchedNeeds.length > 0) {
      details.push(
        el("dt", {}, "Still matched by another selected result"),
        el("dd", {}, item.sharedMatchedNeeds.join(", ")),
      );
    }

    if (item.missingNeeds.length > 0) {
      details.push(
        el("dt", {}, "Reported missing"),
        el("dd", {}, item.missingNeeds.join(", ")),
      );
    }
  }

  const children: ViewNode[] = [
    el("h4", {}, participantLabel(participant)),
    el("dl", {}, ...details),
  ];

  if (item.incompleteReasons.length > 0) {
    children.push(
      el(
        "ul",
        { "aria-label": `Match data notes for ${item.id}` },
        ...item.incompleteReasons.map((reason) => el("li", {}, reason)),
      ),
    );
  }

  return el("li", {}, ...children);
}

/**
 * Render a plain-text, read-only comparison section showing each stated need
 * alongside the selected belts reporting it, which needs appear in only one
 * selected result's matched list, and what reported matches would disappear if
 * a selection were removed.
 */
export function pickerSelectionNeedWitnesses(
  state: SearchState,
): ViewElement | null {
  const summary = analyzeSelectionNeedWitnesses(state);
  if (summary === null) return null;

  const children: ViewNode[] = [el("h2", {}, SECTION_TITLE)];

  if (summary.selectedIds.length === 0) {
    children.push(el("p", {}, "No results selected to compare."));
    return el("section", { "aria-label": SECTION_TITLE }, ...children);
  }

  if (summary.state === "offline") {
    children.push(
      el("p", {}, "Offline. Comparing saved match data from current results."),
    );
  }

  if (summary.hasIncompleteData) {
    children.push(
      el(
        "p",
        {},
        "Match data is missing or incomplete for one or more selected results. Uniqueness reflects reported beltMatch lists only; coverage is never inferred from descriptions.",
      ),
    );
  }

  if (summary.needs.length === 0) {
    children.push(el("p", {}, "No stated needs reported in selected results."));
  } else {
    children.push(
      el(
        "p",
        {},
        `${countLabel(summary.uniqueNeeds.length, "stated need appears", "stated needs appear")} in only one selected result's matched list (${countLabel(summary.needs.length, "stated need", "stated needs")} total).`,
      ),
      el("h3", {}, "Stated needs"),
      el("ul", {}, ...summary.needs.map(renderNeedEntry)),
    );
  }

  if (summary.selections.length > 0) {
    children.push(
      el("h3", {}, "Impact of removing each selection"),
      el("ul", {}, ...summary.selections.map(renderRemovalImpact)),
    );
  }

  if (summary.missingIds.length > 0) {
    children.push(
      idListSection("No longer in current results", summary.missingIds),
    );
  }

  if (summary.ambiguousIds.length > 0) {
    children.push(idListSection("Ambiguous result IDs", summary.ambiguousIds));
  }

  return el("section", { "aria-label": SECTION_TITLE }, ...children);
}

/**
 * Wrap `searchView(state)` with the need-witness comparison placed before the
 * pick-items form, preserving the actual selection and announcement.
 */
export function pickerSelectionNeedWitnessesView(
  state: SearchState,
): PickerView {
  const view = searchView(state);
  const section = pickerSelectionNeedWitnesses(state);
  if (section === null) return view;

  const body = [...view.body];
  const action = body.findIndex(
    (node) => typeof node !== "string" && node.attrs.id === "pick-items-form",
  );
  body.splice(action < 0 ? body.length : action, 0, section);
  return { ...view, body };
}

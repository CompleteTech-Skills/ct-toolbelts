import {
  checkIndexEntry,
  entryFromListing,
  taskText,
  type Category,
  type IndexEntry,
  type ListingForIndex,
  type Marked,
  type Task,
} from "../../core/src/index-entry.ts";
import { inferFields } from "../../core/src/infer-fields.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";

export type InspectorViewMode = "raw" | "enriched";
export type InspectorTarget = "original" | "corrected";
export type InspectedFieldName = "category" | "tasks" | "useCases";
export type FieldStatus = "stated" | "worked-out" | "empty";

export type InspectorListingOptions = {
  readonly mayBeSaved: boolean;
  readonly private?: boolean;
};

export type StatedFieldOverrides = {
  readonly category?: Category;
  readonly tasks?: readonly Task[];
  readonly useCases?: readonly string[];
};

export type InferenceInspectorFixture = {
  readonly listing: ListingForIndex;
  readonly options: InspectorListingOptions;
  readonly correctedListing?: ListingForIndex;
  readonly stated?: StatedFieldOverrides;
};

export type InferenceFieldInspection<T> = {
  readonly field: InspectedFieldName;
  readonly status: FieldStatus;
  readonly raw: Marked<T> | undefined;
  readonly enriched: Marked<T> | undefined;
};

export type InferenceEntryInspection = {
  readonly listing: ListingForIndex;
  readonly rawEntry: IndexEntry;
  readonly enrichedEntry: IndexEntry;
  readonly fields: {
    readonly category: InferenceFieldInspection<Category>;
    readonly tasks: InferenceFieldInspection<Task[]>;
    readonly useCases: InferenceFieldInspection<string[]>;
  };
  readonly statedFields: readonly InspectedFieldName[];
  readonly addedFields: readonly InspectedFieldName[];
  readonly emptyFields: readonly InspectedFieldName[];
  readonly evidenceNote: string;
};

export type SourceCorrectionFieldDiff<T> = {
  readonly field: InspectedFieldName;
  readonly originalStatus: FieldStatus;
  readonly correctedStatus: FieldStatus;
  readonly originalRaw: Marked<T> | undefined;
  readonly correctedRaw: Marked<T> | undefined;
  readonly originalEnriched: Marked<T> | undefined;
  readonly correctedEnriched: Marked<T> | undefined;
  readonly rawChanged: boolean;
  readonly enrichedChanged: boolean;
};

export type SourceCorrectionComparison = {
  readonly entryId: string;
  readonly changedListingFields: readonly (keyof ListingForIndex)[];
  readonly original: InferenceEntryInspection;
  readonly corrected: InferenceEntryInspection;
  readonly fieldDiffs: {
    readonly category: SourceCorrectionFieldDiff<Category>;
    readonly tasks: SourceCorrectionFieldDiff<Task[]>;
    readonly useCases: SourceCorrectionFieldDiff<string[]>;
  };
  readonly evidenceNote: string;
};

export type InferenceInspectorState = {
  readonly fixture: InferenceInspectorFixture;
  readonly mode: InspectorViewMode;
  readonly target: InspectorTarget;
  readonly original: InferenceEntryInspection;
  readonly corrected: InferenceEntryInspection | null;
  readonly comparison: SourceCorrectionComparison | null;
  readonly view: PickerView;
};

export type InferenceInspectorOutcome =
  | {
      readonly ok: true;
      readonly state: InferenceInspectorState;
      readonly view: PickerView;
    }
  | {
      readonly ok: false;
      readonly message: string;
    };

export const EVIDENCE_NOTE =
  "The existing inference rules do not expose which word or rule caused a worked-out value.";

const INSPECTED_FIELDS: readonly InspectedFieldName[] = [
  "category",
  "tasks",
  "useCases",
];

const LISTING_FIELDS: readonly (keyof ListingForIndex)[] = [
  "name",
  "listingUrl",
  "sources",
  "description",
  "provider",
  "repo",
  "path",
  "version",
  "tags",
  "categories",
];

function fieldLabel(field: InspectedFieldName): string {
  switch (field) {
    case "category":
      return "Category";
    case "tasks":
      return "Tasks";
    case "useCases":
      return "Use cases";
  }
}

function formatFieldValue(
  field: InspectedFieldName,
  value: Category | readonly Task[] | readonly string[] | undefined,
): string {
  if (value === undefined) return "(empty)";
  if (field === "category") return String(value);
  if (field === "tasks") {
    return (value as readonly Task[]).map((task) => taskText(task)).join("; ");
  }
  return (value as readonly string[]).join("; ");
}

function formatMarked(
  field: InspectedFieldName,
  marked: Marked<Category> | Marked<Task[]> | Marked<string[]> | undefined,
): string {
  if (marked === undefined) return "(empty)";
  const originLabel =
    marked.origin === "stated"
      ? "stated by the source"
      : "worked out by Tool Belts";
  return `${formatFieldValue(field, marked.value)} (${originLabel})`;
}

function sameJsonValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function classifyField<T>(
  field: InspectedFieldName,
  raw: Marked<T> | undefined,
  enriched: Marked<T> | undefined,
): InferenceFieldInspection<T> {
  let status: FieldStatus;
  if (raw?.origin === "stated") {
    status = "stated";
  } else if (enriched?.origin === "worked-out") {
    status = "worked-out";
  } else {
    status = "empty";
  }
  return { field, status, raw, enriched };
}

function buildRawEntry(
  listing: ListingForIndex,
  options: InspectorListingOptions,
  stated?: StatedFieldOverrides,
): IndexEntry {
  const base = entryFromListing(structuredClone(listing), {
    mayBeSaved: options.mayBeSaved,
    ...(options.private !== undefined ? { private: options.private } : {}),
  });
  if (stated === undefined) return base;
  const candidate: Record<string, unknown> = { ...base };
  if (stated.category !== undefined) {
    candidate.category = {
      value: structuredClone(stated.category),
      origin: "stated",
    };
  }
  if (stated.tasks !== undefined) {
    candidate.tasks = {
      value: structuredClone(stated.tasks),
      origin: "stated",
    };
  }
  if (stated.useCases !== undefined) {
    candidate.useCases = {
      value: structuredClone(stated.useCases),
      origin: "stated",
    };
  }
  return checkIndexEntry(candidate);
}

export function inspectListingInference(
  listing: ListingForIndex,
  options: InspectorListingOptions,
  stated?: StatedFieldOverrides,
): InferenceEntryInspection {
  const listingCopy = structuredClone(listing);
  const rawEntry = buildRawEntry(listingCopy, options, stated);
  const enrichedEntry = inferFields(structuredClone(rawEntry));

  const fields = {
    category: classifyField(
      "category",
      rawEntry.category,
      enrichedEntry.category,
    ),
    tasks: classifyField("tasks", rawEntry.tasks, enrichedEntry.tasks),
    useCases: classifyField(
      "useCases",
      rawEntry.useCases,
      enrichedEntry.useCases,
    ),
  };

  const statedFields: InspectedFieldName[] = [];
  const addedFields: InspectedFieldName[] = [];
  const emptyFields: InspectedFieldName[] = [];
  for (const field of INSPECTED_FIELDS) {
    const status = fields[field].status;
    if (status === "stated") statedFields.push(field);
    else if (status === "worked-out") addedFields.push(field);
    else emptyFields.push(field);
  }

  return {
    listing: listingCopy,
    rawEntry,
    enrichedEntry,
    fields,
    statedFields,
    addedFields,
    emptyFields,
    evidenceNote: EVIDENCE_NOTE,
  };
}

function buildFieldDiff<T>(
  field: InspectedFieldName,
  original: InferenceFieldInspection<T>,
  corrected: InferenceFieldInspection<T>,
): SourceCorrectionFieldDiff<T> {
  return {
    field,
    originalStatus: original.status,
    correctedStatus: corrected.status,
    originalRaw: original.raw,
    correctedRaw: corrected.raw,
    originalEnriched: original.enriched,
    correctedEnriched: corrected.enriched,
    rawChanged: !sameJsonValue(original.raw, corrected.raw),
    enrichedChanged: !sameJsonValue(original.enriched, corrected.enriched),
  };
}

export function compareSourceCorrection(
  fixture: InferenceInspectorFixture,
): SourceCorrectionComparison {
  if (fixture.correctedListing === undefined) {
    throw new TypeError("A corrected listing is required for comparison");
  }
  const original = inspectListingInference(
    fixture.listing,
    fixture.options,
    fixture.stated,
  );
  const corrected = inspectListingInference(
    fixture.correctedListing,
    fixture.options,
    fixture.stated,
  );
  if (original.rawEntry.id !== corrected.rawEntry.id) {
    throw new TypeError(
      `Corrected listing must keep the same entry ID (${original.rawEntry.id})`,
    );
  }
  const changedListingFields = LISTING_FIELDS.filter(
    (key) => !sameJsonValue(original.listing[key], corrected.listing[key]),
  );

  return {
    entryId: original.rawEntry.id,
    changedListingFields,
    original,
    corrected,
    fieldDiffs: {
      category: buildFieldDiff(
        "category",
        original.fields.category,
        corrected.fields.category,
      ),
      tasks: buildFieldDiff(
        "tasks",
        original.fields.tasks,
        corrected.fields.tasks,
      ),
      useCases: buildFieldDiff(
        "useCases",
        original.fields.useCases,
        corrected.fields.useCases,
      ),
    },
    evidenceNote: EVIDENCE_NOTE,
  };
}

function renderListingSummary(
  listing: ListingForIndex,
  entryId: string,
): ViewElement {
  const rows: ViewNode[] = [
    el("dt", {}, "Entry ID"),
    el("dd", {}, el("code", {}, entryId)),
    el("dt", {}, "Name"),
    el("dd", {}, listing.name),
    el("dt", {}, "Listing URL"),
    el("dd", {}, listing.listingUrl),
    el("dt", {}, "Sources"),
    el("dd", {}, listing.sources.join(", ")),
  ];
  if (listing.description !== undefined) {
    rows.push(el("dt", {}, "Description"), el("dd", {}, listing.description));
  }
  if (listing.provider !== undefined) {
    rows.push(el("dt", {}, "Provider"), el("dd", {}, listing.provider));
  }
  if (listing.repo !== undefined) {
    rows.push(el("dt", {}, "Repository"), el("dd", {}, listing.repo));
  }
  if (listing.path !== undefined) {
    rows.push(el("dt", {}, "Path"), el("dd", {}, listing.path));
  }
  if (listing.version !== undefined) {
    rows.push(el("dt", {}, "Version"), el("dd", {}, listing.version));
  }
  if (listing.tags !== undefined) {
    rows.push(
      el("dt", {}, "Source tags"),
      el("dd", {}, listing.tags.length ? listing.tags.join(", ") : "(none)"),
    );
  }
  if (listing.categories !== undefined) {
    rows.push(
      el("dt", {}, "Source categories"),
      el(
        "dd",
        {},
        listing.categories.length ? listing.categories.join(", ") : "(none)",
      ),
    );
  }

  return el(
    "section",
    { "aria-label": "Original listing" },
    el("h2", {}, "Original listing"),
    el("dl", {}, ...rows),
  );
}

function renderFieldGroup(
  title: string,
  items: readonly ViewNode[],
): ViewElement {
  return el(
    "section",
    { "aria-label": title },
    el("h3", {}, title),
    items.length === 0
      ? el("p", {}, "None.")
      : el("ul", {}, ...items.map((item) => el("li", {}, item))),
  );
}

function renderFieldBreakdown(
  inspection: InferenceEntryInspection,
  mode: InspectorViewMode,
): ViewElement {
  const statedItems: ViewNode[] = [];
  const addedItems: ViewNode[] = [];
  const emptyItems: ViewNode[] = [];

  for (const field of INSPECTED_FIELDS) {
    const info = inspection.fields[field];
    const label = fieldLabel(field);
    if (info.status === "stated") {
      statedItems.push(`${label}: ${formatMarked(field, info.raw)}`);
    } else if (info.status === "worked-out") {
      if (mode === "enriched") {
        addedItems.push(`${label}: ${formatMarked(field, info.enriched)}`);
      } else {
        emptyItems.push(`${label}: (empty in raw entry)`);
      }
    } else {
      emptyItems.push(`${label}: (empty)`);
    }
  }

  const modeHeading =
    mode === "raw" ? "Raw entry fields" : "Enriched entry fields";

  return el(
    "section",
    { "aria-label": modeHeading },
    el("h2", {}, modeHeading),
    el(
      "p",
      {},
      mode === "raw"
        ? "Showing the raw entry produced from the listing before inference."
        : "Showing the enriched entry after applying the existing inference rules.",
    ),
    renderFieldGroup("Stated by the source", statedItems),
    mode === "enriched"
      ? renderFieldGroup("Worked-out additions", addedItems)
      : el(
          "section",
          { "aria-label": "Worked-out additions" },
          el("h3", {}, "Worked-out additions"),
          el("p", {}, "Hidden in raw entry view."),
        ),
    renderFieldGroup("Left empty", emptyItems),
  );
}

function renderComparisonTable(
  comparison: SourceCorrectionComparison,
  mode: InspectorViewMode,
): ViewElement {
  const rows: ViewElement[] = INSPECTED_FIELDS.map((field) => {
    const diff = comparison.fieldDiffs[field];
    const beforeValue =
      mode === "raw"
        ? formatMarked(field, diff.originalRaw)
        : formatMarked(field, diff.originalEnriched);
    const afterValue =
      mode === "raw"
        ? formatMarked(field, diff.correctedRaw)
        : formatMarked(field, diff.correctedEnriched);
    const changed = mode === "raw" ? diff.rawChanged : diff.enrichedChanged;
    return el(
      "tr",
      {},
      el("th", { scope: "row" }, fieldLabel(field)),
      el("td", {}, beforeValue),
      el("td", {}, afterValue),
      el("td", {}, changed ? "Changed" : "Unchanged"),
    );
  });

  return el(
    "section",
    { "aria-label": "Source correction comparison" },
    el("h2", {}, "Effect of corrected source value"),
    el(
      "p",
      {},
      comparison.changedListingFields.length === 0
        ? "No listing fields differed between original and corrected inputs."
        : `Changed listing fields: ${comparison.changedListingFields.join(", ")}.`,
    ),
    el(
      "table",
      {},
      el(
        "thead",
        {},
        el(
          "tr",
          {},
          el("th", { scope: "col" }, "Field"),
          el("th", { scope: "col" }, "Original"),
          el("th", { scope: "col" }, "Corrected"),
          el("th", { scope: "col" }, "Status"),
        ),
      ),
      el("tbody", {}, ...rows),
    ),
  );
}

function renderControls(
  mode: InspectorViewMode,
  target: InspectorTarget,
  hasCorrection: boolean,
): ViewElement {
  const nextMode: InspectorViewMode = mode === "raw" ? "enriched" : "raw";
  const controls: ViewNode[] = [
    actionForm(
      "set-mode",
      { mode: nextMode },
      el(
        "button",
        { type: "submit" },
        nextMode === "raw" ? "Show raw entry" : "Show enriched entry",
      ),
    ),
  ];
  if (hasCorrection) {
    const nextTarget: InspectorTarget =
      target === "original" ? "corrected" : "original";
    controls.push(
      actionForm(
        "set-target",
        { target: nextTarget },
        el(
          "button",
          { type: "submit" },
          nextTarget === "original"
            ? "Inspect original listing"
            : "Inspect corrected listing",
        ),
      ),
    );
  }
  return el("section", { "aria-label": "View controls" }, ...controls);
}

function renderView(
  mode: InspectorViewMode,
  target: InspectorTarget,
  active: InferenceEntryInspection,
  comparison: SourceCorrectionComparison | null,
): PickerView {
  const targetLabel =
    target === "original" ? "original listing" : "corrected listing";
  const modeLabel = mode === "raw" ? "raw entry" : "enriched entry";
  const body: ViewNode[] = [
    el("p", {}, `Viewing ${modeLabel} for the ${targetLabel}.`),
    renderControls(mode, target, comparison !== null),
    renderListingSummary(active.listing, active.rawEntry.id),
    renderFieldBreakdown(active, mode),
  ];
  if (comparison !== null) {
    body.push(renderComparisonTable(comparison, mode));
  }
  body.push(el("p", {}, EVIDENCE_NOTE));
  return {
    title: `Inference field inspector: ${active.listing.name}`,
    body,
    announcement: `Showing ${modeLabel} for ${active.listing.name} (${targetLabel}).`,
  };
}

function singleValue(
  values: ActionValues,
  key: string,
): { ok: true; value: string } | { ok: false; message: string } {
  if (!Object.hasOwn(values, key)) {
    return { ok: false, message: `Missing "${key}" value.` };
  }
  const entries = values[key];
  if (!Array.isArray(entries) || entries.length !== 1) {
    return { ok: false, message: `Expected exactly one "${key}" value.` };
  }
  const item = entries[0];
  if (typeof item !== "string" || item.length === 0) {
    return { ok: false, message: `Invalid "${key}" value.` };
  }
  return { ok: true, value: item };
}

export function buildInferenceInspector(
  fixture: InferenceInspectorFixture,
  options: {
    readonly mode?: InspectorViewMode;
    readonly target?: InspectorTarget;
  } = {},
): InferenceInspectorOutcome {
  const mode = options.mode ?? "enriched";
  const target = options.target ?? "original";
  if (mode !== "raw" && mode !== "enriched") {
    return { ok: false, message: "View mode must be raw or enriched." };
  }
  if (target !== "original" && target !== "corrected") {
    return {
      ok: false,
      message: "Target must be original or corrected.",
    };
  }
  if (target === "corrected" && fixture.correctedListing === undefined) {
    return {
      ok: false,
      message: "No corrected listing is available to inspect.",
    };
  }

  let original: InferenceEntryInspection;
  let corrected: InferenceEntryInspection | null = null;
  let comparison: SourceCorrectionComparison | null = null;
  try {
    const fixtureCopy: InferenceInspectorFixture = {
      listing: structuredClone(fixture.listing),
      options: {
        mayBeSaved: fixture.options.mayBeSaved,
        ...(fixture.options.private !== undefined
          ? { private: fixture.options.private }
          : {}),
      },
      ...(fixture.correctedListing !== undefined
        ? { correctedListing: structuredClone(fixture.correctedListing) }
        : {}),
      ...(fixture.stated !== undefined
        ? { stated: structuredClone(fixture.stated) }
        : {}),
    };
    original = inspectListingInference(
      fixtureCopy.listing,
      fixtureCopy.options,
      fixtureCopy.stated,
    );
    if (fixtureCopy.correctedListing !== undefined) {
      comparison = compareSourceCorrection(fixtureCopy);
      corrected = comparison.corrected;
    }
    const active =
      target === "corrected" && corrected !== null ? corrected : original;
    const view = renderView(mode, target, active, comparison);
    return {
      ok: true,
      state: {
        fixture: fixtureCopy,
        mode,
        target,
        original,
        corrected,
        comparison,
        view,
      },
      view,
    };
  } catch (error) {
    return {
      ok: false,
      message:
        error instanceof Error
          ? error.message
          : "Could not inspect the supplied listing.",
    };
  }
}

export function handleInferenceInspectorAction(
  state: InferenceInspectorState,
  values: ActionValues,
): InferenceInspectorOutcome {
  const action = singleValue(values, "action");
  if (!action.ok) return action;

  if (action.value === "set-mode") {
    const modeValue = singleValue(values, "mode");
    if (!modeValue.ok) return modeValue;
    if (modeValue.value !== "raw" && modeValue.value !== "enriched") {
      return { ok: false, message: "View mode must be raw or enriched." };
    }
    const active =
      state.target === "corrected" && state.corrected !== null
        ? state.corrected
        : state.original;
    const view = renderView(
      modeValue.value,
      state.target,
      active,
      state.comparison,
    );
    return {
      ok: true,
      state: { ...state, mode: modeValue.value, view },
      view,
    };
  }

  if (action.value === "set-target") {
    const targetValue = singleValue(values, "target");
    if (!targetValue.ok) return targetValue;
    if (targetValue.value !== "original" && targetValue.value !== "corrected") {
      return {
        ok: false,
        message: "Target must be original or corrected.",
      };
    }
    if (targetValue.value === "corrected" && state.corrected === null) {
      return {
        ok: false,
        message: "No corrected listing is available to inspect.",
      };
    }
    const active =
      targetValue.value === "corrected" && state.corrected !== null
        ? state.corrected
        : state.original;
    const view = renderView(
      state.mode,
      targetValue.value,
      active,
      state.comparison,
    );
    return {
      ok: true,
      state: { ...state, target: targetValue.value, view },
      view,
    };
  }

  return {
    ok: false,
    message: `Unsupported inspector action: ${action.value}.`,
  };
}

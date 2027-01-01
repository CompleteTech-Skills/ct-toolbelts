import type { SourceListing } from "../../connectors/src/connector-contract.ts";
import type { IndexEntry } from "../../core/src/index-entry.ts";
import type { MergedListing } from "../../core/src/merge-listings.ts";
import type { SkippedSource } from "../../core/src/parallel-search.ts";
import { toolEntryId } from "../../core/src/tool-index-refresh.ts";
import {
  beltView,
  type BeltViewInput,
  type BeltViewItem,
} from "./belt-view.ts";
import type { ActionValues, PickerView } from "./picker-view.ts";
import { describeScore } from "./score-warning.ts";
import type {
  ResolveSelectionResult,
  ScorePreviewRequest,
  ScorePreviewResult,
  SearchSelectionSnapshot,
  SelectionItemTarget,
} from "./search-result-selection.ts";
import {
  readPicks,
  searchStateFrom,
  searchView,
  type ResultRow,
  type SearchState,
} from "./search-view.ts";

const UNKNOWN_TRUST = "Trust not known";

export type LocalToolHit = {
  server: string;
  entry: IndexEntry;
  /** Optional caller-supplied trust label. No trust is inferred. */
  trust?: string;
};

export type LocalToolEntryRecord = {
  id: string;
  server: string;
  entry: IndexEntry;
};

export type BuildLocalToolSelectionInput = {
  snapshot: SearchSelectionSnapshot;
  tools: readonly LocalToolHit[];
  /** Optional caller-supplied trust labels keyed by server-qualified tool id. */
  trustLabels?: Readonly<Record<string, string>>;
  /** Additional skipped sources to carry forward after snapshot.skipped. */
  skipped?: readonly SkippedSource[];
  /** Optional override for responding source count when computing search state. */
  respondingSources?: number;
};

export type LocalToolSearchSnapshot = SearchSelectionSnapshot & {
  toolsById: ReadonlyMap<string, LocalToolEntryRecord>;
};

export type LocalToolSelectionTarget = {
  kind: "items";
  ids: readonly string[];
  rows: readonly ResultRow[];
  listings: readonly MergedListing<SourceListing>[];
  tools: readonly LocalToolEntryRecord[];
};

export type SelectLocalToolResultOptions = {
  requestId: string;
  values: ActionValues;
  snapshot: LocalToolSearchSnapshot;
  resolveItems: (
    target: LocalToolSelectionTarget,
  ) => ResolveSelectionResult | Promise<ResolveSelectionResult>;
  previewScore: (
    request: ScorePreviewRequest,
  ) => ScorePreviewResult | Promise<ScorePreviewResult>;
};

export type SelectLocalToolResultOutcome =
  | {
      ok: true;
      requestId: string;
      target: LocalToolSelectionTarget;
      selectedIds: readonly string[];
      previewedIds: readonly string[];
      beltInput: BeltViewInput;
      view: PickerView;
    }
  | { ok: false; message: string };

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

function callerTrustLabel(
  id: string,
  hitTrust: string | undefined,
  trustLabels: Readonly<Record<string, string>> | undefined,
): string {
  if (trustLabels !== undefined && Object.hasOwn(trustLabels, id)) {
    const label = nonEmptyString(trustLabels[id]);
    if (label !== undefined) return label;
  }
  const direct = nonEmptyString(hitTrust);
  return direct ?? UNKNOWN_TRUST;
}

function singleValue(values: ActionValues, key: string): string | undefined {
  if (!Object.hasOwn(values, key)) return undefined;
  const list = values[key];
  if (!Array.isArray(list) || list.length !== 1) return undefined;
  return nonEmptyString(list[0]);
}

function isUnavailable(item: BeltViewItem): boolean {
  return item.unavailable !== undefined && item.unavailable !== "";
}

function cloneBeltItem(item: BeltViewItem): BeltViewItem {
  return {
    id: item.id,
    kind: item.kind,
    name: item.name,
    ...(item.description === undefined
      ? {}
      : { description: item.description }),
    provider: item.provider,
    trust: item.trust,
    tokens: item.tokens,
    ...(item.unavailable === undefined
      ? {}
      : { unavailable: item.unavailable }),
  };
}

function toolRowFromHit(
  id: string,
  hit: LocalToolHit,
  trustLabels: Readonly<Record<string, string>> | undefined,
): ResultRow {
  const { entry } = hit;
  const description = nonEmptyString(entry.description);
  const provider = nonEmptyString(entry.provider?.value) ?? null;
  const sources = [...new Set(entry.sources.value)];

  return {
    id,
    kind: "tool",
    name: entry.name,
    ...(description === undefined ? {} : { description }),
    provider,
    sources,
    trust: callerTrustLabel(id, hit.trust, trustLabels),
    scores: [],
  };
}

/**
 * Combine supplied local tool index hits with an existing SearchSelectionSnapshot.
 * Tool identities are always server-qualified, row order is preserved, skipped
 * reasons are carried forward, and no trust is inferred.
 */
export function buildLocalToolSelection(
  input: BuildLocalToolSelectionInput,
): LocalToolSearchSnapshot {
  const { snapshot } = input;
  const rows: ResultRow[] = snapshot.rows.map((row) => ({ ...row }));
  const seenIds = new Set<string>();
  for (const row of rows) {
    if (seenIds.has(row.id)) {
      throw new RangeError(`Duplicate search result id: ${row.id}`);
    }
    seenIds.add(row.id);
  }

  const toolsById = new Map<string, LocalToolEntryRecord>();
  for (let i = 0; i < input.tools.length; i += 1) {
    const hit = input.tools[i];
    if (hit === undefined) {
      throw new TypeError(`tools[${i}] is missing`);
    }
    const server = nonEmptyString(hit.server);
    if (server === undefined) {
      throw new TypeError(`tools[${i}].server must be a non-empty string`);
    }
    if (hit.entry.kind.value !== "tool") {
      throw new TypeError(`tools[${i}].entry.kind.value must be "tool"`);
    }
    const id = toolEntryId(server, hit.entry.name);
    if (seenIds.has(id)) {
      throw new RangeError(`Duplicate search result id: ${id}`);
    }
    seenIds.add(id);

    const row = toolRowFromHit(id, hit, input.trustLabels);
    rows.push(row);
    toolsById.set(id, { id, server, entry: structuredClone(hit.entry) });
  }

  const skipped: SkippedSource[] = snapshot.skipped.map((entry) => ({
    ...entry,
  }));
  if (input.skipped !== undefined) {
    for (const entry of input.skipped) {
      skipped.push({ ...entry });
    }
  }

  const notice =
    "beltNotice" in snapshot.state
      ? { beltNotice: snapshot.state.beltNotice }
      : {};
  let state: SearchState;
  if (input.respondingSources !== undefined) {
    state = searchStateFrom(
      snapshot.text,
      rows,
      skipped,
      input.respondingSources,
      notice.beltNotice,
    );
  } else if (snapshot.state.state === "offline") {
    state = { state: "offline", text: snapshot.text, rows, skipped, ...notice };
  } else {
    state = {
      state: "results",
      text: snapshot.text,
      rows,
      skipped,
      ...notice,
      allSourcesFailed:
        snapshot.state.state === "results" &&
        snapshot.state.allSourcesFailed === true
          ? true
          : undefined,
    };
  }

  const view = searchView(state);

  return {
    text: snapshot.text,
    rows,
    skipped,
    state,
    view,
    skillsById: new Map(snapshot.skillsById),
    beltsById: new Map(snapshot.beltsById),
    toolsById,
  };
}

/**
 * Validate a mixed skill and tool selection against a LocalToolSearchSnapshot,
 * resolve it to the caller's exact item details, request a fresh load score
 * preview for the available subset through the existing ScorePreviewRequest
 * interface, and return the belt view without loading or deciding permissions.
 */
export async function selectLocalToolResult(
  options: SelectLocalToolResultOptions,
): Promise<SelectLocalToolResultOutcome> {
  if (options.requestId.trim() === "") {
    return { ok: false, message: "Missing request id." };
  }

  const action = singleValue(options.values, "action");
  if (action !== "pick-items") {
    return { ok: false, message: "Unknown search action." };
  }

  const picks = readPicks(options.values, options.snapshot.rows);
  if (!picks.ok) {
    return picks;
  }

  const rowsById = new Map<string, ResultRow>();
  for (const row of options.snapshot.rows) {
    rowsById.set(row.id, row);
  }

  const selectedRows: ResultRow[] = [];
  const selectedListings: MergedListing<SourceListing>[] = [];
  const selectedTools: LocalToolEntryRecord[] = [];
  const selectedKinds = new Map<string, "skill" | "tool">();

  for (const id of picks.ids) {
    const row = rowsById.get(id);
    if (row === undefined) {
      return {
        ok: false,
        message: `Selected item is no longer available: ${id}.`,
      };
    }
    if (row.kind === "tool") {
      const tool = options.snapshot.toolsById.get(id);
      if (tool === undefined) {
        return {
          ok: false,
          message: `Selected tool is no longer available: ${id}.`,
        };
      }
      selectedRows.push(row);
      selectedTools.push(tool);
      selectedKinds.set(id, "tool");
    } else if (row.kind === "skill") {
      const listing = options.snapshot.skillsById.get(id);
      if (listing === undefined) {
        return {
          ok: false,
          message: `Selected item is no longer available: ${id}.`,
        };
      }
      selectedRows.push(row);
      selectedListings.push(listing);
      selectedKinds.set(id, "skill");
    } else {
      return {
        ok: false,
        message: "Belts cannot be picked as items. Use View belt instead.",
      };
    }
  }

  const target: LocalToolSelectionTarget = {
    kind: "items",
    ids: [...picks.ids],
    rows: selectedRows,
    listings: selectedListings,
    tools: selectedTools,
  };

  let resolved: ResolveSelectionResult;
  try {
    resolved = await options.resolveItems(target);
  } catch {
    return { ok: false, message: "Could not resolve selected item details." };
  }

  if (!resolved.ok) {
    return { ok: false, message: resolved.message };
  }

  if (resolved.value.items.length === 0) {
    return { ok: false, message: "No items were resolved for this selection." };
  }

  const seenResolvedIds = new Set<string>();
  const resolvedItems: BeltViewItem[] = [];
  for (const item of resolved.value.items) {
    if (seenResolvedIds.has(item.id)) {
      return { ok: false, message: `Duplicate resolved item: ${item.id}.` };
    }
    const expectedKind = selectedKinds.get(item.id);
    if (expectedKind === undefined) {
      return {
        ok: false,
        message: `Resolved item does not match the selection: ${item.id}.`,
      };
    }
    if (item.kind !== expectedKind) {
      return {
        ok: false,
        message: `Resolved item kind mismatch for ${item.id}.`,
      };
    }
    seenResolvedIds.add(item.id);
    resolvedItems.push(cloneBeltItem(item));
  }

  if (seenResolvedIds.size !== picks.ids.length) {
    const missing = picks.ids.find((id) => !seenResolvedIds.has(id));
    return {
      ok: false,
      message: `Selected item is no longer available: ${missing}.`,
    };
  }

  const availableItems = resolvedItems
    .filter((item) => !isUnavailable(item))
    .map(cloneBeltItem);

  if (availableItems.length === 0) {
    return {
      ok: false,
      message: "No available items remain for this selection.",
    };
  }

  const previewTarget: SelectionItemTarget = {
    kind: "items",
    ids: [...picks.ids],
    rows: selectedRows,
    listings: selectedListings,
  };

  let preview: ScorePreviewResult;
  try {
    preview = await options.previewScore({
      requestId: options.requestId,
      target: previewTarget,
      items: availableItems,
    });
  } catch {
    return { ok: false, message: "Could not calculate load score preview." };
  }

  const warning = describeScore(preview.score, {
    estimate: preview.estimate,
    personPresent: preview.personPresent,
  });

  const beltInput: BeltViewInput = {
    requestId: options.requestId,
    name: resolved.value.name,
    ...(resolved.value.description === undefined ||
    resolved.value.description === ""
      ? {}
      : { description: resolved.value.description }),
    items: resolvedItems,
    warning,
  };

  return {
    ok: true,
    requestId: options.requestId,
    target,
    selectedIds: [...picks.ids],
    previewedIds: availableItems.map((item) => item.id),
    beltInput,
    view: beltView(beltInput),
  };
}

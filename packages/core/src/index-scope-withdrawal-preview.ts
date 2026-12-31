import {
  checkIndexEntry,
  type FieldOrigin,
  type IndexEntry,
} from "./index-entry.ts";
import { diffIndexEntryProvenance } from "./index-entry-provenance-diff.ts";
import type { LocalIndex } from "./local-index.ts";

export type WithdrawalPreviewIndex = Pick<
  LocalIndex,
  "all" | "getOutsideScope"
>;

export type WithdrawalChangeKind =
  | "removed"
  | "source-lost"
  | "version-changed"
  | "origin-changed"
  | "field-changed";

export type ProvenanceField =
  "tasks" | "category" | "useCases" | "kind" | "provider" | "sources";

export type PreviewedFieldName =
  | ProvenanceField
  | "name"
  | "description"
  | "version"
  | "sourceTags"
  | "sourceCategories"
  | "private"
  | "mayBeSaved";

export type OriginChange = {
  from: FieldOrigin;
  to: FieldOrigin;
};

export type VersionChange = {
  before?: string;
  after?: string;
};

export type ScopeWithdrawalEntryPreview = {
  id: string;
  private: boolean;
  sessionOnly: boolean;
  outcome: "removed" | "changed";
  reasons: WithdrawalChangeKind[];
  changedFields: PreviewedFieldName[];
  originChanges: Partial<Record<ProvenanceField, OriginChange>>;
  lostSources: string[];
  versionChange?: VersionChange;
};

export type ScopeWithdrawalPreview = {
  scope: string;
  entries: ScopeWithdrawalEntryPreview[];
  removedIds: string[];
  changedIds: string[];
  unchangedCount: number;
};

const PROVENANCE_FIELDS: readonly ProvenanceField[] = [
  "tasks",
  "category",
  "useCases",
  "kind",
  "provider",
  "sources",
];

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function sameJsonValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function extractRemovedStrings(change: unknown): string[] {
  if (
    change === null ||
    typeof change !== "object" ||
    !("removed" in change) ||
    !Array.isArray(change.removed)
  ) {
    return [];
  }
  const result: string[] = [];
  for (const item of change.removed) {
    if (typeof item === "string") result.push(item);
  }
  return result.sort(compareText);
}

function assertPreviewInputs(
  index: WithdrawalPreviewIndex,
  scope: string,
): void {
  if (
    index === null ||
    typeof index !== "object" ||
    typeof index.all !== "function" ||
    typeof index.getOutsideScope !== "function"
  ) {
    throw new TypeError("index must provide all and getOutsideScope functions");
  }
  if (typeof scope !== "string" || scope.trim().length === 0) {
    throw new TypeError("scope must be a non-empty string");
  }
}

function buildEntryPreview(
  before: IndexEntry,
  after: IndexEntry | undefined,
): ScopeWithdrawalEntryPreview | undefined {
  if (after === undefined) {
    return {
      id: before.id,
      private: before.private,
      sessionOnly: !before.mayBeSaved,
      outcome: "removed",
      reasons: ["removed"],
      changedFields: [],
      originChanges: {},
      lostSources: [],
    };
  }

  const diff = diffIndexEntryProvenance(before, after);
  const changedFieldSet = new Set<PreviewedFieldName>();
  const originChanges: Partial<Record<ProvenanceField, OriginChange>> = {};
  let hasNonSourceValueChange = false;
  let hasOriginChange = false;

  for (const field of PROVENANCE_FIELDS) {
    const valueChange = diff.values[field];
    if (valueChange !== undefined) {
      changedFieldSet.add(field);
      if (field !== "sources") {
        hasNonSourceValueChange = true;
      }
    }
    const originChange = diff.origins[field];
    if (originChange !== undefined) {
      originChanges[field] = { from: originChange.from, to: originChange.to };
      changedFieldSet.add(field);
      hasOriginChange = true;
    }
  }

  const lostSources = extractRemovedStrings(diff.values.sources);
  const hasSourceChange = diff.values.sources !== undefined;
  const hasSourceAdditionOnly = hasSourceChange && lostSources.length === 0;
  if (hasSourceAdditionOnly) {
    hasNonSourceValueChange = true;
  }

  if (before.name !== after.name) {
    changedFieldSet.add("name");
    hasNonSourceValueChange = true;
  }
  if (before.description !== after.description) {
    changedFieldSet.add("description");
    hasNonSourceValueChange = true;
  }
  const versionChanged = before.version !== after.version;
  if (versionChanged) {
    changedFieldSet.add("version");
  }
  if (!sameJsonValue(before.sourceTags, after.sourceTags)) {
    changedFieldSet.add("sourceTags");
    hasNonSourceValueChange = true;
  }
  if (!sameJsonValue(before.sourceCategories, after.sourceCategories)) {
    changedFieldSet.add("sourceCategories");
    hasNonSourceValueChange = true;
  }
  if (before.private !== after.private) {
    changedFieldSet.add("private");
    hasNonSourceValueChange = true;
  }
  if (before.mayBeSaved !== after.mayBeSaved) {
    changedFieldSet.add("mayBeSaved");
    hasNonSourceValueChange = true;
  }

  const reasons: WithdrawalChangeKind[] = [];
  if (lostSources.length > 0) reasons.push("source-lost");
  if (versionChanged) reasons.push("version-changed");
  if (hasOriginChange) reasons.push("origin-changed");
  if (hasNonSourceValueChange) reasons.push("field-changed");

  if (reasons.length === 0) return undefined;

  const changedFields = [...changedFieldSet].sort(compareText);
  const preview: ScopeWithdrawalEntryPreview = {
    id: before.id,
    private: before.private,
    sessionOnly: !before.mayBeSaved,
    outcome: "changed",
    reasons,
    changedFields,
    originChanges,
    lostSources,
  };
  if (versionChanged) {
    preview.versionChange = {
      ...(before.version !== undefined ? { before: before.version } : {}),
      ...(after.version !== undefined ? { after: after.version } : {}),
    };
  }
  return preview;
}

/**
 * Preview which current merged search entries would disappear or change if one
 * local index scope were removed. Strictly read-only: it never writes to the
 * index and never includes entry descriptions in its output.
 */
export function previewIndexScopeWithdrawal(
  index: WithdrawalPreviewIndex,
  scope: string,
): ScopeWithdrawalPreview {
  assertPreviewInputs(index, scope);

  const currentEntries = index
    .all()
    .map((entry) => checkIndexEntry(entry))
    .sort((left, right) => compareText(left.id, right.id));

  const entries: ScopeWithdrawalEntryPreview[] = [];
  const removedIds: string[] = [];
  const changedIds: string[] = [];
  let unchangedCount = 0;

  for (const before of currentEntries) {
    const rawAfter = index.getOutsideScope(scope, before.id);
    const after =
      rawAfter === undefined ? undefined : checkIndexEntry(rawAfter);
    const preview = buildEntryPreview(before, after);
    if (preview === undefined) {
      unchangedCount += 1;
      continue;
    }
    entries.push(preview);
    if (preview.outcome === "removed") {
      removedIds.push(preview.id);
    } else {
      changedIds.push(preview.id);
    }
  }

  return {
    scope,
    entries,
    removedIds,
    changedIds,
    unchangedCount,
  };
}

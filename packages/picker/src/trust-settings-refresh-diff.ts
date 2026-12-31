/** Read-only diff view over listTrust for comparing two trust settings snapshots. */

import {
  listTrust,
  type TrustRow,
  type TrustState,
} from "../../core/src/trust-settings.ts";
import {
  el,
  renderPage,
  renderUpdate,
  type PickerUpdate,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export type TrustRowField =
  | "group"
  | "label"
  | "scopeId"
  | "setting"
  | "version"
  | "savedAt"
  | "membership";

export type TrustFieldChange = {
  readonly field: TrustRowField;
  readonly before: string | null;
  readonly after: string | null;
};

export type TrustRowIdentity = {
  readonly group: TrustRow["group"];
  readonly scope: string | null;
  readonly scopeId: string;
  readonly isMembership: boolean;
  readonly duplicateLabel: boolean;
  readonly label: string;
  readonly displayText: string;
};

export type TrustAddedEntry = {
  readonly kind: "added";
  readonly row: TrustRow;
  readonly identity: TrustRowIdentity;
};

export type TrustRemovedEntry = {
  readonly kind: "removed";
  readonly row: TrustRow;
  readonly identity: TrustRowIdentity;
};

export type TrustChangedEntry = {
  readonly kind: "changed";
  readonly match: "same-key" | "approval-version";
  readonly before: TrustRow;
  readonly after: TrustRow;
  readonly changes: readonly TrustFieldChange[];
  readonly identity: TrustRowIdentity;
};

export type TrustUnchangedEntry = {
  readonly kind: "unchanged";
  readonly row: TrustRow;
  readonly identity: TrustRowIdentity;
};

export type TrustSettingsRefreshDiff = {
  readonly status: "unchanged" | "changed" | "cleared";
  readonly hasChanges: boolean;
  readonly beforeCount: number;
  readonly afterCount: number;
  readonly added: readonly TrustAddedEntry[];
  readonly removed: readonly TrustRemovedEntry[];
  readonly changed: readonly TrustChangedEntry[];
  readonly unchanged: readonly TrustUnchangedEntry[];
  readonly summary: string;
};

type ParsedKeyMeta = {
  readonly isMembership: boolean;
  readonly scope: string | null;
  readonly approvalVersionBaseKey: string | null;
  readonly approvalVersionDetails: string | null;
};

const COMPARED_FIELDS: readonly TrustRowField[] = [
  "group",
  "label",
  "scopeId",
  "setting",
  "version",
  "savedAt",
  "membership",
];

const GROUP_ORDER: Readonly<Record<TrustRow["group"], number>> = {
  approval: 0,
  provider: 1,
  source: 2,
  organization: 3,
};

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function assertTrustStateShape(
  value: unknown,
  label: string,
): asserts value is TrustState {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    !Array.isArray((value as { grants?: unknown }).grants) ||
    !Array.isArray((value as { organizations?: unknown }).organizations)
  ) {
    throw new TypeError(`${label} must be a trust state snapshot.`);
  }
}

function parseKeyMeta(row: TrustRow): ParsedKeyMeta {
  let parsed: unknown;
  try {
    parsed = JSON.parse(row.key);
  } catch {
    return {
      isMembership: false,
      scope: null,
      approvalVersionBaseKey: null,
      approvalVersionDetails: null,
    };
  }
  if (!Array.isArray(parsed)) {
    return {
      isMembership: false,
      scope: null,
      approvalVersionBaseKey: null,
      approvalVersionDetails: null,
    };
  }
  if (parsed.length === 3 && parsed[2] === "membership") {
    return {
      isMembership: true,
      scope: "organization",
      approvalVersionBaseKey: null,
      approvalVersionDetails: null,
    };
  }
  if (parsed.length === 8) {
    const scope = typeof parsed[0] === "string" ? parsed[0] : null;
    const isApprovalScope =
      row.group === "approval" && (scope === "skill" || scope === "belt");
    const approvalVersionBaseKey = isApprovalScope
      ? JSON.stringify([
          parsed[0],
          parsed[1],
          parsed[2],
          parsed[3],
          parsed[4],
          parsed[6],
        ])
      : null;
    const observedVersions = Array.isArray(parsed[7])
      ? parsed[7]
          .filter(
            (entry): entry is [string, string] =>
              Array.isArray(entry) &&
              entry.length === 2 &&
              typeof entry[0] === "string" &&
              typeof entry[1] === "string",
          )
          .map(
            ([itemId, version]) => `${cleanText(itemId)} ${cleanText(version)}`,
          )
          .sort(compareText)
      : [];
    return {
      isMembership: false,
      scope,
      approvalVersionBaseKey,
      approvalVersionDetails:
        parsed[5] === null ||
        typeof parsed[5] === "string" ||
        observedVersions.length > 0
          ? JSON.stringify({
              approved: parsed[5],
              observed: observedVersions,
            })
          : null,
    };
  }
  return {
    isMembership: false,
    scope: null,
    approvalVersionBaseKey: null,
    approvalVersionDetails: null,
  };
}

function freezeRow(row: TrustRow): TrustRow {
  return Object.freeze({ ...row });
}

function formatApprovalVersionDetails(
  row: TrustRow,
  includeApprovedVersion = true,
): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(row.key);
  } catch {
    return "none";
  }
  if (!Array.isArray(parsed) || parsed.length !== 8) return "none";
  const details: string[] = [];
  if (includeApprovedVersion && typeof parsed[5] === "string") {
    details.push(cleanText(parsed[5]));
  }
  if (Array.isArray(parsed[7])) {
    for (const entry of parsed[7]) {
      if (
        Array.isArray(entry) &&
        entry.length === 2 &&
        typeof entry[0] === "string" &&
        typeof entry[1] === "string"
      ) {
        details.push(`${cleanText(entry[0])} ${cleanText(entry[1])}`);
      }
    }
  }
  return details.join(", ") || "none";
}

function rowChanges(
  before: TrustRow,
  after: TrustRow,
): readonly TrustFieldChange[] {
  const changes: TrustFieldChange[] = [];
  for (const field of COMPARED_FIELDS) {
    const beforeValue = before[field];
    const afterValue = after[field];
    if (beforeValue !== afterValue) {
      changes.push(
        Object.freeze({
          field,
          before: beforeValue,
          after: afterValue,
        }),
      );
    }
  }
  return Object.freeze(changes);
}

function buildIdentity(
  row: TrustRow,
  duplicateLabels: ReadonlySet<string>,
): TrustRowIdentity {
  const meta = parseKeyMeta(row);
  const label = cleanText(row.label);
  const scopeId = cleanText(row.scopeId);
  const scopePart = meta.isMembership
    ? `organization:${scopeId} (membership)`
    : meta.scope !== null && scopeId.startsWith(`${meta.scope}:`)
      ? scopeId
      : meta.scope !== null
        ? `${meta.scope}:${scopeId}`
        : scopeId;
  const displayText = `${label} [${row.group} · ${scopePart}]`;
  return Object.freeze({
    group: row.group,
    scope: meta.scope,
    scopeId: row.scopeId,
    isMembership: meta.isMembership,
    duplicateLabel: duplicateLabels.has(label),
    label: row.label,
    displayText,
  });
}

function sortByRow(a: TrustRow, b: TrustRow): number {
  return (
    GROUP_ORDER[a.group] - GROUP_ORDER[b.group] ||
    compareText(a.label, b.label) ||
    compareText(a.scopeId, b.scopeId) ||
    compareText(a.key, b.key)
  );
}

function countEntries(count: number): string {
  return count === 1 ? "1 entry" : `${count} entries`;
}

function buildSummary(
  status: TrustSettingsRefreshDiff["status"],
  beforeCount: number,
  removedCount: number,
  changedCount: number,
  addedCount: number,
): string {
  if (status === "cleared") {
    return `Trust settings are now empty (${countEntries(beforeCount)} removed).`;
  }
  if (status === "unchanged") {
    return "No changes between reads.";
  }
  const parts: string[] = [];
  if (removedCount > 0) parts.push(`${removedCount} removed`);
  if (changedCount > 0) parts.push(`${changedCount} changed`);
  if (addedCount > 0) parts.push(`${addedCount} added`);
  return `Changes between reads: ${parts.join(", ")}.`;
}

/** Compare two trust settings snapshots using listTrust without writing or calling providers. */
export function diffTrustSnapshots(
  before: TrustState,
  after: TrustState,
): TrustSettingsRefreshDiff {
  assertTrustStateShape(before, "Previous trust settings");
  assertTrustStateShape(after, "Refreshed trust settings");

  const beforeRows = listTrust(before).map(freezeRow);
  const afterRows = listTrust(after).map(freezeRow);

  const beforeByKey = new Map(beforeRows.map((row) => [row.key, row]));
  const afterByKey = new Map(afterRows.map((row) => [row.key, row]));

  const rawChanged: Array<{
    match: "same-key" | "approval-version";
    before: TrustRow;
    after: TrustRow;
    changes: readonly TrustFieldChange[];
  }> = [];
  const rawUnchanged: TrustRow[] = [];
  const unmatchedRemoved: TrustRow[] = [];
  const unmatchedAdded: TrustRow[] = [];

  for (const beforeRow of beforeRows) {
    const afterRow = afterByKey.get(beforeRow.key);
    if (!afterRow) {
      unmatchedRemoved.push(beforeRow);
      continue;
    }
    const changes = [...rowChanges(beforeRow, afterRow)];
    if (changes.length === 0) {
      rawUnchanged.push(afterRow);
    } else {
      rawChanged.push({
        match: "same-key",
        before: beforeRow,
        after: afterRow,
        changes,
      });
    }
  }

  for (const afterRow of afterRows) {
    if (!beforeByKey.has(afterRow.key)) {
      unmatchedAdded.push(afterRow);
    }
  }

  // Pair approval entries whose version changed only when the base identity is unambiguous.
  const removedByBase = new Map<string, TrustRow[]>();
  const addedByBase = new Map<string, TrustRow[]>();
  const beforeCountByBase = new Map<string, number>();
  const afterCountByBase = new Map<string, number>();

  for (const row of beforeRows) {
    const baseKey = parseKeyMeta(row).approvalVersionBaseKey;
    if (baseKey !== null)
      beforeCountByBase.set(baseKey, (beforeCountByBase.get(baseKey) ?? 0) + 1);
  }
  for (const row of afterRows) {
    const baseKey = parseKeyMeta(row).approvalVersionBaseKey;
    if (baseKey !== null)
      afterCountByBase.set(baseKey, (afterCountByBase.get(baseKey) ?? 0) + 1);
  }

  for (const row of unmatchedRemoved) {
    const baseKey = parseKeyMeta(row).approvalVersionBaseKey;
    if (baseKey === null) continue;
    const list = removedByBase.get(baseKey);
    if (list) list.push(row);
    else removedByBase.set(baseKey, [row]);
  }
  for (const row of unmatchedAdded) {
    const baseKey = parseKeyMeta(row).approvalVersionBaseKey;
    if (baseKey === null) continue;
    const list = addedByBase.get(baseKey);
    if (list) list.push(row);
    else addedByBase.set(baseKey, [row]);
  }

  const pairedRemovedKeys = new Set<string>();
  const pairedAddedKeys = new Set<string>();

  for (const [baseKey, removedGroup] of removedByBase) {
    const addedGroup = addedByBase.get(baseKey);
    if (!addedGroup) continue;
    if (
      removedGroup.length !== 1 ||
      addedGroup.length !== 1 ||
      beforeCountByBase.get(baseKey) !== 1 ||
      afterCountByBase.get(baseKey) !== 1
    )
      continue;
    const beforeRow = removedGroup[0];
    const afterRow = addedGroup[0];
    const beforeVersion = parseKeyMeta(beforeRow).approvalVersionDetails;
    const afterVersion = parseKeyMeta(afterRow).approvalVersionDetails;
    if (beforeVersion === afterVersion) continue;
    const changes = [...rowChanges(beforeRow, afterRow)];
    const versionChange = Object.freeze({
      field: "version" as const,
      before: formatApprovalVersionDetails(beforeRow),
      after: formatApprovalVersionDetails(afterRow),
    });
    const versionChangeIndex = changes.findIndex(
      (change) => change.field === "version",
    );
    if (versionChangeIndex === -1) {
      changes.push(versionChange);
    } else {
      changes[versionChangeIndex] = versionChange;
    }
    if (changes.length === 0) continue;
    pairedRemovedKeys.add(beforeRow.key);
    pairedAddedKeys.add(afterRow.key);
    rawChanged.push({
      match: "approval-version",
      before: beforeRow,
      after: afterRow,
      changes,
    });
  }

  const rawRemoved = unmatchedRemoved
    .filter((row) => !pairedRemovedKeys.has(row.key))
    .sort(sortByRow);
  const rawAdded = unmatchedAdded
    .filter((row) => !pairedAddedKeys.has(row.key))
    .sort(sortByRow);
  rawChanged.sort((a, b) => sortByRow(a.after, b.after));
  rawUnchanged.sort(sortByRow);

  // Count distinct labels across entries so duplicate labels are flagged without self-collisions.
  const labelCounts = new Map<string, number>();
  const recordEntryLabels = (labels: readonly string[]) => {
    const seenInEntry = new Set(labels.map(cleanText));
    for (const label of seenInEntry) {
      labelCounts.set(label, (labelCounts.get(label) ?? 0) + 1);
    }
  };
  for (const row of rawRemoved) recordEntryLabels([row.label]);
  for (const row of rawAdded) recordEntryLabels([row.label]);
  for (const entry of rawChanged)
    recordEntryLabels([entry.before.label, entry.after.label]);
  for (const row of rawUnchanged) recordEntryLabels([row.label]);

  const duplicateLabels = new Set<string>();
  for (const [label, count] of labelCounts) {
    if (count > 1) duplicateLabels.add(label);
  }

  const removed = Object.freeze(
    rawRemoved.map((row) =>
      Object.freeze({
        kind: "removed" as const,
        row,
        identity: buildIdentity(row, duplicateLabels),
      }),
    ),
  );
  const added = Object.freeze(
    rawAdded.map((row) =>
      Object.freeze({
        kind: "added" as const,
        row,
        identity: buildIdentity(row, duplicateLabels),
      }),
    ),
  );
  const changed = Object.freeze(
    rawChanged.map((entry) =>
      Object.freeze({
        kind: "changed" as const,
        match: entry.match,
        before: entry.before,
        after: entry.after,
        changes: entry.changes,
        identity: buildIdentity(entry.after, duplicateLabels),
      }),
    ),
  );
  const unchanged = Object.freeze(
    rawUnchanged.map((row) =>
      Object.freeze({
        kind: "unchanged" as const,
        row,
        identity: buildIdentity(row, duplicateLabels),
      }),
    ),
  );

  const hasChanges =
    removed.length > 0 || added.length > 0 || changed.length > 0;
  const status: TrustSettingsRefreshDiff["status"] =
    beforeRows.length > 0 && afterRows.length === 0
      ? "cleared"
      : hasChanges
        ? "changed"
        : "unchanged";

  return Object.freeze({
    status,
    hasChanges,
    beforeCount: beforeRows.length,
    afterCount: afterRows.length,
    added,
    removed,
    changed,
    unchanged,
    summary: buildSummary(
      status,
      beforeRows.length,
      removed.length,
      changed.length,
      added.length,
    ),
  });
}

function formatFieldValue(value: string | null): string {
  return value === null ? "none" : cleanText(value);
}

function formatChange(change: TrustFieldChange): string {
  return `${change.field}: ${formatFieldValue(change.before)} -> ${formatFieldValue(change.after)}`;
}

function formatEntryDetails(row: TrustRow): string | undefined {
  let parsedKey: unknown;
  try {
    parsedKey = JSON.parse(row.key);
  } catch {
    parsedKey = null;
  }
  const grantKey =
    Array.isArray(parsedKey) && parsedKey.length === 8 ? parsedKey : null;
  const operations =
    grantKey &&
    Array.isArray(grantKey[6]) &&
    grantKey[6].every(
      (operation): operation is string => typeof operation === "string",
    )
      ? grantKey[6].map(cleanText).join(", ")
      : null;
  const details = [
    row.setting === null ? null : `setting: ${row.setting}`,
    operations === null ? null : `operations: ${operations}`,
    typeof grantKey?.[4] === "boolean" ? `valid: ${grantKey[4]}` : null,
    row.version === null ? null : `version: ${cleanText(row.version)}`,
    Array.isArray(grantKey?.[7])
      ? `observed versions: ${formatApprovalVersionDetails(row, false)}`
      : null,
    row.savedAt === null ? null : `saved: ${cleanText(row.savedAt)}`,
    row.membership === null ? null : `membership: ${row.membership}`,
  ].filter((detail): detail is string => detail !== null);
  return details.length === 0 ? undefined : details.join(" · ");
}

function renderEntryLine(identity: TrustRowIdentity, extra?: string): ViewNode {
  return el(
    "li",
    {},
    extra === undefined
      ? identity.displayText
      : `${identity.displayText} — ${extra}`,
  );
}

/** Build a read-only PickerView summarizing what changed between two trust settings reads. */
export function renderTrustSettingsRefreshDiffView(
  diff: TrustSettingsRefreshDiff,
): PickerView {
  const body: ViewNode[] = [
    el("p", {}, diff.summary),
    el(
      "p",
      {},
      "Informational comparison only. No settings were written, granted, or removed.",
    ),
  ];

  if (diff.status === "unchanged") {
    body.push(
      el(
        "p",
        {},
        diff.afterCount === 0
          ? "Trust settings remain empty."
          : `All ${countEntries(diff.afterCount)} match across both reads.`,
      ),
    );
  } else {
    if (diff.removed.length > 0) {
      body.push(
        el(
          "section",
          { "aria-label": "Removed entries" },
          el("h2", {}, "Removed entries"),
          el(
            "ul",
            {},
            ...diff.removed.map((entry) =>
              renderEntryLine(entry.identity, formatEntryDetails(entry.row)),
            ),
          ),
        ),
      );
    }

    if (diff.changed.length > 0) {
      body.push(
        el(
          "section",
          { "aria-label": "Changed entries" },
          el("h2", {}, "Changed entries"),
          el(
            "ul",
            {},
            ...diff.changed.map((entry) =>
              renderEntryLine(
                entry.identity,
                entry.changes.map(formatChange).join(" · "),
              ),
            ),
          ),
        ),
      );
    }

    if (diff.added.length > 0) {
      body.push(
        el(
          "section",
          { "aria-label": "Added entries" },
          el("h2", {}, "Added entries"),
          el(
            "ul",
            {},
            ...diff.added.map((entry) =>
              renderEntryLine(entry.identity, formatEntryDetails(entry.row)),
            ),
          ),
        ),
      );
    }
  }

  return {
    title: "Trust settings changes",
    body,
    announcement: diff.summary,
  };
}

/** Render a standalone informational HTML page comparing two trust settings snapshots. */
export function renderTrustSettingsRefreshDiffPage(
  before: TrustState,
  after: TrustState,
): string {
  return renderPage(
    renderTrustSettingsRefreshDiffView(diffTrustSnapshots(before, after)),
  );
}

/** Render an informational PickerUpdate comparing two trust settings snapshots. */
export function renderTrustSettingsRefreshDiffUpdate(
  before: TrustState,
  after: TrustState,
): PickerUpdate {
  return renderUpdate(
    renderTrustSettingsRefreshDiffView(diffTrustSnapshots(before, after)),
  );
}

/** Read-only explanation of version history affected by removing a trust row or organization mark. */

import {
  checkTrustState,
  listTrust,
  removeTrust,
  type TrustRow,
  type TrustState,
} from "../../core/src/trust-settings.ts";
import {
  TRUST_VERSION_PERMISSION_NOTICE,
  lookupTrustByVersion,
  type TrustVersionMatch,
  type UnsearchableTrustEntry,
} from "./trust-settings-version-lookup.ts";

export type RemovalTargetKind = "organization-mark" | "single-grant";

export type VersionEffectEntry = {
  readonly rowKey: string;
  readonly group: TrustRow["group"];
  readonly label: string;
  readonly scope: TrustVersionMatch["scope"];
  readonly scopeId: string;
  readonly itemId: string | null;
  readonly matchKind: TrustVersionMatch["matchKind"];
  readonly version: string;
  readonly operations: readonly string[];
  readonly observationCount: number;
  readonly setting: TrustVersionMatch["setting"];
  readonly grantValid: boolean;
  readonly savedAt: string | null;
  readonly permissionInferred: false;
  readonly note: string;
};

export type VersionEffectGroup = {
  readonly version: string;
  readonly disappeared: readonly VersionEffectEntry[];
  readonly remainingUnderOtherScopes: readonly VersionEffectEntry[];
  readonly remainingUnderSameScope: readonly VersionEffectEntry[];
};

export type RecordsWithoutVersionHistory = {
  readonly disappeared: readonly UnsearchableTrustEntry[];
  readonly remaining: readonly UnsearchableTrustEntry[];
};

export type OrganizationRemovalVersionEffects = {
  readonly status: "ready" | "not-found";
  readonly targetKey: string;
  readonly targetKind: RemovalTargetKind | null;
  readonly targetRow: TrustRow | null;
  readonly hypothetical: true;
  readonly permissionInferred: false;
  readonly permissionNotice: string;
  readonly explanation: string;
  readonly versions: readonly VersionEffectGroup[];
  readonly disappearedApproved: readonly VersionEffectEntry[];
  readonly disappearedObserved: readonly VersionEffectEntry[];
  readonly remaining: readonly VersionEffectEntry[];
  readonly recordsWithoutVersionHistory: RecordsWithoutVersionHistory;
};

const EMPTY_HISTORY_PROBE = "__no_version_probe__";

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isOrganizationMarkRow(state: TrustState, row: TrustRow): boolean {
  const login = row.scopeId.toLowerCase();
  return (
    row.group === "organization" &&
    row.key === JSON.stringify(["organization", login, "membership"]) &&
    state.organizations.some(
      (organization) => organization.login.toLowerCase() === login,
    )
  );
}

type KeyMetadata = {
  readonly scope: string | null;
  readonly normalizedScopeId: string | null;
  readonly operations: readonly string[];
  readonly observationCounts: ReadonlyMap<string, number>;
};

function readKeyMetadata(rowKey: string): KeyMetadata {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rowKey);
  } catch {
    return {
      scope: null,
      normalizedScopeId: null,
      operations: Object.freeze([]),
      observationCounts: new Map(),
    };
  }
  if (!Array.isArray(parsed)) {
    return {
      scope: null,
      normalizedScopeId: null,
      operations: Object.freeze([]),
      observationCounts: new Map(),
    };
  }
  if (parsed.length === 3 && parsed[2] === "membership") {
    return {
      scope: "organization",
      normalizedScopeId:
        typeof parsed[1] === "string" ? parsed[1].toLowerCase() : null,
      operations: Object.freeze([]),
      observationCounts: new Map(),
    };
  }
  if (parsed.length !== 8) {
    return {
      scope: null,
      normalizedScopeId: null,
      operations: Object.freeze([]),
      observationCounts: new Map(),
    };
  }
  const scope = typeof parsed[0] === "string" ? parsed[0] : null;
  const normalizedScopeId =
    typeof parsed[1] === "string"
      ? scope === "organization"
        ? parsed[1].toLowerCase()
        : parsed[1]
      : null;
  const operations = Array.isArray(parsed[6])
    ? Object.freeze(
        parsed[6]
          .filter((item): item is string => typeof item === "string")
          .sort(compare),
      )
    : Object.freeze([]);
  const observationCounts = new Map<string, number>();
  if (Array.isArray(parsed[7])) {
    for (const pair of parsed[7]) {
      if (
        Array.isArray(pair) &&
        pair.length === 2 &&
        typeof pair[0] === "string" &&
        typeof pair[1] === "string"
      ) {
        const key = JSON.stringify([pair[0], pair[1]]);
        observationCounts.set(key, (observationCounts.get(key) ?? 0) + 1);
      }
    }
  }
  return { scope, normalizedScopeId, operations, observationCounts };
}

function collectVersions(state: TrustState): readonly string[] {
  const versions = new Set<string>();
  for (const { grant } of state.grants) {
    if (grant.approvedVersion !== undefined) {
      versions.add(grant.approvedVersion);
    }
    for (const observed of grant.observedVersions ?? []) {
      versions.add(observed.version);
    }
  }
  return [...versions].sort(compare);
}

function matchIdentity(match: TrustVersionMatch): string {
  return JSON.stringify([
    match.rowKey,
    match.matchKind,
    match.itemId ?? null,
    match.version,
  ]);
}

function toEffectEntry(
  match: TrustVersionMatch,
  metadataByKey: Map<string, KeyMetadata>,
): VersionEffectEntry {
  let metadata = metadataByKey.get(match.rowKey);
  if (metadata === undefined) {
    metadata = readKeyMetadata(match.rowKey);
    metadataByKey.set(match.rowKey, metadata);
  }
  const observationCount =
    match.matchKind === "observed" && match.itemId !== null
      ? (metadata.observationCounts.get(
          JSON.stringify([match.itemId, match.version]),
        ) ?? 1)
      : 0;
  return Object.freeze({
    rowKey: match.rowKey,
    group: match.group,
    label: match.label,
    scope: match.scope,
    scopeId: match.scopeId,
    itemId: match.itemId,
    matchKind: match.matchKind,
    version: match.version,
    operations: metadata.operations,
    observationCount,
    setting: match.setting,
    grantValid: match.grantValid,
    savedAt: match.savedAt,
    permissionInferred: false,
    note: match.note,
  });
}

function isSameScopeAsTarget(
  entry: VersionEffectEntry,
  targetScope: string | null,
  targetNormalizedScopeId: string | null,
): boolean {
  if (targetScope === null || targetNormalizedScopeId === null) return false;
  if (entry.scope !== targetScope) return false;
  const entryScopeId =
    entry.scope === "organization"
      ? entry.scopeId.toLowerCase()
      : entry.scopeId;
  return entryScopeId === targetNormalizedScopeId;
}

function buildExplanation(
  targetKind: RemovalTargetKind,
  targetRow: TrustRow,
  disappearedApproved: readonly VersionEffectEntry[],
  disappearedObserved: readonly VersionEffectEntry[],
  remaining: readonly VersionEffectEntry[],
  recordsWithoutVersionHistory: RecordsWithoutVersionHistory,
): string {
  const safeLabel = cleanText(targetRow.label);
  const action =
    targetKind === "organization-mark"
      ? `Hypothetically unmarking organization ${safeLabel} removes the mark together with its saved organization-scoped grants.`
      : `Hypothetically removing the single saved grant ${safeLabel} removes only that grant row; any organization mark and other grants remain.`;
  const summary =
    `${disappearedApproved.length} approved and ${disappearedObserved.length} observed version ` +
    `${disappearedApproved.length + disappearedObserved.length === 1 ? "reference" : "references"} would disappear; ` +
    `${remaining.length} ${remaining.length === 1 ? "reference" : "references"} would remain.`;
  const unsearchable =
    `${recordsWithoutVersionHistory.disappeared.length} ` +
    `${recordsWithoutVersionHistory.disappeared.length === 1 ? "record" : "records"} without version history would disappear and ` +
    `${recordsWithoutVersionHistory.remaining.length} would remain.`;
  return `${action} ${summary} ${unsearchable}`;
}

/**
 * Explain which approved and observed version references would disappear or remain
 * when hypothetically removing a single trust row or unmarking an organization.
 * Composes checkTrustState, listTrust, removeTrust, and lookupTrustByVersion on a
 * read-only copy without mutating inputs, inferring permissions, or exposing writes.
 */
export function explainOrganizationRemovalVersionEffects(
  input: unknown,
  targetKey: string,
): OrganizationRemovalVersionEffects {
  if (typeof targetKey !== "string" || targetKey.trim().length === 0) {
    throw new TypeError("Target trust row key must be a non-blank string.");
  }

  const before = checkTrustState(input);
  const targetRow = listTrust(before).find((row) => row.key === targetKey);
  if (targetRow === undefined) {
    return Object.freeze({
      status: "not-found",
      targetKey,
      targetKind: null,
      targetRow: null,
      hypothetical: true,
      permissionInferred: false,
      permissionNotice: TRUST_VERSION_PERMISSION_NOTICE,
      explanation:
        "No matching saved trust entry was found; no hypothetical removal was simulated.",
      versions: Object.freeze([]),
      disappearedApproved: Object.freeze([]),
      disappearedObserved: Object.freeze([]),
      remaining: Object.freeze([]),
      recordsWithoutVersionHistory: Object.freeze({
        disappeared: Object.freeze([]),
        remaining: Object.freeze([]),
      }),
    });
  }

  const targetKind: RemovalTargetKind = isOrganizationMarkRow(before, targetRow)
    ? "organization-mark"
    : "single-grant";

  const removal = removeTrust(before, targetKey, "user");
  if (removal.status !== "removed") {
    return Object.freeze({
      status: "not-found",
      targetKey,
      targetKind: null,
      targetRow: null,
      hypothetical: true,
      permissionInferred: false,
      permissionNotice: TRUST_VERSION_PERMISSION_NOTICE,
      explanation:
        "The selected trust entry could not be removed from the hypothetical copy.",
      versions: Object.freeze([]),
      disappearedApproved: Object.freeze([]),
      disappearedObserved: Object.freeze([]),
      remaining: Object.freeze([]),
      recordsWithoutVersionHistory: Object.freeze({
        disappeared: Object.freeze([]),
        remaining: Object.freeze([]),
      }),
    });
  }

  const after = removal.state;
  const targetMeta = readKeyMetadata(targetKey);
  const metadataByKey = new Map<string, KeyMetadata>([[targetKey, targetMeta]]);
  const versionList = collectVersions(before);

  const probeVersion =
    versionList.length > 0 ? versionList[0]! : EMPTY_HISTORY_PROBE;
  const probeBefore = lookupTrustByVersion(before, probeVersion);
  const probeAfter = lookupTrustByVersion(after, probeVersion);

  const afterUnsearchableKeys = new Set(
    probeAfter.unsearchableMarks.map((entry) => entry.rowKey),
  );
  const recordsWithoutVersionHistory: RecordsWithoutVersionHistory =
    Object.freeze({
      disappeared: Object.freeze(
        probeBefore.unsearchableMarks.filter(
          (entry) => !afterUnsearchableKeys.has(entry.rowKey),
        ),
      ),
      remaining: Object.freeze(
        probeBefore.unsearchableMarks.filter((entry) =>
          afterUnsearchableKeys.has(entry.rowKey),
        ),
      ),
    });

  const versions: VersionEffectGroup[] = [];
  const disappearedApproved: VersionEffectEntry[] = [];
  const disappearedObserved: VersionEffectEntry[] = [];
  const remaining: VersionEffectEntry[] = [];

  for (const version of versionList) {
    const beforeLookup =
      version === probeVersion
        ? probeBefore
        : lookupTrustByVersion(before, version);
    const afterLookup =
      version === probeVersion
        ? probeAfter
        : lookupTrustByVersion(after, version);

    const afterIds = new Set(afterLookup.matches.map(matchIdentity));
    const groupDisappeared: VersionEffectEntry[] = [];
    const groupRemainingOther: VersionEffectEntry[] = [];
    const groupRemainingSame: VersionEffectEntry[] = [];

    for (const match of beforeLookup.matches) {
      const entry = toEffectEntry(match, metadataByKey);
      if (!afterIds.has(matchIdentity(match))) {
        groupDisappeared.push(entry);
        if (entry.matchKind === "approved") {
          disappearedApproved.push(entry);
        } else {
          disappearedObserved.push(entry);
        }
      } else {
        remaining.push(entry);
        if (
          isSameScopeAsTarget(
            entry,
            targetMeta.scope,
            targetMeta.normalizedScopeId,
          )
        ) {
          groupRemainingSame.push(entry);
        } else {
          groupRemainingOther.push(entry);
        }
      }
    }

    versions.push(
      Object.freeze({
        version,
        disappeared: Object.freeze(groupDisappeared),
        remainingUnderOtherScopes: Object.freeze(groupRemainingOther),
        remainingUnderSameScope: Object.freeze(groupRemainingSame),
      }),
    );
  }

  const frozenDisappearedApproved = Object.freeze(disappearedApproved);
  const frozenDisappearedObserved = Object.freeze(disappearedObserved);
  const frozenRemaining = Object.freeze(remaining);

  return Object.freeze({
    status: "ready",
    targetKey,
    targetKind,
    targetRow: Object.freeze({ ...targetRow }),
    hypothetical: true,
    permissionInferred: false,
    permissionNotice: TRUST_VERSION_PERMISSION_NOTICE,
    explanation: buildExplanation(
      targetKind,
      targetRow,
      frozenDisappearedApproved,
      frozenDisappearedObserved,
      frozenRemaining,
      recordsWithoutVersionHistory,
    ),
    versions: Object.freeze(versions),
    disappearedApproved: frozenDisappearedApproved,
    disappearedObserved: frozenDisappearedObserved,
    remaining: frozenRemaining,
    recordsWithoutVersionHistory,
  });
}

function formatEntry(tag: string, entry: VersionEffectEntry): string {
  const itemText =
    entry.itemId === null ? "no specific item" : cleanText(entry.itemId);
  const opsText =
    entry.operations.length === 0
      ? "none"
      : entry.operations.map(cleanText).join(", ");
  const countText =
    entry.matchKind === "observed" && entry.observationCount > 1
      ? ` · observations: ${entry.observationCount}`
      : "";
  const validityText = entry.grantValid ? "" : " · invalid grant";
  return (
    `[${tag}/${entry.matchKind}] ${cleanText(entry.label)} — ` +
    `scope: ${cleanText(entry.scope)} (${cleanText(entry.scopeId)}) · ` +
    `item: ${itemText} · version: ${cleanText(entry.version)} · ` +
    `operations: ${opsText}${countText}${validityText}`
  );
}

/** Render a plain-text explanation of the hypothetical removal effects. */
export function formatOrganizationRemovalVersionEffects(
  report: OrganizationRemovalVersionEffects,
): string {
  const lines: string[] = [report.explanation, report.permissionNotice];

  for (const entry of report.disappearedApproved) {
    lines.push(formatEntry("disappears", entry));
  }
  for (const entry of report.disappearedObserved) {
    lines.push(formatEntry("disappears", entry));
  }
  for (const entry of report.remaining) {
    lines.push(formatEntry("remains", entry));
  }
  for (const entry of report.recordsWithoutVersionHistory.disappeared) {
    lines.push(
      `[no-version-history/disappears] ${cleanText(entry.label)} — scope: ${cleanText(entry.scope)} (${cleanText(entry.scopeId)}) — ${entry.reason}`,
    );
  }
  for (const entry of report.recordsWithoutVersionHistory.remaining) {
    lines.push(
      `[no-version-history/remains] ${cleanText(entry.label)} — scope: ${cleanText(entry.scope)} (${cleanText(entry.scopeId)}) — ${entry.reason}`,
    );
  }

  return lines.join("\n");
}

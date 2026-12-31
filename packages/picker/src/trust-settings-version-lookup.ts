/** Read-only lookup of saved trust grants by exact approved or observed version. */

import type { ApprovalEvidence } from "../../core/src/approval-decisions.ts";
import {
  checkTrustState,
  listTrust,
  type TrustRow,
  type TrustState,
} from "../../core/src/trust-settings.ts";

export type TrustVersionMatchKind = "approved" | "observed";

export type TrustVersionMatch = {
  readonly rowKey: string;
  readonly group: TrustRow["group"];
  readonly label: string;
  readonly scope: ApprovalEvidence["scope"];
  readonly scopeId: string;
  readonly itemId: string | null;
  readonly matchKind: TrustVersionMatchKind;
  readonly version: string;
  readonly setting: ApprovalEvidence["setting"] | null;
  readonly grantValid: boolean;
  readonly savedAt: string | null;
  readonly permissionInferred: false;
  readonly note: string;
};

export type UnsearchableTrustEntry = {
  readonly rowKey: string;
  readonly group: TrustRow["group"];
  readonly label: string;
  readonly scope: ApprovalEvidence["scope"];
  readonly scopeId: string;
  readonly membership: TrustRow["membership"];
  readonly reason: string;
};

export type TrustVersionLookupResult = {
  readonly query: string;
  readonly matches: readonly TrustVersionMatch[];
  readonly unsearchableMarks: readonly UnsearchableTrustEntry[];
  readonly permissionNotice: string;
  readonly explanation: string;
};

export const TRUST_VERSION_PERMISSION_NOTICE =
  "Version lookup locates saved records only. An observed version never implies current permission, and lookup does not decide whether an action is currently allowed.";

const MARK_NO_HISTORY_REASON =
  "Marked organizations record membership status only and have no approved or observed version history, so they cannot be found by version.";

const GRANT_NO_HISTORY_REASON =
  "This saved grant has no approved or observed version history, so it cannot be found by version.";

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

type ParsedRowKey =
  | {
      readonly kind: "membership";
    }
  | {
      readonly kind: "grant";
      readonly scope: ApprovalEvidence["scope"];
      readonly itemId: string | null;
      readonly grantValid: boolean;
      readonly approvedVersion: string | null;
      readonly observedVersions: readonly {
        readonly itemId: string;
        readonly version: string;
      }[];
    };

const validScopes: readonly ApprovalEvidence["scope"][] = [
  "skill",
  "belt",
  "provider",
  "source",
  "organization",
];

function isScope(value: unknown): value is ApprovalEvidence["scope"] {
  return (
    typeof value === "string" &&
    validScopes.includes(value as ApprovalEvidence["scope"])
  );
}

function parseRowKey(key: string): ParsedRowKey | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(key);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  if (parsed.length === 3 && parsed[2] === "membership") {
    return { kind: "membership" };
  }
  if (parsed.length !== 8 || !isScope(parsed[0])) return null;
  const itemId = typeof parsed[2] === "string" ? parsed[2] : null;
  const grantValid = parsed[4] === true;
  const approvedVersion = typeof parsed[5] === "string" ? parsed[5] : null;
  const rawObserved = parsed[7];
  const observedVersions: {
    readonly itemId: string;
    readonly version: string;
  }[] = [];
  if (Array.isArray(rawObserved)) {
    for (const pair of rawObserved) {
      if (
        Array.isArray(pair) &&
        pair.length === 2 &&
        typeof pair[0] === "string" &&
        typeof pair[1] === "string"
      ) {
        observedVersions.push({ itemId: pair[0], version: pair[1] });
      }
    }
  }
  return {
    kind: "grant",
    scope: parsed[0],
    itemId,
    grantValid,
    approvedVersion,
    observedVersions,
  };
}

function buildExplanation(
  query: string,
  matches: readonly TrustVersionMatch[],
  unsearchableMarks: readonly UnsearchableTrustEntry[],
): string {
  const safeQuery = cleanText(query);
  const parts: string[] = [];
  if (matches.length === 0) {
    parts.push(`No saved grants matched version ${safeQuery}.`);
  } else {
    const approvedCount = matches.filter(
      (match) => match.matchKind === "approved",
    ).length;
    const observedCount = matches.length - approvedCount;
    parts.push(
      `Found ${matches.length} ${matches.length === 1 ? "match" : "matches"} for version ${safeQuery} (${approvedCount} approved, ${observedCount} observed).`,
    );
  }
  if (unsearchableMarks.length > 0) {
    const noun =
      unsearchableMarks.length === 1
        ? "1 entry without version history cannot"
        : `${unsearchableMarks.length} entries without version history cannot`;
    parts.push(`${noun} be found by version.`);
  }
  return parts.join(" ");
}

/**
 * Locate saved grants in a validated TrustState by exact approved or observed version.
 * Keeps listTrust row keys intact for the existing review screen and never infers current permission.
 */
export function lookupTrustByVersion(
  state: TrustState,
  version: string,
): TrustVersionLookupResult {
  const validated = checkTrustState(state);
  if (typeof version !== "string" || version.trim().length === 0) {
    throw new TypeError("Version query must be a non-blank string.");
  }

  const rows = listTrust(validated);
  const matches: TrustVersionMatch[] = [];
  const unsearchableMarks: UnsearchableTrustEntry[] = [];

  for (const row of rows) {
    const details = parseRowKey(row.key);
    if (details === null) continue;

    if (details.kind === "membership") {
      unsearchableMarks.push(
        Object.freeze({
          rowKey: row.key,
          group: row.group,
          label: row.label,
          scope: "organization",
          scopeId: row.scopeId,
          membership: row.membership,
          reason: MARK_NO_HISTORY_REASON,
        }),
      );
      continue;
    }

    const hasHistory =
      details.approvedVersion !== null || details.observedVersions.length > 0;
    if (!hasHistory) {
      unsearchableMarks.push(
        Object.freeze({
          rowKey: row.key,
          group: row.group,
          label: row.label,
          scope: details.scope,
          scopeId: row.scopeId,
          membership: null,
          reason: GRANT_NO_HISTORY_REASON,
        }),
      );
      continue;
    }

    if (details.approvedVersion === version) {
      matches.push(
        Object.freeze({
          rowKey: row.key,
          group: row.group,
          label: row.label,
          scope: details.scope,
          scopeId: row.scopeId,
          itemId: details.itemId,
          matchKind: "approved",
          version,
          setting: row.setting,
          grantValid: details.grantValid,
          savedAt: row.savedAt,
          permissionInferred: false,
          note: details.grantValid
            ? "Directly approved version recorded on this saved grant. Lookup does not decide current permission."
            : "Directly approved version on an invalid saved grant; it does not grant current permission.",
        }),
      );
    }

    const seenObservedItems = new Set<string>();
    for (const entry of details.observedVersions) {
      if (entry.version !== version) continue;
      if (seenObservedItems.has(entry.itemId)) continue;
      seenObservedItems.add(entry.itemId);
      matches.push(
        Object.freeze({
          rowKey: row.key,
          group: row.group,
          label: row.label,
          scope: details.scope,
          scopeId: row.scopeId,
          itemId: entry.itemId,
          matchKind: "observed",
          version,
          setting: row.setting,
          grantValid: details.grantValid,
          savedAt: row.savedAt,
          permissionInferred: false,
          note: "Recorded in observedVersions history only; an observation never implies current permission.",
        }),
      );
    }
  }

  const frozenMatches = Object.freeze(matches);
  const frozenMarks = Object.freeze(unsearchableMarks);
  return Object.freeze({
    query: version,
    matches: frozenMatches,
    unsearchableMarks: frozenMarks,
    permissionNotice: TRUST_VERSION_PERMISSION_NOTICE,
    explanation: buildExplanation(version, frozenMatches, frozenMarks),
  });
}

/** Render a plain-text summary of a version lookup for someone reviewing settings. */
export function formatTrustVersionLookup(
  result: TrustVersionLookupResult,
): string {
  const lines: string[] = [result.explanation, result.permissionNotice];

  for (const match of result.matches) {
    const itemText =
      match.itemId === null ? "no specific item" : cleanText(match.itemId);
    const validityText = match.grantValid ? "" : " · invalid grant";
    lines.push(
      `[${match.matchKind}] ${cleanText(match.label)} — scope: ${cleanText(match.scope)} (${cleanText(match.scopeId)}) · item: ${itemText} · key: ${cleanText(match.rowKey)}${validityText} — ${match.note}`,
    );
  }

  for (const mark of result.unsearchableMarks) {
    lines.push(
      `[unsearchable] ${cleanText(mark.label)} — scope: ${cleanText(mark.scope)} (${cleanText(mark.scopeId)}) — ${mark.reason}`,
    );
  }

  return lines.join("\n");
}

/** Read-only details for distinguishing saved trust entries before removal. */

import type { ApprovalEvidence } from "../../core/src/approval-decisions.ts";
import {
  checkTrustState,
  listTrust,
  type SavedGrant,
  type TrustRow,
  type TrustState,
} from "../../core/src/trust-settings.ts";
import { el, type ViewNode } from "./picker-view.ts";

export type TrustOperationDetail = {
  readonly row: TrustRow;
  readonly kind: "approval" | "organization-marking" | "unmatched";
  readonly valid: boolean | null;
  readonly scope: ApprovalEvidence["scope"] | null;
  readonly operations: readonly string[];
  readonly itemId: string | null;
  readonly version: string | null;
  readonly observedVersions: NonNullable<
    ApprovalEvidence["observedVersions"]
  > | null;
  readonly setting: ApprovalEvidence["setting"] | null;
  readonly savedAt: string | null;
};

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function grantKey(grant: ApprovalEvidence): string {
  return JSON.stringify([
    grant.scope,
    grant.scope === "organization"
      ? grant.scopeId.toLowerCase()
      : grant.scopeId,
    grant.itemId ?? null,
    grant.setting,
    grant.valid,
    grant.approvedVersion ?? null,
    [...grant.operations].sort(compareText),
    grant.observedVersions === undefined
      ? null
      : [...grant.observedVersions]
          .map(({ itemId, version }) => [itemId, version])
          .sort(
            ([aItem, aVersion], [bItem, bVersion]) =>
              compareText(aItem, bItem) || compareText(aVersion, bVersion),
          ),
  ]);
}

function isMembershipRow(row: TrustRow): boolean {
  if (row.group !== "organization") return false;
  try {
    const key: unknown = JSON.parse(row.key);
    return (
      Array.isArray(key) &&
      key.length === 3 &&
      key[0] === "organization" &&
      key[2] === "membership"
    );
  } catch {
    return false;
  }
}

function indexGrants(grants: readonly SavedGrant[]): Map<string, SavedGrant> {
  const byKey = new Map<string, SavedGrant>();
  for (const saved of grants) {
    const key = grantKey(saved.grant);
    if (!byKey.has(key)) byKey.set(key, saved);
  }
  return byKey;
}

/** Build current details from a validated snapshot; no permission is inferred. */
export function buildTrustOperationDetails(
  input: TrustState | unknown,
): readonly TrustOperationDetail[] {
  const state = checkTrustState(input);
  const grantsByKey = indexGrants(state.grants);
  return Object.freeze(
    listTrust(state).map((row): TrustOperationDetail => {
      if (isMembershipRow(row)) {
        return Object.freeze({
          row,
          kind: "organization-marking",
          valid: null,
          scope: null,
          operations: Object.freeze([]),
          itemId: null,
          version: null,
          observedVersions: null,
          setting: null,
          savedAt: null,
        });
      }
      const saved = grantsByKey.get(row.key);
      if (saved === undefined) {
        return Object.freeze({
          row,
          kind: "unmatched",
          valid: null,
          scope: null,
          operations: Object.freeze([]),
          itemId: null,
          version: null,
          observedVersions: null,
          setting: null,
          savedAt: row.savedAt,
        });
      }
      const grant = saved.grant;
      return Object.freeze({
        row,
        kind: "approval",
        valid: grant.valid,
        scope: grant.scope,
        operations: Object.freeze([...grant.operations].sort(compareText)),
        itemId: grant.itemId ?? null,
        version: grant.approvedVersion ?? null,
        observedVersions: grant.observedVersions ?? null,
        setting: grant.setting,
        savedAt: saved.savedAt,
      });
    }),
  );
}

function quoted(value: string): string {
  // Make invisible characters and whitespace that HTML collapses explicit.
  const readable = JSON.stringify(value).replace(
    / (?= )|[^\S ]|[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu,
    (character) =>
      // JSON escapes each UTF-16 code unit, including both halves of a pair.
      character
        .split("")
        .map((unit) => "\\u" + unit.charCodeAt(0).toString(16).padStart(4, "0"))
        .join(""),
  );
  // Core compares the original text even when two spellings render alike.
  if (value === value.normalize("NFC")) return readable;
  const points = Array.from(
    value,
    (character) =>
      "U+" +
      character.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0"),
  );
  return `${readable} (${points.join(" ")})`;
}

function field(
  label: string,
  value: string | readonly string[] | null,
): ViewNode {
  const text =
    value === null
      ? "not saved"
      : typeof value === "string"
        ? quoted(value)
        : value.map(quoted).join(", ") || "none";
  return el("div", {}, el("dt", {}, label), el("dd", {}, text));
}

function describeObservations(
  observations: TrustOperationDetail["observedVersions"],
): ViewNode[] {
  if (observations === null) return [];
  if (observations.length === 0)
    return [el("dl", {}, field("Observed versions", []))];
  return observations.map(({ itemId, version }) =>
    el(
      "dl",
      {},
      field("Observed item", itemId),
      field("Observed version", version),
    ),
  );
}

function describeEntry(entry: TrustOperationDetail): ViewNode {
  const label = el("strong", {}, quoted(entry.row.label));
  if (entry.kind === "organization-marking") {
    return el(
      "li",
      {},
      label,
      el("p", {}, "marked organization — no approval record"),
      el("dl", {}, field("Membership", entry.row.membership)),
    );
  }
  if (entry.kind === "unmatched") {
    return el("li", {}, label, el("p", {}, "approval evidence unavailable"));
  }
  return el(
    "li",
    {},
    label,
    el("p", {}, entry.valid ? "valid record" : "invalid record"),
    el(
      "dl",
      {},
      field("Scope", entry.scope),
      field("Scope ID", entry.row.scopeId),
      field("Operations", entry.operations),
      field("Item", entry.itemId),
      field("Version", entry.version),
      field("Setting", entry.setting),
      field("Saved", entry.savedAt),
    ),
    ...describeObservations(entry.observedVersions),
  );
}

/** Render a read-only picker section with the exact evidence for each listTrust row. */
export function trustOperationDetails(input: TrustState | unknown): ViewNode {
  const entries = buildTrustOperationDetails(input);
  if (entries.length === 0) {
    return el(
      "section",
      {},
      el("h2", {}, "Saved trust details"),
      el("p", {}, "No saved trust entries."),
    );
  }
  return el(
    "section",
    { "aria-label": "Saved trust details" },
    el("h2", {}, "Saved trust details"),
    el("ul", {}, ...entries.map(describeEntry)),
  );
}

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
  readonly scope: ApprovalEvidence["scope"] | null;
  readonly operations: readonly string[];
  readonly itemId: string | null;
  readonly version: string | null;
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
          scope: null,
          operations: Object.freeze([]),
          itemId: null,
          version: null,
          setting: null,
          savedAt: null,
        });
      }
      const saved = grantsByKey.get(row.key);
      if (saved === undefined) {
        return Object.freeze({
          row,
          kind: "unmatched",
          scope: null,
          operations: Object.freeze([]),
          itemId: null,
          version: null,
          setting: null,
          savedAt: row.savedAt,
        });
      }
      const grant = saved.grant;
      return Object.freeze({
        row,
        kind: "approval",
        scope: grant.scope,
        operations: Object.freeze(
          [...new Set(grant.operations)].sort(compareText),
        ),
        itemId: grant.itemId ?? null,
        version: grant.approvedVersion ?? null,
        setting: grant.setting,
        savedAt: saved.savedAt,
      });
    }),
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
    el(
      "ul",
      {},
      ...entries.map(
        ({
          row,
          kind,
          scope,
          operations,
          itemId,
          version,
          setting,
          savedAt,
        }) => {
          const details =
            kind === "organization-marking"
              ? [
                  "marked organization",
                  `membership: ${row.membership ?? "unchecked"}`,
                  "no approval record",
                ]
              : kind === "unmatched"
                ? ["approval evidence unavailable"]
                : [
                    `scope: ${scope} (${row.scopeId})`,
                    `operations: ${operations.length === 0 ? "none" : operations.join(", ")}`,
                    ...(itemId === null ? [] : [`item: ${itemId}`]),
                    ...(version === null ? [] : [`version: ${version}`]),
                    ...(setting === null ? [] : [`setting: ${setting}`]),
                    ...(savedAt === null ? [] : [`saved: ${savedAt}`]),
                  ];
          return el(
            "li",
            {},
            el("strong", {}, row.label),
            ` — ${details.join(" · ")}`,
          );
        },
      ),
    ),
  );
}

/** Read-only detail for approval questions sharing a provider and visible name. */

import {
  providerDisplayLabels,
  providerGroupKey,
  type ApprovalItem,
} from "./belt-approval.ts";

type ReviewRow = Pick<
  ApprovalItem,
  | "id"
  | "kind"
  | "name"
  | "version"
  | "provider"
  | "flags"
  | "decision"
  | "origin"
>;

function groupKey(item: ReviewRow): string {
  return JSON.stringify([item.provider, item.name]);
}

function itemContext(item: ReviewRow): string {
  if (item.origin?.kind === "skill") {
    return `${item.origin.repo}:${item.origin.path} (item ${item.id})`;
  }
  if (item.origin?.kind === "tool") {
    return `${item.origin.server} (item ${item.id})`;
  }
  return `${item.kind} ${item.id}`;
}

function shortestUniquePrefixes(
  versions: readonly string[],
): readonly string[] {
  return versions.map((version, index) => {
    for (let length = 1; length <= version.length; length += 1) {
      const prefix = version.slice(0, length);
      if (
        versions.every(
          (other, otherIndex) =>
            otherIndex === index || !other.startsWith(prefix),
        )
      ) {
        return prefix;
      }
    }
    return version;
  });
}

/**
 * Format colliding approval rows as plain picker text. Full versions and flags
 * remain visible; each call derives groups from the rows in the current review.
 */
export function reviewProviderVersionCollisionDetails(
  rows: readonly ReviewRow[],
): string | null {
  const groups = new Map<string, ReviewRow[]>();
  for (const row of rows) {
    if (row.decision.outcome !== "approval-required") continue;
    const key = groupKey(row);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [row]);
    else group.push(row);
  }

  const details: string[] = [];
  const labels = providerDisplayLabels(rows);
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const prefixes = shortestUniquePrefixes(group.map((row) => row.version));
    details.push(
      `${labels.get(providerGroupKey(group[0]!.provider))} / ${group[0]!.name} (${group.length} approval questions)`,
    );
    group.forEach((row, index) => {
      const sameVersionCount = group.filter(
        (candidate) => candidate.version === row.version,
      ).length;
      const context =
        sameVersionCount > 1 ? ` | context: ${itemContext(row)}` : "";
      const flags = row.flags.length === 0 ? "none" : row.flags.join(", ");
      details.push(
        `- version ${prefixes[index]} (full: ${row.version})${context} | flags: ${flags}`,
      );
    });
  }

  return details.length === 0 ? null : details.join("\n");
}

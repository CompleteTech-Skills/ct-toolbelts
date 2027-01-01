/**
 * Read-only companion section for an ApprovalRequest that groups names
 * repeated within the same provider and displays exact origins, versions,
 * trust levels, flags, stable IDs, and sortForApproval status labels side by
 * side. Adds no approval controls and persists no state.
 */

import {
  sortForApproval,
  type ApprovalItem,
  type ApprovalRequest,
} from "./belt-approval.ts";
import { el, type ViewNode } from "./picker-view.ts";

export const UNKNOWN_PROVIDER_LABEL = "Provider not known";

export type ApprovalBucket = "ask" | "covered" | "blocked";

export type RepeatedOriginStatusLabel =
  "Needs decision" | "Covered" | "Blocked";

export type RepeatedOriginDetail =
  | {
      readonly kind: "skill";
      readonly missing: false;
      readonly repo: string;
      readonly path: string;
      readonly label: string;
    }
  | {
      readonly kind: "tool";
      readonly missing: false;
      readonly server: string;
      readonly label: string;
    }
  | {
      readonly kind: ApprovalItem["kind"];
      readonly missing: true;
      readonly reason: string;
      readonly label: string;
    };

export type RepeatedOriginEntry = {
  readonly id: string;
  readonly kind: ApprovalItem["kind"];
  readonly name: string;
  readonly version: string;
  readonly trust: string;
  readonly flags: readonly string[];
  readonly bucket: ApprovalBucket;
  readonly statusLabel: RepeatedOriginStatusLabel;
  readonly outcome: ApprovalItem["decision"]["outcome"];
  readonly origin: RepeatedOriginDetail;
};

export type RepeatedOriginGroup = {
  readonly provider: string | null;
  readonly providerLabel: string;
  readonly name: string;
  readonly count: number;
  readonly entries: readonly RepeatedOriginEntry[];
};

export type RepeatedOriginsReport = {
  readonly readOnly: true;
  readonly requestId: string;
  readonly belt: string;
  readonly groupCount: number;
  readonly repeatedItemCount: number;
  readonly groups: readonly RepeatedOriginGroup[];
};

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function providerLabel(provider: string | null): string {
  return provider ?? UNKNOWN_PROVIDER_LABEL;
}

function bucketRank(bucket: ApprovalBucket): number {
  if (bucket === "ask") return 0;
  if (bucket === "covered") return 1;
  return 2;
}

function statusLabelFor(bucket: ApprovalBucket): RepeatedOriginStatusLabel {
  if (bucket === "ask") return "Needs decision";
  if (bucket === "covered") return "Covered";
  return "Blocked";
}

function hasText(value: string): boolean {
  return value.trim().length > 0;
}

function describeOrigin(item: ApprovalItem): RepeatedOriginDetail {
  const origin = item.origin;
  if (origin === undefined) {
    const reason = "Origin data is missing for this item.";
    return Object.freeze({
      kind: item.kind,
      missing: true as const,
      reason,
      label: reason,
    });
  }

  if (origin.kind !== item.kind) {
    const reason = `Origin data does not match item kind (item is ${item.kind}, origin is ${origin.kind}).`;
    return Object.freeze({
      kind: item.kind,
      missing: true as const,
      reason,
      label: reason,
    });
  }

  if (origin.kind === "skill") {
    const hasRepo = hasText(origin.repo);
    const hasPath = hasText(origin.path);
    if (!hasRepo || !hasPath) {
      const missingPart =
        !hasRepo && !hasPath
          ? "repository and folder path"
          : !hasRepo
            ? "repository"
            : "folder path";
      const reason = `Skill origin is missing ${missingPart}.`;
      return Object.freeze({
        kind: "skill" as const,
        missing: true as const,
        reason,
        label: reason,
      });
    }
    return Object.freeze({
      kind: "skill" as const,
      missing: false as const,
      repo: origin.repo,
      path: origin.path,
      label: `Repository: ${origin.repo}, Folder: ${origin.path}`,
    });
  }

  if (!hasText(origin.server)) {
    const reason = "Tool origin is missing server name.";
    return Object.freeze({
      kind: "tool" as const,
      missing: true as const,
      reason,
      label: reason,
    });
  }

  return Object.freeze({
    kind: "tool" as const,
    missing: false as const,
    server: origin.server,
    label: `Server: ${origin.server}`,
  });
}

function originSortKey(origin: RepeatedOriginDetail): string {
  if (origin.missing) return `~missing:${origin.reason}`;
  if (origin.kind === "skill") return `skill:${origin.repo}\0${origin.path}`;
  return `tool:${origin.server}`;
}

/**
 * Group items whose names repeat within the same provider using
 * sortForApproval to classify each entry without mutating the request or
 * persisting any state.
 */
export function findRepeatedOrigins(
  request: ApprovalRequest,
): RepeatedOriginsReport {
  const { ask, covered, blocked } = sortForApproval(request.items);
  const groupsByKey = new Map<
    string,
    {
      provider: string | null;
      providerLabel: string;
      name: string;
      entries: RepeatedOriginEntry[];
    }
  >();

  const record = (bucket: ApprovalBucket, items: readonly ApprovalItem[]) => {
    const statusLabel = statusLabelFor(bucket);
    for (const item of items) {
      const providerKey =
        item.provider === null ? "\0unknown" : `p:${item.provider}`;
      const groupKey = JSON.stringify([providerKey, item.name]);
      let group = groupsByKey.get(groupKey);
      if (group === undefined) {
        group = {
          provider: item.provider,
          providerLabel: providerLabel(item.provider),
          name: item.name,
          entries: [],
        };
        groupsByKey.set(groupKey, group);
      }
      group.entries.push(
        Object.freeze({
          id: item.id,
          kind: item.kind,
          name: item.name,
          version: item.version,
          trust: item.trust,
          flags: Object.freeze([...item.flags]),
          bucket,
          statusLabel,
          outcome: item.decision.outcome,
          origin: describeOrigin(item),
        }),
      );
    }
  };

  record("ask", ask);
  record("covered", covered);
  record("blocked", blocked);

  const repeatedGroups = [...groupsByKey.values()]
    .filter((group) => group.entries.length > 1)
    .sort((left, right) => {
      const leftUnknown = left.provider === null;
      const rightUnknown = right.provider === null;
      if (leftUnknown !== rightUnknown) return leftUnknown ? 1 : -1;
      return (
        compareCodeUnits(left.providerLabel, right.providerLabel) ||
        compareCodeUnits(left.name, right.name)
      );
    })
    .map((group): RepeatedOriginGroup => {
      const entries = [...group.entries].sort(
        (left, right) =>
          bucketRank(left.bucket) - bucketRank(right.bucket) ||
          compareCodeUnits(left.kind, right.kind) ||
          compareCodeUnits(
            originSortKey(left.origin),
            originSortKey(right.origin),
          ) ||
          compareCodeUnits(left.version, right.version) ||
          compareCodeUnits(left.id, right.id),
      );
      return Object.freeze({
        provider: group.provider,
        providerLabel: group.providerLabel,
        name: group.name,
        count: entries.length,
        entries: Object.freeze(entries),
      });
    });

  const repeatedItemCount = repeatedGroups.reduce(
    (sum, group) => sum + group.count,
    0,
  );

  return Object.freeze({
    readOnly: true as const,
    requestId: request.requestId,
    belt: request.belt,
    groupCount: repeatedGroups.length,
    repeatedItemCount,
    groups: Object.freeze(repeatedGroups),
  });
}

function formatOriginCell(origin: RepeatedOriginDetail): ViewNode {
  if (origin.missing) {
    return el("span", {}, origin.reason);
  }
  if (origin.kind === "skill") {
    return el(
      "span",
      {},
      `Repository: ${origin.repo}`,
      el("br", {}),
      `Folder: ${origin.path}`,
    );
  }
  return el("span", {}, `Server: ${origin.server}`);
}

/**
 * Render a read-only companion section listing names repeated inside each
 * provider with exact origins, versions, trust, flags, stable IDs, and
 * sortForApproval status labels side by side.
 */
export function repeatedOriginsSection(request: ApprovalRequest): ViewNode {
  const report = findRepeatedOrigins(request);
  const children: ViewNode[] = [
    el("h2", {}, `Repeated names within a provider (${report.groupCount})`),
  ];

  if (report.groups.length === 0) {
    children.push(el("p", {}, "No repeated names found within any provider."));
    return el("section", {}, ...children);
  }

  children.push(
    el(
      "p",
      {},
      "Read-only comparison of items that share a name inside the same provider. No approval controls are shown here.",
    ),
  );

  for (const group of report.groups) {
    children.push(
      el(
        "h3",
        {},
        `${group.providerLabel}: ${group.name} (${group.count} items)`,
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
            el("th", { scope: "col" }, "ID"),
            el("th", { scope: "col" }, "Kind"),
            el("th", { scope: "col" }, "Origin"),
            el("th", { scope: "col" }, "Version"),
            el("th", { scope: "col" }, "Trust"),
            el("th", { scope: "col" }, "Flags"),
            el("th", { scope: "col" }, "Status"),
          ),
        ),
        el(
          "tbody",
          {},
          ...group.entries.map((entry) =>
            el(
              "tr",
              {},
              el("td", {}, el("code", {}, entry.id)),
              el("td", {}, entry.kind),
              el("td", {}, formatOriginCell(entry.origin)),
              el("td", {}, entry.version),
              el("td", {}, entry.trust),
              el(
                "td",
                {},
                entry.flags.length === 0 ? "No flags" : entry.flags.join(", "),
              ),
              el("td", {}, entry.statusLabel),
            ),
          ),
        ),
      ),
    );
  }

  return el("section", {}, ...children);
}

import {
  decideApproval,
  type ApprovalDecision,
  type ApprovalEvidence,
  type ApprovalSetting,
  type ScanEvidence,
} from "./approval-decisions.ts";

export type TrustLevel = "skill" | "provider" | "source";
export type TrustWarning = {
  level: "none" | "confirm" | "strong";
  text: string | null;
};

export function trustWarning(level: TrustLevel, name: string): TrustWarning {
  switch (level) {
    case "skill":
      return { level: "none", text: null };
    case "provider":
      return {
        level: "confirm",
        text: `Confirm that you trust provider ${name}.`,
      };
    case "source":
      return {
        level: "strong",
        text: `Anyone can be listed on ${name}.`,
      };
  }
}

export type TrustedItem = {
  itemId: string;
  version: string;
  operation: "download" | "load";
  isNewItem: boolean;
  scan: ScanEvidence;
  source: string | null;
  publisher:
    | { status: "official"; providerId: string }
    | { status: "unofficial" | "unknown" };
  commitOnDefaultBranch: boolean;
};

const outcomeRank: Readonly<Record<ApprovalDecision["outcome"], number>> = {
  allowed: 4,
  "soft-warning": 3,
  "approval-required": 2,
  unverified: 1,
  paused: 0,
};

export function decideByTrust(
  item: TrustedItem,
  grants: readonly ApprovalEvidence[],
): ApprovalDecision | null {
  if (item.scan === "failed") {
    return decideApproval({
      operation: item.operation,
      scope: "skill",
      scopeId: item.itemId,
      setting: "one-time",
      itemId: item.itemId,
      currentVersion: item.version,
      isNewItem: item.isNewItem,
      scan: item.scan,
    });
  }

  let best: ApprovalDecision | null = null;
  for (const grant of grants) {
    let scopeId: string | null = null;
    if (grant.scope === "skill" && grant.scopeId === item.itemId) {
      scopeId = item.itemId;
    } else if (
      grant.scope === "provider" &&
      item.publisher.status === "official" &&
      item.publisher.providerId === grant.scopeId &&
      item.commitOnDefaultBranch
    ) {
      scopeId = item.publisher.providerId;
    } else if (
      grant.scope === "source" &&
      item.source !== null &&
      item.source === grant.scopeId
    ) {
      scopeId = item.source;
    }
    if (scopeId === null) continue;

    const result = decideApproval({
      operation: item.operation,
      scope: grant.scope,
      scopeId,
      setting: grant.setting,
      evidence: grant,
      itemId: item.itemId,
      currentVersion: item.version,
      isNewItem: item.isNewItem,
      scan: item.scan,
    });
    if (
      best === null ||
      outcomeRank[result.outcome] > outcomeRank[best.outcome]
    ) {
      best = result;
    }
  }
  return best;
}

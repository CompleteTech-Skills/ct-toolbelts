/** Explain the separate approval bases behind matching download and load rows. */

import {
  compareApprovalDownloadLoadStages,
  type ApprovalStageItem,
  type ApprovalStageLists,
} from "./approval-download-load-stages.ts";
import type {
  ApprovalDecision,
  ApprovalFacts,
  ApprovalScope,
  ApprovalSetting,
} from "./approval-decisions.ts";

export interface ApprovalStageDecisionBasis {
  readonly operation: "download" | "load";
  readonly scope: ApprovalScope;
  readonly scopeId: string;
  readonly setting: ApprovalSetting;
  readonly decision: ApprovalDecision;
  readonly decisionMatchesRule: boolean;
  /** Present only for download; includes implied never-ask coverage. */
  readonly coverage?: "explicit" | "implied" | "none";
  readonly coverageAttribution?:
    "attributed" | "not-covered" | "decision-disagreement" | "paused";
}

export interface ApprovalStageScopeHandoffRow {
  readonly kind: ApprovalStageItem["kind"];
  readonly itemId: string;
  readonly version: string;
  readonly match: "paired" | "download-only" | "load-only";
  readonly downloadBasis: ApprovalStageDecisionBasis | null;
  readonly loadBasis: ApprovalStageDecisionBasis | null;
  readonly changed: {
    readonly scope: boolean;
    readonly scopeId: boolean;
    readonly setting: boolean;
  } | null;
  readonly sameOutcomeDifferentReason: boolean;
}

function itemKey(item: ApprovalStageItem): string {
  return JSON.stringify([item.kind, item.itemId, item.version]);
}

function queues(
  items: readonly ApprovalStageItem[],
): Map<string, ApprovalStageItem[]> {
  const result = new Map<string, ApprovalStageItem[]>();
  for (const item of items) {
    const key = itemKey(item);
    const queue = result.get(key);
    if (queue) queue.push(item);
    else result.set(key, [item]);
  }
  return result;
}

function take(
  items: Map<string, ApprovalStageItem[]>,
  key: string,
): ApprovalStageItem | undefined {
  const queue = items.get(key);
  const item = queue?.shift();
  if (queue?.length === 0) items.delete(key);
  return item;
}

function basis(
  facts: ApprovalFacts,
  decision: ApprovalDecision,
  decisionMatchesRule: boolean,
  coverage?:
    "explicit-operation" | "never-ask-download-inclusion" | "not-covered",
): ApprovalStageDecisionBasis {
  if (facts.operation === "search" || facts.operation === "unload") {
    throw new TypeError("stage handoff requires download or load facts");
  }
  if (facts.operation === "load") {
    return Object.freeze({
      operation: "load",
      scope: facts.scope,
      scopeId: facts.scopeId,
      setting: facts.setting,
      decision,
      decisionMatchesRule,
    });
  }

  const coverageName =
    coverage === "explicit-operation"
      ? "explicit"
      : coverage === "never-ask-download-inclusion"
        ? "implied"
        : "none";
  const coverageAttribution = !decisionMatchesRule
    ? "decision-disagreement"
    : decision.outcome === "paused"
      ? "paused"
      : coverageName === "none"
        ? "not-covered"
        : "attributed";
  return Object.freeze({
    operation: "download",
    scope: facts.scope,
    scopeId: facts.scopeId,
    setting: facts.setting,
    decision,
    decisionMatchesRule,
    coverage: coverageName,
    coverageAttribution,
  });
}

/**
 * Keep each stage's scope and setting visible while explaining exact-version
 * pairs. Supplied decisions are checked by the underlying comparison before
 * coverage is attributed; this function only describes synthetic facts.
 */
export function explainApprovalStageScopeHandoff(
  lists: ApprovalStageLists,
): readonly ApprovalStageScopeHandoffRow[] {
  const compared = compareApprovalDownloadLoadStages(lists);
  const downloads = queues(lists.download);
  const loads = queues(lists.load);

  return Object.freeze(
    compared.map((row) => {
      const key = JSON.stringify([row.kind, row.itemId, row.version]);
      const download = take(downloads, key);
      const load = take(loads, key);
      const downloadBasis = download
        ? basis(
            download.facts,
            row.download!,
            row.downloadDecisionMatchesRule!,
            row.downloadCoverage ?? undefined,
          )
        : null;
      const loadBasis = load
        ? basis(load.facts, row.load!, row.loadDecisionMatchesRule!)
        : null;

      return Object.freeze({
        kind: row.kind,
        itemId: row.itemId,
        version: row.version,
        match: row.match,
        downloadBasis,
        loadBasis,
        changed:
          download && load
            ? Object.freeze({
                scope: download.facts.scope !== load.facts.scope,
                scopeId: download.facts.scopeId !== load.facts.scopeId,
                setting: download.facts.setting !== load.facts.setting,
              })
            : null,
        sameOutcomeDifferentReason:
          downloadBasis !== null &&
          loadBasis !== null &&
          downloadBasis.decision.outcome === loadBasis.decision.outcome &&
          downloadBasis.decision.reason !== loadBasis.decision.reason,
      });
    }),
  );
}

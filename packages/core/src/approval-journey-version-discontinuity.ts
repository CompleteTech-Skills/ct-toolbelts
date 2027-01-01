/** Read-only comparison between downloaded and loaded versions in a journey. */

import type {
  ApprovalOperation,
  ApprovalOutcome,
} from "./approval-decisions.ts";
import {
  explainApprovalOperationGaps,
  type ApprovalJourneyStepInput,
  type ApprovalJourneyStepStatus,
  type ApprovalOperationGaps,
  type ApprovalOperationGapsInput,
} from "./approval-operation-gaps.ts";

export type VersionDiscontinuityStatus =
  "matches" | "discontinuous" | "unresolved";

/** One comparison between the latest preceding download step and a load step. */
export interface ApprovalJourneyVersionComparison {
  readonly itemId: string;
  readonly downloadStepIndex: number | null;
  readonly loadStepIndex: number;
  readonly downloadStatus: ApprovalJourneyStepStatus | null;
  readonly loadStatus: ApprovalJourneyStepStatus;
  readonly downloadVersion: string | null;
  readonly loadVersion: string | null;
  readonly downloadOutcome: ApprovalOutcome | null;
  readonly loadOutcome: ApprovalOutcome;
  readonly status: VersionDiscontinuityStatus;
  readonly differs: boolean | null;
  readonly interveningUnload: boolean;
  readonly reason: string;
}

/** Journey gap explanation extended with download-to-load version comparisons. */
export interface ApprovalJourneyVersionDiscontinuity extends ApprovalOperationGaps {
  readonly comparisons: readonly ApprovalJourneyVersionComparison[];
  readonly hasDiscontinuity: boolean;
  readonly hasUnresolvedComparison: boolean;
}

interface ExtractedVersion {
  readonly version: string | null;
  readonly problem: string | null;
}

function nonblank(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function extractVersionFact(
  step: ApprovalJourneyStepInput | undefined,
  expectedItemId: string,
  expectedOperation: Extract<ApprovalOperation, "download" | "load">,
): ExtractedVersion {
  const label = expectedOperation === "download" ? "Download" : "Load";
  if (step === null || typeof step !== "object") {
    return {
      version: null,
      problem: `${label} step facts are missing or invalid.`,
    };
  }
  const facts = step.facts;
  if (facts === undefined || facts === null || typeof facts !== "object") {
    return {
      version: null,
      problem: `${label} step facts are missing.`,
    };
  }
  if (facts.operation !== expectedOperation) {
    return {
      version: null,
      problem: `${label} step facts do not match the requested ${expectedOperation} operation.`,
    };
  }
  if (facts.itemId !== expectedItemId) {
    return {
      version: null,
      problem: `${label} step facts identify a different item.`,
    };
  }
  if (!nonblank(facts.currentVersion)) {
    return {
      version: null,
      problem: `${label} step version is missing or blank.`,
    };
  }
  return { version: facts.currentVersion, problem: null };
}

/**
 * Extend `explainApprovalOperationGaps` with read-only comparisons showing when
 * a version requested for loading differs from the latest preceding download
 * version. Every independent step decision (including hypothetical steps) is
 * preserved verbatim. Missing or mismatched facts stay unresolved, and search
 * steps never supply a download version.
 */
export function explainApprovalJourneyVersionDiscontinuity(
  input: ApprovalOperationGapsInput,
): ApprovalJourneyVersionDiscontinuity {
  const gaps = explainApprovalOperationGaps(input);
  const comparisons: ApprovalJourneyVersionComparison[] = [];

  let lastDownloadIndex: number | null = null;
  let unloadSinceLastDownload = false;

  for (let index = 0; index < gaps.steps.length; index += 1) {
    const step = gaps.steps[index]!;
    if (step.operation === "download") {
      lastDownloadIndex = index;
      unloadSinceLastDownload = false;
      continue;
    }
    if (step.operation === "unload") {
      if (lastDownloadIndex !== null) {
        unloadSinceLastDownload = true;
      }
      continue;
    }
    if (step.operation !== "load") {
      continue;
    }

    const loadExtracted = extractVersionFact(
      input.steps[index],
      gaps.itemId,
      "load",
    );

    if (lastDownloadIndex === null) {
      comparisons.push(
        Object.freeze({
          itemId: gaps.itemId,
          downloadStepIndex: null,
          loadStepIndex: index,
          downloadStatus: null,
          loadStatus: step.status,
          downloadVersion: null,
          loadVersion: loadExtracted.version,
          downloadOutcome: null,
          loadOutcome: step.outcome,
          status: "unresolved",
          differs: null,
          interveningUnload: false,
          reason:
            loadExtracted.problem ??
            "No preceding download step was supplied for comparison.",
        }),
      );
      continue;
    }

    const downloadStep = gaps.steps[lastDownloadIndex]!;
    const downloadExtracted = extractVersionFact(
      input.steps[lastDownloadIndex],
      gaps.itemId,
      "download",
    );
    const interveningUnload = unloadSinceLastDownload;

    if (downloadExtracted.problem !== null || loadExtracted.problem !== null) {
      const reasons = [downloadExtracted.problem, loadExtracted.problem].filter(
        (reason): reason is string => reason !== null,
      );
      comparisons.push(
        Object.freeze({
          itemId: gaps.itemId,
          downloadStepIndex: lastDownloadIndex,
          loadStepIndex: index,
          downloadStatus: downloadStep.status,
          loadStatus: step.status,
          downloadVersion: downloadExtracted.version,
          loadVersion: loadExtracted.version,
          downloadOutcome: downloadStep.outcome,
          loadOutcome: step.outcome,
          status: "unresolved",
          differs: null,
          interveningUnload,
          reason: reasons.join(" "),
        }),
      );
      continue;
    }

    const differs = downloadExtracted.version !== loadExtracted.version;
    comparisons.push(
      Object.freeze({
        itemId: gaps.itemId,
        downloadStepIndex: lastDownloadIndex,
        loadStepIndex: index,
        downloadStatus: downloadStep.status,
        loadStatus: step.status,
        downloadVersion: downloadExtracted.version,
        loadVersion: loadExtracted.version,
        downloadOutcome: downloadStep.outcome,
        loadOutcome: step.outcome,
        status: differs ? "discontinuous" : "matches",
        differs,
        interveningUnload,
        reason: differs
          ? `Load version ${loadExtracted.version} differs from download version ${downloadExtracted.version}.`
          : `Load version ${loadExtracted.version} matches download version.`,
      }),
    );
  }

  return Object.freeze({
    itemId: gaps.itemId,
    firstUnresolvedStep: gaps.firstUnresolvedStep,
    steps: gaps.steps,
    comparisons: Object.freeze(comparisons),
    hasDiscontinuity: comparisons.some(
      (comparison) => comparison.status === "discontinuous",
    ),
    hasUnresolvedComparison: comparisons.some(
      (comparison) => comparison.status === "unresolved",
    ),
  });
}

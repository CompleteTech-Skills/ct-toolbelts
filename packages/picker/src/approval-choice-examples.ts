/** Pure next-use comparison examples accompanying the approval choice fields. */

import {
  decideApproval,
  type ApprovalDecision,
  type ApprovalEvidence,
  type ApprovalOutcome,
  type ApprovalScope,
  type ApprovalSetting,
} from "../../core/src/approval-decisions.ts";
import { approvalChoices } from "./approval-choices.ts";
import { el, type ViewElement } from "./picker-view.ts";

export type ApprovalChoiceExampleTarget = {
  readonly reviewId?: string;
  readonly scope: ApprovalScope;
  readonly subjectId: string;
  readonly subjectName: string;
  readonly approvedVersion?: string;
  readonly nextVersion?: string;
  readonly itemId?: string;
  readonly siblingItemId?: string;
  readonly siblingItemName?: string;
};

export type ApprovalChoiceExamplesViewOptions = {
  readonly headingLevel?: 2 | 3;
};

export type ApprovalScenarioExample = {
  readonly scenario: "same-version" | "update" | "new-sibling";
  readonly label: string;
  readonly outcome: ApprovalOutcome;
  readonly requiresHumanApproval: boolean;
  readonly summary: string;
  readonly reason: string;
  readonly downloadIncluded: boolean;
  readonly downloadOutcome?: ApprovalOutcome;
};

export type ApprovalChoiceExampleRow = {
  readonly setting: ApprovalSetting;
  readonly label: string;
  readonly sentence: string;
  readonly scenarios: readonly ApprovalScenarioExample[];
};

export type ApprovalFailedCheckExample = {
  readonly outcome: ApprovalOutcome;
  readonly requiresHumanApproval: boolean;
  readonly reason: string;
  readonly summary: string;
  readonly appliesToSettings: readonly ApprovalSetting[];
};

export type ApprovalChoiceExamples = {
  readonly scope: ApprovalScope;
  readonly subjectId: string;
  readonly subjectName: string;
  readonly approvedVersion: string;
  readonly nextVersion: string;
  readonly includesSiblingComparison: boolean;
  readonly downloadNote: string;
  readonly rows: readonly ApprovalChoiceExampleRow[];
  readonly failedCheck: ApprovalFailedCheckExample;
};

const DEFAULT_APPROVED_VERSION = "1.0.0";
const DEFAULT_NEXT_VERSION = "1.1.0";
const DEFAULT_EXISTING_ITEM_ID = "example-item";
const DEFAULT_SIBLING_ITEM_ID = "example-sibling-item";

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function assertNonBlank(
  value: unknown,
  field: string,
): asserts value is string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TypeError(`Approval example ${field} must be a non-empty string`);
  }
}

function normalizeTarget(target: ApprovalChoiceExampleTarget): {
  scope: ApprovalScope;
  subjectId: string;
  subjectName: string;
  approvedVersion: string;
  nextVersion: string;
  existingItemId: string;
  siblingItemId: string | null;
  siblingItemName: string | null;
} {
  if (target === null || typeof target !== "object" || Array.isArray(target)) {
    throw new TypeError("Approval example target must be an object");
  }
  // Validates scope via approvalChoices and reuses its TypeError contract.
  approvalChoices(target.scope);
  assertNonBlank(target.subjectId, "subjectId");
  assertNonBlank(target.subjectName, "subjectName");

  const approvedVersion =
    target.approvedVersion === undefined
      ? DEFAULT_APPROVED_VERSION
      : target.approvedVersion;
  const nextVersion =
    target.nextVersion === undefined
      ? DEFAULT_NEXT_VERSION
      : target.nextVersion;
  assertNonBlank(approvedVersion, "approvedVersion");
  assertNonBlank(nextVersion, "nextVersion");
  if (approvedVersion === nextVersion) {
    throw new TypeError(
      "Approval example approvedVersion and nextVersion must differ",
    );
  }

  let existingItemId: string;
  if (target.scope === "skill") {
    if (target.itemId !== undefined && target.itemId !== target.subjectId) {
      throw new TypeError(
        "Approval example itemId must match subjectId for a skill",
      );
    }
    existingItemId = target.subjectId;
  } else {
    existingItemId =
      target.itemId === undefined ? DEFAULT_EXISTING_ITEM_ID : target.itemId;
    assertNonBlank(existingItemId, "itemId");
  }

  if (target.scope === "skill") {
    return {
      scope: target.scope,
      subjectId: target.subjectId,
      subjectName: cleanText(target.subjectName),
      approvedVersion: cleanText(approvedVersion),
      nextVersion: cleanText(nextVersion),
      existingItemId,
      siblingItemId: null,
      siblingItemName: null,
    };
  }

  const siblingItemId =
    target.siblingItemId === undefined
      ? DEFAULT_SIBLING_ITEM_ID
      : target.siblingItemId;
  assertNonBlank(siblingItemId, "siblingItemId");

  const siblingItemName =
    target.siblingItemName === undefined
      ? `a new item from this ${target.scope}`
      : target.siblingItemName;
  assertNonBlank(siblingItemName, "siblingItemName");

  return {
    scope: target.scope,
    subjectId: target.subjectId,
    subjectName: cleanText(target.subjectName),
    approvedVersion: cleanText(approvedVersion),
    nextVersion: cleanText(nextVersion),
    existingItemId,
    siblingItemId,
    siblingItemName: cleanText(siblingItemName),
  };
}

function syntheticEvidence(
  scope: ApprovalScope,
  scopeId: string,
  setting: ApprovalSetting,
  itemId: string,
  approvedVersion: string,
): ApprovalEvidence {
  if (setting === "never-ask") {
    return Object.freeze({
      valid: true,
      scope,
      scopeId,
      setting,
      operations: Object.freeze(["load"] as const),
      observedVersions: Object.freeze([
        Object.freeze({ itemId, version: approvedVersion }),
      ]),
    });
  }
  return Object.freeze({
    valid: true,
    scope,
    scopeId,
    setting,
    operations: Object.freeze(["load"] as const),
    itemId,
    approvedVersion,
  });
}

function summarizeLoad(decision: ApprovalDecision): string {
  switch (decision.outcome) {
    case "allowed":
      return "Loads without asking again.";
    case "soft-warning":
      return "Loads with a warning, without asking again.";
    case "approval-required":
      return "Asks you to approve first.";
    case "paused":
      return "Paused until reviewed.";
    case "unverified":
      return "Needs verification before loading.";
  }
}

function summarizeNewSibling(
  loadDecision: ApprovalDecision,
  downloadDecision: ApprovalDecision,
  siblingLabel: string,
): string {
  const downloadSummary =
    downloadDecision.outcome === "allowed"
      ? `downloads ${siblingLabel} without asking again`
      : `asks before downloading ${siblingLabel}`;
  const loadSummary =
    loadDecision.outcome === "allowed"
      ? `loads ${siblingLabel} without asking again`
      : `asks before loading ${siblingLabel}`;
  return `Download: ${downloadSummary}. Load: ${loadSummary}.`;
}

/** Build pure, synthetic next-use examples for each approval choice allowed for the target. */
export function buildApprovalChoiceExamples(
  target: ApprovalChoiceExampleTarget,
): ApprovalChoiceExamples {
  const normalized = normalizeTarget(target);
  const choices = approvalChoices(normalized.scope);
  const includesSiblingComparison = normalized.scope !== "skill";

  const rows: ApprovalChoiceExampleRow[] = choices.map((choice) => {
    const evidence = syntheticEvidence(
      normalized.scope,
      normalized.subjectId,
      choice.setting,
      normalized.existingItemId,
      normalized.approvedVersion,
    );

    const sameVersionDecision = decideApproval({
      operation: "load",
      scope: normalized.scope,
      scopeId: normalized.subjectId,
      setting: choice.setting,
      itemId: normalized.existingItemId,
      currentVersion: normalized.approvedVersion,
      isNewItem: false,
      scan: "passed",
      evidence,
    });

    const updateDecision = decideApproval({
      operation: "load",
      scope: normalized.scope,
      scopeId: normalized.subjectId,
      setting: choice.setting,
      itemId: normalized.existingItemId,
      currentVersion: normalized.nextVersion,
      isNewItem: false,
      scan: "passed",
      evidence,
    });

    const scenarios: ApprovalScenarioExample[] = [
      Object.freeze({
        scenario: "same-version",
        label: `Same version (${normalized.approvedVersion})`,
        outcome: sameVersionDecision.outcome,
        requiresHumanApproval: sameVersionDecision.requiresHumanApproval,
        summary: summarizeLoad(sameVersionDecision),
        reason: sameVersionDecision.reason,
        downloadIncluded: false,
      }),
      Object.freeze({
        scenario: "update",
        label: `Update (${normalized.nextVersion})`,
        outcome: updateDecision.outcome,
        requiresHumanApproval: updateDecision.requiresHumanApproval,
        summary: summarizeLoad(updateDecision),
        reason: updateDecision.reason,
        downloadIncluded: false,
      }),
    ];

    if (
      includesSiblingComparison &&
      normalized.siblingItemId !== null &&
      normalized.siblingItemName !== null
    ) {
      const siblingLoad = decideApproval({
        operation: "load",
        scope: normalized.scope,
        scopeId: normalized.subjectId,
        setting: choice.setting,
        itemId: normalized.siblingItemId,
        currentVersion: normalized.approvedVersion,
        isNewItem: true,
        scan: "passed",
        evidence,
      });
      const siblingDownload = decideApproval({
        operation: "download",
        scope: normalized.scope,
        scopeId: normalized.subjectId,
        setting: choice.setting,
        itemId: normalized.siblingItemId,
        currentVersion: normalized.approvedVersion,
        isNewItem: true,
        scan: "missing",
        evidence,
      });
      const downloadIncluded = siblingDownload.outcome === "allowed";
      scenarios.push(
        Object.freeze({
          scenario: "new-sibling",
          label: `New item from this ${normalized.scope}`,
          outcome: siblingLoad.outcome,
          requiresHumanApproval: siblingLoad.requiresHumanApproval,
          summary: summarizeNewSibling(
            siblingLoad,
            siblingDownload,
            normalized.siblingItemName,
          ),
          reason: siblingLoad.reason,
          downloadIncluded,
          downloadOutcome: siblingDownload.outcome,
        }),
      );
    }

    return Object.freeze({
      setting: choice.setting,
      label: choice.label,
      sentence: choice.sentence,
      scenarios: Object.freeze(scenarios),
    });
  });

  const failedDecisions = choices.map((choice) =>
    decideApproval({
      operation: "load",
      scope: normalized.scope,
      scopeId: normalized.subjectId,
      setting: choice.setting,
      itemId: normalized.existingItemId,
      currentVersion: normalized.approvedVersion,
      isNewItem: false,
      scan: "failed",
      evidence: syntheticEvidence(
        normalized.scope,
        normalized.subjectId,
        choice.setting,
        normalized.existingItemId,
        normalized.approvedVersion,
      ),
    }),
  );
  const firstFailed = failedDecisions[0]!;

  const downloadNote = includesSiblingComparison
    ? `Only Never ask includes downloading and loading new items from this ${normalized.scope}. One time and One time plus updates ask before downloading or loading a new item.`
    : "Downloads of other skills are not included for a single skill.";

  return Object.freeze({
    scope: normalized.scope,
    subjectId: normalized.subjectId,
    subjectName: normalized.subjectName,
    approvedVersion: normalized.approvedVersion,
    nextVersion: normalized.nextVersion,
    includesSiblingComparison,
    downloadNote,
    rows: Object.freeze(rows),
    failedCheck: Object.freeze({
      outcome: firstFailed.outcome,
      requiresHumanApproval: firstFailed.requiresHumanApproval,
      reason: firstFailed.reason,
      summary:
        "Separate from approval: A failed security scan pauses the item regardless of your approval choice.",
      appliesToSettings: Object.freeze(choices.map((choice) => choice.setting)),
    }),
  });
}

/** Render read-only next-use comparison examples with no form controls or preselected choices. */
export function approvalChoiceExamplesView(
  target: ApprovalChoiceExampleTarget,
  options: ApprovalChoiceExamplesViewOptions = {},
): ViewElement {
  const examples = buildApprovalChoiceExamples(target);
  const headingTag = options.headingLevel === 3 ? "h3" : "h2";

  const scenarioHeaders = examples.rows[0]!.scenarios.map((scenario) =>
    el("th", { scope: "col" }, scenario.label),
  );

  const bodyRows = examples.rows.map((row) =>
    el(
      "tr",
      {},
      el(
        "th",
        { scope: "row" },
        el("strong", {}, row.label),
        " ",
        row.sentence,
      ),
      ...row.scenarios.map((scenario) => el("td", {}, scenario.summary)),
    ),
  );

  return el(
    "section",
    {},
    el(headingTag, {}, `What happens next time for ${examples.subjectName}`),
    el(
      "p",
      {},
      `These examples use ${examples.subjectName}: version ${examples.approvedVersion} and an update to ${examples.nextVersion} for this ${examples.scope}.`,
    ),
    el(
      "table",
      {},
      el(
        "thead",
        {},
        el("tr", {}, el("th", { scope: "col" }, "Choice"), ...scenarioHeaders),
      ),
      el("tbody", {}, ...bodyRows),
    ),
    el("p", {}, examples.downloadNote),
    el(
      "div",
      { role: "note" },
      el("p", {}, examples.failedCheck.summary),
      el("p", {}, examples.failedCheck.reason),
    ),
  );
}

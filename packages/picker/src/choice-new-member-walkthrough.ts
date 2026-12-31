/** Read-only, synthetic walkthrough of approval choices across a belt update. */

import {
  decideApproval,
  type ApprovalDecision,
  type ApprovalScope,
  type ApprovalSetting,
} from "../../core/src/approval-decisions.ts";
import { approvalChoices } from "./approval-choices.ts";
import { el, type ViewElement } from "./picker-view.ts";

export type ChoiceNewMemberWalkthroughOptions = {
  readonly scope: "belt" | "skill";
  readonly proposedSetting?: ApprovalSetting | null;
};

export type ChoiceNewMemberWalkthroughStage = {
  readonly operation: "load" | "download";
  readonly itemName: string;
  readonly version: string;
  readonly decision: ApprovalDecision;
};

export type ChoiceNewMemberWalkthroughRow = {
  readonly setting: ApprovalSetting;
  readonly label: string;
  readonly sentence: string;
  readonly proposed: boolean;
  readonly updatedMember: ChoiceNewMemberWalkthroughStage;
  readonly newMember: readonly ChoiceNewMemberWalkthroughStage[];
};

export type ChoiceNewMemberWalkthrough = {
  readonly scope: ApprovalScope;
  readonly proposedSetting: ApprovalSetting | null;
  readonly rows: readonly ChoiceNewMemberWalkthroughRow[];
  readonly failedCheck: ApprovalDecision;
};

function actionSummary(
  operation: "download" | "load",
  decision: ApprovalDecision,
): string {
  const verb = operation === "download" ? "download" : "load";
  switch (decision.outcome) {
    case "allowed":
      return `${verb}s without asking again`;
    case "approval-required":
      return `asks before ${verb}ing`;
    case "soft-warning":
      return `${verb}s with a warning`;
    case "paused":
      return "is paused until reviewed";
    case "unverified":
      return `needs verification before ${verb}ing`;
  }
}

const BELT_ID = "belt:release-toolkit";
const PRIOR_MEMBER_ID = "skill:release-toolkit/changelog-check";
const NEW_MEMBER_ID = "skill:release-toolkit/commit-summary";
const PRIOR_VERSION = "1.2.0";
const UPDATED_VERSION = "1.3.0";
const NEW_MEMBER_VERSION = "2.0.0";
const SKILL_ID = "github.com/example-org/skills/site-check";

function evidence(
  scope: ApprovalScope,
  setting: ApprovalSetting,
  itemId: string,
): {
  valid: true;
  scope: ApprovalScope;
  scopeId: string;
  setting: ApprovalSetting;
  operations: readonly ["download", "load"];
  itemId?: string;
  approvedVersion?: string;
  observedVersions?: readonly { itemId: string; version: string }[];
} {
  return setting === "never-ask"
    ? {
        valid: true,
        scope,
        scopeId: scope === "belt" ? BELT_ID : SKILL_ID,
        setting,
        operations: ["download", "load"],
        observedVersions: [{ itemId, version: PRIOR_VERSION }],
      }
    : {
        valid: true,
        scope,
        scopeId: scope === "belt" ? BELT_ID : SKILL_ID,
        setting,
        operations: ["download", "load"],
        itemId: scope === "skill" ? itemId : PRIOR_MEMBER_ID,
        approvedVersion: PRIOR_VERSION,
      };
}

function decide(
  scope: ApprovalScope,
  setting: ApprovalSetting,
  operation: "download" | "load",
  itemId: string,
  version: string,
  isNewItem: boolean,
  scan: "passed" | "missing" | "failed",
): ApprovalDecision {
  return decideApproval({
    operation,
    scope,
    scopeId: scope === "belt" ? BELT_ID : SKILL_ID,
    setting,
    itemId,
    currentVersion: version,
    isNewItem,
    scan,
    evidence: evidence(scope, setting, PRIOR_MEMBER_ID),
  });
}

/** Recompute the explanatory stages for every offered choice; no evidence is saved. */
export function buildChoiceNewMemberWalkthrough(
  options: ChoiceNewMemberWalkthroughOptions,
): ChoiceNewMemberWalkthrough {
  if (options === null || typeof options !== "object") {
    throw new TypeError("Walkthrough options must be an object");
  }
  const scope = options.scope;
  const choices = approvalChoices(scope);
  const proposedSetting = options.proposedSetting ?? null;
  if (
    proposedSetting !== null &&
    !choices.some((choice) => choice.setting === proposedSetting)
  ) {
    throw new TypeError("Proposed choice is not offered for this scope");
  }

  const rows = choices.map((choice) => {
    const targetId = scope === "belt" ? PRIOR_MEMBER_ID : SKILL_ID;
    const updatedMember = Object.freeze({
      operation: "load" as const,
      itemName: scope === "belt" ? "changelog-check" : "site-check",
      version: UPDATED_VERSION,
      decision: decide(
        scope,
        choice.setting,
        "load",
        targetId,
        UPDATED_VERSION,
        false,
        "passed",
      ),
    });
    const newMember =
      scope === "belt"
        ? Object.freeze([
            Object.freeze({
              operation: "download" as const,
              itemName: "commit-summary",
              version: NEW_MEMBER_VERSION,
              decision: decide(
                scope,
                choice.setting,
                "download",
                NEW_MEMBER_ID,
                NEW_MEMBER_VERSION,
                true,
                "missing",
              ),
            }),
            Object.freeze({
              operation: "load" as const,
              itemName: "commit-summary",
              version: NEW_MEMBER_VERSION,
              decision: decide(
                scope,
                choice.setting,
                "load",
                NEW_MEMBER_ID,
                NEW_MEMBER_VERSION,
                true,
                "passed",
              ),
            }),
          ])
        : Object.freeze([]);
    return Object.freeze({
      setting: choice.setting,
      label: choice.label,
      sentence: choice.sentence,
      proposed: proposedSetting === choice.setting,
      updatedMember,
      newMember,
    });
  });

  const failedCheck = decide(
    scope,
    proposedSetting ?? choices[0]!.setting,
    "load",
    scope === "belt" ? NEW_MEMBER_ID : SKILL_ID,
    scope === "belt" ? NEW_MEMBER_VERSION : UPDATED_VERSION,
    scope === "belt",
    "failed",
  );

  return Object.freeze({
    scope,
    proposedSetting,
    rows: Object.freeze(rows),
    failedCheck,
  });
}

/** Render the sequence as plain explanatory text, without controls or stored choices. */
export function choiceNewMemberWalkthroughView(
  options: ChoiceNewMemberWalkthroughOptions,
): ViewElement {
  const walkthrough = buildChoiceNewMemberWalkthrough(options);
  const rowNodes = walkthrough.rows.map((row) => {
    const stages = [
      `Earlier member ${row.updatedMember.itemName}: version 1.2.0 was updated to 1.3.0; ${actionSummary("load", row.updatedMember.decision)}.`,
      ...(row.newMember.length === 0
        ? ["A single skill has no added-member stage."]
        : row.newMember.map(
            (stage) =>
              `Later member ${stage.itemName} version ${stage.version}: ${stage.operation === "download" ? "Download" : "Load"}: ${actionSummary(stage.operation, stage.decision)}.`,
          )),
    ];
    return el(
      "li",
      {},
      el("strong", {}, row.label),
      ` — ${row.sentence} `,
      ...(row.proposed ? [el("strong", {}, "Proposed choice. ")] : []),
      stages.join(" "),
    );
  });
  return el(
    "section",
    {},
    el("h2", {}, `Approval choice walkthrough for this ${walkthrough.scope}`),
    el(
      "p",
      {},
      walkthrough.scope === "belt"
        ? "Synthetic sequence: changelog-check moves from version 1.2.0 to 1.3.0, then the belt may add commit-summary version 2.0.0. Download and load are evaluated separately."
        : "Synthetic sequence: the single site-check skill moves from version 1.2.0 to 1.3.0. A single skill cannot add another member.",
    ),
    el("ul", {}, ...rowNodes),
    el("p", {}, `Failed security check: ${walkthrough.failedCheck.outcome}.`),
  );
}

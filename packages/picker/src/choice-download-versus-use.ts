/** Read-only comparison of independent download and load approval choices. */

import {
  decideApproval,
  type ApprovalDecision,
  type ApprovalScope,
  type ApprovalSetting,
} from "../../core/src/approval-decisions.ts";
import { approvalChoices } from "./approval-choices.ts";
import { el, type ViewElement } from "./picker-view.ts";

export type DownloadVersusUseChoices = {
  readonly scope: ApprovalScope;
  readonly scopeId: string;
  readonly subjectName: string;
  readonly downloadSetting: ApprovalSetting | null;
  readonly loadSetting: ApprovalSetting | null;
  readonly approvedVersion?: string;
  readonly updatedVersion?: string;
  readonly newMemberName?: string;
};

export type DownloadVersusUseOperation = {
  readonly operation: "download" | "load";
  readonly setting: ApprovalSetting;
  readonly wasUnset: boolean;
  readonly decision: ApprovalDecision;
  readonly summary: string;
};

export type DownloadVersusUseScenario = {
  readonly scenario: "existing-member-update" | "new-member";
  readonly label: string;
  readonly download: DownloadVersusUseOperation;
  readonly load: DownloadVersusUseOperation;
};

export type DownloadVersusUseExplanation = {
  readonly scope: ApprovalScope;
  readonly subjectName: string;
  readonly choices: readonly DownloadVersusUseScenario[];
  readonly includesNewMember: boolean;
};

const DEFAULT_VERSION = "1.0.0";
const DEFAULT_UPDATE = "1.1.0";
const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function clean(value: string): string {
  return value.replace(unsafeTextPattern, "").trim();
}

function checkInput(input: DownloadVersusUseChoices): void {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("Download versus use choices must be an object");
  }
  approvalChoices(input.scope);
  for (const [field, value] of [
    ["scopeId", input.scopeId],
    ["subjectName", input.subjectName],
  ] as const) {
    if (typeof value !== "string" || value.trim() === "") {
      throw new TypeError(`Download versus use ${field} must be non-empty`);
    }
  }
  for (const [field, setting] of [
    ["downloadSetting", input.downloadSetting],
    ["loadSetting", input.loadSetting],
  ] as const) {
    if (
      setting !== null &&
      !approvalChoices(input.scope).some((choice) => choice.setting === setting)
    ) {
      throw new TypeError(`Invalid ${field} for ${input.scope}`);
    }
  }
}

function operationExample(
  scope: ApprovalScope,
  scopeId: string,
  operation: "download" | "load",
  setting: ApprovalSetting,
  wasUnset: boolean,
  itemId: string,
  version: string,
  isNewItem: boolean,
  approvedVersion: string,
  evidenceItemId = itemId,
): DownloadVersusUseOperation {
  const evidence = Object.freeze(
    setting === "never-ask"
      ? {
          valid: true,
          scope,
          scopeId,
          setting,
          operations: Object.freeze(["load"] as const),
          observedVersions: Object.freeze([
            Object.freeze({ itemId, version: approvedVersion }),
          ]),
        }
      : {
          valid: true,
          scope,
          scopeId,
          setting,
          operations: Object.freeze([operation]),
          itemId: evidenceItemId,
          approvedVersion,
        },
  );
  const decision = decideApproval({
    operation,
    scope,
    scopeId,
    setting,
    itemId,
    currentVersion: version,
    isNewItem,
    scan: operation === "download" ? "missing" : "passed",
    evidence,
  });
  const summary =
    decision.outcome === "allowed"
      ? `${operation === "download" ? "Downloads" : "Loads"} without asking again.`
      : decision.outcome === "soft-warning"
        ? `${operation === "download" ? "Downloads" : "Loads"} with a warning, without asking again.`
        : `Asks before ${operation === "download" ? "downloading" : "loading"}.`;
  return Object.freeze({ operation, setting, wasUnset, decision, summary });
}

function operationSetting(setting: ApprovalSetting | null): {
  setting: ApprovalSetting;
  wasUnset: boolean;
} {
  return setting === null
    ? { setting: "one-time", wasUnset: true }
    : { setting, wasUnset: false };
}

/** Build pure examples; unset operations retain the picker's one-time default. */
export function buildChoiceDownloadVersusUse(
  input: DownloadVersusUseChoices,
): DownloadVersusUseExplanation {
  checkInput(input);
  const download = operationSetting(input.downloadSetting);
  const load = operationSetting(input.loadSetting);
  const approvedVersion = clean(input.approvedVersion ?? DEFAULT_VERSION);
  const updatedVersion = clean(input.updatedVersion ?? DEFAULT_UPDATE);
  const itemId =
    input.scope === "skill" ? input.scopeId : `${input.scopeId}:existing`;
  const update = Object.freeze({
    scenario: "existing-member-update" as const,
    label: "An existing member is updated",
    download: operationExample(
      input.scope,
      input.scopeId,
      "download",
      download.setting,
      download.wasUnset,
      itemId,
      updatedVersion,
      false,
      approvedVersion,
    ),
    load: operationExample(
      input.scope,
      input.scopeId,
      "load",
      load.setting,
      load.wasUnset,
      itemId,
      updatedVersion,
      false,
      approvedVersion,
    ),
  });
  const scenarios: DownloadVersusUseScenario[] = [update];
  if (input.scope !== "skill") {
    const newItemId = `${input.scopeId}:new`;
    scenarios.push(
      Object.freeze({
        scenario: "new-member",
        label: `A new member appears in this ${input.scope}`,
        download: operationExample(
          input.scope,
          input.scopeId,
          "download",
          download.setting,
          download.wasUnset,
          newItemId,
          approvedVersion,
          true,
          approvedVersion,
          itemId,
        ),
        load: operationExample(
          input.scope,
          input.scopeId,
          "load",
          load.setting,
          load.wasUnset,
          newItemId,
          approvedVersion,
          true,
          approvedVersion,
          itemId,
        ),
      }),
    );
  }
  return Object.freeze({
    scope: input.scope,
    subjectName: clean(input.subjectName),
    choices: Object.freeze(scenarios),
    includesNewMember: input.scope !== "skill",
  });
}

/** Render a read-only table that names download and load separately. */
export function choiceDownloadVersusUseView(
  input: DownloadVersusUseChoices,
): ViewElement {
  const explanation = buildChoiceDownloadVersusUse(input);
  const settingNote = (operation: DownloadVersusUseOperation) =>
    operation.wasUnset
      ? " Unset, so One time is used by default."
      : ` Current setting: ${approvalChoices(input.scope).find((choice) => choice.setting === operation.setting)!.label}.`;
  return el(
    "section",
    {},
    el("h2", {}, `Download and load choices for ${explanation.subjectName}`),
    el(
      "p",
      {},
      "Each operation uses its own setting. This explanation predicts questions; it does not approve or start either operation.",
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
          el("th", { scope: "col" }, "What changes"),
          el("th", { scope: "col" }, "Download"),
          el("th", { scope: "col" }, "Load"),
        ),
      ),
      el(
        "tbody",
        {},
        ...explanation.choices.map((scenario) =>
          el(
            "tr",
            {},
            el("th", { scope: "row" }, scenario.label),
            el(
              "td",
              {},
              scenario.download.summary,
              settingNote(scenario.download),
            ),
            el("td", {}, scenario.load.summary, settingNote(scenario.load)),
          ),
        ),
      ),
    ),
    el(
      "p",
      {},
      explanation.includesNewMember
        ? `Never ask also includes downloading new items from this ${input.scope}.`
        : "A single skill has no new member; its choices are One time and One time plus updates.",
    ),
  );
}

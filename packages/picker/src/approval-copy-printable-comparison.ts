/** Read-only, printable comparison of skill and broader-scope approval choices. */

import type {
  ApprovalScope,
  ApprovalSetting,
} from "../../core/src/approval-decisions.ts";
import { approvalChoices } from "./approval-choices.ts";
import { el, type ViewElement } from "./picker-view.ts";

export type ApprovalComparisonColumn = "skill" | "broader";

export type ApprovalCopyPrintableComparisonOptions = {
  readonly skillName: string;
  readonly broaderScope: Exclude<ApprovalScope, "skill">;
  readonly broaderSubjectName: string;
  readonly columnOrder?: readonly [
    ApprovalComparisonColumn,
    ApprovalComparisonColumn,
  ];
};

const broadScopes = new Set<string>([
  "belt",
  "provider",
  "source",
  "organization",
]);
const columns = new Set<string>(["skill", "broader"]);
const settings: readonly ApprovalSetting[] = [
  "one-time",
  "one-time-plus-updates",
  "never-ask",
];
const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanName(value: string, field: string): string {
  if (typeof value !== "string") {
    throw new TypeError(`${field} must be a non-empty string`);
  }
  const cleaned = value.replace(unsafeTextPattern, "").trim();
  if (cleaned.length === 0) {
    throw new TypeError(`${field} must be a non-empty string`);
  }
  return cleaned;
}

function validateOptions(
  options: ApprovalCopyPrintableComparisonOptions,
): ApprovalCopyPrintableComparisonOptions & {
  readonly skillName: string;
  readonly broaderSubjectName: string;
  readonly columnOrder: readonly [
    ApprovalComparisonColumn,
    ApprovalComparisonColumn,
  ];
} {
  if (
    options === null ||
    typeof options !== "object" ||
    Array.isArray(options)
  ) {
    throw new TypeError("Approval comparison options must be an object");
  }
  if (
    typeof options.broaderScope !== "string" ||
    !broadScopes.has(options.broaderScope)
  ) {
    throw new TypeError(
      `Unknown broader approval scope: ${String(options.broaderScope)}`,
    );
  }
  const order = options.columnOrder ?? ["skill", "broader"];
  if (
    !Array.isArray(order) ||
    order.length !== 2 ||
    !columns.has(order[0]) ||
    !columns.has(order[1]) ||
    order[0] === order[1]
  ) {
    throw new TypeError(
      "columnOrder must contain skill and broader exactly once",
    );
  }
  return {
    ...options,
    skillName: cleanName(options.skillName, "skillName"),
    broaderSubjectName: cleanName(
      options.broaderSubjectName,
      "broaderSubjectName",
    ),
    columnOrder: [
      order[0] as ApprovalComparisonColumn,
      order[1] as ApprovalComparisonColumn,
    ],
  };
}

/** Build a printable comparison whose explanations are paired by setting, not array position. */
export function approvalCopyPrintableComparisonSection(
  options: ApprovalCopyPrintableComparisonOptions,
): ViewElement {
  const input = validateOptions(options);
  const skillChoices = new Map(
    approvalChoices("skill").map((choice) => [choice.setting, choice]),
  );
  const broaderChoices = new Map(
    approvalChoices(input.broaderScope).map((choice) => [
      choice.setting,
      choice,
    ]),
  );
  const subjectFor = (column: ApprovalComparisonColumn): string =>
    column === "skill"
      ? `Skill “${input.skillName}”`
      : `${input.broaderScope} “${input.broaderSubjectName}”`;
  const explanationFor = (
    column: ApprovalComparisonColumn,
    setting: ApprovalSetting,
  ): string => {
    const choice = (column === "skill" ? skillChoices : broaderChoices).get(
      setting,
    );
    return choice === undefined
      ? `Not available for ${subjectFor(column)}.`
      : `${choice.label}: ${choice.sentence}`;
  };

  const header = el(
    "tr",
    {},
    el("th", { scope: "col" }, "Setting"),
    ...input.columnOrder.map((column) =>
      el("th", { scope: "col" }, subjectFor(column)),
    ),
  );
  const rows = settings.map((setting) =>
    el(
      "tr",
      {},
      el("th", { scope: "row" }, setting),
      ...input.columnOrder.map((column) =>
        el("td", {}, explanationFor(column, setting)),
      ),
    ),
  );

  return el(
    "section",
    { "aria-labelledby": "approval-copy-comparison-heading" },
    el(
      "h2",
      { id: "approval-copy-comparison-heading" },
      "Compare approval choices",
    ),
    el(
      "p",
      {},
      "An update changes a member you already approved. A new member is a separate item that must be downloaded. The wording below shows when each choice asks again, warns, or includes new items.",
    ),
    el("table", {}, el("thead", {}, header), el("tbody", {}, ...rows)),
    el(
      "p",
      {},
      "This comparison is for reading only. It does not select a choice, save a preference, or change permissions.",
    ),
  );
}

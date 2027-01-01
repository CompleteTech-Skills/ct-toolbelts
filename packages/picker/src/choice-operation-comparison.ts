/** Read-only download and use comparison for the approval choice form. */

import type { ApprovalScope } from "../../core/src/approval-decisions.ts";
import {
  buildApprovalChoiceOperationCopy,
  type ApprovalChoiceOperationCopy,
  type ApprovalChoiceOperationCopyTarget,
} from "./approval-choice-operation-copy.ts";
import { el, type ViewElement } from "./picker-view.ts";

export type ChoiceOperationComparisonTarget =
  ApprovalChoiceOperationCopyTarget & {
    readonly scope: ApprovalScope;
  };

/** Build the existing operation scenarios for download and load together. */
export function buildChoiceOperationComparison(
  target: ChoiceOperationComparisonTarget,
): ApprovalChoiceOperationCopy {
  return buildApprovalChoiceOperationCopy({
    target,
    operations: ["download", "load"],
  });
}

/** Render current version, update, and (where valid) new member outcomes. */
export function choiceOperationComparisonView(
  target: ChoiceOperationComparisonTarget,
): ViewElement {
  const comparison = buildChoiceOperationComparison(target);
  const scenarios = comparison.rows[0]!.scenarios.filter(
    (scenario) => target.scope !== "skill" || scenario.id !== "new-member",
  );
  return el(
    "section",
    {},
    el("h2", {}, `Download versus use for ${comparison.subjectName}`),
    el(
      "p",
      {},
      "This read-only comparison explains the proposed preference. It does not download, load, save a setting, or grant permission.",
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
          el("th", { scope: "col" }, "Choice"),
          ...scenarios.map((scenario) =>
            el(
              "th",
              { scope: "col" },
              scenario.id === "existing-version"
                ? "Current version"
                : scenario.label,
            ),
          ),
        ),
      ),
      el(
        "tbody",
        {},
        ...comparison.rows.map((row) =>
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
            ...scenarios.map((visible) => {
              const scenario = row.scenarios.find(
                (entry) => entry.id === visible.id,
              )!;
              return el("td", {}, scenario.summary);
            }),
          ),
        ),
      ),
    ),
  );
}

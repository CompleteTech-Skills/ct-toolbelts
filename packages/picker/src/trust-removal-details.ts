/** Read-only details for observed versions affected by removing one trust row. */

import type { TrustRemovalObservedVersionImpact } from "./trust-removal-observed-version-impact.ts";
import {
  actionForm,
  el,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export const TRUST_INSPECT_CANCEL_ACTION = "trust-inspect-cancel";

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function operationsText(operations: readonly string[]): string {
  return operations.length === 0
    ? "no operations recorded"
    : operations.map(cleanText).join(", ");
}

export function trustRemovalDetailsView(
  preview: TrustRemovalObservedVersionImpact,
  rowKey: string,
): PickerView {
  const body: ViewNode[] = [el("h2", {}, "Observed version impact")];
  if (preview.status !== "ready") {
    body.push(el("p", {}, "This entry is no longer available to inspect."));
  } else if (
    preview.selectedRow.membership === null &&
    (JSON.parse(preview.selectedRow.key) as unknown[])[4] === false
  ) {
    body.push(
      el(
        "p",
        {},
        "This entry is invalid and gives no valid coverage. Removing it will delete its listed observed version records.",
      ),
    );
  } else if (preview.removed.length === 0) {
    body.push(
      el(
        "p",
        {},
        "No observed versions on this entry contribute valid coverage.",
      ),
    );
  } else {
    body.push(
      el("p", {}, "These observed item versions were recorded on this row:"),
    );
    body.push(
      el(
        "ul",
        {},
        ...preview.removed.map((entry) => {
          const retention =
            entry.retainedElsewhere.length === 0
              ? el("p", {}, "No other valid entry records this version.")
              : el(
                  "div",
                  {},
                  el(
                    "p",
                    {},
                    "This version is still recorded by valid entries elsewhere:",
                  ),
                  el(
                    "ul",
                    {},
                    ...entry.retainedElsewhere.map(({ location }) =>
                      el(
                        "li",
                        {},
                        `${cleanText(location.scope)} ${cleanText(location.scopeId)} — operations: ${operationsText(location.operations)}`,
                      ),
                    ),
                  ),
                );
          const approvals =
            entry.explicitApprovalsElsewhere.length === 0
              ? ""
              : el(
                  "p",
                  {},
                  `Explicit approval remains at: ${entry.explicitApprovalsElsewhere
                    .map(
                      (location) =>
                        `${cleanText(location.scope)} ${cleanText(location.scopeId)} (operations: ${operationsText(location.operations)})`,
                    )
                    .join("; ")}.`,
                );
          return el(
            "li",
            {},
            el(
              "p",
              {},
              `${cleanText(entry.itemId)} — version ${cleanText(entry.version)}; ${entry.observationCount} observation${entry.observationCount === 1 ? "" : "s"}; operations: ${operationsText(entry.location.operations)}${entry.explicitlyApproved ? "; explicitly approved here" : ""}.`,
            ),
            retention,
            approvals,
          );
        }),
      ),
    );
  }
  body.push(
    actionForm(
      TRUST_INSPECT_CANCEL_ACTION,
      { key: rowKey },
      el("button", { type: "submit" }, "Return to list"),
    ),
  );
  return {
    title: "Observed version impact",
    body,
    announcement: "Observed version impact shown. No changes made.",
  };
}

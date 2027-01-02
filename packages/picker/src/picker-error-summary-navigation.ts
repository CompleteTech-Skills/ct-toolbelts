/** Offline audit of validation summary links and their focused field feedback. */
import { checkKeyboardReadingOrder } from "./picker-keyboard-reading-order.ts";
import { pickerAccessibleNameReferenceAudit } from "./picker-accessible-name-references.ts";
import type { PickerView, ViewElement, ViewNode } from "./picker-view.ts";

export type PickerErrorSummaryProblemKind =
  | "missing-target"
  | "ambiguous-target"
  | "hidden-target"
  | "not-keyboard-focusable"
  | "missing-label"
  | "missing-associated-error"
  | "missing-error-target"
  | "hidden-associated-error"
  | "empty-associated-error";

export type PickerErrorSummaryProblem = {
  kind: PickerErrorSummaryProblemKind;
  summaryId: string | null;
  targetId: string;
  message: string;
};

export type PickerErrorSummaryControl = {
  scope: "field" | "form";
  summaryId: string | null;
  formId: string | null;
  fieldId: string | null;
  fieldLabel: string | null;
  message: string;
};

export type PickerErrorSummaryNavigationReport = {
  summariesInspected: number;
  controls: PickerErrorSummaryControl[];
  problems: PickerErrorSummaryProblem[];
  limits: readonly string[];
};

export const PICKER_ERROR_SUMMARY_NAVIGATION_LIMITS: readonly string[] = [
  "Checks static PickerView structure; it cannot verify browser focus behavior or screen-reader output.",
  "Visibility checks use hidden and aria-hidden attributes; external CSS visibility is not available in PickerView.",
  "Associated error readability is inferred from a visible non-empty referenced error node, not tested with assistive technology.",
  "This is a targeted structural check and does not claim full WCAG conformance.",
];

type Located = {
  node: ViewElement;
  ancestors: readonly ViewElement[];
  form: ViewElement | null;
};

function attr(node: ViewElement, name: string): string | undefined {
  const entry = Object.entries(node.attrs).find(
    ([key]) => key.toLowerCase() === name,
  );
  if (entry === undefined) return undefined;
  return typeof entry[1] === "string" ? entry[1] : "";
}

function hasAttr(node: ViewElement, name: string): boolean {
  return Object.keys(node.attrs).some((key) => key.toLowerCase() === name);
}

function hidden(item: Located): boolean {
  return [item.node, ...item.ancestors].some(
    (node) =>
      hasAttr(node, "hidden") ||
      (attr(node, "aria-hidden") ?? "").trim().toLowerCase() === "true",
  );
}

function text(nodes: readonly ViewNode[]): string {
  return nodes
    .map((node) => (typeof node === "string" ? node : text(node.children)))
    .join("")
    .replace(/\s+/g, " ")
    .trim();
}

function ids(value: string | undefined): string[] {
  return value?.trim().split(/\s+/).filter(Boolean) ?? [];
}

function errorMarked(node: ViewElement): boolean {
  const classes = (attr(node, "class") ?? "").toLowerCase().split(/\s+/);
  return (
    classes.includes("error") ||
    (attr(node, "role") ?? "").toLowerCase() === "alert" ||
    (attr(node, "aria-live") ?? "").toLowerCase() === "assertive"
  );
}

function collect(
  nodes: readonly ViewNode[],
  ancestors: readonly ViewElement[] = [],
  form: ViewElement | null = null,
  out: Located[] = [],
): Located[] {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    const tag = node.tag.toLowerCase();
    const currentForm = tag === "form" ? node : form;
    out.push({ node, ancestors, form: currentForm });
    collect(node.children, [...ancestors, node], currentForm, out);
  }
  return out;
}

function summaryNode(item: Located): boolean {
  const classNames = (attr(item.node, "class") ?? "")
    .toLowerCase()
    .split(/\s+/);
  return (
    classNames.includes("error-summary") ||
    (attr(item.node, "role") ?? "").toLowerCase() === "alert"
  );
}

function addProblem(
  problems: PickerErrorSummaryProblem[],
  kind: PickerErrorSummaryProblemKind,
  summaryId: string | null,
  targetId: string,
  message: string,
): void {
  problems.push({ kind, summaryId, targetId, message });
}

/**
 * Check summary links against visible keyboard controls and their associated
 * error text. Unlinked error paragraphs inside a summary are returned as
 * form-level controls because they have no single field destination.
 */
export function auditPickerErrorSummaryNavigation(
  view: PickerView,
): PickerErrorSummaryNavigationReport {
  const elements = collect(view.body);
  const byId = new Map<string, Located[]>();
  for (const item of elements) {
    const id = attr(item.node, "id");
    if (id) byId.set(id, [...(byId.get(id) ?? []), item]);
  }
  const keyboardById = new Map(
    checkKeyboardReadingOrder(view).keyboardOrder.flatMap((control) =>
      control.id === null ? [] : [[control.id, control] as const],
    ),
  );
  const accessibleNames = pickerAccessibleNameReferenceAudit(view.body);
  const summaries = elements.filter(summaryNode);
  const controls: PickerErrorSummaryControl[] = [];
  const problems: PickerErrorSummaryProblem[] = [];

  for (const summary of summaries) {
    const summaryId = attr(summary.node, "id") ?? null;
    const descendants = elements.filter((item) =>
      item.ancestors.includes(summary.node),
    );
    const links = descendants.filter(
      (item) =>
        item.node.tag.toLowerCase() === "a" &&
        attr(item.node, "href")?.startsWith("#"),
    );
    for (const link of links) {
      const targetId = attr(link.node, "href")!.slice(1);
      const matches = byId.get(targetId) ?? [];
      const summaryText = text(link.node.children);
      if (matches.length === 0) {
        addProblem(
          problems,
          "missing-target",
          summaryId,
          targetId,
          `Error summary link “${summaryText}” points to missing field “${targetId}”. Add a matching visible field or correct the link.`,
        );
        continue;
      }
      if (matches.length > 1) {
        addProblem(
          problems,
          "ambiguous-target",
          summaryId,
          targetId,
          `Error summary link “${summaryText}” matches ${matches.length} elements with id “${targetId}”. Give the intended field a unique id.`,
        );
        continue;
      }
      const target = matches[0]!;
      if (hidden(target)) {
        addProblem(
          problems,
          "hidden-target",
          summaryId,
          targetId,
          `Error summary link “${summaryText}” points to hidden field “${targetId}”. Link to the visible control or show the field.`,
        );
        continue;
      }
      const tag = target.node.tag.toLowerCase();
      if (
        !new Set(["input", "select", "textarea"]).has(tag) ||
        !keyboardById.has(targetId)
      ) {
        addProblem(
          problems,
          "not-keyboard-focusable",
          summaryId,
          targetId,
          `Error summary link “${summaryText}” does not point to a keyboard-focusable form control. Link to a visible input, select, or textarea.`,
        );
        continue;
      }
      const keyboardControl = keyboardById.get(targetId)!;
      const explicitLabelledBy = attr(target.node, "aria-labelledby");
      const accessibleName =
        explicitLabelledBy === undefined
          ? keyboardControl.label
          : (accessibleNames.names.find(
              (entry) => entry.control === `${tag}#${targetId}`,
            )?.name ?? "");
      if (
        !accessibleName.trim() ||
        accessibleName === tag ||
        accessibleName === targetId
      ) {
        addProblem(
          problems,
          "missing-label",
          summaryId,
          targetId,
          `Field “${targetId}” reached from the error summary needs a useful accessible label.`,
        );
        continue;
      }
      const errorReferences = [
        ...ids(attr(target.node, "aria-errormessage")),
        ...ids(attr(target.node, "aria-describedby")),
      ];
      let associatedError: Located | undefined;
      let associationProblem: PickerErrorSummaryProblemKind | undefined;
      for (const errorId of errorReferences) {
        const errorMatches = byId.get(errorId) ?? [];
        if (errorMatches.length === 0) {
          associationProblem = "missing-error-target";
          continue;
        }
        const candidate = errorMatches[0]!;
        if (hidden(candidate)) {
          associationProblem = "hidden-associated-error";
          continue;
        }
        if (!text(candidate.node.children)) {
          associationProblem = "empty-associated-error";
          continue;
        }
        if (errorMarked(candidate.node)) {
          associatedError = candidate;
          break;
        }
      }
      if (associatedError === undefined) {
        const label = accessibleName;
        const kind = associationProblem ?? "missing-associated-error";
        const recommendation =
          kind === "missing-error-target"
            ? "Point aria-describedby or aria-errormessage at an existing error node."
            : kind === "hidden-associated-error"
              ? "Make the associated error visible when the field is invalid."
              : kind === "empty-associated-error"
                ? "Add readable text to the associated error node."
                : "Associate a visible error node using aria-describedby or aria-errormessage.";
        addProblem(
          problems,
          kind,
          summaryId,
          targetId,
          `Field “${label}” has no readable associated validation error. ${recommendation}`,
        );
        continue;
      }
      controls.push({
        scope: "field",
        summaryId,
        formId: target.form ? (attr(target.form, "id") ?? null) : null,
        fieldId: targetId,
        fieldLabel: accessibleName,
        message: summaryText,
      });
    }

    for (const item of descendants) {
      if (
        item.node.tag.toLowerCase() !== "p" ||
        !errorMarked(item.node) ||
        hidden(item) ||
        text(item.node.children) === ""
      )
        continue;
      if (links.some((link) => link.ancestors.includes(item.node))) continue;
      controls.push({
        scope: "form",
        summaryId,
        formId: summary.form ? (attr(summary.form, "id") ?? null) : null,
        fieldId: null,
        fieldLabel: null,
        message: text(item.node.children),
      });
    }
  }
  return {
    summariesInspected: summaries.length,
    controls,
    problems,
    limits: PICKER_ERROR_SUMMARY_NAVIGATION_LIMITS,
  };
}

import type { PickerView, ViewElement, ViewNode } from "./picker-view.ts";

export type PickerExplicitActionAudit = {
  label: string;
  disabled: boolean;
  bypassesValidation: boolean;
};

export type PickerEnterAudit = {
  submits: boolean;
  action: string | null;
  reason:
    | "default-action"
    | "no-submit-button"
    | "disabled-default"
    | "multiple-text-fields"
    | "required-field";
};

export type PickerImplicitSubmitAudit = {
  formIndex: number;
  defaultAction: string | null;
  defaultDisabled: boolean;
  textFields: number;
  enter: PickerEnterAudit;
  explicitActions: readonly PickerExplicitActionAudit[];
};

type IndexedElement = {
  node: ViewElement;
  formIndex: number | null;
  order: number;
};

const blockingInputTypes = new Set([
  "text",
  "search",
  "url",
  "tel",
  "email",
  "password",
  "date",
  "month",
  "week",
  "time",
  "datetime-local",
  "number",
]);

function isElement(node: ViewNode): node is ViewElement {
  return typeof node !== "string";
}

function textContent(node: ViewNode): string {
  if (typeof node === "string") return node;
  return node.children.map(textContent).join("");
}

function attribute(node: ViewElement, name: string): string | true | undefined {
  const found = Object.entries(node.attrs).find(
    ([key]) => key.toLowerCase() === name,
  );
  return found?.[1];
}

function isTrue(node: ViewElement, name: string): boolean {
  return attribute(node, name) === true;
}

function hasAttribute(node: ViewElement, name: string): boolean {
  return attribute(node, name) !== undefined;
}

function requiredIsMissing(
  node: ViewElement,
  controls: readonly IndexedElement[],
): boolean {
  const tag = node.tag.toLowerCase();
  if (tag === "input") {
    const type = attribute(node, "type");
    if (typeof type === "string" && type.toLowerCase() === "radio") {
      const name = attribute(node, "name");
      if (typeof name !== "string" || name.length === 0) {
        return !isTrue(node, "checked");
      }
      return !controls.some(({ node: candidate }) => {
        const candidateType = attribute(candidate, "type");
        return (
          candidate.tag.toLowerCase() === "input" &&
          typeof candidateType === "string" &&
          candidateType.toLowerCase() === "radio" &&
          attribute(candidate, "name") === name &&
          isTrue(candidate, "checked")
        );
      });
    }
    if (typeof type === "string" && type.toLowerCase() === "checkbox") {
      return !isTrue(node, "checked");
    }
    const value = attribute(node, "value");
    return typeof value !== "string" || value.trim().length === 0;
  }
  if (tag === "textarea") return textContent(node).trim().length === 0;
  if (tag === "select") {
    return !node.children.some(
      (child) =>
        isElement(child) &&
        child.tag.toLowerCase() === "option" &&
        isTrue(child, "selected"),
    );
  }
  return false;
}

function elementLabel(node: ViewElement): string {
  const value = attribute(node, "value");
  if (
    node.tag.toLowerCase() === "input" &&
    typeof value === "string" &&
    value.length > 0
  ) {
    return value;
  }
  const label = textContent(node).replace(/\s+/g, " ").trim();
  if (label.length > 0) return label;
  if (typeof value === "string" && value.length > 0) return value;
  return "Unlabelled action";
}

/**
 * Audits the picker tree's form submission structure without running a browser.
 * This reports the first associated submit control in tree order, required
 * controls, disabled defaults, and formnovalidate actions. It does not model
 * browser-specific form ownership edge cases, custom validity, or dynamic DOM
 * state beyond attributes present in the supplied ViewNode tree.
 */
export function auditPickerImplicitSubmit(
  view: PickerView,
): PickerImplicitSubmitAudit[] {
  const elements: IndexedElement[] = [];
  const formIds: number[] = [];
  let order = 0;

  function visit(nodes: readonly ViewNode[], activeForm: number | null): void {
    for (const node of nodes) {
      if (!isElement(node)) continue;
      const elementOrder = order++;
      const tag = node.tag.toLowerCase();
      let owner = activeForm;
      if (tag === "form") {
        owner = formIds.length;
        formIds.push(owner);
      }
      elements.push({ node, formIndex: owner, order: elementOrder });
      visit(node.children, tag === "form" ? owner : activeForm);
    }
  }
  visit(view.body, null);

  const ids = new Map<string, number>();
  for (const item of elements) {
    if (item.node.tag.toLowerCase() !== "form") continue;
    const id = attribute(item.node, "id");
    if (typeof id === "string" && !ids.has(id)) ids.set(id, item.formIndex!);
  }

  const ownedBy = (item: IndexedElement): number | null => {
    const explicit = attribute(item.node, "form");
    if (typeof explicit === "string") return ids.get(explicit) ?? null;
    return item.formIndex;
  };

  return formIds.map((formIndex) => {
    const controls = elements
      .filter(
        (item) =>
          item.node.tag.toLowerCase() !== "form" && ownedBy(item) === formIndex,
      )
      .sort((left, right) => left.order - right.order);
    const submitters = controls.filter(({ node }) => {
      const tag = node.tag.toLowerCase();
      if (tag === "button") {
        const type = attribute(node, "type");
        return (
          type === undefined || type === true || type.toLowerCase() === "submit"
        );
      }
      if (tag === "input") {
        const type = attribute(node, "type");
        return (
          typeof type === "string" &&
          ["submit", "image"].includes(type.toLowerCase())
        );
      }
      return false;
    });
    const first = submitters[0]?.node;
    const defaultAction = first ? elementLabel(first) : null;
    const defaultDisabled = first ? isTrue(first, "disabled") : false;
    const textFields = controls.filter(({ node }) => {
      if (node.tag.toLowerCase() !== "input" || isTrue(node, "disabled"))
        return false;
      const type = attribute(node, "type");
      return (
        typeof type === "string" && blockingInputTypes.has(type.toLowerCase())
      );
    });
    const requiredInvalid = controls.some(
      ({ node }) =>
        hasAttribute(node, "required") &&
        !isTrue(node, "disabled") &&
        requiredIsMissing(node, controls),
    );
    const multipleTextFields = textFields.length > 1;
    const bypassesValidation = first ? isTrue(first, "formnovalidate") : false;

    let enter: PickerEnterAudit;
    if (!first && multipleTextFields) {
      enter = {
        submits: false,
        action: defaultAction,
        reason: "multiple-text-fields",
      };
    } else if (first && defaultDisabled) {
      enter = {
        submits: false,
        action: defaultAction,
        reason: "disabled-default",
      };
    } else if (requiredInvalid && !bypassesValidation) {
      enter = {
        submits: false,
        action: defaultAction,
        reason: "required-field",
      };
    } else {
      enter = {
        submits: true,
        action: defaultAction,
        reason: first ? "default-action" : "no-submit-button",
      };
    }

    return {
      formIndex,
      defaultAction,
      defaultDisabled,
      textFields: textFields.length,
      enter,
      explicitActions: submitters.map(({ node }) => ({
        label: elementLabel(node),
        disabled: isTrue(node, "disabled"),
        bypassesValidation: isTrue(node, "formnovalidate"),
      })),
    };
  });
}

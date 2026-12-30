/**
 * Offline structural audit for error feedback associations on picker forms.
 *
 * Inspects `PickerView` element trees without browser automation, DOM APIs,
 * or shared rendering helpers. It checks whether invalid form controls have
 * a label, description, or explicit error association pointing to a present,
 * visible, non-empty message that is specific to the affected field.
 *
 * Privacy guarantee: this module never reads or reports entered control
 * values (`value` attributes or textarea/select contents). Only structural
 * field identifiers (form index/id, field index/tag/id/name, and sanitized
 * label text) are included in reports.
 *
 * Limits of these structural checks (also exported as `FORM_ERROR_AUDIT_LIMITS`):
 * - Cannot inspect CSS-based visibility (`display: none`, `visibility: hidden`,
 *   opacity, clipping, or off-screen positioning) from external stylesheets.
 * - Cannot verify live screen-reader announcements, focus movement, timing, or
 *   ARIA live-region politeness in actual assistive technologies.
 * - Cannot confirm that prose accurately describes the validation failure or
 *   how a person can fix it; specificity checks are structural (uniqueness of
 *   referenced message IDs and presence of error/alert markers).
 * - Cannot test browser-native constraint validation UI (`required`, `min`,
 *   `max`, `pattern`) because those bubbles are rendered outside `PickerView`.
 * - Does not parse rendered HTML strings or mutate the inspected view tree.
 */
import type { PickerView, ViewElement, ViewNode } from "./picker-view.ts";

export const FORM_ERROR_AUDIT_LIMITS: readonly string[] = [
  "Structural checks cannot detect CSS-based hiding from external stylesheets.",
  "Cannot verify live screen-reader announcements, focus placement, or browser behavior.",
  "Specificity is checked structurally (non-shared message targets and error markers), not semantically.",
  "Browser-native validation bubbles are outside PickerView and are not audited.",
  "Only PickerView element trees are inspected; rendered HTML strings are not parsed.",
];

export type FormErrorProblemKind =
  | "missing-error-association"
  | "missing-error-target"
  | "hidden-error-message"
  | "empty-error-message"
  | "unspecific-error-message";

export type FormErrorAssociationKind =
  | "label"
  | "aria-describedby"
  | "aria-errormessage"
  | "aria-labelledby"
  | "none";

export type FormErrorFieldDescriptor = {
  formIndex: number;
  formId: string | null;
  fieldIndex: number;
  tag: string;
  id: string | null;
  name: string | null;
  label: string | null;
};

export type FormErrorProblem = {
  kind: FormErrorProblemKind;
  field: FormErrorFieldDescriptor;
  association: FormErrorAssociationKind;
  targetId: string | null;
  message: string;
};

export type InvalidFieldSelector = {
  formIndex?: number;
  formId?: string;
  id?: string;
  name?: string;
};

export type FormErrorAuditOptions = {
  invalidFieldIds?: readonly string[];
  invalidFieldNames?: readonly string[];
  invalidFields?: readonly InvalidFieldSelector[];
  /**
   * When true (default) and no fields are marked with `aria-invalid` or
   * explicit selectors, infer candidate controls from forms when visible
   * error elements exist in the view.
   */
  inferInvalidFieldsFromView?: boolean;
};

export type FormErrorAuditReport = {
  formsInspected: number;
  invalidFieldsInspected: number;
  problems: FormErrorProblem[];
  limits: readonly string[];
};

type IndexedElement = {
  node: ViewElement;
  tag: string;
  ancestors: readonly ViewElement[];
  form: ViewElement | null;
};

function attr(node: ViewElement, name: string): string | undefined {
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(node.attrs)) {
    if (key.toLowerCase() === lower) {
      return typeof value === "string" ? value : "";
    }
  }
  return undefined;
}

function hasAttr(node: ViewElement, name: string): boolean {
  const lower = name.toLowerCase();
  return Object.keys(node.attrs).some((key) => key.toLowerCase() === lower);
}

function classTokens(node: ViewElement): string[] {
  const raw = attr(node, "class");
  if (raw === undefined) return [];
  return raw.trim().toLowerCase().split(/\s+/).filter(Boolean);
}

function idTokens(value: string | undefined): string[] {
  if (value === undefined) return [];
  return value.trim().split(/\s+/).filter(Boolean);
}

function isHiddenNode(
  node: ViewElement,
  ancestors: readonly ViewElement[],
): boolean {
  const check = (candidate: ViewElement): boolean => {
    if (hasAttr(candidate, "hidden")) return true;
    const ariaHidden = attr(candidate, "aria-hidden");
    if (
      ariaHidden !== undefined &&
      ariaHidden.trim().toLowerCase() === "true"
    ) {
      return true;
    }
    return false;
  };
  return check(node) || ancestors.some(check);
}

function isEditableControl(node: ViewElement, tag: string): boolean {
  if (tag === "select" || tag === "textarea") return true;
  if (tag !== "input") return false;
  const type = (attr(node, "type") ?? "text").trim().toLowerCase();
  return (
    type !== "hidden" &&
    type !== "submit" &&
    type !== "button" &&
    type !== "reset" &&
    type !== "image"
  );
}

function isInvalidByAria(node: ViewElement): boolean {
  if (!hasAttr(node, "aria-invalid")) return false;
  const raw = attr(node, "aria-invalid");
  if (raw === undefined || raw === "") return true;
  return raw.trim().toLowerCase() !== "false";
}

function hasErrorMarker(node: ViewElement): boolean {
  if (classTokens(node).includes("error")) return true;
  const role = (attr(node, "role") ?? "").trim().toLowerCase();
  if (role === "alert") return true;
  const ariaLive = (attr(node, "aria-live") ?? "").trim().toLowerCase();
  if (ariaLive === "assertive") return true;
  return false;
}

function textWithoutControlValues(nodes: readonly ViewNode[]): string {
  const parts: string[] = [];
  for (const node of nodes) {
    if (typeof node === "string") {
      parts.push(node);
      continue;
    }
    const tag = node.tag.toLowerCase();
    // Never descend into form controls so entered textarea/select text is excluded.
    if (tag === "input" || tag === "textarea" || tag === "select") continue;
    if (hasAttr(node, "hidden")) continue;
    const ariaHidden = attr(node, "aria-hidden");
    if (
      ariaHidden !== undefined &&
      ariaHidden.trim().toLowerCase() === "true"
    ) {
      continue;
    }
    parts.push(textWithoutControlValues(node.children));
  }
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

function visibleTextOf(
  node: ViewElement,
  ancestors: readonly ViewElement[],
): string {
  if (isHiddenNode(node, ancestors)) return "";
  return textWithoutControlValues(node.children);
}

function collectElements(
  nodes: readonly ViewNode[],
  ancestors: readonly ViewElement[] = [],
  currentForm: ViewElement | null = null,
  out: IndexedElement[] = [],
): IndexedElement[] {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    const tag = node.tag.toLowerCase();
    const form = tag === "form" ? node : currentForm;
    out.push({ node, tag, ancestors, form });
    collectElements(node.children, [...ancestors, node], form, out);
  }
  return out;
}

function matchingLabels(
  field: IndexedElement,
  elements: readonly IndexedElement[],
): IndexedElement[] {
  const id = attr(field.node, "id");
  const result: IndexedElement[] = [];

  for (const ancestor of field.ancestors) {
    if (ancestor.tag.toLowerCase() !== "label") continue;
    const target = attr(ancestor, "for");
    if (target === undefined || (id !== undefined && target === id)) {
      const entry = elements.find((item) => item.node === ancestor);
      if (entry !== undefined) result.push(entry);
    }
  }

  if (id !== undefined) {
    for (const candidate of elements) {
      if (candidate.tag !== "label") continue;
      if (attr(candidate.node, "for") !== id) continue;
      if (!result.includes(candidate)) result.push(candidate);
    }
  }

  return result;
}

function fieldLabelText(
  field: IndexedElement,
  elements: readonly IndexedElement[],
): string | null {
  const labels = matchingLabels(field, elements);
  for (const label of labels) {
    const text = visibleTextOf(label.node, label.ancestors);
    if (text !== "") return text;
  }
  const ariaLabel = attr(field.node, "aria-label")?.trim();
  if (ariaLabel) return ariaLabel;
  return null;
}

function fieldNameForMessage(field: FormErrorFieldDescriptor): string {
  if (field.id !== null) return `"${field.id}"`;
  if (field.name !== null) return `"${field.name}"`;
  if (field.label !== null) return `"${field.label}"`;
  return `${field.tag} #${field.fieldIndex} in form #${field.formIndex}`;
}

function selectorMatches(
  selector: InvalidFieldSelector,
  formIndex: number,
  formId: string | null,
  fieldId: string | null,
  fieldName: string | null,
): boolean {
  if (
    selector.formIndex === undefined &&
    selector.formId === undefined &&
    selector.id === undefined &&
    selector.name === undefined
  ) {
    return false;
  }
  if (selector.formIndex !== undefined && selector.formIndex !== formIndex) {
    return false;
  }
  if (selector.formId !== undefined && selector.formId !== formId) {
    return false;
  }
  if (selector.id !== undefined && selector.id !== fieldId) {
    return false;
  }
  if (selector.name !== undefined && selector.name !== fieldName) {
    return false;
  }
  return true;
}

function containsErrorChild(
  node: ViewElement,
  ancestors: readonly ViewElement[],
): { found: boolean; visible: boolean; text: string } {
  let found = false;
  let visible = false;
  const texts: string[] = [];

  const visit = (current: ViewElement, path: readonly ViewElement[]): void => {
    const hidden = isHiddenNode(current, path);
    if (hasErrorMarker(current)) {
      found = true;
      if (!hidden) {
        const text = textWithoutControlValues(current.children);
        if (text !== "") {
          visible = true;
          texts.push(text);
        }
      }
      return;
    }
    const nextPath = [...path, current];
    for (const child of current.children) {
      if (typeof child !== "string") {
        visit(child, nextPath);
      }
    }
  };

  visit(node, ancestors);
  return { found, visible, text: texts.join(" ") };
}

function isErrorLikeTarget(
  target: IndexedElement,
  association: "aria-errormessage" | "aria-describedby" | "aria-labelledby",
): boolean {
  if (association === "aria-errormessage") return true;
  if (hasErrorMarker(target.node)) return true;
  return containsErrorChild(target.node, target.ancestors).found;
}

function isExplicitlyNamedErrorText(text: string): boolean {
  return /\b(error|invalid|required|must\s+be|enter\s+a\s+|cannot\s+be)\b/i.test(
    text,
  );
}

export function auditPickerFormErrors(
  view: PickerView,
  options: FormErrorAuditOptions = {},
): FormErrorAuditReport {
  const elements = collectElements(view.body);
  const forms = elements.filter((item) => item.tag === "form");
  const formIndexMap = new Map<ViewElement, number>();
  forms.forEach((form, index) => formIndexMap.set(form.node, index));

  // Build id lookup preserving first element per id.
  const byId = new Map<string, IndexedElement>();
  for (const item of elements) {
    const id = attr(item.node, "id");
    if (id !== undefined && id !== "" && !byId.has(id)) {
      byId.set(id, item);
    }
  }

  // Count how many editable controls reference each target id.
  const referenceCounts = new Map<string, number>();
  const controls = elements.filter(
    (item) => item.form !== null && isEditableControl(item.node, item.tag),
  );
  for (const control of controls) {
    const seenForControl = new Set<string>();
    for (const attrName of [
      "aria-errormessage",
      "aria-describedby",
      "aria-labelledby",
    ]) {
      for (const targetId of idTokens(attr(control.node, attrName))) {
        if (seenForControl.has(targetId)) continue;
        seenForControl.add(targetId);
        referenceCounts.set(targetId, (referenceCounts.get(targetId) ?? 0) + 1);
      }
    }
  }

  const invalidIds = new Set(options.invalidFieldIds ?? []);
  const invalidNames = new Set(options.invalidFieldNames ?? []);
  const invalidSelectors = options.invalidFields ?? [];

  type CandidateField = {
    item: IndexedElement;
    descriptor: FormErrorFieldDescriptor;
  };

  const controlCountByForm = new Map<ViewElement, number>();
  const allCandidates: CandidateField[] = controls.map((item) => {
    const formNode = item.form!;
    const formIndex = formIndexMap.get(formNode) ?? 0;
    const formId = attr(formNode, "id") ?? null;
    const fieldIndex = controlCountByForm.get(formNode) ?? 0;
    controlCountByForm.set(formNode, fieldIndex + 1);
    const id = attr(item.node, "id") ?? null;
    const name = attr(item.node, "name") ?? null;
    const label = fieldLabelText(item, elements);
    return {
      item,
      descriptor: {
        formIndex,
        formId,
        fieldIndex,
        tag: item.tag,
        id,
        name,
        label,
      },
    };
  });

  const explicitInvalid = allCandidates.filter(({ item, descriptor }) => {
    if (isInvalidByAria(item.node)) return true;
    if (descriptor.id !== null && invalidIds.has(descriptor.id)) return true;
    if (descriptor.name !== null && invalidNames.has(descriptor.name)) {
      return true;
    }
    return invalidSelectors.some((selector) =>
      selectorMatches(
        selector,
        descriptor.formIndex,
        descriptor.formId,
        descriptor.id,
        descriptor.name,
      ),
    );
  });

  let invalidFields = explicitInvalid;
  const shouldInfer = options.inferInvalidFieldsFromView !== false;
  if (invalidFields.length === 0 && shouldInfer) {
    const visibleErrors = elements.filter(
      (item) =>
        hasErrorMarker(item.node) &&
        !isHiddenNode(item.node, item.ancestors) &&
        textWithoutControlValues(item.node.children) !== "",
    );
    if (visibleErrors.length > 0) {
      const formsWithErrors = new Set(
        visibleErrors
          .map((item) => item.form)
          .filter((form): form is ViewElement => form !== null),
      );
      invalidFields =
        formsWithErrors.size > 0
          ? allCandidates.filter(
              ({ item }) =>
                item.form !== null && formsWithErrors.has(item.form),
            )
          : allCandidates;
    }
  }

  const problems: FormErrorProblem[] = [];

  for (const { item, descriptor } of invalidFields) {
    const fieldDisplay = fieldNameForMessage(descriptor);
    let hasValidSpecificError = false;
    const hardIssues: FormErrorProblem[] = [];
    const sharedHelpIssues: FormErrorProblem[] = [];

    const associations: Array<
      "aria-errormessage" | "aria-describedby" | "aria-labelledby"
    > = ["aria-errormessage", "aria-describedby", "aria-labelledby"];

    for (const association of associations) {
      const targets = idTokens(attr(item.node, association));
      for (const targetId of targets) {
        const target = byId.get(targetId);
        if (target === undefined) {
          hardIssues.push({
            kind: "missing-error-target",
            field: descriptor,
            association,
            targetId,
            message: `Field ${fieldDisplay} references missing ${association} target "${targetId}".`,
          });
          continue;
        }

        if (isHiddenNode(target.node, target.ancestors)) {
          hardIssues.push({
            kind: "hidden-error-message",
            field: descriptor,
            association,
            targetId,
            message: `Field ${fieldDisplay} references hidden ${association} target "${targetId}".`,
          });
          continue;
        }

        const text = visibleTextOf(target.node, target.ancestors);
        if (text === "") {
          hardIssues.push({
            kind: "empty-error-message",
            field: descriptor,
            association,
            targetId,
            message: `Field ${fieldDisplay} references empty ${association} target "${targetId}".`,
          });
          continue;
        }

        const sharedCount = referenceCounts.get(targetId) ?? 0;
        const looksLikeError =
          isErrorLikeTarget(target, association) ||
          (association === "aria-describedby" &&
            isExplicitlyNamedErrorText(text));

        if (sharedCount > 1) {
          const problem: FormErrorProblem = {
            kind: "unspecific-error-message",
            field: descriptor,
            association,
            targetId,
            message: `Field ${fieldDisplay} shares ${association} target "${targetId}" with other fields instead of a field-specific error message.`,
          };
          if (looksLikeError) {
            hardIssues.push(problem);
          } else {
            sharedHelpIssues.push(problem);
          }
          continue;
        }

        if (looksLikeError) {
          hasValidSpecificError = true;
        }
      }
    }

    // Check associated labels for inline visible error feedback.
    const labels = matchingLabels(item, elements);
    for (const label of labels) {
      const errorChild = containsErrorChild(label.node, label.ancestors);
      if (errorChild.found && !errorChild.visible) {
        const labelId = attr(label.node, "id") ?? null;
        hardIssues.push({
          kind: "hidden-error-message",
          field: descriptor,
          association: "label",
          targetId: labelId,
          message: `Field ${fieldDisplay} has a hidden or empty error message inside its label.`,
        });
      } else if (errorChild.visible) {
        hasValidSpecificError = true;
      }
    }

    problems.push(...hardIssues);
    if (!hasValidSpecificError) {
      if (sharedHelpIssues.length > 0) {
        problems.push(...sharedHelpIssues);
      } else if (hardIssues.length === 0) {
        problems.push({
          kind: "missing-error-association",
          field: descriptor,
          association: "none",
          targetId: null,
          message: `Invalid field ${fieldDisplay} has no visible, field-specific error message linked via label, aria-describedby, or aria-errormessage.`,
        });
      }
    }
  }

  return {
    formsInspected: forms.length,
    invalidFieldsInspected: invalidFields.length,
    problems,
    limits: FORM_ERROR_AUDIT_LIMITS,
  };
}

export function findFormErrorProblems(
  view: PickerView,
  options: FormErrorAuditOptions = {},
): FormErrorProblem[] {
  return auditPickerFormErrors(view, options).problems;
}

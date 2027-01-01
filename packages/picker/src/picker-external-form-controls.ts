import type { PickerView, ViewElement, ViewNode } from "./picker-view.ts";

export type ExternalFormControlProblemKind =
  "missing-target" | "duplicate-target" | "non-form-target";

export type ExternalFormControlProblem = {
  readonly kind: ExternalFormControlProblemKind;
  readonly controlTag: string;
  readonly controlId: string | null;
  readonly controlName: string | null;
  readonly targetId: string;
  readonly targetTags: readonly string[];
  readonly message: string;
};

export type ExternalFormControlAssociation = {
  readonly controlTag: string;
  readonly controlId: string | null;
  readonly controlName: string | null;
  readonly controlType: string | null;
  readonly controlValue: string | null;
  readonly targetId: string;
  readonly external: boolean;
};

export type ExternalFormControlAudit = {
  readonly associations: readonly ExternalFormControlAssociation[];
  readonly problems: readonly ExternalFormControlProblem[];
};

export type FormControlOwnership = ExternalFormControlAudit & {
  readonly owners: ReadonlyMap<ViewElement, ViewElement | null>;
};

type IndexedElement = {
  readonly node: ViewElement;
  readonly tag: string;
  readonly enclosingForm: ViewElement | null;
};

function findAttribute(
  node: ViewElement,
  name: string,
): readonly [string, string | true] | undefined {
  return Object.entries(node.attrs).find(([key]) => key.toLowerCase() === name);
}

function stringAttribute(node: ViewElement, name: string): string | null {
  const entry = findAttribute(node, name);
  return entry && typeof entry[1] === "string" ? entry[1] : null;
}

function describeControl(
  tag: string,
  id: string | null,
  name: string | null,
): string {
  if (id !== null && id.length > 0) return `<${tag} id="${id}">`;
  if (name !== null && name.length > 0) return `<${tag} name="${name}">`;
  return `<${tag}>`;
}

function collectElements(nodes: readonly ViewNode[]): IndexedElement[] {
  const collected: IndexedElement[] = [];

  function visit(
    current: readonly ViewNode[],
    enclosingForm: ViewElement | null,
  ): void {
    for (const node of current) {
      if (typeof node === "string") continue;
      const tag = node.tag.toLowerCase();
      collected.push({ node, tag, enclosingForm });
      visit(node.children, tag === "form" ? node : enclosingForm);
    }
  }

  visit(nodes, null);
  return collected;
}

function analyzeFormControls(view: PickerView): FormControlOwnership {
  const elements = collectElements(view.body);
  const elementsById = new Map<string, IndexedElement[]>();

  for (const item of elements) {
    const id = stringAttribute(item.node, "id");
    if (id === null || id.length === 0) continue;
    const list = elementsById.get(id);
    if (list) {
      list.push(item);
    } else {
      elementsById.set(id, [item]);
    }
  }

  const associations: ExternalFormControlAssociation[] = [];
  const problems: ExternalFormControlProblem[] = [];
  const owners = new Map<ViewElement, ViewElement | null>();

  for (const item of elements) {
    const formAttr = findAttribute(item.node, "form");
    if (!formAttr) {
      owners.set(item.node, item.enclosingForm);
      continue;
    }

    const targetId = typeof formAttr[1] === "string" ? formAttr[1] : "";
    const controlId = stringAttribute(item.node, "id");
    const controlName = stringAttribute(item.node, "name");
    const controlType = stringAttribute(item.node, "type");
    const controlValue = stringAttribute(item.node, "value");
    const controlLabel = describeControl(item.tag, controlId, controlName);

    const targets =
      targetId.length > 0 ? (elementsById.get(targetId) ?? []) : [];
    const singleFormTarget =
      targets.length === 1 && targets[0]!.tag === "form"
        ? targets[0]!.node
        : null;

    owners.set(item.node, singleFormTarget);

    associations.push({
      controlTag: item.tag,
      controlId,
      controlName,
      controlType,
      controlValue,
      targetId,
      external:
        singleFormTarget === null || item.enclosingForm !== singleFormTarget,
    });

    if (targets.length === 0) {
      const targetDescription =
        targetId.length > 0 ? `"${targetId}"` : "(empty)";
      problems.push({
        kind: "missing-target",
        controlTag: item.tag,
        controlId,
        controlName,
        targetId,
        targetTags: [],
        message: `${controlLabel} references missing form target ${targetDescription}.`,
      });
    } else if (targets.length > 1) {
      const targetTags = targets.map((target) => target.tag);
      problems.push({
        kind: "duplicate-target",
        controlTag: item.tag,
        controlId,
        controlName,
        targetId,
        targetTags,
        message: `${controlLabel} references duplicate target ID "${targetId}" shared by ${targets.length} elements (${targetTags.join(", ")}).`,
      });
    } else if (targets[0]!.tag !== "form") {
      const targetTag = targets[0]!.tag;
      problems.push({
        kind: "non-form-target",
        controlTag: item.tag,
        controlId,
        controlName,
        targetId,
        targetTags: [targetTag],
        message: `${controlLabel} references target ID "${targetId}" on a <${targetTag}> element, not a <form>.`,
      });
    }
  }

  return { associations, problems, owners };
}

/**
 * Resolves effective form ownership for every element in a picker ViewNode tree
 * using the same explicit `form` attribute checks as
 * {@link inspectExternalFormControls}.
 *
 * Elements without a `form` attribute inherit their nearest enclosing `<form>`
 * ancestor (or `null`). Elements with an explicit `form` attribute resolve to
 * that unique `<form>` target, or `null` when the target is missing, duplicate,
 * or not a `<form>`.
 */
export function resolveFormControlOwnership(
  view: PickerView,
): FormControlOwnership {
  return analyzeFormControls(view);
}

/**
 * Inspects explicit `form` attribute references across a picker ViewNode tree
 * without a browser or running server. Reports missing target IDs, duplicate
 * target IDs, and target IDs that resolve to non-form elements.
 *
 * This checker stays intentionally separate from the shared accessibility
 * checker and does not evaluate live DOM state or browser-specific form
 * ownership edge cases.
 */
export function inspectExternalFormControls(
  view: PickerView,
): ExternalFormControlAudit {
  const { associations, problems } = analyzeFormControls(view);
  return { associations, problems };
}

/**
 * Returns diagnostics for invalid explicit `form` attribute references in a
 * picker ViewNode tree.
 */
export function auditExternalFormControls(
  view: PickerView,
): ExternalFormControlProblem[] {
  return [...inspectExternalFormControls(view).problems];
}

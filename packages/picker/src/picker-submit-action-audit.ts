import type { PickerView, ViewElement, ViewNode } from "./picker-view.ts";

export type PickerSubmitActionProblem = {
  readonly firstLabel: string;
  readonly secondLabel: string;
  readonly formIndex: number;
  readonly handler: string;
  readonly message: string;
};

type Field = readonly [name: string, value: string];
type Submitter = { readonly label: string; readonly field: Field | null };
type FormEntry =
  | { readonly kind: "field"; readonly field: Field }
  | {
      readonly kind: "submitter";
      readonly submitter: Submitter;
    };

function childrenText(nodes: readonly ViewNode[]): string {
  return nodes
    .map((node) =>
      typeof node === "string" ? node : childrenText(node.children),
    )
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

function elements(nodes: readonly ViewNode[]): ViewElement[] {
  const found: ViewElement[] = [];
  for (const node of nodes) {
    if (typeof node === "string") continue;
    found.push(node, ...elements(node.children));
  }
  return found;
}

function attr(element: ViewElement, name: string): string | undefined {
  const value = element.attrs[name];
  return typeof value === "string" ? value : undefined;
}

function hasAttr(element: ViewElement, name: string): boolean {
  return Object.keys(element.attrs).some((key) => key.toLowerCase() === name);
}

function disabledByFieldset(ancestors: readonly ViewElement[]): boolean {
  return ancestors.some((ancestor, index) => {
    if (
      ancestor.tag.toLowerCase() !== "fieldset" ||
      !hasAttr(ancestor, "disabled")
    ) {
      return false;
    }
    const firstLegend = ancestor.children.find(
      (child) =>
        typeof child !== "string" && child.tag.toLowerCase() === "legend",
    );
    return firstLegend === undefined || ancestors[index + 1] !== firstLegend;
  });
}

function formEntries(form: ViewElement): FormEntry[] {
  const entries: FormEntry[] = [];
  const visit = (
    nodes: readonly ViewNode[],
    ancestors: readonly ViewElement[],
  ) => {
    for (const node of nodes) {
      if (typeof node === "string") continue;
      const tag = node.tag.toLowerCase();
      const disabled =
        hasAttr(node, "disabled") || disabledByFieldset(ancestors);
      if (
        !disabled &&
        tag === "input" &&
        attr(node, "type")?.toLowerCase() === "hidden"
      ) {
        const name = attr(node, "name");
        if (name !== undefined && name !== "") {
          entries.push({
            kind: "field",
            field: [name, attr(node, "value") ?? ""],
          });
        }
      }
      if (
        !disabled &&
        tag === "button" &&
        (attr(node, "type") ?? "submit").toLowerCase() === "submit"
      ) {
        const name = attr(node, "name");
        const label =
          childrenText(node.children) ||
          attr(node, "aria-label") ||
          "(unlabelled button)";
        entries.push({
          kind: "submitter",
          submitter: {
            label,
            field:
              name === undefined || name === ""
                ? null
                : [name, attr(node, "value") ?? ""],
          },
        });
      }
      visit(node.children, [...ancestors, node]);
    }
  };
  visit(form.children, [form]);
  return entries;
}

function payloadKey(fields: readonly Field[]): string {
  return JSON.stringify(fields);
}

function handlerName(fields: readonly Field[]): string {
  return fields.find(([name]) => name === "action")?.[1] ?? "(no action field)";
}

/** Find differently labelled enabled submit buttons that send the same form values. */
export function auditPickerSubmitActions(
  view: PickerView,
): PickerSubmitActionProblem[] {
  const forms = elements(view.body).filter(
    (element) => element.tag.toLowerCase() === "form",
  );
  const problems: PickerSubmitActionProblem[] = [];
  forms.forEach((form, formIndex) => {
    const entries = formEntries(form);
    const buttons = entries.flatMap((entry) =>
      entry.kind === "submitter" ? [entry.submitter] : [],
    );
    const hidden = entries.flatMap((entry) =>
      entry.kind === "field" ? [entry.field] : [],
    );
    for (let first = 0; first < buttons.length; first++) {
      for (let second = first + 1; second < buttons.length; second++) {
        const a = buttons[first]!;
        const b = buttons[second]!;
        if (a.label === b.label) continue;
        const payload = (button: Submitter) =>
          entries.flatMap((entry) => {
            if (entry.kind === "field") return [entry.field];
            return entry.submitter === button && button.field !== null
              ? [button.field]
              : [];
          });
        const firstFields = payload(a);
        const secondFields = payload(b);
        if (payloadKey(firstFields) !== payloadKey(secondFields)) continue;
        const handler = handlerName(hidden);
        problems.push({
          firstLabel: a.label,
          secondLabel: b.label,
          formIndex,
          handler,
          message: `Submit buttons “${a.label}” and “${b.label}” send identical values to handler “${handler}”.`,
        });
      }
    }
  });
  return problems;
}

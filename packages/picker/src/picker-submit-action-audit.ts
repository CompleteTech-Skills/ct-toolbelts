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

function hiddenFields(form: ViewElement): Field[] {
  return elements(form.children).flatMap((element) => {
    if (element.tag.toLowerCase() !== "input") return [];
    if (attr(element, "type")?.toLowerCase() !== "hidden") return [];
    if (element.attrs.disabled === true) return [];
    const name = attr(element, "name");
    if (name === undefined || name === "") return [];
    return [[name, attr(element, "value") ?? ""] as const];
  });
}

function submitters(form: ViewElement): Submitter[] {
  return elements(form.children).flatMap((element) => {
    if (element.tag.toLowerCase() !== "button") return [];
    const type = (attr(element, "type") ?? "submit").toLowerCase();
    if (type !== "submit" || element.attrs.disabled === true) return [];
    const name = attr(element, "name");
    const label =
      childrenText(element.children) ||
      attr(element, "aria-label") ||
      "(unlabelled button)";
    return [
      {
        label,
        field:
          name === undefined || name === ""
            ? null
            : [name, attr(element, "value") ?? ""],
      },
    ];
  });
}

function payloadKey(fields: readonly Field[]): string {
  const grouped = new Map<string, string[]>();
  for (const [name, value] of fields) {
    const values = grouped.get(name) ?? [];
    values.push(value);
    grouped.set(name, values);
  }
  return JSON.stringify(
    [...grouped.entries()].sort(([a], [b]) => a.localeCompare(b)),
  );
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
    const hidden = hiddenFields(form);
    const buttons = submitters(form);
    for (let first = 0; first < buttons.length; first++) {
      for (let second = first + 1; second < buttons.length; second++) {
        const a = buttons[first]!;
        const b = buttons[second]!;
        if (a.label === b.label) continue;
        const firstFields = a.field === null ? hidden : [...hidden, a.field];
        const secondFields = b.field === null ? hidden : [...hidden, b.field];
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

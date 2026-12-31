import type { PickerView, ViewElement, ViewNode } from "./picker-view.ts";

export type PickerNestedActionProblem = {
  readonly kind:
    | "button-in-link"
    | "link-in-button"
    | "nested-form"
    | "multiple-controls-in-label";
  readonly location: string;
  readonly formIndex: number | null;
  readonly formLocation: string | null;
  readonly actions: readonly string[];
  readonly message: string;
};

type Entry = {
  readonly node: ViewElement;
  readonly tag: string;
  readonly location: string;
  readonly ancestors: readonly Entry[];
};

function attribute(node: ViewElement, name: string): string | undefined {
  const pair = Object.entries(node.attrs).find(
    ([key]) => key.toLowerCase() === name,
  );
  return pair && typeof pair[1] === "string" ? pair[1] : undefined;
}

function hasAttribute(node: ViewElement, name: string): boolean {
  return Object.keys(node.attrs).some((key) => key.toLowerCase() === name);
}

function textOf(nodes: readonly ViewNode[]): string {
  return nodes
    .map((node) => (typeof node === "string" ? node : textOf(node.children)))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

function collect(
  nodes: readonly ViewNode[],
  parentLocation: string,
  ancestors: readonly Entry[] = [],
  out: Entry[] = [],
): Entry[] {
  nodes.forEach((node, index) => {
    if (typeof node === "string") return;
    const entry: Entry = {
      node,
      tag: node.tag.toLowerCase(),
      location: `${parentLocation}[${index}]`,
      ancestors,
    };
    out.push(entry);
    collect(
      node.children,
      `${entry.location}.children`,
      [...ancestors, entry],
      out,
    );
  });
  return out;
}

function actionLabel(entry: Entry): string {
  const label =
    attribute(entry.node, "aria-label")?.trim() || textOf(entry.node.children);
  return `${entry.tag} “${label || "unlabelled"}” at ${entry.location}`;
}

function enclosingForm(
  entry: Entry,
  forms: readonly Entry[],
  byId: ReadonlyMap<string, Entry>,
): Entry | undefined {
  const explicit = attribute(entry.node, "form");
  if (explicit !== undefined) return byId.get(explicit);
  return [...entry.ancestors]
    .reverse()
    .find((ancestor) => ancestor.tag === "form");
}

function disabled(entry: Entry): boolean {
  if (hasAttribute(entry.node, "disabled")) return true;
  return entry.ancestors.some((ancestor) => {
    if (
      ancestor.tag !== "fieldset" ||
      !hasAttribute(ancestor.node, "disabled")
    ) {
      return false;
    }
    const legendNode = ancestor.node.children.find(
      (child) =>
        typeof child !== "string" && child.tag.toLowerCase() === "legend",
    );
    if (legendNode === undefined || typeof legendNode === "string") return true;
    return !isWithinFirstLegend(entry, ancestor, legendNode);
  });
}

function isWithinFirstLegend(
  entry: Entry,
  fieldset: Entry,
  legend: ViewElement,
): boolean {
  const fieldsetIndex = entry.ancestors.indexOf(fieldset);
  return (
    fieldsetIndex >= 0 && entry.ancestors[fieldsetIndex + 1]?.node === legend
  );
}

function isAction(entry: Entry): boolean {
  if (entry.tag === "a") return attribute(entry.node, "href") !== undefined;
  if (entry.tag === "button" || entry.tag === "select") return true;
  if (entry.tag !== "input") return false;
  return (attribute(entry.node, "type") ?? "text").toLowerCase() !== "hidden";
}

function problem(
  kind: PickerNestedActionProblem["kind"],
  location: string,
  form: Entry | undefined,
  actions: readonly string[],
  explanation: string,
  formIndexByEntry: ReadonlyMap<Entry, number>,
): PickerNestedActionProblem {
  const formLocation = form?.location ?? null;
  return {
    kind,
    location,
    formIndex: form ? (formIndexByEntry.get(form) ?? null) : null,
    formLocation,
    actions,
    message: `${explanation} Affected actions: ${actions.join("; ")}. Enclosing form: ${formLocation ?? "none"}.`,
  };
}

/** Audit structural controls that can make a keyboard action ambiguous or invalid. */
export function auditPickerNestedActions(
  view: PickerView,
): PickerNestedActionProblem[] {
  const entries = collect(view.body, "body");
  const forms = entries.filter((entry) => entry.tag === "form");
  const formIndexByEntry = new Map(forms.map((entry, index) => [entry, index]));
  const byId = new Map<string, Entry>();
  for (const form of forms) {
    const id = attribute(form.node, "id");
    if (id !== undefined && !byId.has(id)) byId.set(id, form);
  }

  const problems: PickerNestedActionProblem[] = [];
  for (const entry of entries) {
    if (entry.tag === "form") {
      const parent = [...entry.ancestors]
        .reverse()
        .find((item) => item.tag === "form");
      if (parent) {
        problems.push(
          problem(
            "nested-form",
            entry.location,
            parent,
            [`form at ${parent.location}`, `form at ${entry.location}`],
            "A form is nested inside another form.",
            formIndexByEntry,
          ),
        );
      }
    }

    if (entry.tag === "label") {
      const controls = entries.filter(
        (candidate) =>
          candidate.ancestors.includes(entry) &&
          (candidate.tag === "input" ||
            candidate.tag === "select" ||
            candidate.tag === "button") &&
          !(
            candidate.tag === "input" &&
            (attribute(candidate.node, "type") ?? "text").toLowerCase() ===
              "hidden"
          ),
      );
      if (controls.length > 1) {
        const relatedForm = enclosingForm(entry, forms, byId);
        problems.push(
          problem(
            "multiple-controls-in-label",
            entry.location,
            relatedForm,
            controls.map(actionLabel),
            "One label wraps multiple controls.",
            formIndexByEntry,
          ),
        );
      }
    }

    if (!isAction(entry) || disabled(entry)) continue;
    const link = [...entry.ancestors]
      .reverse()
      .find((item) => item.tag === "a");
    const button = [...entry.ancestors]
      .reverse()
      .find((item) => item.tag === "button");
    const form = enclosingForm(entry, forms, byId);
    if (entry.tag === "button" && link) {
      problems.push(
        problem(
          "button-in-link",
          entry.location,
          form,
          [actionLabel(link), actionLabel(entry)],
          "A button is inside a link.",
          formIndexByEntry,
        ),
      );
    }
    if (entry.tag === "a" && button) {
      problems.push(
        problem(
          "link-in-button",
          entry.location,
          form,
          [actionLabel(button), actionLabel(entry)],
          "A link is inside a button.",
          formIndexByEntry,
        ),
      );
    }
  }
  return problems;
}

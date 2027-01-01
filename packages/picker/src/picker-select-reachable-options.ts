import type { PickerView, ViewElement, ViewNode } from "./picker-view.ts";

export type PickerSelectReachableOptionsReason =
  "no-options" | "no-usable-options" | "only-empty-placeholder";

export type PickerSelectReachableOptionsIssue = {
  readonly view: string;
  readonly label: string;
  readonly form: string | null;
  readonly formIndex: number | null;
  readonly reason: PickerSelectReachableOptionsReason;
  readonly multiple: boolean;
  readonly required: boolean;
  readonly message: string;
};

export type NamedPickerView = {
  readonly name: string;
  readonly view: PickerView;
};

type Entry = {
  readonly node: ViewElement;
  readonly tag: string;
  readonly ancestors: readonly Entry[];
};

type OptionEntry = {
  readonly node: ViewElement;
  readonly unavailable: boolean;
};

function attribute(node: ViewElement, name: string): string | undefined {
  const pair = Object.entries(node.attrs).find(
    ([key]) => key.toLowerCase() === name,
  );
  if (pair === undefined) return undefined;
  return typeof pair[1] === "string" ? pair[1] : undefined;
}

function hasAttribute(node: ViewElement, name: string): boolean {
  return Object.keys(node.attrs).some((key) => key.toLowerCase() === name);
}

function isAriaHidden(node: ViewElement): boolean {
  return (attribute(node, "aria-hidden") ?? "").trim().toLowerCase() === "true";
}

function textOf(
  nodes: readonly ViewNode[],
  skipTags?: ReadonlySet<string>,
): string {
  return nodes
    .map((node) => {
      if (typeof node === "string") return node;
      if (skipTags?.has(node.tag.toLowerCase())) return "";
      return textOf(node.children, skipTags);
    })
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

const SKIP_LABEL_CONTROL_TAGS = new Set(["select", "option"]);

function collect(
  nodes: readonly ViewNode[],
  ancestors: readonly Entry[] = [],
  out: Entry[] = [],
): Entry[] {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    const entry: Entry = {
      node,
      tag: node.tag.toLowerCase(),
      ancestors,
    };
    out.push(entry);
    collect(node.children, [...ancestors, entry], out);
  }
  return out;
}

function isDisabledControl(entry: Entry): boolean {
  if (hasAttribute(entry.node, "disabled")) return true;
  return entry.ancestors.some((ancestor, index) => {
    if (
      ancestor.tag !== "fieldset" ||
      !hasAttribute(ancestor.node, "disabled")
    ) {
      return false;
    }
    const firstLegend = ancestor.node.children.find(
      (child) =>
        typeof child !== "string" && child.tag.toLowerCase() === "legend",
    );
    return (
      firstLegend === undefined ||
      entry.ancestors[index + 1]?.node !== firstLegend
    );
  });
}

function isHiddenOrInert(entry: Entry): boolean {
  if (
    hasAttribute(entry.node, "hidden") ||
    hasAttribute(entry.node, "inert") ||
    isAriaHidden(entry.node)
  ) {
    return true;
  }
  return entry.ancestors.some(
    (ancestor) =>
      hasAttribute(ancestor.node, "hidden") ||
      hasAttribute(ancestor.node, "inert") ||
      isAriaHidden(ancestor.node),
  );
}

function collectOptions(
  nodes: readonly ViewNode[],
  ancestorUnavailable = false,
  out: OptionEntry[] = [],
): OptionEntry[] {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    const tag = node.tag.toLowerCase();
    const unavailable =
      ancestorUnavailable ||
      hasAttribute(node, "disabled") ||
      hasAttribute(node, "hidden") ||
      hasAttribute(node, "inert") ||
      isAriaHidden(node);
    if (tag === "option") {
      out.push({ node, unavailable });
    } else if (tag !== "select") {
      collectOptions(node.children, unavailable, out);
    }
  }
  return out;
}

function optionValue(option: ViewElement): string {
  const attr = attribute(option, "value");
  if (attr !== undefined) return attr;
  return textOf(option.children);
}

function labelledByText(
  node: ViewElement,
  elementsById: ReadonlyMap<string, Entry>,
): string | undefined {
  const raw = attribute(node, "aria-labelledby")?.trim();
  if (!raw) return undefined;
  const text = raw
    .split(/\s+/)
    .map((id) => {
      const target = elementsById.get(id);
      return target ? textOf(target.node.children) : "";
    })
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  return text || undefined;
}

function visibleLabelFor(
  entry: Entry,
  entries: readonly Entry[],
  elementsById: ReadonlyMap<string, Entry>,
): string {
  const id = attribute(entry.node, "id");
  for (const candidate of entries) {
    if (candidate.tag !== "label") continue;
    const target = attribute(candidate.node, "for");
    const wraps = entry.ancestors.includes(candidate);
    if (
      (wraps && (target === undefined || target === id)) ||
      (id !== undefined && target === id)
    ) {
      const text = textOf(candidate.node.children, SKIP_LABEL_CONTROL_TAGS);
      if (text) return text;
    }
  }
  const ariaLabel = attribute(entry.node, "aria-label")?.trim();
  if (ariaLabel) return ariaLabel;
  const refLabel = labelledByText(entry.node, elementsById);
  if (refLabel) return refLabel;
  const name = attribute(entry.node, "name")?.trim();
  if (name) return name;
  return "Unnamed select";
}

function ownerFormFor(
  entry: Entry,
  formsById: ReadonlyMap<string, Entry>,
): Entry | undefined {
  const explicit = attribute(entry.node, "form");
  if (explicit !== undefined) return formsById.get(explicit);
  return [...entry.ancestors]
    .reverse()
    .find((ancestor) => ancestor.tag === "form");
}

function formIdentifier(
  form: Entry,
  formIndex: number,
  elementsById: ReadonlyMap<string, Entry>,
): string {
  const id = attribute(form.node, "id")?.trim();
  if (id) return id;
  const ariaLabel = attribute(form.node, "aria-label")?.trim();
  if (ariaLabel) return ariaLabel;
  const refLabel = labelledByText(form.node, elementsById);
  if (refLabel) return refLabel;
  const name = attribute(form.node, "name")?.trim();
  if (name) return name;
  return `form #${formIndex + 1}`;
}

function describeIssue(
  label: string,
  form: string | null,
  reason: PickerSelectReachableOptionsReason,
): string {
  const location = form ? ` in form "${form}"` : "";
  switch (reason) {
    case "no-options":
      return `Select "${label}"${location} is enabled but has no options.`;
    case "no-usable-options":
      return `Select "${label}"${location} is enabled but all of its options are disabled or hidden.`;
    case "only-empty-placeholder":
      return `Required single select "${label}"${location} only has an empty placeholder option.`;
  }
}

/**
 * Audit a static ViewNode tree for enabled `<select>` controls that do not
 * offer a keyboard user any usable choice.
 *
 * Respects disabled controls, disabled `<fieldset>` ancestors with the first
 * `<legend>` exception, hidden/inert options and containers, and the HTML
 * difference between single and multiple selection for empty placeholders.
 *
 * This is a static tree check only. It does not run browser automation or
 * certify full accessibility compliance.
 */
export function auditSelectReachableOptions(
  nodes: readonly ViewNode[],
  viewName = "view",
): PickerSelectReachableOptionsIssue[] {
  const entries = collect(nodes);
  const forms = entries.filter((entry) => entry.tag === "form");
  const formIndexByEntry = new Map(forms.map((form, index) => [form, index]));
  const formsById = new Map<string, Entry>();
  const elementsById = new Map<string, Entry>();

  for (const entry of entries) {
    const id = attribute(entry.node, "id");
    if (id !== undefined && id !== "" && !elementsById.has(id)) {
      elementsById.set(id, entry);
    }
    if (entry.tag === "form" && id !== undefined && !formsById.has(id)) {
      formsById.set(id, entry);
    }
  }

  const issues: PickerSelectReachableOptionsIssue[] = [];

  for (const entry of entries) {
    if (entry.tag !== "select") continue;
    if (isDisabledControl(entry) || isHiddenOrInert(entry)) continue;

    const options = collectOptions(entry.node.children);
    const multiple = hasAttribute(entry.node, "multiple");
    const required =
      hasAttribute(entry.node, "required") ||
      (attribute(entry.node, "aria-required") ?? "").trim().toLowerCase() ===
        "true";

    let reason: PickerSelectReachableOptionsReason | null = null;
    if (options.length === 0) {
      reason = "no-options";
    } else {
      const available = options.filter((option) => !option.unavailable);
      if (available.length === 0) {
        reason = "no-usable-options";
      } else if (
        !multiple &&
        required &&
        available.every((option) => optionValue(option.node) === "")
      ) {
        reason = "only-empty-placeholder";
      }
    }

    if (reason === null) continue;

    const label = visibleLabelFor(entry, entries, elementsById);
    const ownerForm = ownerFormFor(entry, formsById);
    const formIndex =
      ownerForm !== undefined
        ? (formIndexByEntry.get(ownerForm) ?? null)
        : null;
    const form =
      ownerForm !== undefined && formIndex !== null
        ? formIdentifier(ownerForm, formIndex, elementsById)
        : null;

    issues.push({
      view: viewName,
      label,
      form,
      formIndex,
      reason,
      multiple,
      required,
      message: describeIssue(label, form, reason),
    });
  }

  return issues;
}

/**
 * Audit multiple named PickerViews for enabled `<select>` controls without
 * usable options.
 */
export function auditPickerSelectReachableOptions(
  views: readonly NamedPickerView[],
): PickerSelectReachableOptionsIssue[] {
  return views.flatMap(({ name, view }) =>
    auditSelectReachableOptions(view.body, name),
  );
}

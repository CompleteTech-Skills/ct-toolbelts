import type { ViewElement, ViewNode } from "./picker-view.ts";

export type PickerLabelInNameSource = "aria-labelledby" | "aria-label" | "text";

export type PickerLabelInNameControl = {
  location: string;
  tag: "a" | "button";
  visibleText: string;
  accessibleName: string;
  source: PickerLabelInNameSource;
};

export type PickerLabelInNameProblem = {
  rule: "label-in-name";
  location: string;
  tag: "a" | "button";
  visibleText: string;
  accessibleName: string;
  source: PickerLabelInNameSource;
  message: string;
};

export type PickerLabelInNameAudit = {
  controls: PickerLabelInNameControl[];
  problems: PickerLabelInNameProblem[];
};

type LocatedElement = {
  node: ViewElement;
  path: string;
  hiddenByAncestor: boolean;
};

function attribute(node: ViewElement, name: string): string | undefined {
  const entry = Object.entries(node.attrs).find(
    ([key]) => key.toLowerCase() === name,
  );
  return entry && typeof entry[1] === "string" ? entry[1] : undefined;
}

function hasAttribute(node: ViewElement, name: string): boolean {
  return Object.keys(node.attrs).some((key) => key.toLowerCase() === name);
}

function isAriaHidden(node: ViewElement): boolean {
  return attribute(node, "aria-hidden")?.trim().toLowerCase() === "true";
}

function isHidden(
  node: ViewElement,
  mode: "visible" | "name" = "name",
): boolean {
  if (
    hasAttribute(node, "hidden") ||
    hasAttribute(node, "inert") ||
    // This static view precedes any interaction that could open a popover.
    hasAttribute(node, "popover") ||
    (node.tag.toLowerCase() === "input" &&
      attribute(node, "type")?.toLowerCase() === "hidden")
  ) {
    return true;
  }
  if (mode === "name" && isAriaHidden(node)) return true;
  const style = (attribute(node, "style") ?? "")
    .replace(/\s+/g, "")
    .toLowerCase();
  return (
    /(?:^|;)display:none(?:;|$)/.test(style) ||
    /(?:^|;)visibility:hidden(?:;|$)/.test(style)
  );
}

function normalizeText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

// Picker elements whose default layout separates adjacent text, including
// table cells and explicit breaks. Inline markup can split a single word.
const textBoundaries = new Set([
  "br",
  "hr",
  "div",
  "section",
  "p",
  "pre",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "ul",
  "ol",
  "li",
  "dl",
  "dt",
  "dd",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
  "form",
  "fieldset",
  "legend",
]);

// A digit becomes a keycap only with the enclosing mark (optionally after VS16).
const iconOnly =
  /^(?:[0-9#*]\ufe0f?\u20e3|[\p{Symbol}\p{Extended_Pictographic}\p{Variation_Selector}\u200d\s])+$/u;

function isImage(node: ViewElement): boolean {
  return attribute(node, "role")?.trim().toLowerCase() === "img";
}

// The static tree cannot tell us the current value of an embedded control.
const valueRoles = new Set([
  "textbox",
  "searchbox",
  "combobox",
  "listbox",
  "slider",
  "spinbutton",
  "scrollbar",
]);

function isValueControl(node: ViewElement): boolean {
  const tag = node.tag.toLowerCase();
  return (
    tag === "select" ||
    tag === "input" ||
    valueRoles.has(attribute(node, "role")?.trim().toLowerCase() ?? "")
  );
}

function textAlternative(node: ViewElement): string | null {
  if (isValueControl(node)) return null;
  const label = normalizedAriaLabel(node);
  if (label !== "") return label;
  // Image descendants are presentational, so their glyphs cannot name it.
  if (isImage(node)) return null;
  return contentText(node.children, "name");
}

function contentText(
  nodes: readonly ViewNode[],
  mode: "visible" | "name",
  insideAriaHidden = false,
): string | null {
  let text = "";
  for (const node of nodes) {
    if (typeof node === "string") {
      // Keep visible words and spacing. Filter decorations before joining
      // siblings so an icon cannot become part of an adjacent word or digit.
      text += insideAriaHidden
        ? node.replace(/\S+/gu, (word) => (iconOnly.test(word) ? "" : word))
        : node;
      continue;
    }
    if (isHidden(node, mode)) continue;

    let part: string | null;
    if (mode === "visible") {
      if (isValueControl(node)) return null;
      part = isImage(node)
        ? ""
        : contentText(
            node.children,
            mode,
            insideAriaHidden || isAriaHidden(node),
          );
    } else {
      // Only direct references are supported. Do not guess a partial name.
      if (hasAttribute(node, "aria-labelledby")) return null;
      part = textAlternative(node);
    }
    if (part === null) return null;
    text += textBoundaries.has(node.tag.toLowerCase()) ? ` ${part} ` : part;
  }
  return text;
}

function collect(nodes: readonly ViewNode[]): LocatedElement[] {
  const result: LocatedElement[] = [];
  const visit = (
    items: readonly ViewNode[],
    parentPath: string,
    hiddenByAncestor: boolean,
  ): void => {
    let elementNumber = 0;
    for (const item of items) {
      if (typeof item === "string") continue;
      elementNumber += 1;
      const tag = item.tag.toLowerCase();
      const id = attribute(item, "id");
      const path = `${parentPath}/${tag}${id === undefined ? `[${elementNumber}]` : `#${id}`}`;
      result.push({ node: item, path, hiddenByAncestor });
      visit(item.children, path, hiddenByAncestor || isHidden(item));
    }
  };
  visit(nodes, "view", false);
  return result;
}

function controlLocation(
  tag: "a" | "button",
  id: string | undefined,
  path: string,
): string {
  return id === undefined ? `${tag} at ${path}` : `${tag}#${id} at ${path}`;
}

function normalizedAriaLabel(node: ViewElement): string {
  return normalizeText(attribute(node, "aria-label") ?? "");
}

function resolveAccessibleName(
  node: ViewElement,
  byId: ReadonlyMap<string, readonly LocatedElement[]>,
): { name: string; source: PickerLabelInNameSource } | null {
  if (hasAttribute(node, "aria-labelledby")) {
    const labelledBy = attribute(node, "aria-labelledby");
    if (labelledBy === undefined) return null;
    // Only ASCII whitespace separates IDs. Other spaces can belong to an ID.
    const ids = labelledBy.split(/[ \t\n\f\r]+/).filter(Boolean);
    if (ids.length === 0 || new Set(ids).size !== ids.length) {
      return null;
    }
    const parts: string[] = [];
    for (const id of ids) {
      const matches = byId.get(id) ?? [];
      if (matches.length !== 1) {
        return null;
      }
      const target = matches[0]!;
      if (target.hiddenByAncestor || isHidden(target.node)) {
        return null;
      }
      // A reference can point to the control itself. Do not follow aria-labelledby again.
      const part = normalizeText(textAlternative(target.node) ?? "");
      if (part === "") {
        return null;
      }
      parts.push(part);
    }
    return { name: parts.join(" "), source: "aria-labelledby" };
  }

  const ariaLabel = normalizedAriaLabel(node);
  if (ariaLabel !== "") {
    return { name: ariaLabel, source: "aria-label" };
  }

  const name = normalizeText(contentText(node.children, "name") ?? "");
  return name === "" ? null : { name, source: "text" };
}

/**
 * Audit visible button and link text against accessible names determinable from
 * supported ViewNode markup. This offline check does not replace browser or
 * assistive technology testing.
 */
export function pickerLabelInNameAudit(
  nodes: readonly ViewNode[],
): PickerLabelInNameAudit {
  const elements = collect(nodes);
  const byId = new Map<string, LocatedElement[]>();
  for (const element of elements) {
    const id = attribute(element.node, "id");
    if (id !== undefined) {
      byId.set(id, [...(byId.get(id) ?? []), element]);
    }
  }

  const controls: PickerLabelInNameControl[] = [];
  const problems: PickerLabelInNameProblem[] = [];

  for (const element of elements) {
    const tag = element.node.tag.toLowerCase();
    if (tag !== "button" && tag !== "a") continue;
    if (tag === "a" && attribute(element.node, "href") === undefined) continue;
    if (element.hiddenByAncestor || isHidden(element.node)) continue;

    const visibleLabel = normalizeText(
      contentText(element.node.children, "visible") ?? "",
    );
    if (visibleLabel === "" || iconOnly.test(visibleLabel)) continue;

    const resolved = resolveAccessibleName(element.node, byId);
    if (resolved === null) continue;

    const location = controlLocation(
      tag,
      attribute(element.node, "id"),
      element.path,
    );
    const control: PickerLabelInNameControl = {
      location,
      tag,
      visibleText: visibleLabel,
      accessibleName: resolved.name,
      source: resolved.source,
    };
    controls.push(control);

    if (!resolved.name.toLowerCase().includes(visibleLabel.toLowerCase())) {
      problems.push({
        ...control,
        rule: "label-in-name",
        message: `${location} visible text "${visibleLabel}" is not included in its ${resolved.source} accessible name "${resolved.name}".`,
      });
    }
  }

  return { controls, problems };
}

/** Return only label-in-name mismatches for auditable button and link nodes. */
export function pickerLabelInNameProblems(
  nodes: readonly ViewNode[],
): PickerLabelInNameProblem[] {
  return pickerLabelInNameAudit(nodes).problems;
}

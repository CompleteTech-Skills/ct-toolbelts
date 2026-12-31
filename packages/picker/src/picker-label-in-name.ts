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

type LocatedNode = string | LocatedElement;

type LocatedElement = {
  node: ViewElement;
  path: string;
  hiddenByAncestor: boolean;
  children: LocatedNode[];
  hasNativeLabel: boolean;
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
    // This static view precedes any interaction that could open a popover.
    hasAttribute(node, "popover") ||
    (node.tag.toLowerCase() === "input" &&
      attribute(node, "type")?.toLowerCase() === "hidden")
  ) {
    return true;
  }
  // Both attributes exclude a subtree from the name but leave text on screen.
  if (mode === "name" && (isAriaHidden(node) || hasAttribute(node, "inert")))
    return true;
  const style = (attribute(node, "style") ?? "")
    .replace(/\s+/g, "")
    .toLowerCase();
  return (
    /(?:^|;)display:none(?:;|$)/.test(style) ||
    /(?:^|;)visibility:hidden(?:;|$)/.test(style)
  );
}

function comparisonText(value: string): string {
  return value.normalize("NFC").toLowerCase();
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

// In mixed text, strip pictograms and arrows but keep symbols that can be
// part of a word or amount (for example, C++ or $2).
const inlineIcons =
  /[0-9#*]\ufe0f?\u20e3|[\p{Other_Symbol}\p{Extended_Pictographic}\u2190-\u21ff×]\p{Variation_Selector}*\p{Emoji_Modifier}?\u200d?/gu;

function withoutDecorations(text: string): string {
  return text.replace(/\S+/gu, (word) =>
    iconOnly.test(word) ? "" : word.replace(inlineIcons, ""),
  );
}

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

function nameFromContent(element: LocatedElement): string | null {
  // A native label can precede button content. Its text alternative is
  // outside this audit's supported naming sources.
  if (element.hasNativeLabel) return null;
  return contentText(element.children, "name");
}

function textAlternative(element: LocatedElement): string | null {
  const { node } = element;
  if (isValueControl(node)) return null;
  const label = normalizedAriaLabel(node);
  if (label !== "") return label;
  // Image descendants are presentational, so their glyphs cannot name it.
  if (isImage(node)) return null;
  return nameFromContent(element);
}

function contentText(
  nodes: readonly LocatedNode[],
  mode: "visible" | "name",
): string | null {
  let text = "";
  for (const child of nodes) {
    if (typeof child === "string") {
      text += child;
      continue;
    }
    const { node } = child;
    if (isHidden(node, mode)) continue;

    let part: string | null;
    if (mode === "visible") {
      if (isValueControl(node)) return null;
      part = isImage(node) ? "" : contentText(child.children, mode);
      // Flatten first so a keycap or other icon can span text fragments.
      if (part !== null && isAriaHidden(node)) part = withoutDecorations(part);
    } else {
      // Only direct references are supported. Do not guess a partial name.
      if (hasAttribute(node, "aria-labelledby")) return null;
      part = textAlternative(child);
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
  ): LocatedNode[] => {
    let elementNumber = 0;
    return items.map((item) => {
      if (typeof item === "string") return item;
      elementNumber += 1;
      const tag = item.tag.toLowerCase();
      const id = attribute(item, "id");
      const path = `${parentPath}/${tag}${id === undefined ? `[${elementNumber}]` : `#${id}`}`;
      const element: LocatedElement = {
        node: item,
        path,
        hiddenByAncestor,
        children: [],
        hasNativeLabel: false,
      };
      result.push(element);
      element.children = visit(
        item.children,
        path,
        hiddenByAncestor || isHidden(item),
      );
      return element;
    });
  };
  visit(nodes, "view", false);
  return result;
}

// A label without "for" names the first labelable descendant in tree order.
function firstLabelable(
  nodes: readonly LocatedNode[],
): LocatedElement | undefined {
  for (const child of nodes) {
    if (typeof child === "string") continue;
    const tag = child.node.tag.toLowerCase();
    if (
      tag === "button" ||
      tag === "select" ||
      (tag === "input" &&
        attribute(child.node, "type")?.toLowerCase() !== "hidden")
    ) {
      return child;
    }
    const nested = firstLabelable(child.children);
    if (nested) return nested;
  }
  return undefined;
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
  element: LocatedElement,
  byId: ReadonlyMap<string, readonly LocatedElement[]>,
): { name: string; source: PickerLabelInNameSource } | null {
  const { node } = element;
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
      const part = normalizeText(textAlternative(target) ?? "");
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

  const name = normalizeText(nameFromContent(element) ?? "");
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

  for (const element of elements) {
    if (element.node.tag.toLowerCase() !== "label") continue;
    const target = hasAttribute(element.node, "for")
      ? byId.get(attribute(element.node, "for") ?? "")?.[0]
      : firstLabelable(element.children);
    if (target?.node.tag.toLowerCase() === "button")
      target.hasNativeLabel = true;
  }

  const controls: PickerLabelInNameControl[] = [];
  const problems: PickerLabelInNameProblem[] = [];

  for (const element of elements) {
    const tag = element.node.tag.toLowerCase();
    if (tag !== "button" && tag !== "a") continue;
    if (tag === "a" && attribute(element.node, "href") === undefined) continue;
    if (element.hiddenByAncestor || isHidden(element.node)) continue;

    const visibleLabel = normalizeText(
      contentText(element.children, "visible") ?? "",
    );
    if (visibleLabel === "" || iconOnly.test(visibleLabel)) continue;

    const resolved = resolveAccessibleName(element, byId);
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

    if (!comparisonText(resolved.name).includes(comparisonText(visibleLabel))) {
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

import {
  PICKER_ANNOUNCEMENT_ID,
  PICKER_MAIN_ID,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";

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
  owns: string[];
  isOwned: boolean;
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

function idReferences(
  node: ViewElement,
  name: "aria-owns" | "aria-labelledby",
): string[] {
  // Only ASCII whitespace separates IDs. Other spaces can belong to an ID.
  const value = attribute(node, name);
  return value ? value.split(/[ \t\n\f\r]+/).filter(Boolean) : [];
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

function includesLabel(name: string, label: string): boolean {
  const normalizedName = name.normalize("NFC");
  const normalizedLabel = label.normalize("NFC");
  if (normalizedName.includes(normalizedLabel)) return true;

  // Unicode simple case folding is independent of surrounding letters (e.g. Σ).
  const literal = normalizedLabel.replace(/[.*+?^$()|[\]{}\\]/g, "\\$&");
  return new RegExp(literal, "iu").test(normalizedName);
}

// Remove break hints and bidi controls before measuring visible text ranges.
// Keep combining marks, emoji joiners and tag sequences intact.
function withoutFormatting(value: string): string {
  return value.replace(/[\u00ad\u200b\u2060\ufeff\p{Bidi_Control}]/gu, "");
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

// Match complete flag tag sequences and keycaps before individual symbols.
const emojiSequence =
  /\u{1f3f4}[\u{e0020}-\u{e007e}]+\u{e007f}|[0-9#*]\ufe0f?\u20e3/u;
// Dot menus count as icons only in isolation. Keep punctuation in "Open…".
const standaloneIcons = new RegExp(
  String.raw`${emojiSequence.source}|\.{3}|···|[…•\p{Symbol}\p{Extended_Pictographic}\p{Variation_Selector}\u200d]`,
  "gu",
);
const iconOnly = new RegExp(
  String.raw`^(?:${standaloneIcons.source}|\s)+$`,
  "u",
);

// In mixed text, strip pictograms and arrows but keep symbols that can be
// part of a word or amount (for example, C++ or $2).
const pictogram =
  /[×\p{Other_Symbol}\p{Extended_Pictographic}\u2190-\u21ff]\p{Variation_Selector}*\p{Emoji_Modifier}?\u200d?/u;
const inlineIcons = new RegExp(
  `${emojiSequence.source}|${pictogram.source}`,
  "gu",
);

type TextRange = { start: number; end: number };

function isNumericSymbol(
  text: string,
  position: number,
  symbol: string,
): boolean {
  const currency = /^\p{Sc}/u.test(symbol);
  // Arrows are often math symbols too, but decorate labels like "Page → 2".
  if (!currency && !/^(?![\u2190-\u21ff])\p{Sm}/u.test(symbol)) return false;

  // Check the full label since spaces can separate a sign from its operands.
  const left = /\p{Nd}$/u.test(text.slice(0, position).trimEnd());
  const right = /^\s*\p{Nd}/u.test(text.slice(position + symbol.length));
  if (currency) return left || right;
  return right && (left || /^[+−±∓]/u.test(symbol));
}

function withoutDecorations(
  text: string,
  hidden: readonly TextRange[],
): string {
  if (hidden.length === 0) return text;
  // Classify whole words across inline boundaries, but remove only symbols
  // in aria-hidden text. Both the ranges and the matches are in reading order.
  let range = 0;
  return text.replace(/\S+/gu, (word, start: number) => {
    const icons = iconOnly.test(word) ? standaloneIcons : inlineIcons;
    return word.replace(icons, (icon, index: number) => {
      const position = start + index;
      while (range < hidden.length && hidden[range].end <= position) range++;
      if (range === hidden.length || hidden[range].start > position)
        return icon;
      return isNumericSymbol(text, position, icon) ? icon : "";
    });
  });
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

// A supported role stops fallback even when it has no special text handling.
// These are the concrete WAI-ARIA 1.2 roles other than img and the value roles.
const otherRoles = new Set(
  `alert alertdialog application article banner blockquote button caption cell
   checkbox code columnheader complementary contentinfo definition deletion dialog
   directory document emphasis feed figure form generic grid gridcell group heading
   insertion link list listitem log main marquee math menu menubar menuitem
   menuitemcheckbox menuitemradio meter navigation none note option paragraph
   presentation progressbar radio radiogroup region row rowgroup rowheader search
   separator status strong subscript superscript switch tab table tablist tabpanel
   term time timer toolbar tooltip tree treegrid treeitem`.split(/\s+/),
);

function textRole(node: ViewElement): "image" | "value" | "text" {
  const tag = node.tag.toLowerCase();
  if (tag === "select" || tag === "input") return "value";
  const roles = attribute(node, "role")
    ?.toLowerCase()
    .split(/[ \t\n\f\r]+/);
  for (const role of roles ?? []) {
    if (role === "img") return "image";
    if (valueRoles.has(role)) return "value";
    if (otherRoles.has(role)) break;
  }
  return "text";
}

function nameFromContent(element: LocatedElement): string | null {
  // A native label can precede button content. Its text alternative is
  // outside this audit's supported naming sources.
  if (element.hasNativeLabel) return null;
  if (element.node.tag.toLowerCase() === "fieldset") {
    // Only the first direct legend names the group. Other children may
    // describe unrelated options, even when the legend cannot be evaluated.
    const legend = element.children.find(
      (child) =>
        typeof child !== "string" && child.node.tag.toLowerCase() === "legend",
    );
    if (!legend) return null;
    return contentText([legend], "name")?.trim() || null;
  }
  // Owned nodes can add to or reorder the accessible children.
  if (element.owns.length > 0) return null;
  return contentText(element.children, "name");
}

function textAlternative(element: LocatedElement): string | null {
  const { node } = element;
  const role = textRole(node);
  if (role === "value") return null;
  const label = normalizedAriaLabel(node);
  if (label !== "") return label;
  // Image descendants are presentational, so their glyphs cannot name it.
  if (role === "image") return null;
  return nameFromContent(element);
}

function contentText(
  nodes: readonly LocatedNode[],
  mode: "visible" | "name",
): string | null {
  let text = "";
  const hidden: TextRange[] = [];
  function append(
    children: readonly LocatedNode[],
    ariaHidden: boolean,
  ): boolean {
    for (const child of children) {
      if (typeof child === "string") {
        const start = text.length;
        text += withoutFormatting(child);
        if (ariaHidden) hidden.push({ start, end: text.length });
        continue;
      }
      const { node } = child;
      if (isHidden(node, mode)) continue;
      const boundary = textBoundaries.has(node.tag.toLowerCase());
      if (boundary) text += " ";
      if (mode === "visible") {
        const role = textRole(node);
        if (role === "value") return false;
        if (
          role !== "image" &&
          !append(child.children, ariaHidden || isAriaHidden(node))
        )
          return false;
      } else {
        // An owned child may belong to a different accessible parent.
        if (child.isOwned || hasAttribute(node, "aria-labelledby"))
          return false;
        const part = textAlternative(child);
        if (part === null) return false;
        text += part;
      }
      if (boundary) text += " ";
    }
    return true;
  }
  return append(nodes, false) ? withoutDecorations(text, hidden) : null;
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
      const hidden = hiddenByAncestor || isHidden(item);
      const path = `${parentPath}/${tag}${id === undefined ? `[${elementNumber}]` : `#${id}`}`;
      const element: LocatedElement = {
        node: item,
        path,
        hiddenByAncestor,
        children: [],
        hasNativeLabel: false,
        owns: hidden ? [] : idReferences(item, "aria-owns"),
        isOwned: false,
      };
      result.push(element);
      element.children = visit(item.children, path, hidden);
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
  return normalizeText(withoutFormatting(attribute(node, "aria-label") ?? ""));
}

function resolveAccessibleName(
  element: LocatedElement,
  byId: ReadonlyMap<string, readonly LocatedElement[]>,
): { name: string; source: PickerLabelInNameSource } | null {
  const { node } = element;
  if (hasAttribute(node, "aria-labelledby")) {
    const ids = idReferences(node, "aria-labelledby");
    if (ids.length === 0 || new Set(ids).size !== ids.length) {
      return null;
    }
    const parts: string[] = [];
    for (const id of ids) {
      // renderPage already supplies both IDs outside the view body.
      if (id === PICKER_MAIN_ID || id === PICKER_ANNOUNCEMENT_ID) return null;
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
    for (const id of element.owns) {
      for (const target of byId.get(id) ?? []) target.isOwned = true;
    }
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

    if (!includesLabel(resolved.name, visibleLabel)) {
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

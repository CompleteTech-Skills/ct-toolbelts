import type { AccessibilityProblem } from "./accessibility.ts";
import type { PickerView, ViewNode } from "./picker-view.ts";

type ElementNode = Exclude<ViewNode, string>;

export type KeyboardControl = {
  tag: string;
  id: string | null;
  label: string;
  tabindex: number | null;
  documentIndex: number;
  keyboardIndex: number;
};

export type KeyboardOrderDivergence = {
  index: number;
  expectedLabel: string;
  actualLabel: string;
  expected: KeyboardControl;
  actual: KeyboardControl;
  message: string;
};

export type KeyboardReadingOrderReport = {
  matchesDocumentOrder: boolean;
  hasPositiveTabindex: boolean;
  documentOrder: readonly KeyboardControl[];
  keyboardOrder: readonly KeyboardControl[];
  firstDivergence: KeyboardOrderDivergence | null;
};

type CollectedElement = {
  node: ElementNode;
  tag: string;
  ancestors: readonly ElementNode[];
};

function attribute(node: ElementNode, name: string): string | undefined {
  const entry = Object.entries(node.attrs).find(
    ([key]) => key.toLowerCase() === name,
  );
  return entry && typeof entry[1] === "string" ? entry[1] : undefined;
}

function hasAttribute(node: ElementNode, name: string): boolean {
  return Object.keys(node.attrs).some((key) => key.toLowerCase() === name);
}

function parseTabindex(value: string | undefined): number | null {
  if (value === undefined) return null;
  const match = value.trim().match(/^[+-]?\d+/);
  if (!match) return null;
  const parsed = Number(match[0]);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function normalizeWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function textOf(nodes: readonly ViewNode[]): string {
  return normalizeWhitespace(
    nodes
      .map((node) => (typeof node === "string" ? node : textOf(node.children)))
      .join(""),
  );
}

function labelTextOf(nodes: readonly ViewNode[]): string {
  return normalizeWhitespace(
    nodes
      .map((node) => {
        if (typeof node === "string") return node;
        const tag = node.tag.toLowerCase();
        if (tag === "option" || tag === "select" || tag === "input") {
          return "";
        }
        return labelTextOf(node.children);
      })
      .join(""),
  );
}

function isHiddenInput(node: ElementNode, tag: string): boolean {
  return (
    tag === "input" &&
    (attribute(node, "type") ?? "").toLowerCase() === "hidden"
  );
}

function isDisabledControl(
  node: ElementNode,
  tag: string,
  ancestors: readonly ElementNode[],
): boolean {
  if (tag !== "button" && tag !== "input" && tag !== "select") {
    return false;
  }
  if (hasAttribute(node, "disabled")) {
    return true;
  }
  return ancestors.some((ancestor, index) => {
    if (
      ancestor.tag.toLowerCase() !== "fieldset" ||
      !hasAttribute(ancestor, "disabled")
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

function isNativeFocusable(
  node: ElementNode,
  tag: string,
  ancestors: readonly ElementNode[],
): boolean {
  if (isDisabledControl(node, tag, ancestors)) {
    return false;
  }
  if (tag === "button" || tag === "select") {
    return true;
  }
  if (tag === "a") {
    return attribute(node, "href") !== undefined;
  }
  if (tag === "input") {
    return !isHiddenInput(node, tag);
  }
  return false;
}

function isHiddenOrInert(node: ElementNode): boolean {
  return hasAttribute(node, "hidden") || hasAttribute(node, "inert");
}

/** A native tab stop can lack a tabindex. Only a null result excludes the element. */
export function keyboardTabStop(
  node: ElementNode,
  ancestors: readonly ElementNode[],
): { tabindex: number | null } | null {
  if (isHiddenOrInert(node) || ancestors.some(isHiddenOrInert)) {
    return null;
  }
  const tag = node.tag.toLowerCase();
  if (isDisabledControl(node, tag, ancestors) || isHiddenInput(node, tag)) {
    return null;
  }
  const tabindex = parseTabindex(attribute(node, "tabindex"));
  if (tabindex !== null && tabindex < 0) {
    return null;
  }
  if (tabindex === null && !isNativeFocusable(node, tag, ancestors)) {
    return null;
  }
  return { tabindex };
}

function collectElements(
  nodes: readonly ViewNode[],
  ancestors: readonly ElementNode[] = [],
  out: CollectedElement[] = [],
): CollectedElement[] {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    out.push({ node, tag: node.tag.toLowerCase(), ancestors });
    collectElements(node.children, [...ancestors, node], out);
  }
  return out;
}

function accessibleLabel(
  item: CollectedElement,
  byId: ReadonlyMap<string, ElementNode>,
  labelsByFor: ReadonlyMap<string, readonly ElementNode[]>,
): string {
  const { node, tag, ancestors } = item;

  const labelledBy = attribute(node, "aria-labelledby");
  if (labelledBy !== undefined) {
    const resolved = labelledBy
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map((ref) => {
        const target = byId.get(ref);
        return target ? textOf(target.children) : "";
      })
      .filter(Boolean)
      .join(" ");
    if (resolved !== "") return resolved;
  }

  const ariaLabel = normalizeWhitespace(attribute(node, "aria-label") ?? "");
  if (ariaLabel !== "") return ariaLabel;

  const id = attribute(node, "id");
  if (tag === "input" || tag === "select") {
    if (id !== undefined) {
      const explicitLabels = labelsByFor.get(id);
      if (explicitLabels) {
        const text = explicitLabels
          .map((label) => labelTextOf(label.children))
          .filter(Boolean)
          .join(" ");
        if (text !== "") return text;
      }
    }

    for (let i = ancestors.length - 1; i >= 0; i -= 1) {
      const ancestor = ancestors[i]!;
      if (ancestor.tag.toLowerCase() !== "label") continue;
      const target = attribute(ancestor, "for");
      if (target === undefined || (id !== undefined && target === id)) {
        const text = labelTextOf(ancestor.children);
        if (text !== "") return text;
      }
    }
  }

  if (tag === "input") {
    const inputType = (attribute(node, "type") ?? "text").toLowerCase();
    if (
      inputType === "submit" ||
      inputType === "reset" ||
      inputType === "button"
    ) {
      const value = normalizeWhitespace(attribute(node, "value") ?? "");
      if (value !== "") return value;
    } else if (inputType === "image") {
      const alt = normalizeWhitespace(attribute(node, "alt") ?? "");
      if (alt !== "") return alt;
    }
  } else if (tag !== "select") {
    const text = textOf(node.children);
    if (text !== "") return text;
  }

  const title = normalizeWhitespace(attribute(node, "title") ?? "");
  if (title !== "") return title;
  if (id !== undefined && id.trim() !== "") return id.trim();
  const name = normalizeWhitespace(attribute(node, "name") ?? "");
  if (name !== "") return name;
  return tag;
}

/**
 * Compare sequential keyboard focus order against document order for enabled
 * controls in a static PickerView tree.
 *
 * This checks static view trees only and does not replace browser or screen
 * reader testing.
 */
export function checkKeyboardReadingOrder(
  view: PickerView,
): KeyboardReadingOrderReport {
  const elements = collectElements(view.body);
  const byId = new Map<string, ElementNode>();
  const labelsByFor = new Map<string, ElementNode[]>();

  for (const item of elements) {
    const id = attribute(item.node, "id");
    if (id !== undefined && !byId.has(id)) {
      byId.set(id, item.node);
    }
    if (item.tag === "label") {
      const target = attribute(item.node, "for");
      if (target !== undefined) {
        const list = labelsByFor.get(target) ?? [];
        list.push(item.node);
        labelsByFor.set(target, list);
      }
    }
  }

  const documentControls: Omit<KeyboardControl, "keyboardIndex">[] = [];
  let hasPositiveTabindex = false;

  for (const item of elements) {
    const stop = keyboardTabStop(item.node, item.ancestors);
    if (stop === null) continue;
    const { tabindex } = stop;
    if (tabindex !== null && tabindex > 0) {
      hasPositiveTabindex = true;
    }
    documentControls.push({
      tag: item.tag,
      id: attribute(item.node, "id") ?? null,
      label: accessibleLabel(item, byId, labelsByFor),
      tabindex,
      documentIndex: documentControls.length,
    });
  }

  const sortedEntries = [...documentControls].sort((left, right) => {
    const leftGroup = left.tabindex !== null && left.tabindex > 0 ? 0 : 1;
    const rightGroup = right.tabindex !== null && right.tabindex > 0 ? 0 : 1;
    if (leftGroup !== rightGroup) {
      return leftGroup - rightGroup;
    }
    if (leftGroup === 0 && left.tabindex !== right.tabindex) {
      return left.tabindex! - right.tabindex!;
    }
    return left.documentIndex - right.documentIndex;
  });

  const keyboardIndexByDoc = new Map<number, number>();
  sortedEntries.forEach((entry, index) => {
    keyboardIndexByDoc.set(entry.documentIndex, index);
  });

  const documentOrder: KeyboardControl[] = documentControls.map((entry) => ({
    ...entry,
    keyboardIndex: keyboardIndexByDoc.get(entry.documentIndex)!,
  }));

  const keyboardOrder: KeyboardControl[] = sortedEntries.map(
    (entry, index) => ({
      ...entry,
      keyboardIndex: index,
    }),
  );

  let firstDivergence: KeyboardOrderDivergence | null = null;
  for (let i = 0; i < documentOrder.length; i += 1) {
    const expected = documentOrder[i]!;
    const actual = keyboardOrder[i]!;
    if (expected.documentIndex !== actual.documentIndex) {
      firstDivergence = {
        index: i,
        expectedLabel: expected.label,
        actualLabel: actual.label,
        expected,
        actual,
        message: `Keyboard order diverges from document order at stop ${i + 1}: expected "${expected.label}" but focus moves to "${actual.label}".`,
      };
      break;
    }
  }

  return {
    matchesDocumentOrder: firstDivergence === null,
    hasPositiveTabindex,
    documentOrder,
    keyboardOrder,
    firstDivergence,
  };
}

/**
 * Companion helper returning a keyboard AccessibilityProblem when sequential
 * keyboard order diverges from document order.
 */
export function keyboardReadingOrderProblems(
  view: PickerView,
): AccessibilityProblem[] {
  const report = checkKeyboardReadingOrder(view);
  if (report.firstDivergence === null) {
    return [];
  }
  return [
    {
      rule: "keyboard",
      message: report.firstDivergence.message,
    },
  ];
}

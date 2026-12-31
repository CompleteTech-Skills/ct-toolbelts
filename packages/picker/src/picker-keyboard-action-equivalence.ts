import {
  checkKeyboardReadingOrder,
  type KeyboardControl,
} from "./picker-keyboard-reading-order.ts";
import type { PickerView, ViewElement, ViewNode } from "./picker-view.ts";

export type KeyboardActionAmbiguity = {
  readonly firstPosition: number;
  readonly secondPosition: number;
  readonly firstLabel: string;
  readonly secondLabel: string;
  readonly message: string;
};

type LocatedElement = {
  readonly element: ViewElement;
  readonly ancestors: readonly ViewElement[];
};
type Field = readonly [name: string, value: string];
type ReachableControl = {
  readonly control: KeyboardControl;
  readonly located: LocatedElement;
};

function attr(element: ViewElement, name: string): string | undefined {
  const entry = Object.entries(element.attrs).find(
    ([key]) => key.toLowerCase() === name,
  );
  return entry && typeof entry[1] === "string" ? entry[1] : undefined;
}

function hasAttr(element: ViewElement, name: string): boolean {
  return Object.keys(element.attrs).some((key) => key.toLowerCase() === name);
}

function allElements(
  nodes: readonly ViewNode[],
  ancestors: readonly ViewElement[] = [],
): LocatedElement[] {
  const found: LocatedElement[] = [];
  for (const node of nodes) {
    if (typeof node === "string") continue;
    found.push({ element: node, ancestors });
    found.push(...allElements(node.children, [...ancestors, node]));
  }
  return found;
}

function disabled(
  element: ViewElement,
  ancestors: readonly ViewElement[],
): boolean {
  const tag = element.tag.toLowerCase();
  if (tag !== "button" && tag !== "input" && tag !== "select") return false;
  if (hasAttr(element, "disabled")) return true;
  return ancestors.some((ancestor, index) => {
    if (
      ancestor.tag.toLowerCase() !== "fieldset" ||
      !hasAttr(ancestor, "disabled")
    ) {
      return false;
    }
    const legend = ancestor.children.find(
      (child) =>
        typeof child !== "string" && child.tag.toLowerCase() === "legend",
    );
    return legend === undefined || ancestors[index + 1] !== legend;
  });
}

function reachableCandidates(
  elements: readonly LocatedElement[],
): LocatedElement[] {
  return elements.filter(({ element, ancestors }) => {
    const tag = element.tag.toLowerCase();
    if (disabled(element, ancestors)) return false;
    if (tag === "input" && attr(element, "type")?.toLowerCase() === "hidden") {
      return false;
    }
    const tabindexText = attr(element, "tabindex");
    const match = tabindexText?.trim().match(/^[+-]?\d+/);
    const parsed = match ? Number(match[0]) : null;
    const tabindex =
      parsed !== null && Number.isSafeInteger(parsed) ? parsed : null;
    if (tabindex !== null && tabindex < 0) {
      return false;
    }
    if (tag === "button" || tag === "select" || tag === "input") return true;
    if (tag === "a" && attr(element, "href") !== undefined) return true;
    return tabindex !== null && tabindex >= 0;
  });
}

function groupContext(ancestors: readonly ViewElement[]): string {
  return ancestors
    .flatMap((ancestor) => {
      if (ancestor.tag.toLowerCase() !== "fieldset") return [];
      const legend = ancestor.children.find(
        (child) =>
          typeof child !== "string" && child.tag.toLowerCase() === "legend",
      );
      if (legend === undefined || typeof legend === "string") return [];
      return [text(legend.children)];
    })
    .filter(Boolean)
    .join(" / ");
}

function text(nodes: readonly ViewNode[]): string {
  return nodes
    .map((node) => (typeof node === "string" ? node : text(node.children)))
    .join("")
    .replace(/\s+/g, " ")
    .trim();
}

function formOf(
  submitter: ViewElement,
  ancestors: readonly ViewElement[],
  elements: readonly LocatedElement[],
): ViewElement | undefined {
  const formId = attr(submitter, "form");
  if (formId !== undefined) {
    return elements.find(
      ({ element }) =>
        element.tag.toLowerCase() === "form" && attr(element, "id") === formId,
    )?.element;
  }
  return [...ancestors]
    .reverse()
    .find((ancestor) => ancestor.tag.toLowerCase() === "form");
}

function targetFor(form: ViewElement, submitter: ViewElement): string {
  const fields: Field[] = [];
  let includedSubmitter = false;
  const visit = (
    nodes: readonly ViewNode[],
    ancestors: readonly ViewElement[],
  ) => {
    for (const node of nodes) {
      if (typeof node === "string") continue;
      const tag = node.tag.toLowerCase();
      if (!disabled(node, ancestors)) {
        if (tag === "input" && attr(node, "type")?.toLowerCase() === "hidden") {
          const name = attr(node, "name");
          if (name) fields.push([name, attr(node, "value") ?? ""]);
        }
        if (node === submitter) {
          includedSubmitter = true;
          const name = attr(node, "name");
          if (name) fields.push([name, attr(node, "value") ?? ""]);
        }
      }
      visit(node.children, [...ancestors, node]);
    }
  };
  visit(form.children, [form]);
  if (!includedSubmitter) {
    // The submitter can be owned by this form while sitting outside its subtree.
    if (attr(submitter, "form") !== undefined) {
      const name = attr(submitter, "name");
      if (name) fields.push([name, attr(submitter, "value") ?? ""]);
    }
  }
  return JSON.stringify(
    fields
      .map((field, index) => ({ field, index }))
      .sort((left, right) =>
        left.field[0] < right.field[0]
          ? -1
          : left.field[0] > right.field[0]
            ? 1
            : left.index - right.index,
      )
      .map(({ field }) => field),
  );
}

function isSubmitter(element: ViewElement): boolean {
  const tag = element.tag.toLowerCase();
  if (tag === "button")
    return (attr(element, "type") ?? "submit").toLowerCase() === "submit";
  return (
    tag === "input" &&
    ["submit", "image"].includes(
      (attr(element, "type") ?? "text").toLowerCase(),
    )
  );
}

/** Find equally announced keyboard submit controls that reach different form targets. */
export function findKeyboardActionAmbiguities(
  view: PickerView,
): KeyboardActionAmbiguity[] {
  const order = checkKeyboardReadingOrder(view);
  const elements = allElements(view.body);
  const candidates = reachableCandidates(elements);
  const byDocumentIndex = new Map<number, LocatedElement>();
  candidates.forEach((located, index) => byDocumentIndex.set(index, located));

  const reachable: ReachableControl[] = order.keyboardOrder.flatMap(
    (control) => {
      const located = byDocumentIndex.get(control.documentIndex);
      return located ? [{ control, located }] : [];
    },
  );
  const problems: KeyboardActionAmbiguity[] = [];
  for (let first = 0; first < reachable.length; first += 1) {
    const a = reachable[first]!;
    if (!isSubmitter(a.located.element)) continue;
    const formA = formOf(a.located.element, a.located.ancestors, elements);
    if (!formA) continue;
    const contextA = groupContext(a.located.ancestors);
    const targetA = targetFor(formA, a.located.element);
    for (let second = first + 1; second < reachable.length; second += 1) {
      const b = reachable[second]!;
      if (!isSubmitter(b.located.element)) continue;
      const formB = formOf(b.located.element, b.located.ancestors, elements);
      if (!formB) continue;
      const contextB = groupContext(b.located.ancestors);
      if (a.control.label !== b.control.label || contextA !== contextB)
        continue;
      if (targetA === targetFor(formB, b.located.element)) continue;
      problems.push({
        firstPosition: a.control.keyboardIndex + 1,
        secondPosition: b.control.keyboardIndex + 1,
        firstLabel: a.control.label,
        secondLabel: b.control.label,
        message: `Keyboard stops ${a.control.keyboardIndex + 1} and ${b.control.keyboardIndex + 1} both announce "${a.control.label}" in the same group but submit different targets.`,
      });
    }
  }
  return problems;
}

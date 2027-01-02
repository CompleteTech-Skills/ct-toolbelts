import {
  checkKeyboardReadingOrder,
  keyboardTabStop,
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

export type LocatedKeyboardAction = {
  readonly id: string;
  readonly label: string;
  readonly position: number;
  readonly target: string;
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
  if (formId !== undefined || hasAttr(submitter, "form")) {
    if (formId === undefined || formId === "") return undefined;
    return elements.find(
      ({ element }) =>
        element.tag.toLowerCase() === "form" && attr(element, "id") === formId,
    )?.element;
  }
  return [...ancestors]
    .reverse()
    .find((ancestor) => ancestor.tag.toLowerCase() === "form");
}

function ownerOf(
  control: LocatedElement,
  elements: readonly LocatedElement[],
): ViewElement | undefined {
  const explicitId = attr(control.element, "form");
  if (explicitId !== undefined || hasAttr(control.element, "form")) {
    if (explicitId === undefined || explicitId === "") return undefined;
    const referenced = elements.find(
      ({ element }) => attr(element, "id") === explicitId,
    )?.element;
    return referenced?.tag.toLowerCase() === "form" ? referenced : undefined;
  }
  return [...control.ancestors]
    .reverse()
    .find((ancestor) => ancestor.tag.toLowerCase() === "form");
}

function targetFor(
  form: ViewElement,
  submitter: ViewElement,
  elements: readonly LocatedElement[],
): string {
  const fields: Field[] = [];
  for (const located of elements) {
    const { element } = located;
    const tag = element.tag.toLowerCase();
    const isHidden =
      tag === "input" && attr(element, "type")?.toLowerCase() === "hidden";
    if (!isHidden && element !== submitter) continue;
    if (
      ownerOf(located, elements) !== form ||
      disabled(element, located.ancestors)
    )
      continue;
    const name = attr(element, "name");
    if (name) fields.push([name, attr(element, "value") ?? ""]);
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

/** Describe the action behind one currently reachable, identified keyboard control. */
export function keyboardActionForId(
  view: PickerView,
  id: string,
): LocatedKeyboardAction | null {
  const order = checkKeyboardReadingOrder(view);
  const elements = allElements(view.body);
  const located = elements.find(({ element }) => attr(element, "id") === id);
  if (!located) return null;
  const control = order.keyboardOrder.find((candidate) => candidate.id === id);
  if (!control) return null;
  const { element, ancestors } = located;
  const tag = element.tag.toLowerCase();
  let target: string | null = null;
  if (isSubmitter(element)) {
    const form = formOf(element, ancestors, elements);
    if (form)
      target = JSON.stringify(["submit", targetFor(form, element, elements)]);
  } else if (
    tag === "input" &&
    ["checkbox", "radio"].includes(
      (attr(element, "type") ?? "text").toLowerCase(),
    )
  ) {
    const form = ownerOf(located, elements);
    const name = attr(element, "name");
    const value = attr(element, "value");
    if (form && name && value !== undefined) {
      target = JSON.stringify([
        "choice",
        attr(form, "id") ?? "",
        attr(element, "type")?.toLowerCase() ?? "checkbox",
        name,
        value,
      ]);
    }
  }
  if (target === null) return null;
  return {
    id,
    label: control.label,
    position: control.keyboardIndex + 1,
    target,
  };
}

/** Find equally announced keyboard submit controls that reach different form targets. */
export function findKeyboardActionAmbiguities(
  view: PickerView,
): KeyboardActionAmbiguity[] {
  const order = checkKeyboardReadingOrder(view);
  const elements = allElements(view.body);
  const candidates = elements.filter(
    ({ element, ancestors }) => keyboardTabStop(element, ancestors) !== null,
  );
  const reachable: ReachableControl[] = order.keyboardOrder.map((control) => ({
    control,
    located: candidates[control.documentIndex]!,
  }));
  const problems: KeyboardActionAmbiguity[] = [];
  for (let first = 0; first < reachable.length; first += 1) {
    const a = reachable[first]!;
    if (!isSubmitter(a.located.element)) continue;
    const formA = formOf(a.located.element, a.located.ancestors, elements);
    if (!formA) continue;
    const contextA = groupContext(a.located.ancestors);
    const targetA = targetFor(formA, a.located.element, elements);
    for (let second = first + 1; second < reachable.length; second += 1) {
      const b = reachable[second]!;
      if (!isSubmitter(b.located.element)) continue;
      const formB = formOf(b.located.element, b.located.ancestors, elements);
      if (!formB) continue;
      const contextB = groupContext(b.located.ancestors);
      if (a.control.label !== b.control.label || contextA !== contextB)
        continue;
      if (targetA === targetFor(formB, b.located.element, elements)) continue;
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

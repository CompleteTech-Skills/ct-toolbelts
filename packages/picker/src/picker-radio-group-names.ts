import type { PickerView, ViewNode } from "./picker-view.ts";
import { checkKeyboardReadingOrder } from "./picker-keyboard-reading-order.ts";

type ElementNode = Exclude<ViewNode, string>;
type CollectedElement = {
  node: ElementNode;
  tag: string;
  ancestors: readonly ElementNode[];
};

export type RadioQuestionGroup = {
  formId: string | null;
  name: string;
  legend: string;
  questionText: string;
  optionNames: readonly string[];
  keyboardPositions: readonly number[];
};

export type IndistinguishableRadioGroups = {
  groups: readonly [
    RadioQuestionGroup,
    RadioQuestionGroup,
    ...RadioQuestionGroup[],
  ];
};

export type RadioGroupNamesReport = {
  indistinguishableGroups: readonly IndistinguishableRadioGroups[];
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

function normalized(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function rawTextOf(nodes: readonly ViewNode[]): string {
  return nodes
    .map((node) => (typeof node === "string" ? node : rawTextOf(node.children)))
    .join("");
}

function textOf(nodes: readonly ViewNode[]): string {
  return normalized(rawTextOf(nodes));
}

function rawOptionLabelText(nodes: readonly ViewNode[]): string {
  return nodes
    .map((node) => {
      if (typeof node === "string") return node;
      const tag = node.tag.toLowerCase();
      return tag === "input" || tag === "select" || tag === "option"
        ? ""
        : rawOptionLabelText(node.children);
    })
    .join("");
}

function optionLabelText(nodes: readonly ViewNode[]): string {
  return normalized(rawOptionLabelText(nodes));
}

function collect(
  nodes: readonly ViewNode[],
  ancestors: readonly ElementNode[] = [],
  elements: CollectedElement[] = [],
): CollectedElement[] {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    elements.push({ node, tag: node.tag.toLowerCase(), ancestors });
    collect(node.children, [...ancestors, node], elements);
  }
  return elements;
}

function hiddenOrDisabled(item: CollectedElement): boolean {
  if (hasAttribute(item.node, "hidden") || hasAttribute(item.node, "inert"))
    return true;
  if (attribute(item.node, "aria-hidden")?.toLowerCase() === "true")
    return true;
  if (hasAttribute(item.node, "disabled")) return true;
  if (
    item.ancestors.some(
      (ancestor) =>
        hasAttribute(ancestor, "hidden") ||
        hasAttribute(ancestor, "inert") ||
        attribute(ancestor, "aria-hidden")?.toLowerCase() === "true",
    )
  )
    return true;
  return item.ancestors.some((ancestor, index) => {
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
    return (
      firstLegend === undefined || item.ancestors[index + 1] !== firstLegend
    );
  });
}

function optionName(
  item: CollectedElement,
  byId: ReadonlyMap<string, ElementNode>,
  labelsByFor: ReadonlyMap<string, readonly ElementNode[]>,
): string {
  const labelledBy = attribute(item.node, "aria-labelledby");
  if (labelledBy !== undefined) {
    const value = labelledBy
      .trim()
      .split(/\s+/)
      .map((id) => byId.get(id))
      .filter((node): node is ElementNode => node !== undefined)
      .map((node) => textOf(node.children))
      .filter(Boolean)
      .join(" ");
    if (value) return value;
  }
  const ariaLabel = normalized(attribute(item.node, "aria-label") ?? "");
  if (ariaLabel) return ariaLabel;
  const id = attribute(item.node, "id");
  if (id !== undefined) {
    const labels = labelsByFor.get(id) ?? [];
    const value = labels
      .map((label) => optionLabelText(label.children))
      .filter(Boolean)
      .join(" ");
    if (value) return value;
  }
  for (let index = item.ancestors.length - 1; index >= 0; index -= 1) {
    const ancestor = item.ancestors[index]!;
    if (ancestor.tag.toLowerCase() !== "label") continue;
    const target = attribute(ancestor, "for");
    if (target === undefined || (id !== undefined && target === id)) {
      const value = optionLabelText(ancestor.children);
      if (value) return value;
    }
  }
  return normalized(attribute(item.node, "title") ?? "");
}

function referencedText(
  node: ElementNode,
  byId: ReadonlyMap<string, ElementNode>,
): string[] {
  return (attribute(node, "aria-describedby") ?? "")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => byId.get(id))
    .filter((target): target is ElementNode => target !== undefined)
    .map((target) => textOf(target.children))
    .filter(Boolean);
}

function questionFor(
  radios: readonly CollectedElement[],
  byId: ReadonlyMap<string, ElementNode>,
): { legend: string; questionText: string } {
  const item = radios[0]!;
  const fieldset = [...item.ancestors]
    .reverse()
    .find((ancestor) => ancestor.tag.toLowerCase() === "fieldset");
  const legendNode = fieldset?.children.find(
    (child) =>
      typeof child !== "string" && child.tag.toLowerCase() === "legend",
  );
  const legend =
    legendNode && typeof legendNode !== "string"
      ? textOf(legendNode.children)
      : "";
  const description = [
    ...(fieldset ? referencedText(fieldset, byId) : []),
    ...(legendNode && typeof legendNode !== "string"
      ? referencedText(legendNode, byId)
      : []),
    ...radios.flatMap((radio) => referencedText(radio.node, byId)),
  ];
  return { legend, questionText: [...new Set(description)].join(" ") };
}

function keyboardPositionByRadio(
  view: PickerView,
  radios: readonly CollectedElement[],
): Map<ElementNode, number> {
  const ids = new Map<ElementNode, string>();
  const occupied = new Set(
    collect(view.body).flatMap((item) => {
      const id = attribute(item.node, "id");
      return id === undefined ? [] : [id];
    }),
  );
  let sequence = 0;
  for (const item of collect(view.body)) {
    if (
      item.tag !== "input" ||
      (attribute(item.node, "type") ?? "").toLowerCase() !== "radio"
    )
      continue;
    let id: string;
    do {
      id = `picker-radio-order-${sequence++}`;
    } while (occupied.has(id));
    occupied.add(id);
    ids.set(item.node, id);
  }
  const withIds = (
    nodes: readonly ViewNode[],
    insideHidden = false,
  ): ViewNode[] =>
    nodes.map((node): ViewNode => {
      if (typeof node === "string") return node;
      const hidden =
        insideHidden ||
        hasAttribute(node, "hidden") ||
        hasAttribute(node, "inert");
      if (hidden) return "";
      const id = ids.get(node);
      return {
        ...node,
        attrs: id === undefined ? node.attrs : { ...node.attrs, id },
        children: withIds(node.children, hidden),
      };
    });
  const ordered = checkKeyboardReadingOrder({
    ...view,
    body: withIds(view.body),
  });
  const positions = new Map<string, number>();
  for (const control of ordered.keyboardOrder) {
    if (control.id !== null) positions.set(control.id, control.keyboardIndex);
  }
  return new Map(
    radios.flatMap((radio) => {
      const id = ids.get(radio.node);
      const position = id === undefined ? undefined : positions.get(id);
      return position === undefined ? [] : [[radio.node, position] as const];
    }),
  );
}

/** Find radio groups whose full visible question and option names are identical. */
export function checkRadioGroupNames(view: PickerView): RadioGroupNamesReport {
  const elements = collect(view.body);
  const byId = new Map<string, ElementNode>();
  const labelsByFor = new Map<string, ElementNode[]>();
  const formsById = new Map<string, ElementNode>();
  for (const item of elements) {
    const id = attribute(item.node, "id");
    if (id !== undefined && !byId.has(id)) byId.set(id, item.node);
    if (item.tag === "form" && id !== undefined && !formsById.has(id)) {
      formsById.set(id, item.node);
    }
    if (item.tag === "label") {
      const target = attribute(item.node, "for");
      if (target !== undefined) {
        labelsByFor.set(target, [
          ...(labelsByFor.get(target) ?? []),
          item.node,
        ]);
      }
    }
  }

  const groups = new Map<
    ElementNode | undefined,
    Map<string, CollectedElement[]>
  >();
  for (const item of elements) {
    if (
      item.tag !== "input" ||
      (attribute(item.node, "type") ?? "").toLowerCase() !== "radio"
    )
      continue;
    const name = attribute(item.node, "name");
    if (name === undefined || hiddenOrDisabled(item)) continue;
    const explicitForm = attribute(item.node, "form");
    const owner =
      explicitForm === undefined
        ? [...item.ancestors]
            .reverse()
            .find((ancestor) => ancestor.tag.toLowerCase() === "form")
        : formsById.get(explicitForm);
    const byName = groups.get(owner) ?? new Map<string, CollectedElement[]>();
    byName.set(name, [...(byName.get(name) ?? []), item]);
    groups.set(owner, byName);
  }

  const questions: RadioQuestionGroup[] = [];
  for (const [owner, byName] of groups) {
    for (const [name, radios] of byName) {
      if (radios.length < 2) continue;
      const question = questionFor(radios, byId);
      const optionNames = radios.map((radio) =>
        optionName(radio, byId, labelsByFor),
      );
      const positionsByRadio = keyboardPositionByRadio(view, radios);
      const positions = radios.flatMap((radio) => {
        const position = positionsByRadio.get(radio.node);
        return position === undefined ? [] : [position];
      });
      questions.push({
        formId: owner ? (attribute(owner, "id") ?? null) : null,
        name,
        ...question,
        optionNames,
        keyboardPositions: positions,
      });
    }
  }

  const signatures = new Map<string, RadioQuestionGroup[]>();
  for (const group of questions) {
    const signature = JSON.stringify([
      group.legend,
      group.questionText,
      group.optionNames,
    ]);
    signatures.set(signature, [...(signatures.get(signature) ?? []), group]);
  }
  return {
    indistinguishableGroups: [...signatures.values()]
      .filter((matches) => matches.length > 1)
      .map((matches) => ({
        groups: matches as [
          RadioQuestionGroup,
          RadioQuestionGroup,
          ...RadioQuestionGroup[],
        ],
      })),
  };
}

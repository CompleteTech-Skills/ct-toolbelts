import type { PickerView, ViewElement, ViewNode } from "./picker-view.ts";

const descriptionPrefix = "picker-new-window-";
const descriptionText = "Opens in a new window";

function attribute(
  attrs: Readonly<Record<string, string | true>>,
  name: string,
): string | true | undefined {
  const entry = Object.entries(attrs).find(
    ([key]) => key.toLowerCase() === name,
  );
  return entry?.[1];
}

function collectIds(nodes: readonly ViewNode[], ids: Set<string>): void {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    const id = attribute(node.attrs, "id");
    if (typeof id === "string") ids.add(id);
    collectIds(node.children, ids);
  }
}

function isDisclosure(node: ViewNode): boolean {
  return (
    typeof node !== "string" &&
    node.tag.toLowerCase() === "span" &&
    attribute(node.attrs, "hidden") === true &&
    typeof attribute(node.attrs, "id") === "string" &&
    (attribute(node.attrs, "id") as string).startsWith(descriptionPrefix) &&
    node.children.length === 1 &&
    node.children[0] === descriptionText
  );
}

function transformNodes(
  nodes: readonly ViewNode[],
  ids: Set<string>,
  nextId: { value: number },
): ViewNode[] {
  return nodes.map((node) => {
    if (typeof node === "string") return node;
    const children = transformNodes(node.children, ids, nextId);
    const transformed: ViewElement = { ...node, children };
    if (
      node.tag.toLowerCase() !== "a" ||
      typeof attribute(node.attrs, "href") !== "string" ||
      children.some(isDisclosure)
    ) {
      return transformed;
    }

    let id: string;
    do {
      id = `${descriptionPrefix}${nextId.value++}`;
    } while (ids.has(id));
    ids.add(id);

    const existingDescription = attribute(node.attrs, "aria-describedby");
    const references =
      typeof existingDescription === "string"
        ? existingDescription.trim().split(/\s+/).filter(Boolean)
        : [];
    const attrs = {
      ...node.attrs,
      "aria-describedby": [...references, id].join(" "),
    };
    return {
      ...transformed,
      attrs,
      children: [
        ...children,
        { tag: "span", attrs: { "aria-hidden": "true" }, children: [" ↗"] },
        {
          tag: "span",
          attrs: { id, hidden: true },
          children: [descriptionText],
        },
      ],
    };
  });
}

/** Adds a visible cue and accessible description to links opened separately. */
export function disclosePickerNewWindowLinks(view: PickerView): PickerView {
  const ids = new Set<string>();
  collectIds(view.body, ids);
  return {
    ...view,
    body: transformNodes(view.body, ids, { value: 1 }),
  };
}

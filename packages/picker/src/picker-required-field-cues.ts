import type { PickerView, ViewElement, ViewNode } from "./picker-view.ts";

export type RequiredFieldCueProblem = {
  readonly control: string;
  readonly group: string | null;
  readonly message: string;
};

type Entry = {
  readonly node: ViewElement;
  readonly ancestors: readonly ViewElement[];
  readonly form: ViewElement | undefined;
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

function textOf(nodes: readonly ViewNode[]): string {
  return nodes
    .map((node) => (typeof node === "string" ? node : textOf(node.children)))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

function containsNonGroupControl(
  node: ViewElement,
  radioNodes: ReadonlySet<ViewElement>,
): boolean {
  if (["input", "select", "textarea"].includes(node.tag.toLowerCase())) {
    return !radioNodes.has(node);
  }
  return node.children.some(
    (child) =>
      typeof child !== "string" && containsNonGroupControl(child, radioNodes),
  );
}

function groupInstructions(
  nodes: readonly ViewNode[],
  radioNodes: ReadonlySet<ViewElement>,
  otherControlIds: ReadonlySet<string>,
  otherDescriptionIds: ReadonlySet<string>,
): string {
  const text: string[] = [];
  let reachedRadio = false;
  const visit = (items: readonly ViewNode[]) => {
    for (const item of items) {
      if (reachedRadio) return;
      if (typeof item === "string") {
        if (cue(item) !== "optional") text.push(item);
      } else {
        if (radioNodes.has(item)) {
          reachedRadio = true;
          return;
        }
        if (
          new Set(["input", "select", "textarea"]).has(
            item.tag.toLowerCase(),
          ) ||
          containsNonGroupControl(item, radioNodes)
        ) {
          continue;
        }
        const id = attribute(item, "id");
        const target = attribute(item, "for");
        if (
          (id !== undefined && otherDescriptionIds.has(id)) ||
          (item.tag.toLowerCase() === "label" &&
            target !== undefined &&
            otherControlIds.has(target))
        ) {
          continue;
        }
        // An unassociated optional field note is not an instruction for the
        // radio group. Required group instructions remain useful here.
        if (cue(textOf([item])) === "optional") continue;
        visit(item.children);
      }
    }
  };
  visit(nodes);
  return text.join(" ").replace(/\s+/g, " ").trim();
}

function collect(
  nodes: readonly ViewNode[],
  ancestors: readonly ViewElement[] = [],
  entries: Entry[] = [],
): Entry[] {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    const path = [...ancestors, node];
    entries.push({
      node,
      ancestors,
      form: [...ancestors]
        .reverse()
        .find((item) => item.tag.toLowerCase() === "form"),
    });
    collect(node.children, path, entries);
  }
  return entries;
}

function isDisabled(entry: Entry): boolean {
  if (hasAttribute(entry.node, "disabled")) return true;
  return entry.ancestors.some((ancestor, index) => {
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
      firstLegend === undefined || entry.ancestors[index + 1] !== firstLegend
    );
  });
}

function isControl(entry: Entry): boolean {
  const tag = entry.node.tag.toLowerCase();
  if (tag === "select" || tag === "textarea") return true;
  if (tag !== "input") return false;
  return !new Set(["hidden", "button", "submit", "reset", "image"]).has(
    (attribute(entry.node, "type") ?? "text").toLowerCase(),
  );
}

function isRequired(entry: Entry): boolean {
  return (
    hasAttribute(entry.node, "required") ||
    (attribute(entry.node, "aria-required") ?? "").trim().toLowerCase() ===
      "true"
  );
}

function associatedLabelText(
  entry: Entry,
  elements: readonly Entry[],
): string | undefined {
  const id = attribute(entry.node, "id");
  for (const candidate of elements) {
    if (candidate.node.tag.toLowerCase() !== "label") continue;
    const target = attribute(candidate.node, "for");
    const wraps = entry.ancestors.includes(candidate.node);
    if (
      (wraps && (target === undefined || target === id)) ||
      (id !== undefined && target === id)
    ) {
      const text = textOf(candidate.node.children);
      if (text) return text;
    }
  }
  return undefined;
}

function labelFor(entry: Entry, elements: readonly Entry[]): string {
  const label = associatedLabelText(entry, elements);
  if (label !== undefined) return label;
  const ariaLabel = (attribute(entry.node, "aria-label") ?? "").trim();
  return ariaLabel || (attribute(entry.node, "name") ?? "Unnamed control");
}

function describedText(entry: Entry, elements: readonly Entry[]): string[] {
  const ids = (attribute(entry.node, "aria-describedby") ?? "")
    .split(/\s+/)
    .filter(Boolean);
  return elements.flatMap(({ node }) => {
    if (!ids.includes(attribute(node, "id") ?? "")) return [];
    const text = textOf(node.children);
    return text ? [text] : [];
  });
}

function cue(text: string): "required" | "optional" | null {
  if (
    /\b(optional|not required|may leave .{0,40} blank|can skip)\b/i.test(text)
  ) {
    return "optional";
  }
  if (
    /\b(required|mandatory|must (?:be )?(?:completed|provided|selected|chosen|entered|choose)|need(?:ed)? to (?:complete|provide|select|choose|enter))\b/i.test(
      text,
    )
  ) {
    return "required";
  }
  return null;
}

function groupLegend(
  ancestors: readonly ViewElement[],
): { fieldset: ViewElement; label: string } | null {
  const fieldset = [...ancestors]
    .reverse()
    .find((item) => item.tag.toLowerCase() === "fieldset");
  if (fieldset === undefined) return null;
  const legend = fieldset.children.find(
    (child) =>
      typeof child !== "string" && child.tag.toLowerCase() === "legend",
  );
  if (legend === undefined || typeof legend === "string") return null;
  const label = textOf(legend.children);
  return label ? { fieldset, label } : null;
}

function radioIdentity(entry: Entry): string | null {
  if (
    entry.node.tag.toLowerCase() !== "input" ||
    (attribute(entry.node, "type") ?? "text").toLowerCase() !== "radio"
  ) {
    return null;
  }
  const name = (attribute(entry.node, "name") ?? "").trim();
  return name || null;
}

/** Find explicit visible required/optional instructions that conflict with control state. */
export function requiredFieldCueProblems(
  view: PickerView,
): RequiredFieldCueProblem[] {
  const elements = collect(view.body);
  const controls = elements.filter(isControl);
  const handledRadioGroups = new Set<string>();
  const problems: RequiredFieldCueProblem[] = [];

  for (const entry of controls) {
    if (isDisabled(entry)) continue;
    const radioName = radioIdentity(entry);
    const radio = radioName !== null;
    let label = labelFor(entry, elements);
    let group: string | null = null;
    let related: Entry[] = [entry];
    let state = isRequired(entry);
    let cueText = [label, ...describedText(entry, elements)];

    if (radio) {
      const key = `${elements.findIndex((item) => item.node === entry.form)}:${radioName}`;
      if (handledRadioGroups.has(key)) continue;
      handledRadioGroups.add(key);
      related = controls.filter(
        (candidate) =>
          radioIdentity(candidate) === radioName &&
          candidate.form === entry.form,
      );
      related = related.filter((candidate) => !isDisabled(candidate));
      if (related.length === 0) continue;
      state = related.some(isRequired);
      label = radioName;
      const legend = groupLegend(entry.ancestors);
      group = legend?.label ?? null;
      const radioNodes = new Set(related.map((item) => item.node));
      const otherControls = controls.filter(
        (candidate) => !related.includes(candidate),
      );
      const otherControlIds = new Set(
        otherControls
          .map((item) => attribute(item.node, "id"))
          .filter((id): id is string => id !== undefined),
      );
      const otherDescriptionIds = new Set(
        otherControls.flatMap((item) =>
          (attribute(item.node, "aria-describedby") ?? "")
            .split(/\s+/)
            .filter(Boolean),
        ),
      );
      cueText = [
        group ?? "",
        ...(legend === null
          ? []
          : [
              groupInstructions(
                legend.fieldset.children,
                radioNodes,
                otherControlIds,
                otherDescriptionIds,
              ),
            ]),
        ...related.flatMap((item) => [
          associatedLabelText(item, elements) ?? "",
          ...describedText(item, elements),
        ]),
      ];
    }

    const visibleState = cue(cueText.join(" "));
    if (visibleState === null || (visibleState === "required") === state)
      continue;
    const message =
      visibleState === "required"
        ? `${label} is described as required but is not marked required to assistive technology. Add required or aria-required="true", or change the visible instruction.`
        : `${label} is marked required to assistive technology but is described as optional. Remove required and aria-required, or change the visible instruction.`;
    problems.push({ control: label, group, message });
  }
  return problems;
}

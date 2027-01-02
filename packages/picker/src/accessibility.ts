import {
  PICKER_ANNOUNCEMENT_ID,
  PICKER_MAIN_ID,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";
import type { ScoreWarning } from "./score-warning.ts";
import { scoreWarningText } from "./score-warning.ts";

export type AccessibilityProblem = {
  rule:
    | "name"
    | "label"
    | "keyboard"
    | "heading"
    | "duplicate-id"
    | "group"
    | "reference"
    | "live-region";
  message: string;
};

type ElementNode = Exclude<ViewNode, string>;

function attribute(node: ElementNode, name: string): string | undefined {
  const entry = Object.entries(node.attrs).find(
    ([key]) => key.toLowerCase() === name,
  );
  return entry && typeof entry[1] === "string" ? entry[1] : undefined;
}

function hasAttribute(node: ElementNode, name: string): boolean {
  return Object.keys(node.attrs).some((key) => key.toLowerCase() === name);
}

function parseTabindex(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const match = value.trim().match(/^[+-]?\d+/);
  return match ? Number(match[0]) : undefined;
}

function isHiddenInput(node: ElementNode, tag: string): boolean {
  return (
    tag === "input" &&
    (attribute(node, "type") ?? "").toLowerCase() === "hidden"
  );
}

function isLabelableControl(node: ElementNode): boolean {
  const tag = node.tag.toLowerCase();
  return (
    tag === "select" ||
    tag === "button" ||
    (tag === "input" && !isHiddenInput(node, tag))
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

function isEnabledNativeAction(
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

function isAriaHidden(node: ElementNode): boolean {
  return (attribute(node, "aria-hidden") ?? "").trim().toLowerCase() === "true";
}

function describeAction(
  node: ElementNode,
  tag: string,
  text: string,
  ariaLabel: string,
  id: string | undefined,
): string {
  const label = ariaLabel || text;
  if (id !== undefined && label) {
    return `${tag} "${label}" (#${id})`;
  }
  if (id !== undefined) {
    return `${tag} #${id}`;
  }
  if (label) {
    return `${tag} "${label}"`;
  }
  const name = attribute(node, "name");
  if (name !== undefined && name !== "") {
    return `${tag} [name="${name}"]`;
  }
  return tag;
}

function textOf(nodes: readonly ViewNode[]): string {
  return nodes
    .map((node) => (typeof node === "string" ? node : textOf(node.children)))
    .join("")
    .trim();
}

function hasReferencedName(
  node: ElementNode,
  textById: ReadonlyMap<string, string>,
): boolean {
  return (attribute(node, "aria-labelledby") ?? "")
    .split(/\s+/)
    .some((target) => target !== "" && textById.get(target));
}

function unnamedOptionPositions(
  select: ElementNode,
  textById: ReadonlyMap<string, string>,
): number[] {
  const positions: number[] = [];
  let position = 0;
  for (const option of select.children) {
    if (typeof option === "string" || option.tag.toLowerCase() !== "option") {
      continue;
    }
    position += 1;
    if (
      hasAttribute(option, "disabled") ||
      hasAttribute(option, "hidden") ||
      hasAttribute(option, "inert")
    ) {
      continue;
    }
    if (
      !textOf(option.children) &&
      !attribute(option, "label")?.trim() &&
      !attribute(option, "aria-label")?.trim() &&
      !hasReferencedName(option, textById)
    ) {
      positions.push(position);
    }
  }
  return positions;
}

function collect(
  nodes: readonly ViewNode[],
  ancestors: readonly ElementNode[] = [],
  elements: ElementNode[] = [],
  paths = new Map<ElementNode, readonly ElementNode[]>(),
): {
  elements: ElementNode[];
  paths: Map<ElementNode, readonly ElementNode[]>;
} {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    elements.push(node);
    paths.set(node, ancestors);
    collect(node.children, [...ancestors, node], elements, paths);
  }
  return { elements, paths };
}

function isHiddenFromAssistiveTechnology(node: ElementNode): boolean {
  return (
    hasAttribute(node, "hidden") ||
    (attribute(node, "aria-hidden") ?? "").trim().toLowerCase() === "true"
  );
}

function hiddenReason(node: ElementNode): string {
  return hasAttribute(node, "hidden") ? "hidden" : 'aria-hidden="true"';
}

function visibleTextOf(nodes: readonly ViewNode[]): string {
  return nodes
    .map((node) => {
      if (typeof node === "string") return node;
      if (isHiddenFromAssistiveTechnology(node)) return "";
      return visibleTextOf(node.children);
    })
    .join("")
    .trim();
}

function fieldsetWithLegend(
  ancestors: readonly ElementNode[],
): ElementNode | undefined {
  return ancestors.find((ancestor) => {
    if (ancestor.tag.toLowerCase() !== "fieldset") return false;
    const firstLegend = ancestor.children.find(
      (child): child is ElementNode =>
        typeof child !== "string" && child.tag.toLowerCase() === "legend",
    );
    return (
      firstLegend !== undefined &&
      !isHiddenFromAssistiveTechnology(firstLegend) &&
      visibleTextOf(firstLegend.children) !== ""
    );
  });
}

export function accessibilityProblems(
  view: PickerView,
): AccessibilityProblem[] {
  const problems: AccessibilityProblem[] = [];
  const { elements, paths } = collect(view.body);
  const ids = new Set(
    elements.flatMap((node) => {
      const id = attribute(node, "id");
      return id === undefined ? [] : [id];
    }),
  );
  const textById = new Map(
    elements.flatMap((node) => {
      const id = attribute(node, "id");
      return id === undefined ? [] : [[id, textOf(node.children)] as const];
    }),
  );
  const seenIds = new Set([PICKER_MAIN_ID, PICKER_ANNOUNCEMENT_ID]);
  const radios = new Map<ElementNode | undefined, Map<string, ElementNode[]>>();
  for (const node of elements) {
    if (
      node.tag.toLowerCase() === "input" &&
      (attribute(node, "type") ?? "").toLowerCase() === "radio"
    ) {
      const name = attribute(node, "name");
      if (name !== undefined) {
        const form = (paths.get(node) ?? []).find(
          (ancestor) => ancestor.tag.toLowerCase() === "form",
        );
        const groups = radios.get(form) ?? new Map<string, ElementNode[]>();
        groups.set(name, [...(groups.get(name) ?? []), node]);
        radios.set(form, groups);
      }
    }
  }
  const checkedRadioGroups = new Map<ElementNode | undefined, Set<string>>();
  let selectPosition = 0;
  let firstHeadingSeen = false;
  let previousHeading = 2;

  for (const node of elements) {
    const tag = node.tag.toLowerCase();
    const ariaLabel = (attribute(node, "aria-label") ?? "").trim();
    const text = textOf(node.children);
    const id = attribute(node, "id");
    const ancestors = paths.get(node) ?? [];

    if ((tag === "button" || tag === "a") && !text && !ariaLabel) {
      problems.push({
        rule: "name",
        message: `${tag} needs visible text or a non-empty aria-label.`,
      });
    }

    if (tag === "input" || tag === "select") {
      const hidden = isHiddenInput(node, tag);
      const wrappingLabel = ancestors.some((ancestor) => {
        if (
          ancestor.tag.toLowerCase() !== "label" ||
          textOf(ancestor.children) === "" ||
          hasAttribute(ancestor, "for")
        )
          return false;
        return true;
      });
      const matchingLabel =
        id !== undefined &&
        elements.some(
          (candidate) =>
            candidate.tag.toLowerCase() === "label" &&
            attribute(candidate, "for") === id &&
            textOf(candidate.children) !== "",
        );
      if (!hidden && !wrappingLabel && !matchingLabel && !ariaLabel) {
        problems.push({
          rule: "label",
          message: `${tag} needs a visible label or a non-empty aria-label.`,
        });
      }
    }

    const role = (attribute(node, "role") ?? "").trim().toLowerCase();
    const tabindexValue = parseTabindex(attribute(node, "tabindex"));
    const hasPositiveTabindex =
      tabindexValue !== undefined && tabindexValue > 0;
    const hasInvalidRole =
      (role === "button" && tag !== "button") ||
      (role === "link" &&
        (tag !== "a" || attribute(node, "href") === undefined));
    const hasNegativeTabindexOnEnabledAction =
      tabindexValue !== undefined &&
      tabindexValue < 0 &&
      isEnabledNativeAction(node, tag, ancestors);
    const isSelfAriaHidden = isAriaHidden(node);
    const isAncestorAriaHidden = ancestors.some(isAriaHidden);
    const isHiddenOrInert =
      hasAttribute(node, "hidden") ||
      hasAttribute(node, "inert") ||
      ancestors.some(
        (ancestor) =>
          hasAttribute(ancestor, "hidden") || hasAttribute(ancestor, "inert"),
      );
    const isKeyboardReachableHiddenAction =
      (isSelfAriaHidden || isAncestorAriaHidden) &&
      !isHiddenOrInert &&
      (tabindexValue === undefined || tabindexValue >= 0) &&
      isEnabledNativeAction(node, tag, ancestors);

    if (hasPositiveTabindex || hasInvalidRole) {
      problems.push({
        rule: "keyboard",
        message:
          "Avoid positive tabindex and button or link roles on other elements.",
      });
    } else if (hasNegativeTabindexOnEnabledAction) {
      problems.push({
        rule: "keyboard",
        message: `Enabled ${tag} must not use negative tabindex.`,
      });
    }

    if (isKeyboardReachableHiddenAction) {
      const hiddenBy = isSelfAriaHidden
        ? "aria-hidden"
        : "an aria-hidden ancestor";
      problems.push({
        rule: "keyboard",
        message: `Keyboard-reachable ${describeAction(node, tag, text, ariaLabel, id)} is hidden from assistive technology by ${hiddenBy}.`,
      });
    }

    if (tag === "select") {
      selectPosition += 1;
      if (!isHiddenOrInert && !isDisabledControl(node, tag, ancestors)) {
        const control = describeAction(
          node,
          `select ${selectPosition}`,
          "",
          ariaLabel,
          id,
        );
        for (const position of unnamedOptionPositions(node, textById)) {
          problems.push({
            rule: "name",
            message: `${control} option ${position} needs a readable name.`,
          });
        }
      }
    }

    if (/^h[1-6]$/.test(tag)) {
      const level = Number(tag[1]);
      if (
        level === 1 ||
        (!firstHeadingSeen && level !== 2) ||
        (firstHeadingSeen && level > previousHeading + 1)
      ) {
        problems.push({
          rule: "heading",
          message:
            "View headings must start at h2, contain no h1, and not skip a level when descending.",
        });
      }
      firstHeadingSeen = true;
      previousHeading = level;
      if (!text && !ariaLabel && !hasReferencedName(node, textById)) {
        problems.push({
          rule: "heading",
          message: `View heading ${tag} needs a readable name.`,
        });
      }
    }

    if (id !== undefined) {
      if (seenIds.has(id)) {
        problems.push({
          rule: "duplicate-id",
          message: `The id "${id}" is used more than once.`,
        });
      }
      seenIds.add(id);
    }

    for (const referenceName of [
      "for",
      "aria-describedby",
      "aria-labelledby",
    ]) {
      const reference = attribute(node, referenceName);
      if (reference === undefined) continue;
      const targets =
        referenceName === "for"
          ? [reference]
          : reference.trim().split(/\s+/).filter(Boolean);
      const missingTargets = targets.filter((target) => !ids.has(target));
      if (missingTargets.length > 0) {
        problems.push({
          rule: "reference",
          message:
            missingTargets.length === 1
              ? `${referenceName} refers to missing id "${missingTargets[0]}".`
              : `${referenceName} refers to missing ids: ${missingTargets.map((target) => `"${target}"`).join(", ")}.`,
        });
      }
      if (referenceName === "for") {
        const target = elements.find(
          (candidate) => attribute(candidate, "id") === reference,
        );
        if (target !== undefined && !isLabelableControl(target)) {
          const targetTag = target.tag.toLowerCase();
          const targetDescription = isHiddenInput(target, targetTag)
            ? 'input[type="hidden"]'
            : targetTag;
          problems.push({
            rule: "label",
            message: `label for must target a labelable control; id "${reference}" targets ${targetDescription}.`,
          });
        }
      }
    }

    if (role === "status" || role === "alert") {
      const reasons: string[] = [];
      if ((attribute(node, "aria-live") ?? "").trim().toLowerCase() === "off") {
        reasons.push('aria-live="off"');
      }
      if (isHiddenFromAssistiveTechnology(node)) {
        reasons.push(hiddenReason(node));
      } else {
        const hiddenAncestor = ancestors.find(isHiddenFromAssistiveTechnology);
        if (hiddenAncestor !== undefined) {
          reasons.push(
            `hidden ancestor ${hiddenAncestor.tag.toLowerCase()} (${hiddenReason(hiddenAncestor)})`,
          );
        }
      }
      if (reasons.length > 0) {
        const regionLabel =
          id !== undefined && id.trim() !== ""
            ? `Live region "${id.trim()}" (${tag} role="${role}")`
            : `Live region ${tag} (role="${role}")`;
        problems.push({
          rule: "live-region",
          message: `${regionLabel} contradicts live announcements because it has ${reasons.join(" and ")}.`,
        });
      }
    }

    if (
      tag === "input" &&
      (attribute(node, "type") ?? "").toLowerCase() === "radio"
    ) {
      const name = attribute(node, "name");
      const form = ancestors.find(
        (ancestor) => ancestor.tag.toLowerCase() === "form",
      );
      const checkedNames = checkedRadioGroups.get(form) ?? new Set<string>();
      if (name !== undefined && !checkedNames.has(name)) {
        checkedNames.add(name);
        checkedRadioGroups.set(form, checkedNames);
        const group = radios.get(form)?.get(name) ?? [];
        const fieldset = fieldsetWithLegend(ancestors);
        if (
          !fieldset ||
          group.some((radio) => !paths.get(radio)?.includes(fieldset))
        ) {
          problems.push({
            rule: "group",
            message: `Radio group "${name}" needs a fieldset with a visible legend.`,
          });
        }
      }
    }
  }

  return problems;
}

export function contrastRatio(foreground: string, background: string): number {
  const luminance = (colour: string): number => {
    if (!/^#[\da-f]{6}$/i.test(colour)) {
      throw new TypeError("Colours must use #rrggbb format");
    }
    const channels = [1, 3, 5].map(
      (index) => parseInt(colour.slice(index, index + 2), 16) / 255,
    );
    const [red, green, blue] = channels.map((channel) =>
      channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4,
    );
    return 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!;
  };
  const first = luminance(foreground);
  const second = luminance(background);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

export function meetsContrast(
  foreground: string,
  background: string,
  use: "text" | "control",
): boolean {
  return contrastRatio(foreground, background) >= (use === "text" ? 4.5 : 3);
}

export function announceResults(found: number, skipped: number): string {
  return `${found} ${found === 1 ? "result" : "results"} found; ${skipped} ${skipped === 1 ? "item" : "items"} skipped.`;
}

export function announceScoreChange(
  before: ScoreWarning | null,
  after: ScoreWarning,
): string | null {
  if (before !== null && scoreWarningText(before) === scoreWarningText(after)) {
    return null;
  }
  return `Load score ${scoreWarningText(after)}`;
}

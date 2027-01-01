import {
  calculateLoadScore,
  type LoadItem,
  type LoadScore,
  type LoadScoreInput,
} from "../../core/src/load-score.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";
import {
  describeScore,
  scoreWarningText,
  type DescribeScoreOptions,
  type ScoreWarning,
} from "./score-warning.ts";

export type NamedLoadItem = LoadItem & {
  readonly id: string;
  readonly name: string;
};

export type RevealDefinitionScoreInput = Omit<LoadScoreInput, "items"> & {
  readonly items: readonly NamedLoadItem[];
};

export type WarningRevealNextDefinitionInput = {
  readonly before: RevealDefinitionScoreInput;
  readonly after: RevealDefinitionScoreInput;
  readonly options: DescribeScoreOptions;
};

export type RevealedDefinitionChangeKind = "first-definition" | "expansion";

export type RevealedDefinitionChange = {
  readonly id: string;
  readonly name: string;
  readonly displayName: string;
  readonly kind: RevealedDefinitionChangeKind;
  readonly wasHidden: boolean;
  readonly itemCountDelta: 0 | 1;
  readonly tokenDelta: number;
};

export type WarningRevealNextDefinition = {
  readonly beforeScore: LoadScore;
  readonly afterScore: LoadScore;
  readonly beforeWarning: ScoreWarning;
  readonly afterWarning: ScoreWarning;
  readonly itemCountDelta: number;
  readonly tokenDelta: number;
  readonly levelChanged: boolean;
  readonly changes: readonly RevealedDefinitionChange[];
  readonly confirmationText: string;
  readonly view: PickerView;
};

function validateSnapshot(
  label: string,
  snapshot: RevealDefinitionScoreInput,
): Map<string, NamedLoadItem> {
  if (
    !snapshot ||
    typeof snapshot !== "object" ||
    !Array.isArray(snapshot.items)
  ) {
    throw new TypeError(`${label} snapshot must include an items array`);
  }
  const byId = new Map<string, NamedLoadItem>();
  for (const item of snapshot.items) {
    if (
      !item ||
      typeof item !== "object" ||
      typeof item.id !== "string" ||
      item.id.length === 0 ||
      typeof item.name !== "string" ||
      item.name.length === 0
    ) {
      throw new TypeError(`${label} items need non-empty id and name strings`);
    }
    if (byId.has(item.id)) {
      throw new TypeError(`${label} item IDs must be unique`);
    }
    byId.set(item.id, item);
  }
  return byId;
}

function isCountedInContext(item: LoadItem): boolean {
  if (item.inContext !== undefined || item.residentTokens !== undefined) {
    return (
      item.inContext !== false &&
      Boolean(item.loaded || item.resident || item.inContext) &&
      !(item.kind === "tool" && item.definitionInContext === false)
    );
  }
  return (
    Boolean(item.loaded || item.resident) &&
    !(item.kind === "tool" && item.definitionInContext === false)
  );
}

function cleanNumber(value: number): number {
  const rounded = Math.round(value);
  if (Math.abs(value - rounded) < 1e-9) return rounded;
  return Number(value.toPrecision(12));
}

function formatQuantity(value: number): string {
  return String(cleanNumber(value));
}

function formatSignedDelta(value: number): string {
  const cleaned = cleanNumber(value);
  if (cleaned > 0) return `+${cleaned}`;
  return String(cleaned);
}

function confirmationNote(warning: ScoreWarning): string {
  if (warning.confirm === "click") {
    return "A person must confirm before loading.";
  }
  if (warning.confirm === "waiting") {
    return "Waiting for a person to confirm before loading.";
  }
  return "No confirmation click is required.";
}

function scoreSection(title: string, warning: ScoreWarning): ViewNode {
  const children: ViewNode[] = [
    el("p", {}, `${warning.symbol} ${warning.label}: ${warning.score}`),
  ];
  if (warning.message !== null) children.push(el("p", {}, warning.message));
  if (warning.note !== null) children.push(el("p", {}, warning.note));
  return el(
    "section",
    { "aria-label": title },
    el("h2", {}, title),
    ...children,
  );
}

function formatChangeLine(change: RevealedDefinitionChange): string {
  const deltaText = formatSignedDelta(change.tokenDelta);
  if (change.kind === "first-definition") {
    const origin = change.wasHidden
      ? "first definition entered context from hidden"
      : "first definition entered context";
    return `${change.displayName}: ${origin} (+1 item, ${deltaText} tokens).`;
  }
  return `${change.displayName}: expanded definition already counted (0 items, ${deltaText} tokens).`;
}

function formatTransitionLine(
  beforeWarning: ScoreWarning,
  afterWarning: ScoreWarning,
): string {
  if (beforeWarning.level === afterWarning.level) {
    if (beforeWarning.score === afterWarning.score) {
      return `Warning level stayed ${afterWarning.label} at ${afterWarning.score}.`;
    }
    return `Warning level stayed ${afterWarning.label}; the displayed score moved from ${beforeWarning.score} to ${afterWarning.score}.`;
  }
  return `Warning level changed from ${beforeWarning.label} (${beforeWarning.score}) to ${afterWarning.label} (${afterWarning.score}).`;
}

/**
 * Produce a read-only picker explanation of a warning transition when
 * previously hidden code-mode tool definitions enter context.
 * Uses the real calculateLoadScore, describeScore, and scoreWarningText
 * functions and never runs scripts or approves a load.
 */
export function explainWarningRevealNextDefinition(
  input: WarningRevealNextDefinitionInput,
): WarningRevealNextDefinition {
  const beforeById = validateSnapshot("before", input.before);
  validateSnapshot("after", input.after);

  const nameCounts = new Map<string, number>();
  for (const item of input.after.items) {
    nameCounts.set(item.name, (nameCounts.get(item.name) ?? 0) + 1);
  }
  const repeatedNames = new Set(
    [...nameCounts].filter(([, count]) => count > 1).map(([name]) => name),
  );

  const beforeScore = Object.freeze(calculateLoadScore(input.before));
  const afterScore = Object.freeze(calculateLoadScore(input.after));
  const beforeWarning = Object.freeze(
    describeScore(beforeScore, input.options),
  );
  const afterWarning = Object.freeze(describeScore(afterScore, input.options));

  const changes: RevealedDefinitionChange[] = [];
  for (const afterItem of input.after.items) {
    if (afterItem.kind !== "tool") continue;
    const beforeItem = beforeById.get(afterItem.id);
    const wasCounted = beforeItem ? isCountedInContext(beforeItem) : false;
    const nowCounted = isCountedInContext(afterItem);
    if (!nowCounted) continue;

    const displayName = repeatedNames.has(afterItem.name)
      ? `${afterItem.name} (id: ${afterItem.id})`
      : afterItem.name;

    if (!wasCounted) {
      changes.push(
        Object.freeze({
          id: afterItem.id,
          name: afterItem.name,
          displayName,
          kind: "first-definition" as const,
          wasHidden:
            beforeItem !== undefined &&
            beforeItem.kind === "tool" &&
            beforeItem.definitionInContext === false,
          itemCountDelta: 1 as const,
          tokenDelta: cleanNumber(afterItem.tokens),
        }),
      );
      continue;
    }

    if (beforeItem && afterItem.tokens > beforeItem.tokens) {
      changes.push(
        Object.freeze({
          id: afterItem.id,
          name: afterItem.name,
          displayName,
          kind: "expansion" as const,
          wasHidden: false,
          itemCountDelta: 0 as const,
          tokenDelta: cleanNumber(afterItem.tokens - beforeItem.tokens),
        }),
      );
    }
  }

  const frozenChanges = Object.freeze(changes);
  const itemCountDelta = cleanNumber(
    afterScore.itemCount - beforeScore.itemCount,
  );
  const tokenDelta = cleanNumber(
    afterScore.tokensUsed - beforeScore.tokensUsed,
  );
  const levelChanged = beforeWarning.level !== afterWarning.level;
  const confirmationText = confirmationNote(afterWarning);
  const exactWarningText = scoreWarningText(afterWarning);

  const changeLines = frozenChanges.map(formatChangeLine);
  const countLine = `items: ${formatQuantity(beforeScore.itemCount)} to ${formatQuantity(afterScore.itemCount)} (${formatSignedDelta(itemCountDelta)})`;
  const tokenLine = `tokens: ${formatQuantity(beforeScore.tokensUsed)} to ${formatQuantity(afterScore.tokensUsed)} (${formatSignedDelta(tokenDelta)})`;

  const body: ViewNode[] = [
    el("p", {}, el("strong", {}, `Current load warning: ${exactWarningText}`)),
    el("p", {}, confirmationText),
    scoreSection("Before reveal", beforeWarning),
    scoreSection("After reveal", afterWarning),
    el("p", {}, formatTransitionLine(beforeWarning, afterWarning)),
    el("ul", {}, el("li", {}, countLine), el("li", {}, tokenLine)),
  ];

  if (changeLines.length === 0) {
    body.push(
      el(
        "p",
        {},
        "No new tool definitions became visible and no counted definition expanded.",
      ),
    );
  } else {
    body.push(
      el(
        "section",
        { "aria-label": "Revealed tool definitions" },
        el("h2", {}, "Revealed tool definitions"),
        el("ul", {}, ...changeLines.map((line) => el("li", {}, line))),
      ),
    );
  }

  const announcement =
    changeLines.length === 0
      ? `${exactWarningText} ${confirmationText} No new tool definitions became visible.`
      : `${exactWarningText} ${confirmationText} ${changeLines.join(" ")}`;

  const view: PickerView = Object.freeze({
    title: "Revealed tool definition",
    body: Object.freeze(body),
    announcement,
  });

  return Object.freeze({
    beforeScore,
    afterScore,
    beforeWarning,
    afterWarning,
    itemCountDelta,
    tokenDelta,
    levelChanged,
    changes: frozenChanges,
    confirmationText,
    view,
  });
}

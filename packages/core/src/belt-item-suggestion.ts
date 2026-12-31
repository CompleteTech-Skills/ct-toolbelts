import { calculateLoadScore } from "./load-score.ts";
import type { LoadScore, LoadScoreInput } from "./load-score.ts";

export type SuggestItem = {
  id: string;
  name: string;
  description: string;
  kind: "skill" | "tool";
  tokens: number;
  private: boolean;
};

export type AskNeeded = (o: {
  job: string;
  item: { name: string; description: string };
}) => Promise<{ needed: boolean; confidence: number }>;

export type ItemSuggestion = {
  keep: SuggestItem[];
  leaveOut: SuggestItem[];
  suggestedScore: LoadScore;
  fullScore: LoadScore;
  choices: ["suggested", "full", "cancel"] | ["full", "cancel"];
  originalOrder?: string[];
};

const fullBelts = new WeakMap<ItemSuggestion, SuggestItem[]>();

function cloneItem(item: SuggestItem): SuggestItem {
  return {
    id: item.id,
    name: item.name,
    description: item.description,
    kind: item.kind,
    tokens: item.tokens,
    private: item.private,
  };
}

function score(
  items: readonly SuggestItem[],
  context: Omit<LoadScoreInput, "items">,
): LoadScore {
  return calculateLoadScore({
    ...context,
    items: items.map(({ kind, tokens }) => ({ kind, tokens, loaded: true })),
  });
}

function reconstructOriginalOrder(s: ItemSuggestion): SuggestItem[] | null {
  const order: unknown = s.originalOrder;
  const combined = [...s.keep, ...s.leaveOut];
  if (!Array.isArray(order) || order.length !== combined.length) return null;

  const byId = new Map<string, SuggestItem>();
  for (const item of combined) {
    if (
      typeof item !== "object" ||
      item === null ||
      typeof item.id !== "string" ||
      byId.has(item.id)
    ) {
      return null;
    }
    byId.set(item.id, item);
  }

  const ordered: SuggestItem[] = [];
  const seen = new Set<string>();
  for (const id of order) {
    if (typeof id !== "string" || seen.has(id)) return null;
    const item = byId.get(id);
    if (item === undefined) return null;
    seen.add(id);
    ordered.push(cloneItem(item));
  }

  return ordered.length === byId.size ? ordered : null;
}

export async function suggestItems(o: {
  job: string;
  items: readonly SuggestItem[];
  ask: AskNeeded | null;
  mayAsk: boolean;
  mayAskPrivate: boolean;
  minConfidence: number;
  context: Omit<LoadScoreInput, "items">;
}): Promise<ItemSuggestion> {
  const minConfidence = o.minConfidence;
  if (
    !Number.isFinite(minConfidence) ||
    minConfidence < 0 ||
    minConfidence > 1
  ) {
    throw new RangeError("minConfidence must be between 0 and 1");
  }

  const job = o.job;
  const ask = o.ask;
  const mayAsk = o.mayAsk;
  const mayAskPrivate = o.mayAskPrivate;
  const context: Omit<LoadScoreInput, "items"> = { ...o.context };
  const snapshot = o.items.map(cloneItem);

  const keep: SuggestItem[] = [];
  const leaveOut: SuggestItem[] = [];
  for (const item of snapshot) {
    if (
      ask === null ||
      mayAsk !== true ||
      (item.private && mayAskPrivate !== true)
    ) {
      keep.push(item);
      continue;
    }

    try {
      const answer: unknown = await ask({
        job,
        item: { name: item.name, description: item.description },
      });
      if (
        typeof answer === "object" &&
        answer !== null &&
        "needed" in answer &&
        "confidence" in answer &&
        typeof answer.needed === "boolean" &&
        typeof answer.confidence === "number" &&
        Number.isFinite(answer.confidence) &&
        answer.confidence >= 0 &&
        answer.confidence <= 1 &&
        !(answer.needed === false && answer.confidence >= minConfidence)
      ) {
        keep.push(item);
      } else if (
        typeof answer === "object" &&
        answer !== null &&
        "needed" in answer &&
        "confidence" in answer &&
        answer.needed === false &&
        typeof answer.confidence === "number" &&
        Number.isFinite(answer.confidence) &&
        answer.confidence >= minConfidence &&
        answer.confidence <= 1
      ) {
        leaveOut.push(item);
      } else {
        keep.push(item);
      }
    } catch {
      keep.push(item);
    }
  }

  if (keep.length === 0 || leaveOut.length === 0) {
    keep.splice(0, keep.length, ...snapshot);
    leaveOut.length = 0;
  }

  const result: ItemSuggestion = {
    keep,
    leaveOut,
    suggestedScore: score(keep, context),
    fullScore: score(snapshot, context),
    choices: leaveOut.length
      ? ["suggested", "full", "cancel"]
      : ["full", "cancel"],
    originalOrder: snapshot.map((item) => item.id),
  };
  fullBelts.set(result, snapshot.map(cloneItem));
  return result;
}

export function chooseSuggestion(
  s: ItemSuggestion,
  answer: unknown,
):
  | { status: "load"; items: SuggestItem[]; canLoadLater: SuggestItem[] }
  | { status: "cancelled" }
  | { status: "needs-choice" } {
  if (!s.choices.includes(answer as never)) return { status: "needs-choice" };
  if (answer === "cancel") return { status: "cancelled" };
  if (answer === "full") {
    const cached = fullBelts.get(s);
    if (cached !== undefined) {
      return {
        status: "load",
        items: cached.map(cloneItem),
        canLoadLater: [],
      };
    }
    if (Object.hasOwn(s, "originalOrder") && s.originalOrder !== undefined) {
      const ordered = reconstructOriginalOrder(s);
      if (ordered === null) return { status: "needs-choice" };
      return {
        status: "load",
        items: ordered,
        canLoadLater: [],
      };
    }
    return {
      status: "load",
      items: [...s.keep, ...s.leaveOut].map(cloneItem),
      canLoadLater: [],
    };
  }
  if (answer === "suggested" && s.choices[0] === "suggested") {
    return {
      status: "load",
      items: s.keep.map(cloneItem),
      canLoadLater: s.leaveOut.map(cloneItem),
    };
  }
  return { status: "needs-choice" };
}

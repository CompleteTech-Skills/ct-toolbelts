import {
  limitOptions,
  type DecisionAnswer,
  type DecisionModel,
  type ModelOption,
} from "./decision-model.ts";

export const DEFAULT_MIN_CONFIDENCE = 0.6; // starting value, to be tested in #193

export type PreparedPick =
  | {
      allowed: true;
      job: string;
      options: ModelOption[];
      ids: ReadonlyMap<string, string>;
    }
  | { allowed: false; reason: string };

export type PickResult = {
  pick: { kind: "item"; id: string } | { kind: "neither" } | null;
  confidence: number | null;
  basis: "model" | "index";
  reason: string;
  order: string[];
};

const REASON_NO_MODEL = "No decision model is available.";
const REASON_CANCELLED = "Decision model search was cancelled.";
const REASON_EMPTY_ORDER = "No items are available to pick.";
const REASON_NOT_ALLOWED = "Decision model use was not allowed.";
const REASON_PREPARE_FAILED =
  "Could not prepare options for the decision model.";
const REASON_NO_OPTIONS = "No options fit the decision model request.";
const REASON_MODEL_FAILED = "Decision model request failed.";
const REASON_BAD_RESPONSE = "Decision model returned an invalid answer.";
const REASON_UNKNOWN_OPTION = "Decision model referenced an unknown option.";
const REASON_LOW_CONFIDENCE =
  "Decision model confidence was below the minimum.";
const REASON_SEVERAL_NOT_BELT =
  "Several items are needed and the best option is not a belt.";
const REASON_NONE = "Decision model judged that no listed option fits.";
const REASON_POOR_FIT =
  "Decision model judged that the best listed option does not fit.";
const REASON_ITEM = "Decision model suggested a listed option.";

function indexResult(order: readonly string[], reason: string): PickResult {
  return {
    pick: null,
    confidence: null,
    basis: "index",
    reason,
    order: [...order],
  };
}

function isValidConfidence(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= 1
  );
}

function parseFirstAnswers(answers: unknown):
  | {
      ok: true;
      amount: Extract<DecisionAnswer, { type: "amount" }>;
      best: Extract<DecisionAnswer, { type: "best" }>;
    }
  | { ok: false } {
  if (!Array.isArray(answers) || answers.length !== 2) return { ok: false };
  let amount: Extract<DecisionAnswer, { type: "amount" }> | undefined;
  let best: Extract<DecisionAnswer, { type: "best" }> | undefined;
  for (const answer of answers) {
    if (!answer || typeof answer !== "object") return { ok: false };
    const record = answer as Record<string, unknown>;
    if (record.type === "amount") {
      if (amount !== undefined) return { ok: false };
      if (
        record.value !== "one" &&
        record.value !== "several" &&
        record.value !== "none"
      ) {
        return { ok: false };
      }
      if (!isValidConfidence(record.confidence)) return { ok: false };
      amount = {
        type: "amount",
        value: record.value,
        confidence: record.confidence,
      };
    } else if (record.type === "best") {
      if (best !== undefined) return { ok: false };
      if (typeof record.option !== "string") return { ok: false };
      if (!isValidConfidence(record.confidence)) return { ok: false };
      best = {
        type: "best",
        option: record.option,
        confidence: record.confidence,
      };
    } else {
      return { ok: false };
    }
  }
  if (amount === undefined || best === undefined) return { ok: false };
  return { ok: true, amount, best };
}

function parseFitsAnswer(
  answers: unknown,
  expectedOption: string,
):
  | { ok: true; fits: Extract<DecisionAnswer, { type: "fits" }> }
  | { ok: false } {
  if (!Array.isArray(answers) || answers.length !== 1) return { ok: false };
  const answer = answers[0];
  if (!answer || typeof answer !== "object") return { ok: false };
  const record = answer as Record<string, unknown>;
  if (record.type !== "fits") return { ok: false };
  if (typeof record.option !== "string" || record.option !== expectedOption) {
    return { ok: false };
  }
  if (typeof record.fits !== "boolean") return { ok: false };
  if (!isValidConfidence(record.confidence)) return { ok: false };
  return {
    ok: true,
    fits: {
      type: "fits",
      option: record.option,
      fits: record.fits,
      confidence: record.confidence,
    },
  };
}

export async function pickItem(o: {
  order: readonly string[];
  prepare: () => Promise<PreparedPick>;
  model: DecisionModel | null;
  minConfidence?: number;
  signal?: AbortSignal;
}): Promise<PickResult> {
  const minConfidence = o.minConfidence ?? DEFAULT_MIN_CONFIDENCE;
  if (
    typeof minConfidence !== "number" ||
    !Number.isFinite(minConfidence) ||
    minConfidence < 0 ||
    minConfidence > 1
  ) {
    throw new RangeError("minConfidence must be a number from 0 to 1.");
  }

  const order = [...o.order];
  if (order.length === 0) return indexResult(order, REASON_EMPTY_ORDER);
  if (o.model === null) return indexResult(order, REASON_NO_MODEL);
  if (o.signal?.aborted) return indexResult(order, REASON_CANCELLED);

  let prepared: PreparedPick;
  try {
    prepared = await o.prepare();
  } catch {
    return indexResult(
      order,
      o.signal?.aborted ? REASON_CANCELLED : REASON_PREPARE_FAILED,
    );
  }
  if (o.signal?.aborted) return indexResult(order, REASON_CANCELLED);
  if (!prepared || !prepared.allowed) {
    return indexResult(order, REASON_NOT_ALLOWED);
  }

  const options = limitOptions(prepared.job, prepared.options);
  if (options.length === 0) return indexResult(order, REASON_NO_OPTIONS);

  const sentOptions = new Map<string, ModelOption>();
  const mappedIds = new Set<string>();
  const orderSet = new Set(order);
  for (const option of options) {
    if (sentOptions.has(option.id)) {
      return indexResult(order, REASON_PREPARE_FAILED);
    }
    if (!prepared.ids.has(option.id)) {
      return indexResult(order, REASON_PREPARE_FAILED);
    }
    const realId = prepared.ids.get(option.id);
    if (
      realId === undefined ||
      !orderSet.has(realId) ||
      mappedIds.has(realId)
    ) {
      return indexResult(order, REASON_PREPARE_FAILED);
    }
    sentOptions.set(option.id, option);
    mappedIds.add(realId);
  }

  let firstResult;
  try {
    firstResult = await o.model.ask(
      {
        job: prepared.job,
        options,
        questions: [{ type: "amount" }, { type: "best" }],
      },
      o.signal,
    );
  } catch {
    return indexResult(
      order,
      o.signal?.aborted ? REASON_CANCELLED : REASON_MODEL_FAILED,
    );
  }
  if (o.signal?.aborted) return indexResult(order, REASON_CANCELLED);
  if (!firstResult || !firstResult.ok) {
    return indexResult(order, REASON_MODEL_FAILED);
  }

  const first = parseFirstAnswers(firstResult.answers);
  if (!first.ok) return indexResult(order, REASON_BAD_RESPONSE);

  const bestOption = sentOptions.get(first.best.option);
  if (bestOption === undefined) {
    return indexResult(order, REASON_UNKNOWN_OPTION);
  }

  if (first.amount.value === "none") {
    if (first.amount.confidence < minConfidence) {
      return indexResult(order, REASON_LOW_CONFIDENCE);
    }
    return {
      pick: { kind: "neither" },
      confidence: first.amount.confidence,
      basis: "model",
      reason: REASON_NONE,
      order,
    };
  }

  const realId = prepared.ids.get(first.best.option);
  if (realId === undefined || !orderSet.has(realId)) {
    return indexResult(order, REASON_UNKNOWN_OPTION);
  }

  if (first.amount.value === "several" && bestOption.kind !== "belt") {
    return indexResult(order, REASON_SEVERAL_NOT_BELT);
  }

  if (
    first.amount.confidence < minConfidence ||
    first.best.confidence < minConfidence
  ) {
    return indexResult(order, REASON_LOW_CONFIDENCE);
  }

  let secondResult;
  try {
    secondResult = await o.model.ask(
      {
        job: prepared.job,
        options,
        questions: [{ type: "fits", option: first.best.option }],
      },
      o.signal,
    );
  } catch {
    return indexResult(
      order,
      o.signal?.aborted ? REASON_CANCELLED : REASON_MODEL_FAILED,
    );
  }
  if (o.signal?.aborted) return indexResult(order, REASON_CANCELLED);
  if (!secondResult || !secondResult.ok) {
    return indexResult(order, REASON_MODEL_FAILED);
  }

  const second = parseFitsAnswer(secondResult.answers, first.best.option);
  if (!second.ok) return indexResult(order, REASON_BAD_RESPONSE);

  if (second.fits.confidence < minConfidence) {
    return indexResult(order, REASON_LOW_CONFIDENCE);
  }

  const confidence = Math.min(
    first.amount.confidence,
    first.best.confidence,
    second.fits.confidence,
  );
  if (!second.fits.fits) {
    return {
      pick: { kind: "neither" },
      confidence,
      basis: "model",
      reason: REASON_POOR_FIT,
      order,
    };
  }

  return {
    pick: { kind: "item", id: realId },
    confidence,
    basis: "model",
    reason: REASON_ITEM,
    order,
  };
}

import { estimateItemSize } from "./item-size.ts";

export type ModelOption = {
  id: string;
  kind: "skill" | "tool" | "belt";
  name: string;
  description?: string;
};
export type DecisionQuestion =
  { type: "amount" } | { type: "best" } | { type: "fits"; option: string };
export type DecisionAnswer =
  | { type: "amount"; value: "one" | "several" | "none"; confidence: number }
  | { type: "best"; option: string; confidence: number }
  | { type: "fits"; option: string; fits: boolean; confidence: number };
export type DecisionRequest = {
  job: string;
  options: readonly ModelOption[];
  questions: readonly DecisionQuestion[];
};
export type DecisionFailure =
  | "off"
  | "no-key"
  | "refused-key"
  | "no-credit"
  | "limit-reached"
  | "offline"
  | "timeout"
  | "unavailable"
  | "bad-response"
  | "invalid-request";
export type DecisionUsage = {
  inputTokens: number;
  estimatedCostUsd: number | null;
};
export type DecisionResult =
  | { ok: true; answers: DecisionAnswer[]; usage: DecisionUsage }
  | { ok: false; kind: DecisionFailure; message: string };
export interface DecisionModel {
  readonly id: string;
  ask(request: DecisionRequest, signal?: AbortSignal): Promise<DecisionResult>;
}

const MAX_OPTIONS = 255;
const MAX_ESTIMATED_TOKENS = 24_000;
// The Jev request adds JSON keys and repeats each option's name and
// description in a best-question criteria map.
const REQUEST_OVERHEAD_TOKENS = 512;

function optionSize(option: ModelOption): number {
  const optionText = `${option.id}${option.kind}${option.name}${option.description ?? ""}`;
  const bestCriteria = option.description
    ? `${option.name}: ${option.description}`
    : option.name;
  return estimateItemSize(optionText) + estimateItemSize(bestCriteria);
}

export function limitOptions(
  job: string,
  options: readonly ModelOption[],
): ModelOption[] {
  let tokens = estimateItemSize(job) + REQUEST_OVERHEAD_TOKENS;
  const limited: ModelOption[] = [];
  for (const option of options) {
    if (limited.length >= MAX_OPTIONS) break;
    const size = optionSize(option);
    if (tokens + size > MAX_ESTIMATED_TOKENS) break;
    limited.push(option);
    tokens += size;
  }
  return limited;
}

export function createUsageMeter(): {
  add(u: DecisionUsage): void;
  total(): { requests: number } & DecisionUsage;
} {
  let requests = 0;
  let inputTokens = 0;
  let estimatedCostUsd = 0;
  let hasUnknownCost = false;
  return {
    add(usage) {
      requests += 1;
      inputTokens += usage.inputTokens;
      if (usage.estimatedCostUsd === null) hasUnknownCost = true;
      else estimatedCostUsd += usage.estimatedCostUsd;
    },
    total() {
      return {
        requests,
        inputTokens,
        estimatedCostUsd: hasUnknownCost ? null : estimatedCostUsd,
      };
    },
  };
}

import type {
  ContextKey,
  ContextSizeAnswer,
  ContextSizeStore,
} from "../../core/src/context-size-setting.ts";
import type { ContextReport } from "../../core/src/available-context.ts";
import type { ContextPromptRequest } from "./context-prompt-flow.ts";

export type ContextModelObservation = {
  readonly key: ContextKey;
  readonly report: ContextReport;
};

export type OutstandingContextStatus =
  "reported" | "saved-masked" | "saved" | "skipped" | "unanswered";

export type OutstandingContextModel = {
  readonly key: Readonly<ContextKey>;
  readonly status: OutstandingContextStatus;
  readonly report: Readonly<ContextReport>;
  readonly reportedSize: number | null;
  readonly saved: ContextSizeAnswer;
  readonly effectiveSize: number | null;
  readonly effectiveEstimate: boolean;
  readonly sizeLabel: string;
  /** Request for the existing explicit edit route; skipped prompts get no route. */
  readonly editRequest: ContextPromptRequest | null;
};

export type ReviewOutstandingContextModelsInput = {
  readonly observations: readonly ContextModelObservation[];
  readonly store: Pick<ContextSizeStore, "get">;
  readonly personPresent?: boolean;
};

function pairId(key: ContextKey): string {
  return JSON.stringify([key.agent, key.model]);
}

function copyAnswer(answer: ContextSizeAnswer): ContextSizeAnswer {
  return answer.state === "set"
    ? Object.freeze({ state: "set", tokens: answer.tokens })
    : Object.freeze({ state: answer.state });
}

function validateObservation(observation: ContextModelObservation): void {
  if (
    typeof observation?.key?.agent !== "string" ||
    observation.key.agent.trim() === "" ||
    typeof observation.key?.model !== "string" ||
    observation.key.model.trim() === ""
  ) {
    throw new TypeError("agent and model must not be blank");
  }
  for (const field of ["totalWindow", "freeSpace"] as const) {
    const value = observation.report?.[field];
    if (value !== null && (!Number.isFinite(value) || value < 0)) {
      throw new RangeError(
        `${field} must be a finite non-negative number or null`,
      );
    }
  }
}

/**
 * Creates a read-only, latest-observation-per-pair review. It reads saved
 * answers but never records or changes one.
 */
export async function reviewOutstandingContextModels(
  input: ReviewOutstandingContextModelsInput,
): Promise<readonly OutstandingContextModel[]> {
  const store = input.store;
  const personPresent = input.personPresent ?? true;
  const latest = new Map<string, ContextModelObservation>();
  for (const observation of input.observations) {
    const copy: ContextModelObservation = {
      key: Object.freeze({
        agent: observation?.key?.agent,
        model: observation?.key?.model,
      }),
      report: Object.freeze({
        totalWindow: observation?.report?.totalWindow,
        freeSpace: observation?.report?.freeSpace,
      }),
    };
    validateObservation(copy);
    latest.set(pairId(copy.key), copy);
  }

  const rows = await Promise.all(
    [...latest.values()].map(async ({ key, report }) => {
      const saved = copyAnswer(await store.get(key));
      const reportedSize = report.totalWindow;
      const status: OutstandingContextStatus =
        reportedSize !== null
          ? saved.state === "set"
            ? "saved-masked"
            : "reported"
          : saved.state === "set"
            ? "saved"
            : saved.state === "skipped"
              ? "skipped"
              : "unanswered";
      const effectiveSize =
        reportedSize ?? (saved.state === "set" ? saved.tokens : null);
      const effectiveEstimate = reportedSize === null && saved.state === "set";
      const sizeLabel =
        effectiveSize === null
          ? "Context size not known"
          : `Context size: ${effectiveSize} tokens${effectiveEstimate ? " (estimate)" : ""}`;
      const editRequest =
        saved.state === "set"
          ? Object.freeze({
              key: Object.freeze({ agent: key.agent, model: key.model }),
              report: Object.freeze({
                totalWindow: report.totalWindow,
                freeSpace: report.freeSpace,
              }),
              personPresent,
            })
          : null;

      return Object.freeze({
        key,
        status,
        report,
        reportedSize,
        saved,
        effectiveSize,
        effectiveEstimate,
        sizeLabel,
        editRequest,
      });
    }),
  );
  return Object.freeze(rows);
}

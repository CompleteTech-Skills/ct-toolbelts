import { limitOptions } from "../../core/src/decision-model.ts";
import type { ModelOption } from "../../core/src/decision-model.ts";
import { el } from "./picker-view.ts";
import type { PickerView, ViewElement } from "./picker-view.ts";

export type ModelDisclosureCandidate = ModelOption & {
  visibility: "public" | "private";
};

export type ModelDisclosureEmptyPreviewSnapshot = {
  receiver: { id: string; name: string; host: string };
  hosted: boolean;
  on: boolean;
  job: string;
  candidates: readonly ModelDisclosureCandidate[];
};

function shortlist(
  job: string,
  candidates: readonly ModelDisclosureCandidate[],
): ModelDisclosureCandidate[] {
  const byId = new Map(
    candidates.map((candidate) => [candidate.id, candidate]),
  );
  return limitOptions(job, candidates).flatMap((option) => {
    const candidate = byId.get(option.id);
    return candidate === undefined ? [] : [candidate];
  });
}

function emptyMessage(total: number, eligible: number): string {
  if (total === 0) return "No candidates are available for this example.";
  if (eligible === 0) {
    return `All ${total} ${total === 1 ? "candidate is" : "candidates are"} excluded by the current visibility choice.`;
  }
  return "No candidates fit in this example.";
}

function candidateRows(
  candidates: readonly ModelDisclosureCandidate[],
): ViewElement {
  return el(
    "ul",
    {},
    ...candidates.map((candidate) =>
      el(
        "li",
        {},
        `${candidate.kind}: ${candidate.name}${candidate.description === undefined ? "" : ` — ${candidate.description}`}`,
      ),
    ),
  );
}

/** Build a read-only preview of the decision model's prepared example payload. */
export function modelDisclosureEmptyPreview(
  snapshot: ModelDisclosureEmptyPreviewSnapshot,
  includePrivate: boolean,
): PickerView {
  const eligible = snapshot.candidates.filter(
    (candidate) => includePrivate || candidate.visibility === "public",
  );
  const prepared = shortlist(snapshot.job, eligible);
  const excludedCount = snapshot.candidates.length - eligible.length;
  const empty = prepared.length === 0;
  const status = snapshot.on
    ? "Decision model is on; this is the example payload."
    : "Decision model is off; no data is sent.";
  const receiverText = snapshot.hosted
    ? "The job description and example list would leave this computer."
    : "The model and example run on this computer.";

  const body = [
    el(
      "p",
      {},
      `Receiver: ${snapshot.receiver.name} (${snapshot.receiver.host})`,
    ),
    el("p", {}, status),
    el("p", {}, receiverText),
    el("p", {}, "Read-only example. Not sent. No settings changed."),
    el("h2", {}, "Example of what the receiver would see"),
    el("p", {}, snapshot.job),
    el("p", {}, `Candidates available: ${snapshot.candidates.length}`),
    el("p", {}, `Candidates excluded by visibility: ${excludedCount}`),
    ...(empty
      ? [el("p", {}, emptyMessage(snapshot.candidates.length, eligible.length))]
      : [candidateRows(prepared)]),
    ...(!snapshot.on
      ? [el("p", {}, "If turned on, the receiver would see this example.")]
      : []),
  ];

  return {
    title: "Decision model example preview",
    body,
    announcement: `${snapshot.on ? "Decision model on" : "Decision model off"}; ${prepared.length} ${prepared.length === 1 ? "candidate" : "candidates"} shown; ${excludedCount} excluded by visibility${empty ? `. ${emptyMessage(snapshot.candidates.length, eligible.length)}` : ""}.`,
  };
}

import { el } from "./picker-view.ts";
import type { PickerView } from "./picker-view.ts";

export type ModelSettingsExampleCandidate = {
  kind: "skill" | "tool" | "belt";
  name: string;
  description?: string;
  visibility: "public" | "private";
};

export type ModelSettingsExampleSnapshot = {
  receiver: { id: string; name: string; host: string };
  hosted: boolean;
  job: string;
  candidates: readonly ModelSettingsExampleCandidate[];
};

function privateOmissionText(count: number): string {
  if (count === 0) return "No private candidates omitted.";
  return `${count} private candidate${count === 1 ? "" : "s"} omitted.`;
}

/** Build a read-only settings example from one receiver and candidate snapshot. */
export function modelSettingsExampleRefresh(
  snapshot: ModelSettingsExampleSnapshot,
  includePrivate: boolean,
): PickerView {
  const visible = snapshot.candidates.filter(
    (candidate) => includePrivate || candidate.visibility === "public",
  );
  const omitted = includePrivate
    ? 0
    : snapshot.candidates.filter(
        (candidate) => candidate.visibility === "private",
      ).length;
  const omissionText = privateOmissionText(omitted);

  return {
    title: "Decision model example",
    body: [
      el(
        "p",
        {},
        `Receiver: ${snapshot.receiver.name} (${snapshot.receiver.host})`,
      ),
      el(
        "p",
        {},
        snapshot.hosted
          ? "The job description and the example short list leave this computer."
          : "The model and example run on this computer.",
      ),
      el("h2", {}, "Example of what is sent"),
      el("p", {}, snapshot.job),
      el(
        "ul",
        {},
        ...visible.map((candidate) =>
          el(
            "li",
            {},
            `${candidate.kind}: ${candidate.name}${candidate.description === undefined ? "" : ` — ${candidate.description}`}`,
          ),
        ),
      ),
      el("p", {}, omissionText),
      el(
        "p",
        {},
        includePrivate
          ? "Private candidates included in this example."
          : "Private candidates excluded from this example.",
      ),
    ],
    announcement: `Example refreshed for ${snapshot.receiver.name} at ${snapshot.receiver.host}; ${includePrivate ? "private candidates included" : "private candidates excluded"}; ${omissionText}`,
  };
}

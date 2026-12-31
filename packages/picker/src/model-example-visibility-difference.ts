import { limitOptions } from "../../core/src/decision-model.ts";
import type { ModelOption } from "../../core/src/decision-model.ts";
import { el } from "./picker-view.ts";
import type { PickerView, ViewElement } from "./picker-view.ts";

export type ModelExampleReceiver = {
  id: string;
  name: string;
  host: string;
};

export type ModelExampleCandidate = ModelOption & {
  visibility: "public" | "private";
};

export type ModelExampleVisibilitySnapshot = {
  receiver: ModelExampleReceiver;
  hosted: boolean;
  job: string;
  candidates: readonly ModelExampleCandidate[];
};

function requireText(value: string, label: string): void {
  if (value.trim() === "") {
    throw new TypeError(`${label} must be a non-empty string`);
  }
}

function validateSnapshot(
  snapshot: ModelExampleVisibilitySnapshot,
): Map<string, ModelExampleCandidate> {
  requireText(snapshot.receiver.id, "Receiver id");
  requireText(snapshot.receiver.name, "Receiver name");
  requireText(snapshot.receiver.host, "Receiver host");

  const byId = new Map<string, ModelExampleCandidate>();
  for (const candidate of snapshot.candidates) {
    requireText(candidate.id, "Candidate id");
    if (
      candidate.visibility !== "public" &&
      candidate.visibility !== "private"
    ) {
      throw new TypeError(
        `Candidate ${candidate.id} has invalid visibility: ${String(candidate.visibility)}`,
      );
    }
    if (byId.has(candidate.id)) {
      throw new TypeError(`Duplicate candidate id: ${candidate.id}`);
    }
    byId.set(candidate.id, candidate);
  }
  return byId;
}

function pluralize(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function formatPublicOption(option: ModelExampleCandidate): string {
  const description =
    option.description === undefined ? "" : ` — ${option.description}`;
  return `${option.kind}: ${option.name} (${option.id})${description}`;
}

function formatWithVisibility(option: ModelExampleCandidate): string {
  const description =
    option.description === undefined ? "" : ` — ${option.description}`;
  return `${option.kind} (${option.visibility}): ${option.name} (${option.id})${description}`;
}

function renderShortlist(
  options: readonly ModelExampleCandidate[],
  totalCandidates: number,
  includePrivate: boolean,
): ViewElement {
  if (totalCandidates === 0) {
    return el("p", {}, "No candidates supplied.");
  }
  if (options.length === 0) {
    return el(
      "p",
      {},
      includePrivate
        ? "No options fit in this example."
        : "No public options in this example.",
    );
  }
  return el(
    "ul",
    {},
    ...options.map((option) =>
      el(
        "li",
        {},
        includePrivate
          ? formatWithVisibility(option)
          : formatPublicOption(option),
      ),
    ),
  );
}

/**
 * Build a read-only picker view comparing the decision model example shortlist
 * with and without the separate private-data choice using existing option limits.
 *
 * When `includePrivate` is false, no private names, identifiers, or descriptions
 * appear in the returned view text, markup, or announcement.
 */
export function modelExampleVisibilityDifference(
  snapshot: ModelExampleVisibilitySnapshot,
  includePrivate: boolean,
): PickerView {
  const byId = validateSnapshot(snapshot);
  const publicCandidates = snapshot.candidates.filter(
    (candidate) => candidate.visibility === "public",
  );
  const privateTotal = snapshot.candidates.length - publicCandidates.length;

  const publicOnly: ModelExampleCandidate[] = [];
  for (const option of limitOptions(snapshot.job, publicCandidates)) {
    const candidate = byId.get(option.id);
    if (candidate !== undefined) publicOnly.push(candidate);
  }

  const withPrivate: ModelExampleCandidate[] = [];
  const withPrivateIds = new Set<string>();
  for (const option of limitOptions(snapshot.job, snapshot.candidates)) {
    const candidate = byId.get(option.id);
    if (candidate !== undefined) {
      withPrivate.push(candidate);
      withPrivateIds.add(candidate.id);
    }
  }

  const addedPrivate = withPrivate.filter(
    (candidate) => candidate.visibility === "private",
  );
  const displacedPublic = publicOnly.filter(
    (candidate) => !withPrivateIds.has(candidate.id),
  );
  const privateLeftOutByLimit = privateTotal - addedPrivate.length;

  const addedCount = addedPrivate.length;
  const displacedCount = displacedPublic.length;

  const receiverLabel = `Receiver: ${snapshot.receiver.name} (${snapshot.receiver.host}) [${snapshot.receiver.id}]`;
  const dataPathLabel = snapshot.hosted
    ? "This example shows what would leave this computer."
    : "This example shows what would stay on this computer.";

  const body: ViewElement[] = [
    el("p", {}, receiverLabel),
    el(
      "p",
      {},
      "Read-only example. Not sent. No consent collected. No settings changed.",
    ),
    el("p", {}, dataPathLabel),
    el(
      "p",
      {},
      includePrivate
        ? "Private candidates included in this example."
        : "Private candidates excluded from this example.",
    ),
    el("h2", {}, "Difference from public-only example"),
    el(
      "ul",
      {},
      el(
        "li",
        {},
        includePrivate
          ? `Newly included private options: ${addedCount}`
          : `Newly included private options if allowed: ${addedCount}`,
      ),
      el(
        "li",
        {},
        includePrivate
          ? `Public options displaced by limit: ${displacedCount}`
          : `Public options displaced by limit if allowed: ${displacedCount}`,
      ),
      el(
        "li",
        {},
        includePrivate
          ? `Private candidates left out by limit: ${privateLeftOutByLimit}`
          : `Private candidates excluded: ${privateTotal}`,
      ),
    ),
  ];

  if (includePrivate && displacedPublic.length > 0) {
    body.push(
      el(
        "p",
        {},
        `Displaced public options: ${displacedPublic.map((option) => `${option.name} (${option.id})`).join(", ")}`,
      ),
    );
  }

  body.push(
    el("h2", {}, "Example of what is sent"),
    el("p", {}, snapshot.job),
    renderShortlist(
      includePrivate ? withPrivate : publicOnly,
      snapshot.candidates.length,
      includePrivate,
    ),
  );

  const announcement = `Read-only example for ${snapshot.receiver.name} (${snapshot.receiver.host}) [${snapshot.receiver.id}]; ${includePrivate ? "private candidates included" : "private candidates excluded"}; ${pluralize(addedCount, "newly included private option", "newly included private options")}; ${pluralize(displacedCount, "public option displaced", "public options displaced")}.`;

  return {
    title: "Decision model example visibility difference",
    body,
    announcement,
  };
}

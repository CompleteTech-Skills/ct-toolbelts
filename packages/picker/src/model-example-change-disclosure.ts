import { el } from "./picker-view.ts";
import type { PickerView, ViewElement } from "./picker-view.ts";

export type ModelExampleChangeCandidate = {
  id: string;
  kind: "skill" | "tool" | "belt";
  name: string;
  description?: string;
  visibility: "public" | "private";
};

export type ModelExampleChangeSnapshot = {
  receiver: { id: string; name: string; host: string };
  hosted: boolean;
  on: boolean;
  includePrivate: boolean;
  job: string;
  candidates: readonly ModelExampleChangeCandidate[];
};

function requireText(value: string, label: string): void {
  if (value.trim() === "") throw new TypeError(`${label} must not be empty`);
}

function validate(snapshot: ModelExampleChangeSnapshot): void {
  requireText(snapshot.receiver.id, "Receiver id");
  requireText(snapshot.receiver.name, "Receiver name");
  requireText(snapshot.receiver.host, "Receiver host");
  requireText(snapshot.job, "Example job");
  const ids = new Set<string>();
  for (const candidate of snapshot.candidates) {
    requireText(candidate.id, "Candidate id");
    requireText(candidate.name, "Candidate name");
    if (ids.has(candidate.id)) {
      throw new TypeError(`Duplicate candidate id: ${candidate.id}`);
    }
    if (
      candidate.visibility !== "public" &&
      candidate.visibility !== "private"
    ) {
      throw new TypeError(`Invalid visibility for candidate ${candidate.id}`);
    }
    ids.add(candidate.id);
  }
}

function recipient(snapshot: ModelExampleChangeSnapshot): string {
  return `${snapshot.receiver.name} (${snapshot.receiver.host}) [${snapshot.receiver.id}]`;
}

function visibleCandidates(
  snapshot: ModelExampleChangeSnapshot,
): ModelExampleChangeCandidate[] {
  return snapshot.candidates.filter(
    (candidate) => snapshot.includePrivate || candidate.visibility === "public",
  );
}

function listOrMessage(
  heading: string,
  candidates: readonly ModelExampleChangeCandidate[],
  empty: string,
  revealPrivate: boolean,
): ViewElement[] {
  if (candidates.length === 0) return [el("p", {}, empty)];
  return [
    el("h3", {}, heading),
    el(
      "ul",
      {},
      ...candidates.map((candidate) =>
        el(
          "li",
          {},
          `${candidate.kind}: ${candidate.name} (${candidate.id})${revealPrivate && candidate.description !== undefined ? ` — ${candidate.description}` : ""}`,
        ),
      ),
    ),
  ];
}

function countText(
  count: number,
  singular: string,
  plural = `${singular}s`,
): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

/** Compare two synthetic settings snapshots as a read-only disclosure preview. */
export function modelExampleChangeDisclosure(
  previous: ModelExampleChangeSnapshot,
  current: ModelExampleChangeSnapshot,
): PickerView {
  validate(previous);
  validate(current);
  if (previous.job !== current.job) {
    throw new TypeError("Example job must match between comparison snapshots");
  }

  const sameReceiver =
    previous.receiver.id === current.receiver.id &&
    previous.receiver.name === current.receiver.name &&
    previous.receiver.host === current.receiver.host;
  const oldVisible = visibleCandidates(previous);
  const nowVisible = visibleCandidates(current);
  const oldIds = new Set(oldVisible.map(({ id }) => id));
  const nowIds = new Set(nowVisible.map(({ id }) => id));
  const newlyVisible = nowVisible.filter(({ id }) => !oldIds.has(id));
  const noLongerVisible = oldVisible.filter(({ id }) => !nowIds.has(id));
  const noLongerVisiblePublic = noLongerVisible.filter(
    (candidate) => candidate.visibility === "public",
  );
  const noLongerVisiblePrivate =
    noLongerVisible.length - noLongerVisiblePublic.length;
  const stillExcluded = current.candidates.filter(
    (candidate) =>
      candidate.visibility === "private" && !current.includePrivate,
  ).length;
  const receiverLine = sameReceiver
    ? `Recipient unchanged: ${recipient(current)}.`
    : `Recipient changed from ${recipient(previous)} to ${recipient(current)}.`;

  const body: ViewElement[] = [
    el("h2", {}, "Recipient comparison"),
    el("p", {}, receiverLine),
    ...(previous.hosted === current.hosted
      ? []
      : [
          el(
            "p",
            {},
            `Hosted setting changed from ${previous.hosted ? "on" : "off"} to ${current.hosted ? "on" : "off"}.`,
          ),
        ]),
    el("p", {}, `Previous recipient: ${recipient(previous)}`),
    el("p", {}, `Proposed recipient: ${recipient(current)}`),
    el(
      "p",
      {},
      "Read-only example. Not sent. No consent collected. No settings changed.",
    ),
    el(
      "p",
      {},
      current.on
        ? "Decision model is on; this preview still does not send data."
        : "Decision model is off; no data is sent.",
    ),
    el(
      "p",
      {},
      current.hosted
        ? "If enabled, the job and visible short list would leave this computer."
        : "The model and visible short list stay on this computer.",
    ),
    el(
      "p",
      {},
      `Private option changed from ${previous.includePrivate ? "on" : "off"} to ${current.includePrivate ? "on" : "off"}.`,
    ),
    el("h2", {}, "Example visibility changes"),
    ...listOrMessage(
      "Newly visible synthetic entries",
      newlyVisible,
      "No entries became newly visible.",
      current.includePrivate,
    ),
    ...(noLongerVisible.length === 0
      ? listOrMessage(
          "Entries no longer visible",
          [],
          "No entries are no longer visible.",
          false,
        )
      : [
          el("h3", {}, "Entries no longer visible"),
          el(
            "p",
            {},
            `${countText(noLongerVisible.length, "synthetic entry", "synthetic entries")} ${noLongerVisible.length === 1 ? "is" : "are"} no longer visible${noLongerVisiblePrivate === 0 ? "." : `; ${countText(noLongerVisiblePrivate, "private entry", "private entries")} ${noLongerVisiblePrivate === 1 ? "is" : "are"} omitted to keep ${noLongerVisiblePrivate === 1 ? "its" : "their"} details hidden.`}`,
          ),
          ...(noLongerVisiblePublic.length === 0
            ? []
            : [
                el(
                  "ul",
                  {},
                  ...noLongerVisiblePublic.map((candidate) =>
                    el(
                      "li",
                      {},
                      `${candidate.kind}: ${candidate.name} (${candidate.id})`,
                    ),
                  ),
                ),
              ]),
        ]),
    el(
      "p",
      {},
      `Entries still excluded: ${countText(stillExcluded, "private entry", "private entries")}.`,
    ),
    el("h2", {}, "Current example of what the receiver would see"),
    el("p", {}, current.job),
    ...(nowVisible.length === 0
      ? [
          el("p", {}, "No entries remain visible in this example."),
          el("p", {}, "No candidates supplied or eligible for this example."),
        ]
      : [
          el(
            "ul",
            {},
            ...nowVisible.map((candidate) =>
              el(
                "li",
                {},
                `${candidate.kind}: ${candidate.name}${candidate.description === undefined ? "" : ` — ${candidate.description}`}`,
              ),
            ),
          ),
        ]),
  ];

  return {
    title: "Decision model example change disclosure",
    body,
    announcement: `${sameReceiver ? "Recipient unchanged" : "Recipient changed"}; ${newlyVisible.length} newly visible synthetic entries; ${noLongerVisible.length} entries no longer visible; ${stillExcluded} private entries still excluded; ${nowVisible.length === 0 ? "empty preview" : `${nowVisible.length} entries visible`}.`,
  };
}

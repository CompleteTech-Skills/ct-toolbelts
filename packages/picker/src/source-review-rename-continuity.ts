/**
 * Read-only name continuity for a sequence of supplied source-list snapshots.
 * Names are associated by source ID; a name reused by another ID is called out
 * as a separate source. No source list is fetched, accepted, or edited here.
 */

import type { SourceState } from "../../connectors/src/source-list.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

export type SourceReviewRenameContinuityInput = {
  readonly states: readonly SourceState[];
};

export type RenameContinuityObservation = {
  readonly revision: number;
  readonly effectiveName: string | null;
  readonly waitingName: string | null;
  readonly effectiveAddress: string | null;
  readonly proposedAddress: string | null;
};

export type RenameContinuitySegment = {
  readonly sourceId: string;
  readonly firstRevision: number;
  readonly lastRevision: number;
  readonly observations: readonly RenameContinuityObservation[];
};

function sameObservation(
  left: RenameContinuityObservation,
  right: RenameContinuityObservation,
): boolean {
  return (
    left.effectiveName === right.effectiveName &&
    left.waitingName === right.waitingName &&
    left.effectiveAddress === right.effectiveAddress &&
    left.proposedAddress === right.proposedAddress
  );
}

/** Derive per-ID name episodes, ending each episode whenever that ID is absent. */
export function buildSourceReviewRenameContinuity(
  input: SourceReviewRenameContinuityInput,
): readonly RenameContinuitySegment[] {
  const segments: RenameContinuitySegment[] = [];
  type OpenSegment = {
    sourceId: string;
    firstRevision: number;
    lastRevision: number;
    observations: RenameContinuityObservation[];
  };
  const open = new Map<string, OpenSegment>();

  const finish = (segment: OpenSegment): void => {
    segments.push({
      sourceId: segment.sourceId,
      firstRevision: segment.firstRevision,
      lastRevision: segment.lastRevision,
      observations: [...segment.observations],
    });
  };

  for (const state of input.states) {
    const effectiveById = new Map(
      state.list.sources.map((entry) => [entry.id, entry] as const),
    );
    const waitingById = new Map(
      state.waiting.map((entry) => [entry.id, entry] as const),
    );
    const ids = new Set([...effectiveById.keys(), ...waitingById.keys()]);
    for (const [id, segment] of open) {
      if (ids.has(id)) continue;
      open.delete(id);
      finish(segment);
    }

    for (const id of ids) {
      const active = effectiveById.get(id);
      const waiting = waitingById.get(id);
      const observation: RenameContinuityObservation = {
        revision: state.list.revision,
        effectiveName: active?.name ?? null,
        waitingName: waiting?.name ?? null,
        effectiveAddress: active?.baseUrl ?? null,
        proposedAddress: waiting?.baseUrl ?? null,
      };
      const previous = open.get(id);
      if (previous === undefined) {
        open.set(id, {
          sourceId: id,
          firstRevision: observation.revision,
          lastRevision: observation.revision,
          observations: [observation],
        });
        continue;
      }
      const last = previous.observations.at(-1);
      if (last !== undefined && sameObservation(last, observation)) {
        // Identical fallback copies add no name-history evidence.
        previous.lastRevision = observation.revision;
        continue;
      }
      previous.lastRevision = observation.revision;
      previous.observations.push(observation);
    }
  }

  for (const segment of open.values()) finish(segment);
  return segments.sort(
    (left, right) =>
      left.firstRevision - right.firstRevision ||
      left.sourceId.localeCompare(right.sourceId),
  );
}

function namesFor(segment: RenameContinuitySegment): string[] {
  return [
    ...new Set(
      segment.observations.flatMap((item) =>
        [item.effectiveName, item.waitingName].filter(
          (name): name is string => name !== null,
        ),
      ),
    ),
  ];
}

function effectiveNamesFor(segment: RenameContinuitySegment): string[] {
  return [
    ...new Set(
      segment.observations.flatMap((item) =>
        item.effectiveName === null ? [] : [item.effectiveName],
      ),
    ),
  ];
}

function waitingNamesFor(segment: RenameContinuitySegment): string[] {
  return [
    ...new Set(
      segment.observations.flatMap((item) =>
        item.waitingName === null ? [] : [item.waitingName],
      ),
    ),
  ];
}

function renderSegment(
  segment: RenameContinuitySegment,
  idsByName: ReadonlyMap<string, ReadonlySet<string>>,
  segmentNumber: number,
  totalForId: number,
): ViewNode {
  const names = namesFor(segment);
  const effectiveNames = effectiveNamesFor(segment);
  const waitingNames = waitingNamesFor(segment);
  const observations = segment.observations.map((item) => {
    const effective =
      item.effectiveName === null
        ? "No active source name"
        : `Effective name: ${item.effectiveName}`;
    const proposal =
      item.waitingName === null
        ? "No waiting name proposal"
        : `Waiting proposal: ${item.waitingName}`;
    const activeAddress =
      item.effectiveAddress === null
        ? "No active address"
        : `Effective address: ${item.effectiveAddress}`;
    const proposedAddress =
      item.proposedAddress === null
        ? "No proposed address"
        : `Proposed address: ${item.proposedAddress}`;
    return el(
      "li",
      {},
      `Revision ${item.revision}: ${effective}; ${proposal}; ${activeAddress}; ${proposedAddress}.`,
    );
  });
  const transferredLabels = names.flatMap((name) => {
    const ids = idsByName.get(name);
    if (ids === undefined || ids.size < 2 || !ids.has(segment.sourceId))
      return [];
    return [
      el(
        "p",
        {},
        `The familiar name “${name}” also appears on source ID `,
        el(
          "code",
          {},
          [...ids].filter((id) => id !== segment.sourceId).join(", "),
        ),
        ". This is a different source; the IDs are not treated as equivalent.",
      ),
    ];
  });
  return el(
    "section",
    { "aria-label": `Name history for source ${segment.sourceId}` },
    el(
      "h3",
      {},
      `Source ID ${segment.sourceId}`,
      ...(totalForId > 1
        ? [` (continuity segment ${segmentNumber}; earlier presence ended)`]
        : []),
    ),
    el(
      "p",
      {},
      `Names observed by this ID: ${effectiveNames.join(" → ") || "none"}.`,
    ),
    el(
      "p",
      {},
      `Waiting proposals observed: ${waitingNames.join(" → ") || "none"}.`,
    ),
    ...transferredLabels,
    el("ul", {}, ...observations),
  );
}

/** Render a read-only detail view for supplied successive source states. */
export function sourceReviewRenameContinuityView(
  input: SourceReviewRenameContinuityInput,
): PickerView {
  const segments = buildSourceReviewRenameContinuity(input);
  const idsByName = new Map<string, Set<string>>();
  for (const segment of segments) {
    for (const name of namesFor(segment)) {
      const ids = idsByName.get(name) ?? new Set<string>();
      ids.add(segment.sourceId);
      idsByName.set(name, ids);
    }
  }
  const segmentCounts = new Map<string, number>();
  for (const segment of segments) {
    segmentCounts.set(
      segment.sourceId,
      (segmentCounts.get(segment.sourceId) ?? 0) + 1,
    );
  }
  const segmentPositions = new Map<string, number>();
  const body: ViewNode[] = [
    el(
      "section",
      { "aria-label": "Source name continuity" },
      el("h2", {}, "Source name continuity"),
      el(
        "p",
        {},
        "Names are traced by source ID. Effective active names and waiting proposals are shown separately; a matching name on another ID does not establish the same source.",
      ),
      ...(segments.length > 0
        ? segments.map((segment) => {
            const position = (segmentPositions.get(segment.sourceId) ?? 0) + 1;
            segmentPositions.set(segment.sourceId, position);
            return renderSegment(
              segment,
              idsByName,
              position,
              segmentCounts.get(segment.sourceId) ?? 1,
            );
          })
        : [el("p", {}, "No source name history was supplied.")]),
    ),
  ];
  const count = new Set(segments.map((segment) => segment.sourceId)).size;
  return {
    title: "Source name continuity",
    body,
    announcement:
      count === 0
        ? "No source name history was supplied."
        : `Source name continuity shows ${count} source ${count === 1 ? "identity" : "identities"} by ID, with active names and waiting proposals separated.`,
  };
}

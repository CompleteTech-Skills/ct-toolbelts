import type { LoadScore } from "../../core/src/load-score.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";
import {
  describeScore,
  scoreWarningText,
  type DescribeScoreOptions,
  type ScoreWarning,
} from "./score-warning.ts";

export type WarningScoreReport = {
  readonly score: LoadScore;
  readonly options: DescribeScoreOptions;
};

export type RequestedMember = {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
};

export type WarningPreviewVersusResultInput = {
  readonly preview: WarningScoreReport;
  readonly actual: WarningScoreReport;
  readonly requested: readonly RequestedMember[];
  readonly deliveredIds: readonly string[];
};

export type WarningPreviewVersusResult = {
  readonly previewWarning: ScoreWarning;
  readonly actualWarning: ScoreWarning;
  readonly omitted: readonly RequestedMember[];
  readonly view: PickerView;
};

function validateMembers(
  requested: readonly RequestedMember[],
  deliveredIds: readonly string[],
): RequestedMember[] {
  const byId = new Map<string, RequestedMember>();
  for (const member of requested) {
    if (
      typeof member.id !== "string" ||
      member.id.length === 0 ||
      typeof member.name !== "string" ||
      member.name.length === 0 ||
      typeof member.kind !== "string" ||
      member.kind.length === 0
    ) {
      throw new TypeError(
        "Requested members need stable IDs, names, and kinds",
      );
    }
    if (byId.has(member.id)) {
      throw new TypeError("Requested member IDs must be unique");
    }
    byId.set(member.id, member);
  }

  const delivered = new Set<string>();
  for (const id of deliveredIds) {
    if (typeof id !== "string" || !byId.has(id)) {
      throw new TypeError("Delivered members must match requested member IDs");
    }
    if (delivered.has(id)) {
      throw new TypeError("Delivered member IDs must not contain duplicates");
    }
    delivered.add(id);
  }
  return requested.filter((member) => !delivered.has(member.id));
}

function scoreSection(title: string, warning: ScoreWarning): ViewNode {
  const children: ViewNode[] = [
    el(
      "p",
      {},
      el("strong", {}, `${warning.symbol} ${warning.label}: ${warning.score}`),
    ),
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

function levelChange(preview: ScoreWarning, actual: ScoreWarning): string {
  if (preview.level === actual.level) {
    return preview.score === actual.score
      ? `Scores are unchanged at ${actual.score} (${actual.label}).`
      : `The level stayed ${actual.label}; the displayed score changed from ${preview.score} to ${actual.score}.`;
  }
  return `Level changed from ${preview.label} to ${actual.label} (${preview.score} to ${actual.score}).`;
}

function describeMember(
  member: RequestedMember,
  repeatedNames: ReadonlySet<string>,
): string {
  return repeatedNames.has(member.name)
    ? `${member.kind}: ${member.name} (requested ID: ${member.id})`
    : `${member.kind}: ${member.name}`;
}

export function compareWarningPreviewWithResult(
  input: WarningPreviewVersusResultInput,
): WarningPreviewVersusResult {
  const omitted = validateMembers(input.requested, input.deliveredIds);
  const nameCounts = new Map<string, number>();
  for (const member of input.requested) {
    nameCounts.set(member.name, (nameCounts.get(member.name) ?? 0) + 1);
  }
  const repeatedNames = new Set(
    [...nameCounts].filter(([, count]) => count > 1).map(([name]) => name),
  );
  const omittedDescriptions = omitted.map((member) =>
    describeMember(member, repeatedNames),
  );
  const previewWarning = describeScore(
    input.preview.score,
    input.preview.options,
  );
  const actualWarning = describeScore(input.actual.score, input.actual.options);
  const capacityChanged =
    input.preview.score.contextCapacity !== input.actual.score.contextCapacity;

  const body: ViewNode[] = [
    el(
      "p",
      {},
      el(
        "strong",
        {},
        `Current load warning: ${scoreWarningText(actualWarning)}`,
      ),
    ),
    scoreSection("Preview score", previewWarning),
    scoreSection("Score after load", actualWarning),
    el("p", {}, levelChange(previewWarning, actualWarning)),
  ];

  if (capacityChanged) {
    body.push(
      el(
        "p",
        {},
        "Context capacity changed between the preview and the load result.",
      ),
    );
  }
  if (omitted.length === 0) {
    body.push(
      el("p", {}, `All ${input.requested.length} requested members arrived.`),
    );
  } else {
    body.push(
      el(
        "p",
        {},
        `${input.deliveredIds.length} of ${input.requested.length} requested members arrived.`,
      ),
      el(
        "section",
        { "aria-label": "Omitted members" },
        el("h2", {}, "Omitted members"),
        el(
          "ul",
          {},
          ...omittedDescriptions.map((description) =>
            el("li", {}, description),
          ),
        ),
      ),
    );
  }
  if (capacityChanged && omitted.length > 0) {
    body.push(
      el(
        "p",
        {},
        "The comparison reports both membership and capacity changes; it does not assign the whole score difference to omitted members.",
      ),
    );
  }

  return {
    previewWarning,
    actualWarning,
    omitted,
    view: {
      title: "Preview and load result",
      body,
      announcement:
        omittedDescriptions.length === 0
          ? scoreWarningText(actualWarning)
          : `${scoreWarningText(actualWarning)} Omitted members: ${omittedDescriptions.join("; ")}.`,
    },
  };
}

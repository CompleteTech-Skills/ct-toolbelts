/** Pure presentation helper comparing two adjacent tool update notices. */

import type { UpdateNotice } from "./update-notice.ts";

const fingerprintPattern = /^sha256:[0-9a-f]{64}$/;
const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

const knownFields = [
  "description",
  "inputSchema",
  "outputSchema",
  "annotations",
] as const;

export type ToolNoticeField = (typeof knownFields)[number];

const knownFieldSet: ReadonlySet<string> = new Set<string>(knownFields);

export type ToolNoticeFieldTransition = {
  readonly kind: "tool";
  readonly name: string;
  readonly server: string;
  readonly priorPreviousVersion: string;
  readonly sharedVersion: string;
  readonly currentVersion: string;
  readonly newlyMentioned: readonly ToolNoticeField[];
  readonly stillMentioned: readonly ToolNoticeField[];
  readonly noLongerMentioned: readonly ToolNoticeField[];
  readonly revertEstablished: false;
  readonly changesUrl: null;
  readonly text: string;
};

function safeText(value: string): string {
  return value.replace(unsafeTextPattern, " ");
}

function shortFingerprint(value: string): string {
  const hex = value.slice("sha256:".length);
  return `sha256:${hex.slice(0, 12)}`;
}

function formatVersions(
  priorPrevious: string,
  shared: string,
  current: string,
): string {
  const priorShort = shortFingerprint(priorPrevious);
  const sharedShort = shortFingerprint(shared);
  const currentShort = shortFingerprint(current);
  const hasCollision =
    priorShort === sharedShort ||
    sharedShort === currentShort ||
    priorShort === currentShort;
  if (hasCollision) {
    return `${priorPrevious} -> ${shared} -> ${current}`;
  }
  return `${priorShort} -> ${sharedShort} -> ${currentShort}`;
}

function isValidToolNotice(notice: unknown): notice is UpdateNotice & {
  readonly kind: "tool";
  readonly server: string;
} {
  if (notice === null || typeof notice !== "object") return false;
  const candidate = notice as Partial<UpdateNotice>;
  if (candidate.kind !== "tool") return false;
  if (typeof candidate.name !== "string" || candidate.name.trim().length === 0)
    return false;
  if (
    typeof candidate.server !== "string" ||
    candidate.server.trim().length === 0
  )
    return false;
  if (
    typeof candidate.previousVersion !== "string" ||
    typeof candidate.currentVersion !== "string" ||
    !fingerprintPattern.test(candidate.previousVersion) ||
    !fingerprintPattern.test(candidate.currentVersion) ||
    candidate.previousVersion === candidate.currentVersion
  ) {
    return false;
  }
  return true;
}

function extractKnownFields(
  fields: readonly string[] | undefined,
): ReadonlySet<ToolNoticeField> {
  const result = new Set<ToolNoticeField>();
  if (!Array.isArray(fields)) return result;
  for (const field of fields) {
    if (typeof field === "string" && knownFieldSet.has(field)) {
      result.add(field as ToolNoticeField);
    }
  }
  return result;
}

function fieldListText(
  label: string,
  fields: readonly ToolNoticeField[],
): string {
  return `${label}: ${fields.length ? fields.join(", ") : "none"}.`;
}

/**
 * Compare two successive tool update notices produced by
 * `createToolChangeNotice` for the exact same tool name and server identity.
 *
 * Returns `null` when either input is missing or invalid, is not a tool
 * notice, refers to a different tool or server, contains unchanged or invalid
 * fingerprints, or describes a disconnected pair (including repeated identical
 * notices or a missing middle observation).
 *
 * Only allowlisted field names are inspected. Disappearance from the change
 * list alone never establishes a revert, no comparison link is invented, and
 * approval decisions are never touched.
 */
export function compareToolNoticeFieldTransitions(
  previous: UpdateNotice | null | undefined,
  next: UpdateNotice | null | undefined,
): ToolNoticeFieldTransition | null {
  if (!isValidToolNotice(previous) || !isValidToolNotice(next)) return null;
  if (previous.name !== next.name || previous.server !== next.server) {
    return null;
  }
  if (previous.currentVersion !== next.previousVersion) return null;

  const previousFields = extractKnownFields(previous.changedFields);
  const nextFields = extractKnownFields(next.changedFields);

  const newlyMentioned: ToolNoticeField[] = [];
  const stillMentioned: ToolNoticeField[] = [];
  const noLongerMentioned: ToolNoticeField[] = [];

  for (const field of knownFields) {
    const inPrevious = previousFields.has(field);
    const inNext = nextFields.has(field);
    if (!inPrevious && inNext) {
      newlyMentioned.push(field);
    } else if (inPrevious && inNext) {
      stillMentioned.push(field);
    } else if (inPrevious && !inNext) {
      noLongerMentioned.push(field);
    }
  }

  const name = safeText(previous.name).slice(0, 200);
  const server = safeText(previous.server).slice(0, 200);
  const versions = formatVersions(
    previous.previousVersion,
    previous.currentVersion,
    next.currentVersion,
  );

  const parts = [
    `${name} on server ${server} transitioned ${versions}.`,
    fieldListText("Newly mentioned", newlyMentioned),
    fieldListText("Still mentioned", stillMentioned),
    fieldListText("No longer mentioned", noLongerMentioned),
  ];
  if (noLongerMentioned.length > 0) {
    parts.push(
      "Disappearance from the change list alone does not establish a revert.",
    );
  }

  return Object.freeze({
    kind: "tool",
    name,
    server,
    priorPreviousVersion: previous.previousVersion,
    sharedVersion: previous.currentVersion,
    currentVersion: next.currentVersion,
    newlyMentioned: Object.freeze(newlyMentioned),
    stillMentioned: Object.freeze(stillMentioned),
    noLongerMentioned: Object.freeze(noLongerMentioned),
    revertEstablished: false,
    changesUrl: null,
    text: parts.join(" "),
  });
}

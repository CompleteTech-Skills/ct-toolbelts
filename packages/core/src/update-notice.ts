import type { ApprovalDecision } from "./approval-decisions.ts";

export type ChangedItem =
  | {
      kind: "skill";
      name: string;
      repository: string;
      previousCommit: string;
      currentCommit: string;
    }
  | {
      kind: "tool";
      name: string;
      server: string;
      previousFingerprint: string;
      currentFingerprint: string;
      changedFields?: readonly string[];
    };

export type UpdateNotice = {
  kind: "skill" | "tool";
  name: string;
  server: string | null;
  previousVersion: string;
  currentVersion: string;
  changesUrl: string | null;
  changedFields: readonly string[];
  text: string;
};

const commitPattern = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const fingerprintPattern = /^sha256:[0-9a-f]{64}$/;
const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function safeText(value: string): string {
  return value.replace(unsafeTextPattern, " ");
}

const nameLimit = 200;
const ellipsis = "…";
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function visibleName(value: string): string {
  const text = safeText(value);
  if (text.length <= nameLimit) return text;

  // Drop the whole grapheme occupying the space reserved for the ellipsis.
  const cut = graphemes.segment(text).containing(nameLimit - ellipsis.length);
  return text.slice(0, cut?.index ?? 0) + ellipsis;
}

function shortVersion(value: string, hex: string): string {
  const shortened = hex.slice(0, 12);
  return shortened === hex
    ? value
    : value.startsWith("sha256:")
      ? `sha256:${shortened}`
      : shortened;
}

function repositoryPath(repository: string): string {
  const path = repository.startsWith("github.com/")
    ? repository.slice("github.com/".length)
    : repository;
  const parts = path.split("/");
  if (
    parts.length !== 2 ||
    parts.some(
      (part) =>
        part.length === 0 ||
        part === "." ||
        part === ".." ||
        !/^[A-Za-z0-9._-]+$/.test(part),
    )
  ) {
    throw new TypeError("Invalid skill repository");
  }
  return `${parts[0]}/${parts[1]}`;
}

/** Build a plain-text notice for an update already approved with a warning. */
export function createUpdateNotice(
  decision: ApprovalDecision,
  item: ChangedItem,
): UpdateNotice | null {
  if (decision.outcome !== "soft-warning") return null;

  const name = visibleName(item.name);
  const server = item.kind === "tool" ? visibleName(item.server) : null;
  let previousVersion: string;
  let currentVersion: string;
  let previousHex: string;
  let currentHex: string;
  let changesUrl: string | null;
  let changedFields: readonly string[];
  let detail: string;

  if (item.kind === "skill") {
    previousVersion = item.previousCommit;
    currentVersion = item.currentCommit;
    if (
      !commitPattern.test(previousVersion) ||
      !commitPattern.test(currentVersion)
    )
      throw new TypeError(
        "Skill commits must be 40 or 64 lower-case hexadecimal characters",
      );
    previousHex = previousVersion;
    currentHex = currentVersion;
    const path = repositoryPath(item.repository);
    changesUrl = `https://github.com/${path}/compare/${previousVersion}...${currentVersion}`;
    changedFields = Object.freeze([]);
    detail = `Changes: ${changesUrl}`;
  } else {
    previousVersion = item.previousFingerprint;
    currentVersion = item.currentFingerprint;
    if (
      !fingerprintPattern.test(previousVersion) ||
      !fingerprintPattern.test(currentVersion)
    ) {
      throw new TypeError(
        "Tool fingerprints must be sha256 plus 64 lower-case hexadecimal characters",
      );
    }
    previousHex = previousVersion.slice("sha256:".length);
    currentHex = currentVersion.slice("sha256:".length);
    changesUrl = null;
    changedFields = Object.freeze(
      (item.changedFields ?? []).map((field) => safeText(field)),
    );
    detail = changedFields.length
      ? `Changed fields: ${changedFields.join(", ")}.`
      : "No comparison is available.";
  }

  if (previousVersion === currentVersion)
    throw new TypeError("Changed item versions must be different");

  const previousShort = shortVersion(previousVersion, previousHex);
  const currentShort = shortVersion(currentVersion, currentHex);
  const versions =
    previousShort === currentShort
      ? `${previousVersion} to ${currentVersion}`
      : `${previousShort} to ${currentShort}`;

  return Object.freeze({
    kind: item.kind,
    name,
    server,
    previousVersion,
    currentVersion,
    changesUrl,
    changedFields,
    text: `${server === null ? name : `${name} on server ${server}`} changed from ${versions}. ${detail}`,
  });
}

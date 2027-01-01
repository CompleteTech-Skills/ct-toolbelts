/** Read-only folder-specific change summary supplementing a skill update notice from cached pins. */

import {
  compareCachedSkillFolderRevisions,
  type CachedSkillFolderRevisionDiff,
  type CompareCachedSkillFolderRevisionsOptions,
  type IncompleteCachedSkillFolderRevisionDiff,
} from "../../core/src/folder-offline-revision-diff.ts";
import type { SkillFolderIdentity } from "../../core/src/skill-folder-cache.ts";
import type { UpdateNotice } from "../../core/src/update-notice.ts";
import { el, type ViewElement, type ViewNode } from "./picker-view.ts";

export type CompareCachedSkillFolderRevisionsFn = (
  options: CompareCachedSkillFolderRevisionsOptions,
) => Promise<
  CachedSkillFolderRevisionDiff | IncompleteCachedSkillFolderRevisionDiff
>;

export type NoticeFolderChangeEvidenceInput = {
  readonly notice: UpdateNotice;
  readonly repository: string;
  readonly folder: string;
  readonly cacheRoot: string;
  readonly compareRevisions?: CompareCachedSkillFolderRevisionsFn;
};

export type NoticeFolderChangeCounts = {
  readonly added: number;
  readonly removed: number;
  readonly edited: number;
  readonly modeOnly: number;
  readonly contentAndMode: number;
};

export type NoticeFolderChangeEvidenceStatus =
  "changed" | "unchanged" | "unavailable";

export type NoticeFolderChangeUnavailableReason =
  "missing-pins" | "identity-mismatch" | "comparison-error";

export type NoticeFolderChangeEvidence = {
  readonly status: NoticeFolderChangeEvidenceStatus;
  readonly name: string;
  readonly repository: string;
  readonly folder: string;
  readonly previousVersion: string;
  readonly currentVersion: string;
  readonly warningText: string;
  readonly changesUrl: string | null;
  readonly notice: UpdateNotice;
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly edited: readonly string[];
  readonly modeOnly: readonly string[];
  readonly contentAndMode: readonly string[];
  readonly missing: readonly SkillFolderIdentity[];
  readonly unavailableReason: NoticeFolderChangeUnavailableReason | null;
  readonly counts: NoticeFolderChangeCounts;
  readonly summaryText: string;
};

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function safeText(value: string): string {
  return value.replace(unsafeTextPattern, " ");
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalizePaths(paths: readonly string[]): readonly string[] {
  const unique = new Set<string>();
  for (const path of paths) {
    if (typeof path === "string" && path.length > 0) {
      unique.add(safeText(path));
    }
  }
  return Object.freeze([...unique].sort(compareText));
}

function sameIdentity(
  actual: SkillFolderIdentity,
  expected: SkillFolderIdentity,
): boolean {
  return (
    actual.repository === expected.repository &&
    actual.folder === expected.folder &&
    actual.commit === expected.commit
  );
}

function requireNonBlank(value: string, label: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TypeError(`${label} must be a non-empty string`);
  }
  return value;
}

function zeroCounts(): NoticeFolderChangeCounts {
  return Object.freeze({
    added: 0,
    removed: 0,
    edited: 0,
    modeOnly: 0,
    contentAndMode: 0,
  });
}

function countLabel(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

export function changedSummaryText(
  folder: string,
  previousVersion: string,
  currentVersion: string,
  counts: NoticeFolderChangeCounts,
): string {
  const parts: string[] = [];
  if (counts.added > 0) parts.push(`${counts.added} added`);
  if (counts.removed > 0) parts.push(`${counts.removed} removed`);
  if (counts.edited > 0) parts.push(`${counts.edited} edited`);
  if (counts.modeOnly > 0) parts.push(`${counts.modeOnly} mode-only`);
  if (counts.contentAndMode > 0) {
    parts.push(
      `${countLabel(counts.contentAndMode, "file", "files")} changed in both content and mode`,
    );
  }
  return `Cached folder comparison for ${folder} (${previousVersion} to ${currentVersion}): ${parts.join(", ")}. File contents are not shown.`;
}

function unavailableEvidence(
  base: {
    readonly name: string;
    readonly repository: string;
    readonly folder: string;
    readonly previousVersion: string;
    readonly currentVersion: string;
    readonly warningText: string;
    readonly changesUrl: string | null;
    readonly notice: UpdateNotice;
  },
  reason: NoticeFolderChangeUnavailableReason,
  missing: readonly SkillFolderIdentity[],
): NoticeFolderChangeEvidence {
  const frozenMissing = Object.freeze(
    missing.map((identity) =>
      Object.freeze({
        repository: identity.repository,
        folder: identity.folder,
        commit: identity.commit,
      }),
    ),
  );
  let summaryText: string;
  if (reason === "missing-pins") {
    const commits = frozenMissing
      .map((identity) => safeText(identity.commit))
      .join(", ");
    summaryText =
      commits.length > 0
        ? `Local folder change evidence is unavailable because pinned snapshot(s) are not cached: ${commits}.`
        : "Local folder change evidence is unavailable because one or both pinned snapshots are not cached.";
  } else if (reason === "identity-mismatch") {
    summaryText =
      "Local folder change evidence is unavailable because the cached comparison did not match this notice's exact repository, folder, and versions.";
  } else {
    summaryText =
      "Local folder change evidence is unavailable because reading the local cache failed.";
  }

  return Object.freeze({
    status: "unavailable",
    ...base,
    added: Object.freeze([]),
    removed: Object.freeze([]),
    edited: Object.freeze([]),
    modeOnly: Object.freeze([]),
    contentAndMode: Object.freeze([]),
    missing: frozenMissing,
    unavailableReason: reason,
    counts: zeroCounts(),
    summaryText,
  });
}

/**
 * Supplement a skill update notice with a folder-specific summary derived only
 * from already-cached pinned snapshots via `compareCachedSkillFolderRevisions`.
 * Never fetches, executes, modifies approvals, exposes file contents, or makes
 * claims about safety.
 */
export async function buildNoticeFolderChangeEvidence(
  input: NoticeFolderChangeEvidenceInput,
): Promise<NoticeFolderChangeEvidence> {
  const { notice } = input;
  if (notice.kind !== "skill") {
    throw new TypeError(
      "Folder change evidence requires a skill update notice",
    );
  }
  const repository = requireNonBlank(input.repository, "repository");
  const folder = requireNonBlank(input.folder, "folder");
  const cacheRoot = requireNonBlank(input.cacheRoot, "cacheRoot");
  const previousVersion = requireNonBlank(
    notice.previousVersion,
    "notice.previousVersion",
  );
  const currentVersion = requireNonBlank(
    notice.currentVersion,
    "notice.currentVersion",
  );
  const compareRevisions =
    input.compareRevisions ?? compareCachedSkillFolderRevisions;

  const from: SkillFolderIdentity = {
    repository,
    folder,
    commit: previousVersion,
  };
  const to: SkillFolderIdentity = {
    repository,
    folder,
    commit: currentVersion,
  };

  const noticeSnapshot: UpdateNotice = Object.freeze({
    kind: notice.kind,
    name: notice.name,
    server: notice.server,
    previousVersion,
    currentVersion,
    changesUrl: notice.changesUrl,
    changedFields: Object.freeze([...notice.changedFields]),
    text: notice.text,
  });

  const base = {
    name: safeText(noticeSnapshot.name),
    repository: safeText(repository),
    folder: safeText(folder),
    previousVersion: safeText(previousVersion),
    currentVersion: safeText(currentVersion),
    warningText: safeText(noticeSnapshot.text),
    changesUrl: noticeSnapshot.changesUrl,
    notice: noticeSnapshot,
  };

  let diff:
    CachedSkillFolderRevisionDiff | IncompleteCachedSkillFolderRevisionDiff;
  try {
    diff = await compareRevisions({ from, to, cacheRoot });
  } catch {
    return unavailableEvidence(base, "comparison-error", []);
  }

  if (
    !sameIdentity(diff.identities.from, from) ||
    !sameIdentity(diff.identities.to, to)
  ) {
    return unavailableEvidence(base, "identity-mismatch", []);
  }

  if (!diff.complete) {
    const validMissing = diff.missing.filter(
      (identity) => sameIdentity(identity, from) || sameIdentity(identity, to),
    );
    return unavailableEvidence(base, "missing-pins", validMissing);
  }

  const added = normalizePaths(diff.added);
  const removed = normalizePaths(diff.removed);
  const edited = normalizePaths(diff.byteChanged);
  const modeOnly = normalizePaths(diff.executableOnly);
  const contentAndMode = normalizePaths(diff.executableChanged);
  const counts: NoticeFolderChangeCounts = Object.freeze({
    added: added.length,
    removed: removed.length,
    edited: edited.length,
    modeOnly: modeOnly.length,
    contentAndMode: contentAndMode.length,
  });

  const hasChanges =
    counts.added > 0 ||
    counts.removed > 0 ||
    counts.edited > 0 ||
    counts.modeOnly > 0 ||
    counts.contentAndMode > 0;

  if (!hasChanges) {
    const summaryText =
      previousVersion !== currentVersion
        ? `No changes inside folder ${base.folder} between cached snapshots ${base.previousVersion} and ${base.currentVersion}, even though the repository revision changed.`
        : `No changes inside folder ${base.folder}; both cached snapshots refer to ${base.currentVersion}.`;
    return Object.freeze({
      status: "unchanged",
      ...base,
      added,
      removed,
      edited,
      modeOnly,
      contentAndMode,
      missing: Object.freeze([]),
      unavailableReason: null,
      counts,
      summaryText,
    });
  }

  return Object.freeze({
    status: "changed",
    ...base,
    added,
    removed,
    edited,
    modeOnly,
    contentAndMode,
    missing: Object.freeze([]),
    unavailableReason: null,
    counts,
    summaryText: changedSummaryText(
      base.folder,
      base.previousVersion,
      base.currentVersion,
      counts,
    ),
  });
}

function pathListSection(
  heading: string,
  paths: readonly string[],
  labelFor?: (path: string) => ViewNode[],
): ViewNode[] {
  if (paths.length === 0) return [];
  return [
    el("h4", {}, `${heading} (${paths.length})`),
    el(
      "ul",
      {},
      ...paths.map((path) =>
        el("li", {}, ...(labelFor ? labelFor(path) : [el("code", {}, path)])),
      ),
    ),
  ];
}

/**
 * Render a read-only picker section containing the original update warning,
 * the original comparison link, and the folder-specific cached summary.
 */
export function noticeFolderChangeEvidenceView(
  evidence: NoticeFolderChangeEvidence,
): ViewElement {
  const children: ViewNode[] = [
    el("h3", {}, `skill: ${evidence.name} (${evidence.folder})`),
    el(
      "p",
      {},
      "Repository: ",
      el("code", {}, evidence.repository),
      "; folder: ",
      el("code", {}, evidence.folder),
      ".",
    ),
    el(
      "p",
      {},
      "Previous version: ",
      el("code", {}, evidence.previousVersion),
      "; current version: ",
      el("code", {}, evidence.currentVersion),
      ".",
    ),
    el("p", {}, evidence.warningText),
    evidence.changesUrl !== null
      ? el("p", {}, el("a", { href: evidence.changesUrl }, "Compare versions"))
      : el("p", {}, "No comparison link is available."),
  ];

  if (evidence.status === "changed") {
    const bothSet = new Set(evidence.contentAndMode);
    children.push(
      el("p", {}, evidence.summaryText),
      ...pathListSection("Added paths", evidence.added),
      ...pathListSection("Removed paths", evidence.removed),
      ...pathListSection("Edited paths", evidence.edited, (path) =>
        bothSet.has(path)
          ? [el("code", {}, path), " (content and mode changed)"]
          : [el("code", {}, path)],
      ),
      ...pathListSection("Mode-only paths", evidence.modeOnly),
    );
  } else if (evidence.status === "unchanged") {
    children.push(
      el("p", {}, el("strong", {}, "Folder unchanged in cached snapshots.")),
      el("p", {}, evidence.summaryText),
    );
  } else {
    children.push(
      el("p", {}, el("strong", {}, "Local folder evidence unavailable.")),
      el("p", {}, evidence.summaryText),
    );
    if (evidence.missing.length > 0) {
      children.push(
        el("h4", {}, `Missing cached pins (${evidence.missing.length})`),
        el(
          "ul",
          {},
          ...evidence.missing.map((identity) =>
            el(
              "li",
              {},
              el("code", {}, identity.commit),
              " (",
              el("code", {}, `${identity.repository}/${identity.folder}`),
              ")",
            ),
          ),
        ),
      );
    }
  }

  children.push(
    el(
      "p",
      {},
      "Read-only summary from already-cached snapshots. No files were fetched or executed, no approval was changed, and this summary makes no claim about safety.",
    ),
  );

  return el("section", {}, ...children);
}

/** Build and render the read-only folder change evidence section for a skill notice. */
export async function renderNoticeFolderChangeEvidenceSection(
  input: NoticeFolderChangeEvidenceInput,
): Promise<ViewElement> {
  const evidence = await buildNoticeFolderChangeEvidence(input);
  return noticeFolderChangeEvidenceView(evidence);
}

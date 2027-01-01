/** Read-only classification of whether cached skill folder changes touch the root SKILL.md entrypoint. */

import type { SkillFolderIdentity } from "../../core/src/skill-folder-cache.ts";
import {
  buildNoticeFolderChangeEvidence,
  type NoticeFolderChangeEvidence,
  type NoticeFolderChangeEvidenceInput,
  type NoticeFolderChangeUnavailableReason,
} from "./notice-folder-change-evidence.ts";
import { el, type ViewElement, type ViewNode } from "./picker-view.ts";

export const SKILL_ENTRYPOINT_PATH = "SKILL.md";

export type SkillEntrypointChangeKind =
  "added" | "removed" | "edited" | "mode-only" | "content-and-mode";

export type SkillEntrypointChangeScope =
  "entrypoint-only" | "supporting-only" | "both" | "unchanged" | "unknown";

export type SkillSupportingFileChanges = {
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly edited: readonly string[];
  readonly modeOnly: readonly string[];
  readonly contentAndMode: readonly string[];
};

export type NoticeSkillEntrypointChanges = {
  readonly scope: SkillEntrypointChangeScope;
  readonly entrypointChanged: boolean | null;
  readonly entrypointChanges: readonly SkillEntrypointChangeKind[];
  readonly supportingChanged: boolean | null;
  readonly supportingFiles: SkillSupportingFileChanges;
  readonly supportingFileCount: number;
  readonly name: string;
  readonly repository: string;
  readonly folder: string;
  readonly previousVersion: string;
  readonly currentVersion: string;
  readonly warningText: string;
  readonly changesUrl: string | null;
  readonly unavailableReason: NoticeFolderChangeUnavailableReason | null;
  readonly missing: readonly SkillFolderIdentity[];
  readonly explanation: string;
  readonly evidence: NoticeFolderChangeEvidence;
};

function isRootEntrypoint(path: string): boolean {
  return path === SKILL_ENTRYPOINT_PATH;
}

function excludeEntrypoint(paths: readonly string[]): readonly string[] {
  return Object.freeze(paths.filter((path) => !isRootEntrypoint(path)));
}

function describeEntrypointKind(kind: SkillEntrypointChangeKind): string {
  switch (kind) {
    case "added":
      return "added";
    case "removed":
      return "removed";
    case "edited":
      return "byte edit";
    case "mode-only":
      return "executable-bit-only change";
    case "content-and-mode":
      return "byte edit and executable-bit change";
  }
}

function countLabel(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function describeSupportingFiles(
  supporting: SkillSupportingFileChanges,
): string {
  const bothSet = new Set(supporting.contentAndMode);
  const editedOnlyCount = supporting.edited.filter(
    (path) => !bothSet.has(path),
  ).length;
  const parts: string[] = [];
  if (supporting.added.length > 0) {
    parts.push(`${supporting.added.length} added`);
  }
  if (supporting.removed.length > 0) {
    parts.push(`${supporting.removed.length} removed`);
  }
  if (editedOnlyCount > 0) {
    parts.push(countLabel(editedOnlyCount, "byte edit", "byte edits"));
  }
  if (supporting.modeOnly.length > 0) {
    parts.push(`${supporting.modeOnly.length} executable-bit-only`);
  }
  if (supporting.contentAndMode.length > 0) {
    parts.push(
      `${countLabel(supporting.contentAndMode.length, "file", "files")} with byte edit and executable-bit change`,
    );
  }
  return parts.join(", ");
}

function uniqueSupportingFileCount(
  supporting: SkillSupportingFileChanges,
): number {
  const unique = new Set<string>([
    ...supporting.added,
    ...supporting.removed,
    ...supporting.edited,
    ...supporting.modeOnly,
    ...supporting.contentAndMode,
  ]);
  return unique.size;
}

function emptySupportingFiles(): SkillSupportingFileChanges {
  return Object.freeze({
    added: Object.freeze([]),
    removed: Object.freeze([]),
    edited: Object.freeze([]),
    modeOnly: Object.freeze([]),
    contentAndMode: Object.freeze([]),
  });
}

function unknownExplanation(
  reason: NoticeFolderChangeUnavailableReason | null,
): string {
  if (reason === "missing-pins") {
    return "Instruction change is unknown because one or both pinned snapshots are missing from the local cache.";
  }
  if (reason === "identity-mismatch") {
    return "Instruction change is unknown because the cached comparison did not match this notice's exact repository, folder, and versions.";
  }
  return "Instruction change is unknown because reading the cached comparison failed.";
}

/**
 * Classify a cached folder comparison according to whether the root `SKILL.md`
 * entrypoint changed, supporting files changed, both changed, neither changed,
 * or the change is unknown. Uses supplied file lists only.
 */
export function classifyNoticeSkillEntrypointChanges(
  evidence: NoticeFolderChangeEvidence,
): NoticeSkillEntrypointChanges {
  if (evidence.notice.kind !== "skill") {
    throw new TypeError(
      "Skill entrypoint change classification requires a skill update notice",
    );
  }

  const base = {
    name: evidence.name,
    repository: evidence.repository,
    folder: evidence.folder,
    previousVersion: evidence.previousVersion,
    currentVersion: evidence.currentVersion,
    warningText: evidence.warningText,
    changesUrl: evidence.changesUrl,
    unavailableReason: evidence.unavailableReason,
    missing: evidence.missing,
    evidence,
  };

  if (evidence.status === "unavailable") {
    return Object.freeze({
      scope: "unknown",
      entrypointChanged: null,
      entrypointChanges: Object.freeze([]),
      supportingChanged: null,
      supportingFiles: emptySupportingFiles(),
      supportingFileCount: 0,
      ...base,
      explanation: unknownExplanation(evidence.unavailableReason),
    });
  }

  const entrypointChanges: SkillEntrypointChangeKind[] = [];
  if (evidence.added.some(isRootEntrypoint)) {
    entrypointChanges.push("added");
  }
  if (evidence.removed.some(isRootEntrypoint)) {
    entrypointChanges.push("removed");
  }
  const hasEntrypointContentAndMode =
    evidence.contentAndMode.some(isRootEntrypoint);
  if (hasEntrypointContentAndMode) {
    entrypointChanges.push("content-and-mode");
  } else if (evidence.edited.some(isRootEntrypoint)) {
    entrypointChanges.push("edited");
  }
  if (evidence.modeOnly.some(isRootEntrypoint)) {
    entrypointChanges.push("mode-only");
  }

  const supportingFiles: SkillSupportingFileChanges = Object.freeze({
    added: excludeEntrypoint(evidence.added),
    removed: excludeEntrypoint(evidence.removed),
    edited: excludeEntrypoint(evidence.edited),
    modeOnly: excludeEntrypoint(evidence.modeOnly),
    contentAndMode: excludeEntrypoint(evidence.contentAndMode),
  });

  const supportingFileCount = uniqueSupportingFileCount(supportingFiles);
  const entrypointChanged = entrypointChanges.length > 0;
  const supportingChanged = supportingFileCount > 0;

  let scope: SkillEntrypointChangeScope;
  let explanation: string;
  if (entrypointChanged && supportingChanged) {
    scope = "both";
    explanation = `The cached comparison shows changes to both the main ${SKILL_ENTRYPOINT_PATH} instructions (${entrypointChanges.map(describeEntrypointKind).join(", ")}) and supporting files (${describeSupportingFiles(supportingFiles)}).`;
  } else if (entrypointChanged) {
    scope = "entrypoint-only";
    explanation = `The cached comparison shows a change to the main ${SKILL_ENTRYPOINT_PATH} instructions only (${entrypointChanges.map(describeEntrypointKind).join(", ")}). Supporting files did not change.`;
  } else if (supportingChanged) {
    scope = "supporting-only";
    explanation = `The cached comparison shows changes to supporting files only (${describeSupportingFiles(supportingFiles)}). The main ${SKILL_ENTRYPOINT_PATH} instructions did not change.`;
  } else {
    scope = "unchanged";
    explanation = `Neither the main ${SKILL_ENTRYPOINT_PATH} instructions nor supporting files changed in the cached comparison.`;
  }

  return Object.freeze({
    scope,
    entrypointChanged,
    entrypointChanges: Object.freeze(entrypointChanges),
    supportingChanged,
    supportingFiles,
    supportingFileCount,
    ...base,
    explanation,
  });
}

/**
 * Build cached folder evidence via `notice-folder-change-evidence` and classify
 * whether the main `SKILL.md` entrypoint, supporting files, or both changed.
 */
export async function buildNoticeSkillEntrypointChanges(
  input: NoticeFolderChangeEvidenceInput,
): Promise<NoticeSkillEntrypointChanges> {
  const evidence = await buildNoticeFolderChangeEvidence(input);
  return classifyNoticeSkillEntrypointChanges(evidence);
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

function scopeHeading(scope: SkillEntrypointChangeScope): string {
  switch (scope) {
    case "entrypoint-only":
      return `Main ${SKILL_ENTRYPOINT_PATH} instructions changed`;
    case "supporting-only":
      return "Supporting files only changed";
    case "both":
      return `Main ${SKILL_ENTRYPOINT_PATH} instructions and supporting files changed`;
    case "unchanged":
      return "No changes in cached comparison";
    case "unknown":
      return "Instruction change is unknown";
  }
}

/**
 * Render a read-only picker section keeping the original skill name, versions,
 * warning text, and comparison link alongside the entrypoint change explanation.
 */
export function noticeSkillEntrypointChangesView(
  result: NoticeSkillEntrypointChanges,
): ViewElement {
  const children: ViewNode[] = [
    el("h3", {}, `skill: ${result.name} (${result.folder})`),
    el(
      "p",
      {},
      "Repository: ",
      el("code", {}, result.repository),
      "; folder: ",
      el("code", {}, result.folder),
      ".",
    ),
    el(
      "p",
      {},
      "Previous version: ",
      el("code", {}, result.previousVersion),
      "; current version: ",
      el("code", {}, result.currentVersion),
      ".",
    ),
    el("p", {}, result.warningText),
    result.changesUrl !== null
      ? el("p", {}, el("a", { href: result.changesUrl }, "Compare versions"))
      : el("p", {}, "No comparison link is available."),
    el("p", {}, el("strong", {}, scopeHeading(result.scope))),
    el("p", {}, result.explanation),
  ];

  if (result.entrypointChanges.length > 0) {
    children.push(
      el("h4", {}, `Root ${SKILL_ENTRYPOINT_PATH}`),
      el(
        "ul",
        {},
        ...result.entrypointChanges.map((kind) =>
          el(
            "li",
            {},
            el("code", {}, SKILL_ENTRYPOINT_PATH),
            ` (${describeEntrypointKind(kind)})`,
          ),
        ),
      ),
    );
  }

  if (result.supportingFileCount > 0) {
    const { supportingFiles } = result;
    const bothSet = new Set(supportingFiles.contentAndMode);
    children.push(
      ...pathListSection("Supporting added files", supportingFiles.added),
      ...pathListSection("Supporting removed files", supportingFiles.removed),
      ...pathListSection(
        "Supporting edited files",
        supportingFiles.edited,
        (path) =>
          bothSet.has(path)
            ? [el("code", {}, path), " (byte edit and executable-bit change)"]
            : [el("code", {}, path), " (byte edit)"],
      ),
      ...pathListSection(
        "Supporting executable-bit-only files",
        supportingFiles.modeOnly,
      ),
    );
  }

  if (result.scope === "unknown" && result.missing.length > 0) {
    children.push(
      el("h4", {}, `Missing cached pins (${result.missing.length})`),
      el(
        "ul",
        {},
        ...result.missing.map((identity) =>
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

  children.push(
    el(
      "p",
      {},
      "Read-only summary derived from supplied file lists in already-cached snapshots. No files were downloaded or interpreted, no approval was changed, and this summary makes no claim about safety.",
    ),
  );

  return el("section", {}, ...children);
}

/** Build and render the read-only entrypoint change section for a skill notice. */
export async function renderNoticeSkillEntrypointChangesSection(
  input: NoticeFolderChangeEvidenceInput,
): Promise<ViewElement> {
  const result = await buildNoticeSkillEntrypointChanges(input);
  return noticeSkillEntrypointChangesView(result);
}

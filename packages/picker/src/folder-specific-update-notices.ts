/** Read-only presentation helper that attributes skill update notices by exact identity and revision. */

import type { SkillItem } from "../../core/src/belt-reader.ts";
import type { UpdateNotice } from "../../core/src/update-notice.ts";
import type { VersionNoticeEvidenceResult } from "../../core/src/version-notice-evidence.ts";
import { el, type ViewElement, type ViewNode } from "./picker-view.ts";

export type UnattributedUpdateReason =
  | "missing-skill"
  | "ambiguous-skill"
  | "ambiguous-evidence"
  | "revision-mismatch";

export type FolderSpecificUpdateNotice = {
  readonly itemId: string;
  readonly name: string;
  readonly repository: string;
  readonly folder: string;
  readonly previousVersion: string;
  readonly currentVersion: string;
  readonly changesUrl: string | null;
  readonly notice: UpdateNotice;
  readonly text: string;
};

export type UnattributedUpdateNotice = {
  readonly itemId: string;
  readonly name: string;
  readonly repository: string | null;
  readonly previousVersion: string;
  readonly currentVersion: string;
  readonly changesUrl: string | null;
  readonly reason: UnattributedUpdateReason;
  readonly notice: UpdateNotice;
  readonly text: string;
};

export type FolderSpecificUpdateNoticesResult = {
  readonly notices: readonly FolderSpecificUpdateNotice[];
  readonly unattributed: readonly UnattributedUpdateNotice[];
};

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function safeText(value: string): string {
  return value.replace(unsafeTextPattern, " ");
}

function nonblank(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function skillIdentityKey(repo: string, path: string): string {
  return JSON.stringify(["skill", repo, path]);
}

function skillRevisionKey(
  repo: string,
  path: string,
  revision: string,
): string {
  return JSON.stringify(["skill", repo, path, revision]);
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function reasonText(reason: UnattributedUpdateReason): string {
  switch (reason) {
    case "missing-skill":
      return "No exact matching belt skill fact was found; folder not guessed.";
    case "ambiguous-skill":
      return "Multiple belt skill facts share this identity; folder is ambiguous.";
    case "ambiguous-evidence":
      return "Multiple update evidence records match this skill and revision.";
    case "revision-mismatch":
      return "Evidence revision does not match the belt skill commit.";
  }
}

function isSkillWarningEvidence(
  entry: VersionNoticeEvidenceResult,
): entry is VersionNoticeEvidenceResult & {
  readonly previousVersion: string;
  readonly notice: UpdateNotice;
} {
  if (entry.kind !== "skill") return false;
  if (entry.decision.outcome !== "soft-warning") return false;
  if (entry.notice === null || entry.notice.kind !== "skill") return false;
  if (entry.changedItem === null || entry.changedItem.kind !== "skill") {
    return false;
  }
  if (!nonblank(entry.previousVersion) || !nonblank(entry.currentVersion)) {
    return false;
  }
  if (entry.previousVersion === entry.currentVersion) return false;
  if (
    entry.changedItem.previousCommit !== entry.previousVersion ||
    entry.changedItem.currentCommit !== entry.currentVersion
  ) {
    return false;
  }
  if (
    entry.notice.previousVersion !== entry.previousVersion ||
    entry.notice.currentVersion !== entry.currentVersion
  ) {
    return false;
  }
  return true;
}

function candidateFolder(entry: VersionNoticeEvidenceResult): string | null {
  if (!nonblank(entry.repository)) return null;
  const prefix = `${entry.repository}/`;
  if (!entry.itemId.startsWith(prefix)) return null;
  const folder = entry.itemId.slice(prefix.length);
  return nonblank(folder) ? folder : null;
}

function buildUnattributed(
  entry: VersionNoticeEvidenceResult & {
    readonly previousVersion: string;
    readonly notice: UpdateNotice;
  },
  reason: UnattributedUpdateReason,
): UnattributedUpdateNotice {
  const name = safeText(entry.name).slice(0, 200);
  const itemId = safeText(entry.itemId);
  const detail =
    entry.notice.changesUrl !== null
      ? `Changes: ${entry.notice.changesUrl}`
      : "No comparison is available.";
  return Object.freeze({
    itemId: entry.itemId,
    name,
    repository: entry.repository,
    previousVersion: entry.previousVersion,
    currentVersion: entry.currentVersion,
    changesUrl: entry.notice.changesUrl,
    reason,
    notice: entry.notice,
    text: `${name} (${itemId}) changed from ${entry.previousVersion} to ${entry.currentVersion}. ${reasonText(reason)} ${detail}`,
  });
}

/**
 * Join exact belt skill facts with `VersionNoticeEvidenceResult` records by
 * repository, folder path, and commit revision. Never guesses a folder from a
 * display name and keeps full versions and the existing comparison URL intact.
 */
export function buildFolderSpecificUpdateNotices(
  skills: readonly SkillItem[],
  evidence: readonly VersionNoticeEvidenceResult[],
): FolderSpecificUpdateNoticesResult {
  const skillsByKey = new Map<string, SkillItem[]>();
  for (const skill of skills) {
    if (
      skill.kind !== "skill" ||
      !nonblank(skill.repo) ||
      !nonblank(skill.path) ||
      !nonblank(skill.commit)
    ) {
      continue;
    }
    const key = skillIdentityKey(skill.repo, skill.path);
    const matches = skillsByKey.get(key) ?? [];
    matches.push(skill);
    skillsByKey.set(key, matches);
  }

  const warningEvidence = evidence.filter(isSkillWarningEvidence);
  const evidenceCounts = new Map<string, number>();
  for (const entry of warningEvidence) {
    const folder = candidateFolder(entry);
    if (folder === null || entry.repository === null) continue;
    const revKey = skillRevisionKey(
      entry.repository,
      folder,
      entry.currentVersion,
    );
    evidenceCounts.set(revKey, (evidenceCounts.get(revKey) ?? 0) + 1);
  }

  const notices: FolderSpecificUpdateNotice[] = [];
  const unattributed: UnattributedUpdateNotice[] = [];

  for (const entry of warningEvidence) {
    const folder = candidateFolder(entry);
    if (folder === null || entry.repository === null) {
      unattributed.push(buildUnattributed(entry, "missing-skill"));
      continue;
    }
    const key = skillIdentityKey(entry.repository, folder);
    const matchingSkills = skillsByKey.get(key) ?? [];
    if (matchingSkills.length === 0) {
      unattributed.push(buildUnattributed(entry, "missing-skill"));
      continue;
    }
    if (matchingSkills.length > 1) {
      unattributed.push(buildUnattributed(entry, "ambiguous-skill"));
      continue;
    }
    const skill = matchingSkills[0];
    if (entry.changedItem?.kind === "skill") {
      if (entry.changedItem.repository !== skill.repo) {
        unattributed.push(buildUnattributed(entry, "missing-skill"));
        continue;
      }
    }
    if (entry.currentVersion !== skill.commit) {
      unattributed.push(buildUnattributed(entry, "revision-mismatch"));
      continue;
    }
    const revKey = skillRevisionKey(skill.repo, skill.path, skill.commit);
    if ((evidenceCounts.get(revKey) ?? 0) > 1) {
      unattributed.push(buildUnattributed(entry, "ambiguous-evidence"));
      continue;
    }

    const displayName = safeText(skill.name).slice(0, 200);
    const displayRepo = safeText(skill.repo);
    const displayFolder = safeText(skill.path);
    const detail =
      entry.notice.changesUrl !== null
        ? `Changes: ${entry.notice.changesUrl}`
        : "No comparison is available.";

    notices.push(
      Object.freeze({
        itemId: entry.itemId,
        name: displayName,
        repository: displayRepo,
        folder: displayFolder,
        previousVersion: entry.previousVersion,
        currentVersion: entry.currentVersion,
        changesUrl: entry.notice.changesUrl,
        notice: entry.notice,
        text: `${displayName} in folder ${displayFolder} (${displayRepo}) changed from ${entry.previousVersion} to ${entry.currentVersion}. ${detail}`,
      }),
    );
  }

  notices.sort(
    (a, b) =>
      compareText(a.repository, b.repository) ||
      compareText(a.folder, b.folder) ||
      compareText(a.currentVersion, b.currentVersion) ||
      compareText(a.previousVersion, b.previousVersion),
  );

  unattributed.sort(
    (a, b) =>
      compareText(a.itemId, b.itemId) ||
      compareText(a.currentVersion, b.currentVersion) ||
      compareText(a.previousVersion, b.previousVersion) ||
      compareText(a.reason, b.reason),
  );

  return Object.freeze({
    notices: Object.freeze(notices),
    unattributed: Object.freeze(unattributed),
  });
}

function attributedRow(entry: FolderSpecificUpdateNotice): ViewElement {
  const details: ViewNode[] = [
    el("h3", {}, `skill: ${entry.name} (${entry.folder})`),
    el(
      "p",
      {},
      "Repository: ",
      el("code", {}, entry.repository),
      "; folder: ",
      el("code", {}, entry.folder),
      ".",
    ),
    el(
      "p",
      {},
      "Previous version: ",
      el("code", {}, entry.previousVersion),
      "; current version: ",
      el("code", {}, entry.currentVersion),
      ".",
    ),
  ];

  if (entry.changesUrl !== null) {
    details.push(
      el("p", {}, el("a", { href: entry.changesUrl }, "Compare versions")),
    );
  }

  return el("li", {}, ...details);
}

function unattributedRow(entry: UnattributedUpdateNotice): ViewElement {
  const details: ViewNode[] = [
    el("h3", {}, `Unattributed skill: ${entry.name}`),
    el(
      "p",
      {},
      "Item ID: ",
      el("code", {}, entry.itemId),
      `. ${reasonText(entry.reason)}`,
    ),
    el(
      "p",
      {},
      "Previous version: ",
      el("code", {}, entry.previousVersion),
      "; current version: ",
      el("code", {}, entry.currentVersion),
      ".",
    ),
  ];

  if (entry.changesUrl !== null) {
    details.push(
      el("p", {}, el("a", { href: entry.changesUrl }, "Compare versions")),
    );
  }

  return el("li", {}, ...details);
}

/** Render folder-specific skill update warnings as informational rows. */
export function folderSpecificUpdateNoticesSection(
  skills: readonly SkillItem[],
  evidence: readonly VersionNoticeEvidenceResult[],
): ViewElement | null {
  const { notices, unattributed } = buildFolderSpecificUpdateNotices(
    skills,
    evidence,
  );
  if (notices.length === 0 && unattributed.length === 0) return null;

  const children: ViewNode[] = [
    el("h2", {}, "Updates covered by your approval"),
  ];
  if (notices.length > 0) {
    children.push(el("ul", {}, ...notices.map(attributedRow)));
  }
  if (unattributed.length > 0) {
    children.push(
      el("h3", {}, "Unattributed update warnings"),
      el("ul", {}, ...unattributed.map(unattributedRow)),
    );
  }
  return el("section", {}, ...children);
}

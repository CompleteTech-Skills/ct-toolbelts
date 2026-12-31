import type {
  BeltCommitEvidence,
  SkillCommitEvidence,
} from "./belt-commit-evidence.ts";

type MatchedChange =
  "pin-changed" | "membership-changed" | "evidence-changed" | "unchanged";

type Folder = Pick<SkillCommitEvidence, "repository" | "path">;

export type CommitReviewRevisionRow = Folder &
  (
    | {
        kind: MatchedChange;
        before: SkillCommitEvidence;
        after: SkillCommitEvidence;
      }
    | { kind: "added"; before: null; after: SkillCommitEvidence }
    | { kind: "removed"; before: SkillCommitEvidence; after: null }
    | {
        kind: "ambiguous";
        before: SkillCommitEvidence[];
        after: SkillCommitEvidence[];
      }
  );

type Candidates = Folder & {
  before: SkillCommitEvidence[];
  after: SkillCommitEvidence[];
};

function compareMatch(
  before: SkillCommitEvidence,
  after: SkillCommitEvidence,
): MatchedChange {
  if (before.fullCommit !== after.fullCommit) return "pin-changed";

  const left = before.membership;
  const right = after.membership;
  if (left.status !== right.status) return "membership-changed";
  if (left.status === "unknown" && right.status === "unknown") {
    return left.reason === right.reason && left.retryAt === right.retryAt
      ? "unchanged"
      : "evidence-changed";
  }
  if (
    left.status !== "unknown" &&
    right.status !== "unknown" &&
    (left.branch !== right.branch || left.tip !== right.tip)
  ) {
    return "evidence-changed";
  }
  return "unchanged";
}

function compareFolder({
  before,
  after,
  ...folder
}: Candidates): CommitReviewRevisionRow {
  if (before.length > 1 || after.length > 1) {
    return { ...folder, kind: "ambiguous", before, after };
  }
  if (!before.length)
    return { ...folder, kind: "added", before: null, after: after[0] };
  if (!after.length)
    return { ...folder, kind: "removed", before: before[0], after: null };
  return {
    ...folder,
    kind: compareMatch(before[0], after[0]),
    before: before[0],
    after: after[0],
  };
}

/**
 * Compare two collections for the same belt in original folder order, then
 * append new folders in their first observed order. Only an unchanged pin
 * can show a change in membership status or its supporting evidence.
 */
export function compareCommitReviewRevisions(
  before: BeltCommitEvidence,
  after: BeltCommitEvidence,
): CommitReviewRevisionRow[] {
  const folders = new Map<string, Candidates>();
  for (const side of ["before", "after"] as const) {
    const evidence = side === "before" ? before : after;
    for (const skill of evidence.skills) {
      const { repository, path } = skill;
      const key = JSON.stringify([repository, path]);
      let folder = folders.get(key);
      if (!folder) {
        folder = { repository, path, before: [], after: [] };
        folders.set(key, folder);
      }
      folder[side].push({ ...skill, membership: { ...skill.membership } });
    }
  }
  return Array.from(folders.values(), compareFolder);
}

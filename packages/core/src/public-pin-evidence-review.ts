import type { Belt, BeltProblem } from "./belt-reader.ts";
import { checkPublicBelt } from "./public-belt-file.ts";

export type PublicRepositoryFact = { repo: string; isPublic: boolean };
export type PinnedSkillNameFact = {
  repo: string;
  commit: string;
  path: string;
  name: string | null;
};
export type PinnedCommitMembership = "member" | "not-member" | "unknown";
export type EvidenceState = "match" | "mismatch" | "missing" | "conflict";
export type PinEvidenceCheck = {
  itemIndex: number;
  repo: string;
  commit: string;
  path: string;
  visibility: EvidenceState;
  skillName: EvidenceState;
  defaultBranch: EvidenceState;
};

export type PublicPinEvidenceReview =
  | { ok: false; stage: "belt"; belt: null; problems: BeltProblem[] }
  | {
      ok: boolean;
      stage: "evidence";
      belt: Belt;
      complete: boolean;
      checks: PinEvidenceCheck[];
      missingCount: number;
      conflictCount: number;
      mismatchCount: number;
      problems: BeltProblem[];
    };

type Indexed<T> = { kind: "value"; value: T } | { kind: "conflict" };

function indexBy<T>(
  facts: Iterable<T>,
  keyOf: (fact: T) => string,
  valueOf: (fact: T) => unknown,
): Map<string, Indexed<unknown>> {
  const index = new Map<string, Indexed<unknown>>();
  for (const fact of facts) {
    if (!fact || typeof fact !== "object") continue;
    const key = keyOf(fact);
    const value = valueOf(fact);
    const previous = index.get(key);
    if (!previous) index.set(key, { kind: "value", value });
    else if (previous.kind === "value" && previous.value !== value)
      index.set(key, { kind: "conflict" });
  }
  return index;
}

const repoKey = (repo: string) => JSON.stringify([repo]);
const pinKey = (repo: string, commit: string) => JSON.stringify([repo, commit]);
const nameKey = (repo: string, commit: string, path: string) =>
  JSON.stringify([repo, commit, path]);

function state(
  index: Map<string, Indexed<unknown>>,
  key: string,
  expected: unknown,
): EvidenceState {
  const found = index.get(key);
  if (!found) return "missing";
  if (found.kind === "conflict") return "conflict";
  return found.value === expected ? "match" : "mismatch";
}

/** Reviews supplied public visibility, extracted pinned names, and injected default-branch membership offline. */
export function reviewPublicPinnedSkillEvidence(
  fileName: string,
  text: string,
  visibilityFacts: Iterable<PublicRepositoryFact>,
  nameFacts: Iterable<PinnedSkillNameFact>,
  checkMembership: (repo: string, commit: string) => PinnedCommitMembership,
): PublicPinEvidenceReview {
  const validated = checkPublicBelt(fileName, text);
  if (!validated.ok)
    return {
      ok: false,
      stage: "belt",
      belt: null,
      problems: validated.problems,
    };

  const visibility = indexBy(
    visibilityFacts,
    (fact) => repoKey(fact.repo),
    (fact) => fact.isPublic === true,
  );
  const names = indexBy(
    nameFacts,
    (fact) => nameKey(fact.repo, fact.commit, fact.path),
    (fact) => fact.name,
  );
  const membership = new Map<string, PinnedCommitMembership>();
  const checks: PinEvidenceCheck[] = [];
  for (
    let itemIndex = 0;
    itemIndex < validated.belt.items.length;
    itemIndex++
  ) {
    const item = validated.belt.items[itemIndex]!;
    if (item.kind !== "skill") continue;
    const key = pinKey(item.repo, item.commit);
    if (!membership.has(key))
      membership.set(key, checkMembership(item.repo, item.commit));
    const branch = membership.get(key)!;
    checks.push({
      itemIndex,
      repo: item.repo,
      commit: item.commit,
      path: item.path,
      visibility: state(visibility, repoKey(item.repo), true),
      skillName: state(
        names,
        nameKey(item.repo, item.commit, item.path),
        item.name,
      ),
      defaultBranch:
        branch === "member"
          ? "match"
          : branch === "not-member"
            ? "mismatch"
            : "missing",
    });
  }

  let missingCount = 0;
  let conflictCount = 0;
  let mismatchCount = 0;
  for (const check of checks)
    for (const result of [
      check.visibility,
      check.skillName,
      check.defaultBranch,
    ]) {
      if (result === "missing") missingCount++;
      else if (result === "conflict") conflictCount++;
      else if (result === "mismatch") mismatchCount++;
    }
  const complete = missingCount === 0 && conflictCount === 0;
  return {
    ok: complete && mismatchCount === 0,
    stage: "evidence",
    belt: validated.belt,
    complete,
    checks,
    missingCount,
    conflictCount,
    mismatchCount,
    problems: [],
  };
}

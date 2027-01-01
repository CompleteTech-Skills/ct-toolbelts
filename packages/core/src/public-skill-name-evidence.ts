import type { Belt, BeltProblem } from "./belt-reader.ts";
import { checkPublicBelt } from "./public-belt-file.ts";

/** Extracted SKILL.md name fact for a pinned repository, commit, and folder. */
export type SkillNameFact = {
  repo: string;
  commit: string;
  path: string;
  name: string | null;
};

export type SkillNameDiscrepancyKind = "missing" | "mismatch" | "conflict";

export type SkillNameDiscrepancy = {
  kind: SkillNameDiscrepancyKind;
  itemIndex: number;
  field: string;
  repo: string;
  commit: string;
  path: string;
  expectedName: string;
  observedName: string | null;
  message: string;
};

export type PublicBeltSkillNameCheckResult =
  | {
      ok: true;
      belt: Belt;
      checkedSkills: number;
      matchedSkills: number;
      discrepancies: [];
      problems: [];
    }
  | {
      ok: false;
      stage: "belt";
      belt: null;
      problems: BeltProblem[];
      discrepancies: [];
    }
  | {
      ok: false;
      stage: "skill-names";
      belt: Belt;
      checkedSkills: number;
      matchedSkills: number;
      missingCount: number;
      mismatchCount: number;
      conflictCount: number;
      discrepancies: SkillNameDiscrepancy[];
      problems: BeltProblem[];
    };

type IndexedFact =
  { kind: "value"; name: string | null } | { kind: "conflict" };

function factKey(repo: string, commit: string, path: string): string {
  return JSON.stringify([repo, commit, path]);
}

function normalizeFactName(name: unknown): string | null {
  if (typeof name !== "string" || name.trim().length === 0) return null;
  return name;
}

function indexFacts(facts: Iterable<SkillNameFact>): Map<string, IndexedFact> {
  const index = new Map<string, IndexedFact>();
  for (const fact of facts) {
    if (
      typeof fact !== "object" ||
      fact === null ||
      typeof fact.repo !== "string" ||
      typeof fact.commit !== "string" ||
      typeof fact.path !== "string"
    ) {
      continue;
    }
    const key = factKey(fact.repo, fact.commit, fact.path);
    const name = normalizeFactName(fact.name);
    const existing = index.get(key);
    if (!existing) {
      index.set(key, { kind: "value", name });
    } else if (existing.kind === "value" && existing.name !== name) {
      index.set(key, { kind: "conflict" });
    }
  }
  return index;
}

function fixForDiscrepancy(kind: SkillNameDiscrepancyKind): string {
  if (kind === "missing") {
    return "Provide extracted SKILL.md name evidence for the exact repo, commit, and folder path.";
  }
  if (kind === "conflict") {
    return "Supply a single consistent SKILL.md name fact for this repo, commit, and folder path.";
  }
  return "Update the skill item's name to match the name in the pinned SKILL.md file.";
}

/**
 * Validate a public portable belt file with checkPublicBelt and compare every
 * skill item's name against injected, already-extracted SKILL.md name facts
 * keyed by exact repository, exact commit, and exact folder path (preserving
 * path case and matching root "." separately from nested folders).
 *
 * Offline only: performs no fetching, file execution, review, or publication.
 */
export function checkPublicBeltWithSkillNameEvidence(
  fileName: string,
  text: string,
  facts: Iterable<SkillNameFact>,
): PublicBeltSkillNameCheckResult {
  const beltResult = checkPublicBelt(fileName, text);
  if (!beltResult.ok) {
    return {
      ok: false,
      stage: "belt",
      belt: null,
      problems: beltResult.problems,
      discrepancies: [],
    };
  }

  const index = indexFacts(facts);
  const discrepancies: SkillNameDiscrepancy[] = [];
  const problems: BeltProblem[] = [];

  let checkedSkills = 0;
  let matchedSkills = 0;
  let missingCount = 0;
  let mismatchCount = 0;
  let conflictCount = 0;

  for (let i = 0; i < beltResult.belt.items.length; i++) {
    const item = beltResult.belt.items[i];
    if (item.kind !== "skill") continue;
    checkedSkills += 1;

    const field = `items[${i}].name`;
    const location = `${item.repo}@${item.commit}:${item.path}`;
    const entry = index.get(factKey(item.repo, item.commit, item.path));

    if (!entry) {
      missingCount += 1;
      const message = `Missing SKILL.md name evidence for ${location}.`;
      discrepancies.push({
        kind: "missing",
        itemIndex: i,
        field,
        repo: item.repo,
        commit: item.commit,
        path: item.path,
        expectedName: item.name,
        observedName: null,
        message,
      });
      problems.push({
        line: 1,
        field,
        message,
        fix: fixForDiscrepancy("missing"),
      });
      continue;
    }

    if (entry.kind === "conflict") {
      conflictCount += 1;
      const message = `Conflicting SKILL.md name evidence for ${location}.`;
      discrepancies.push({
        kind: "conflict",
        itemIndex: i,
        field,
        repo: item.repo,
        commit: item.commit,
        path: item.path,
        expectedName: item.name,
        observedName: null,
        message,
      });
      problems.push({
        line: 1,
        field,
        message,
        fix: fixForDiscrepancy("conflict"),
      });
      continue;
    }

    if (entry.name === null) {
      missingCount += 1;
      const message = `SKILL.md at ${location} has no extracted name.`;
      discrepancies.push({
        kind: "missing",
        itemIndex: i,
        field,
        repo: item.repo,
        commit: item.commit,
        path: item.path,
        expectedName: item.name,
        observedName: null,
        message,
      });
      problems.push({
        line: 1,
        field,
        message,
        fix: fixForDiscrepancy("missing"),
      });
      continue;
    }

    if (entry.name !== item.name) {
      mismatchCount += 1;
      const message = `Skill name "${item.name}" does not match SKILL.md name "${entry.name}" at ${location}.`;
      discrepancies.push({
        kind: "mismatch",
        itemIndex: i,
        field,
        repo: item.repo,
        commit: item.commit,
        path: item.path,
        expectedName: item.name,
        observedName: entry.name,
        message,
      });
      problems.push({
        line: 1,
        field,
        message,
        fix: fixForDiscrepancy("mismatch"),
      });
      continue;
    }

    matchedSkills += 1;
  }

  if (discrepancies.length > 0) {
    return {
      ok: false,
      stage: "skill-names",
      belt: beltResult.belt,
      checkedSkills,
      matchedSkills,
      missingCount,
      mismatchCount,
      conflictCount,
      discrepancies,
      problems,
    };
  }

  return {
    ok: true,
    belt: beltResult.belt,
    checkedSkills,
    matchedSkills,
    discrepancies: [],
    problems: [],
  };
}

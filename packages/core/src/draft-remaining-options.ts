import type { PartialBeltCompletion } from "./partial-belt-completion.ts";
import type { ItemRef } from "./session-events.ts";

export type DraftNeedOptions = {
  need: string;
  /** Current result IDs that correspond to items already in the draft. */
  alreadyAdded: string[];
  /** Other current suggestions, regardless of approval or load eligibility. */
  remaining: string[];
  /** Suggested IDs absent from the current combined results. */
  stale: string[];
};

function repository(repo: string): string {
  // Match the repository spelling accepted by partial completion. Paths are exact.
  return repo
    .trim()
    .toLowerCase()
    .replace(/^github\.com\//, "");
}

function skillKey(repo: string, path: string): string {
  return JSON.stringify([repository(repo), path]);
}

/**
 * Report only missing needs, in draft order, with each suggested ID counted
 * once per need in caller order. An addition for one need does not cover other
 * needs just because the caller suggested the same result for them.
 *
 * Map selected result IDs to their references whenever session IDs differ,
 * even for exact folders. Keep those mappings across refreshes while the
 * additions remain loaded. A mapped kind and ID only match explicit references.
 *
 * An exact skill folder matches independently of IDs and takes precedence over
 * an implicit pathless match. If a pathless result was selected for a folder
 * also listed by path, map that selection even when the IDs are equal.
 */
export function draftRemainingOptions(
  completion: Pick<PartialBeltCompletion, "missing" | "added" | "candidates">,
  resultIdsByNeed: ReadonlyMap<string, readonly string[]>,
  refsByResultId?: ReadonlyMap<string, ItemRef>,
): DraftNeedOptions[] {
  const missing = completion.missing();
  if (missing.length === 0) return [];

  const mapped = { tool: new Set<string>(), skill: new Set<string>() };
  for (const { kind, id } of refsByResultId?.values() ?? []) {
    if (kind !== "belt") mapped[kind].add(id);
  }

  const { results } = completion.candidates();
  const listedFolders = new Set<string>();
  for (const { id, origin } of results) {
    if (origin?.path === undefined) continue;
    const ref = refsByResultId?.get(id);
    if (ref === undefined || ref.kind === "skill") {
      listedFolders.add(skillKey(origin.repo, origin.path));
    }
  }

  const tools = new Set<string>();
  const skillReposByRef = new Map<string, Set<string>>();
  const skillFolders = new Set<string>();
  for (const { ref, item } of completion.added()) {
    if (item.kind === "tool") tools.add(ref.id);
    else {
      const folder = skillKey(item.repo, item.path);
      skillFolders.add(folder);
      // Only an explicit reference can also identify this folder by ID.
      // Other additions sharing its session ID may still match implicitly.
      if (listedFolders.has(folder) && !mapped.skill.has(ref.id)) continue;
      const repos = skillReposByRef.get(ref.id) ?? new Set<string>();
      repos.add(repository(item.repo));
      skillReposByRef.set(ref.id, repos);
    }
  }

  const current = new Map<string, "alreadyAdded" | "remaining">();
  for (const { id, origin } of results) {
    const ref = refsByResultId?.get(id);
    const refId = ref?.id ?? id;
    const toolAdded =
      (ref ? ref.kind === "tool" : !mapped.tool.has(id)) && tools.has(refId);

    let skillAdded = false;
    if (ref === undefined || ref.kind === "skill") {
      if (origin?.path !== undefined) {
        skillAdded = skillFolders.has(skillKey(origin.repo, origin.path));
      } else if (ref !== undefined || !mapped.skill.has(id)) {
        const repos = skillReposByRef.get(refId);
        skillAdded =
          repos !== undefined &&
          (origin === null || repos.has(repository(origin.repo)));
      }
    }
    current.set(id, toolAdded || skillAdded ? "alreadyAdded" : "remaining");
  }

  return missing.map((need) => {
    const row: DraftNeedOptions = {
      need,
      alreadyAdded: [],
      remaining: [],
      stale: [],
    };
    for (const id of new Set(resultIdsByNeed.get(need))) {
      row[current.get(id) ?? "stale"].push(id);
    }
    return row;
  });
}

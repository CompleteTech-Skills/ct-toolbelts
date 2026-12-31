import type { SkillItem } from "./belt-reader.ts";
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
 * For pathless skills, map result IDs to resolved folders when known, even
 * after removal or refusal. A listed or resolved folder matches independently
 * of IDs. A reference alone cannot distinguish folders in the same repository.
 * If an unresolved listing aliases a known folder, map its reference explicitly
 * even when the IDs are equal.
 */
export function draftRemainingOptions(
  completion: Pick<PartialBeltCompletion, "missing" | "added" | "candidates">,
  resultIdsByNeed: ReadonlyMap<string, readonly string[]>,
  refsByResultId?: ReadonlyMap<string, ItemRef>,
  resolvedSkillFolders?: ReadonlyMap<string, Pick<SkillItem, "repo" | "path">>,
): DraftNeedOptions[] {
  const missing = completion.missing();
  if (missing.length === 0) return [];

  const mapped = { tool: new Set<string>(), skill: new Set<string>() };
  for (const { kind, id } of refsByResultId?.values() ?? []) {
    if (kind !== "belt") mapped[kind].add(id);
  }

  const { results } = completion.candidates();
  const foldersByResult = new Map<string, string>();
  for (const { id, origin } of results) {
    const ref = refsByResultId?.get(id);
    if (ref !== undefined && ref.kind !== "skill") continue;
    if (origin?.path !== undefined) {
      foldersByResult.set(id, skillKey(origin.repo, origin.path));
      continue;
    }
    const folder = resolvedSkillFolders?.get(id);
    if (!folder) continue;
    if (origin && repository(origin.repo) !== repository(folder.repo)) continue;
    foldersByResult.set(id, skillKey(folder.repo, folder.path));
  }
  const listedFolders = new Set(foldersByResult.values());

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
    // A conflicting resolution must not fall back to a coincidental ID match.
    const resolved = resolvedSkillFolders?.has(id);
    const toolAdded =
      (ref ? ref.kind === "tool" : !resolved && !mapped.tool.has(id)) &&
      tools.has(refId);

    let skillAdded = false;
    if (ref === undefined || ref.kind === "skill") {
      const folder = foldersByResult.get(id);
      if (folder !== undefined) {
        skillAdded = skillFolders.has(folder);
      } else if (!resolved && (ref !== undefined || !mapped.skill.has(id))) {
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

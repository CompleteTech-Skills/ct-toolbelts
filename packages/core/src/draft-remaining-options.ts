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
 * Supply explicit references when session IDs differ from result IDs and the
 * listing lacks an exact skill origin (for example, a tool). Mapping a reference
 * reserves that kind and ID for explicit matches. Exact skill folders still
 * match independently of IDs. References never change loads or coverage.
 */
export function draftRemainingOptions(
  completion: Pick<PartialBeltCompletion, "missing" | "added" | "candidates">,
  resultIdsByNeed: ReadonlyMap<string, readonly string[]>,
  refsByResultId?: ReadonlyMap<string, ItemRef>,
): DraftNeedOptions[] {
  const missing = completion.missing();
  if (missing.length === 0) return [];

  const tools = new Set<string>();
  const skillReposByRef = new Map<string, Set<string>>();
  const skillFolders = new Set<string>();
  for (const { ref, item } of completion.added()) {
    if (item.kind === "tool") tools.add(ref.id);
    else {
      const repos = skillReposByRef.get(ref.id) ?? new Set<string>();
      repos.add(repository(item.repo));
      skillReposByRef.set(ref.id, repos);
      skillFolders.add(skillKey(item.repo, item.path));
    }
  }

  const mapped = { tool: new Set<string>(), skill: new Set<string>() };
  for (const { kind, id } of refsByResultId?.values() ?? []) {
    if (kind !== "belt") mapped[kind].add(id);
  }

  const current = new Map<string, "alreadyAdded" | "remaining">();
  for (const { id, origin } of completion.candidates().results) {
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

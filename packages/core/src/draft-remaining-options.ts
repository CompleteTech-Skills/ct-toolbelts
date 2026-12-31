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

function toolKey(server: string, name: string): string {
  return JSON.stringify([server, name]);
}

/**
 * Report only missing needs, in draft order, with each suggested ID counted
 * once per need in caller order. An addition for one need does not cover other
 * needs just because the caller suggested the same result for them.
 *
 * Map selected result IDs to their references whenever session IDs differ,
 * even for exact matches. Keep those mappings across refreshes while the
 * additions remain loaded. A mapped kind and ID only match explicit references.
 *
 * Supply each known tool's server and name and each pathless skill's resolved
 * folder, even after removal or refusal. These identities match starting items
 * and live additions independently of IDs. Starting items have no session
 * references. References alone cannot distinguish different tools
 * or folders sharing an ID. If an unresolved listing aliases a listed tool or
 * folder, map its reference explicitly even when the IDs are equal.
 */
export function draftRemainingOptions(
  completion: Pick<
    PartialBeltCompletion,
    "missing" | "startingItems" | "added" | "candidates"
  >,
  resultIdsByNeed: ReadonlyMap<string, readonly string[]>,
  refsByResultId?: ReadonlyMap<string, ItemRef>,
  resolvedSkillFolders?: ReadonlyMap<string, Pick<SkillItem, "repo" | "path">>,
  resolvedTools?: ReadonlyMap<string, { server: string; name: string }>,
): DraftNeedOptions[] {
  const missing = completion.missing();
  if (missing.length === 0) return [];

  const mapped = { tool: new Set<string>(), skill: new Set<string>() };
  for (const { kind, id } of refsByResultId?.values() ?? []) {
    if (kind !== "belt") mapped[kind].add(id);
  }

  const { results } = completion.candidates();
  const toolsByResult = new Map<string, string>();
  const foldersByResult = new Map<string, string>();
  for (const { id, origin } of results) {
    const ref = refsByResultId?.get(id);
    const tool = resolvedTools?.get(id);
    if (tool && (ref === undefined || ref.kind === "tool")) {
      toolsByResult.set(id, toolKey(tool.server, tool.name));
      continue;
    }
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
  const listedTools = new Set(toolsByResult.values());
  const listedFolders = new Set(foldersByResult.values());

  const toolRefs = new Set<string>();
  const draftTools = new Set<string>();
  const skillReposByRef = new Map<string, Set<string>>();
  const skillFolders = new Set<string>();
  for (const item of completion.startingItems()) {
    if (item.kind === "tool") draftTools.add(toolKey(item.server, item.name));
    else skillFolders.add(skillKey(item.repo, item.path));
  }
  for (const { ref, item } of completion.added()) {
    // Once a listing identifies an addition, only explicit references can
    // also match it by ID. Other additions may still share the same ID.
    if (item.kind === "tool") {
      const key = toolKey(item.server, item.tools[0]!.name);
      draftTools.add(key);
      if (listedTools.has(key) && !mapped.tool.has(ref.id)) continue;
      toolRefs.add(ref.id);
    } else {
      const folder = skillKey(item.repo, item.path);
      skillFolders.add(folder);
      if (listedFolders.has(folder) && !mapped.skill.has(ref.id)) continue;
      const repos = skillReposByRef.get(ref.id) ?? new Set<string>();
      repos.add(repository(item.repo));
      skillReposByRef.set(ref.id, repos);
    }
  }

  const current = new Map<string, "alreadyAdded" | "remaining">();
  for (const { id, origin } of results) {
    const ref = refsByResultId?.get(id);
    const tool = toolsByResult.get(id);
    if (tool !== undefined) {
      current.set(id, draftTools.has(tool) ? "alreadyAdded" : "remaining");
      continue;
    }
    const refId = ref?.id ?? id;
    // A conflicting resolution must not fall back to a coincidental ID match.
    const resolved = resolvedSkillFolders?.has(id);
    const toolAdded =
      (ref ? ref.kind === "tool" : !resolved && !mapped.tool.has(id)) &&
      toolRefs.has(refId);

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

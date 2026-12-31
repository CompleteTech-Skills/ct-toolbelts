import type {
  BeltItem,
  BeltTool,
  SkillItem,
  ToolServerItem,
} from "./belt-reader.ts";

export type MergeBeltItemsResult = {
  items: BeltItem[];
  gained: string[];
  gainedItems: BeltItem[];
  conflicts: string[];
};

function cloneSkill(item: SkillItem): SkillItem {
  const copy: SkillItem = {
    kind: "skill",
    name: item.name,
    repo: item.repo,
    path: item.path,
    commit: item.commit,
  };
  if (item.found_on !== undefined) copy.found_on = [...item.found_on];
  return copy;
}

function cloneTool(tool: BeltTool): BeltTool {
  return { name: tool.name, fingerprint: tool.fingerprint };
}

function cloneToolServer(item: ToolServerItem): ToolServerItem {
  const copy: ToolServerItem = {
    kind: "tool",
    server: item.server,
    tools: item.tools.map(cloneTool),
  };
  if (item.package !== undefined) copy.package = item.package;
  if (item.url !== undefined) copy.url = item.url;
  return copy;
}

function skillKey(item: SkillItem): string {
  return `${item.repo}\0${item.path}`;
}

function toolLabel(server: string, toolName: string): string {
  return `${server}/${toolName}`;
}

function sameOrigin(a: ToolServerItem, b: ToolServerItem): boolean {
  return a.package === b.package && a.url === b.url;
}

export function qualifiedSkillLabel(skill: SkillItem): string {
  return `${skill.name} (${skill.repo}/${skill.path})`;
}

function addUnique(list: string[], seen: Set<string>, label: string): void {
  if (!seen.has(label)) {
    seen.add(label);
    list.push(label);
  }
}

type SummaryEntry =
  { kind: "skill"; skill: SkillItem } | { kind: "label"; label: string };

type DistinctSummary = { gained: string[]; conflicts: string[] };

function summarizeDistinctItems(
  existing: readonly BeltItem[],
  added: readonly BeltItem[],
  mergedSkills: readonly SkillItem[],
): DistinctSummary {
  const gainedEntries: SummaryEntry[] = [];
  const conflictEntries: SummaryEntry[] = [];
  const gainedSet = new Set<string>();
  const conflictSet = new Set<string>();
  const skillByKey = new Map<string, SkillItem>();
  const serverByName = new Map<string, ToolServerItem>();

  const add = (
    entries: SummaryEntry[],
    seen: Set<string>,
    id: string,
    entry: SummaryEntry,
  ): void => {
    if (!seen.has(id)) {
      seen.add(id);
      entries.push(entry);
    }
  };

  const addItem = (source: BeltItem, trackGained: boolean): void => {
    if (source.kind === "skill") {
      const key = skillKey(source);
      const current = skillByKey.get(key);
      if (current === undefined) {
        const copy = cloneSkill(source);
        skillByKey.set(key, copy);
        if (trackGained) {
          add(gainedEntries, gainedSet, `skill\0${key}`, {
            kind: "skill",
            skill: copy,
          });
        }
      } else if (current.commit !== source.commit) {
        add(conflictEntries, conflictSet, `skill\0${key}`, {
          kind: "skill",
          skill: current,
        });
      }
      return;
    }

    let currentServer = serverByName.get(source.server);
    if (currentServer === undefined) {
      currentServer = cloneToolServer({ ...source, tools: [] });
      serverByName.set(currentServer.server, currentServer);
    } else if (!sameOrigin(currentServer, source)) {
      if (source.tools.length === 0) {
        add(conflictEntries, conflictSet, `server\0${currentServer.server}`, {
          kind: "label",
          label: currentServer.server,
        });
      } else {
        for (const tool of source.tools) {
          const id = `tool\0${currentServer.server}\0${tool.name}`;
          add(conflictEntries, conflictSet, id, {
            kind: "label",
            label: toolLabel(currentServer.server, tool.name),
          });
        }
      }
      return;
    }

    for (const tool of source.tools) {
      const found = currentServer.tools.find((item) => item.name === tool.name);
      if (found === undefined) {
        currentServer.tools.push(cloneTool(tool));
        if (trackGained) {
          const id = `tool\0${currentServer.server}\0${tool.name}`;
          add(gainedEntries, gainedSet, id, {
            kind: "label",
            label: toolLabel(currentServer.server, tool.name),
          });
        }
      } else if (found.fingerprint !== tool.fingerprint) {
        const id = `tool\0${currentServer.server}\0${tool.name}`;
        add(conflictEntries, conflictSet, id, {
          kind: "label",
          label: toolLabel(currentServer.server, tool.name),
        });
      }
    }
  };

  for (const item of existing) addItem(item, false);
  for (const item of added) addItem(item, true);

  const countSkills = (
    entries: readonly SummaryEntry[],
  ): Map<string, number> => {
    const counts = new Map<string, number>();
    for (const entry of entries) {
      if (entry.kind === "skill") {
        counts.set(entry.skill.name, (counts.get(entry.skill.name) ?? 0) + 1);
      }
    }
    return counts;
  };
  const gainedCounts = countSkills(gainedEntries);
  const conflictCounts = countSkills(conflictEntries);
  const mergedCounts = new Map<string, number>();
  for (const skill of mergedSkills) {
    mergedCounts.set(skill.name, (mergedCounts.get(skill.name) ?? 0) + 1);
  }
  const format = (entry: SummaryEntry): string => {
    if (entry.kind === "label") return entry.label;
    const gains = gainedCounts.get(entry.skill.name) ?? 0;
    const conflicts = conflictCounts.get(entry.skill.name) ?? 0;
    return gains > 1 ||
      conflicts > 1 ||
      (gains > 0 &&
        conflicts === 0 &&
        (mergedCounts.get(entry.skill.name) ?? 0) > 1)
      ? qualifiedSkillLabel(entry.skill)
      : entry.skill.name;
  };

  return {
    gained: gainedEntries.map(format),
    conflicts: conflictEntries.map(format),
  };
}

export function mergeBeltItems(
  existing: readonly BeltItem[],
  added: readonly BeltItem[],
): MergeBeltItemsResult {
  const items: BeltItem[] = [];
  const gained: string[] = [];
  const gainedItems: BeltItem[] = [];
  const conflicts: string[] = [];
  const gainedSet = new Set<string>();
  const conflictSet = new Set<string>();
  const skillByKey = new Map<string, SkillItem>();
  const serverByName = new Map<string, ToolServerItem>();

  const apply = (source: BeltItem, trackGained: boolean): void => {
    if (source.kind === "skill") {
      const key = skillKey(source);
      const current = skillByKey.get(key);
      if (!current) {
        const copy = cloneSkill(source);
        skillByKey.set(key, copy);
        items.push(copy);
        if (trackGained) {
          addUnique(gained, gainedSet, copy.name);
          gainedItems.push(copy);
        }
        return;
      }
      if (current.commit !== source.commit) {
        addUnique(conflicts, conflictSet, current.name);
      }
      return;
    }

    const currentServer = serverByName.get(source.server);
    if (!currentServer) {
      const copy = cloneToolServer({
        ...source,
        tools: [],
      });
      serverByName.set(copy.server, copy);
      items.push(copy);
      for (const tool of source.tools) {
        const existingTool = copy.tools.find((t) => t.name === tool.name);
        if (!existingTool) {
          copy.tools.push(cloneTool(tool));
          if (trackGained) {
            addUnique(gained, gainedSet, toolLabel(copy.server, tool.name));
            gainedItems.push({
              kind: "tool",
              server: copy.server,
              tools: [cloneTool(tool)],
            });
          }
        } else if (existingTool.fingerprint !== tool.fingerprint) {
          addUnique(conflicts, conflictSet, toolLabel(copy.server, tool.name));
        }
      }
      return;
    }

    if (!sameOrigin(currentServer, source)) {
      if (source.tools.length === 0) {
        addUnique(conflicts, conflictSet, currentServer.server);
      } else {
        for (const tool of source.tools) {
          addUnique(
            conflicts,
            conflictSet,
            toolLabel(currentServer.server, tool.name),
          );
        }
      }
      return;
    }

    for (const tool of source.tools) {
      const existingTool = currentServer.tools.find(
        (t) => t.name === tool.name,
      );
      if (!existingTool) {
        currentServer.tools.push(cloneTool(tool));
        if (trackGained) {
          addUnique(
            gained,
            gainedSet,
            toolLabel(currentServer.server, tool.name),
          );
          gainedItems.push({
            kind: "tool",
            server: currentServer.server,
            tools: [cloneTool(tool)],
          });
        }
      } else if (existingTool.fingerprint !== tool.fingerprint) {
        addUnique(
          conflicts,
          conflictSet,
          toolLabel(currentServer.server, tool.name),
        );
      }
    }
  };

  for (const item of existing) apply(item, false);
  for (const item of added) apply(item, true);

  const summary = summarizeDistinctItems(
    existing,
    added,
    items.filter((item): item is SkillItem => item.kind === "skill"),
  );
  gained.splice(0, gained.length, ...summary.gained);
  conflicts.splice(0, conflicts.length, ...summary.conflicts);
  return { items, gained, gainedItems, conflicts };
}

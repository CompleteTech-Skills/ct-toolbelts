import type {
  BeltItem,
  BeltTool,
  SkillItem,
  ToolServerItem,
} from "./belt-reader.ts";

export type MergeBeltItemsResult = {
  items: BeltItem[];
  gained: string[];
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

type SummaryEntry =
  { kind: "skill"; skill: SkillItem } | { kind: "label"; label: string };

function skillId(item: SkillItem): string {
  return `skill\0${skillKey(item)}`;
}

function toolId(server: string, toolName: string): string {
  return `tool\0${server}\0${toolName}`;
}

function serverId(server: string): string {
  return `server\0${server}`;
}

function addSummary(
  list: SummaryEntry[],
  seen: Set<string>,
  id: string,
  entry: SummaryEntry,
): void {
  if (!seen.has(id)) {
    seen.add(id);
    list.push(entry);
  }
}

export function qualifiedSkillLabel(skill: SkillItem): string {
  return `${skill.name} (${skill.repo}/${skill.path})`;
}

export function mergeBeltItems(
  existing: readonly BeltItem[],
  added: readonly BeltItem[],
): MergeBeltItemsResult {
  const items: BeltItem[] = [];
  const gainedEntries: SummaryEntry[] = [];
  const conflictEntries: SummaryEntry[] = [];
  const gainedSet = new Set<string>();
  const conflictSet = new Set<string>();
  const gainedSkillNames = new Set<string>();
  const skillByKey = new Map<string, SkillItem>();
  const serverByName = new Map<string, ToolServerItem>();

  const apply = (source: BeltItem, trackGained: boolean): void => {
    if (source.kind === "skill") {
      const key = skillKey(source);
      const id = skillId(source);
      const current = skillByKey.get(key);
      if (!current) {
        const copy = cloneSkill(source);
        skillByKey.set(key, copy);
        items.push(copy);
        if (trackGained) {
          gainedSkillNames.add(copy.name);
          addSummary(gainedEntries, gainedSet, id, {
            kind: "skill",
            skill: copy,
          });
        }
        return;
      }
      if (current.commit !== source.commit) {
        addSummary(conflictEntries, conflictSet, id, {
          kind: "skill",
          skill: current,
        });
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
            addSummary(
              gainedEntries,
              gainedSet,
              toolId(copy.server, tool.name),
              {
                kind: "label",
                label: toolLabel(copy.server, tool.name),
              },
            );
          }
        } else if (existingTool.fingerprint !== tool.fingerprint) {
          addSummary(
            conflictEntries,
            conflictSet,
            toolId(copy.server, tool.name),
            {
              kind: "label",
              label: toolLabel(copy.server, tool.name),
            },
          );
        }
      }
      return;
    }

    if (!sameOrigin(currentServer, source)) {
      if (source.tools.length === 0) {
        addSummary(
          conflictEntries,
          conflictSet,
          serverId(currentServer.server),
          {
            kind: "label",
            label: currentServer.server,
          },
        );
      } else {
        for (const tool of source.tools) {
          addSummary(
            conflictEntries,
            conflictSet,
            toolId(currentServer.server, tool.name),
            {
              kind: "label",
              label: toolLabel(currentServer.server, tool.name),
            },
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
          addSummary(
            gainedEntries,
            gainedSet,
            toolId(currentServer.server, tool.name),
            {
              kind: "label",
              label: toolLabel(currentServer.server, tool.name),
            },
          );
        }
      } else if (existingTool.fingerprint !== tool.fingerprint) {
        addSummary(
          conflictEntries,
          conflictSet,
          toolId(currentServer.server, tool.name),
          {
            kind: "label",
            label: toolLabel(currentServer.server, tool.name),
          },
        );
      }
    }
  };

  for (const item of existing) apply(item, false);
  for (const item of added) apply(item, true);

  // Gains must stand apart from all retained skills. For names already
  // shared in the saved belt, qualify only distinct conflicts with each
  // other so a lone plain conflict still gets the picker's ambiguity warning.
  const skillNameCounts = new Map<string, number>();
  for (const skill of skillByKey.values()) {
    if (!gainedSkillNames.has(skill.name) && !conflictSet.has(skillId(skill))) {
      continue;
    }
    skillNameCounts.set(skill.name, (skillNameCounts.get(skill.name) ?? 0) + 1);
  }

  const formatEntry = (entry: SummaryEntry): string => {
    if (entry.kind === "label") return entry.label;
    return (skillNameCounts.get(entry.skill.name) ?? 0) > 1
      ? qualifiedSkillLabel(entry.skill)
      : entry.skill.name;
  };

  return {
    items,
    gained: gainedEntries.map(formatEntry),
    conflicts: conflictEntries.map(formatEntry),
  };
}

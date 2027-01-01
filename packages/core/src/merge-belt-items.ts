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

function addUnique(list: string[], seen: Set<string>, label: string): void {
  if (!seen.has(label)) {
    seen.add(label);
    list.push(label);
  }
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
          gainedItems.push(cloneSkill(copy));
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

  return { items, gained, gainedItems, conflicts };
}

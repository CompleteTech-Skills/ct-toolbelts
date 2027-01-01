import type {
  Belt,
  BeltItem,
  SkillItem,
  ToolServerItem,
} from "../../core/src/belt-reader.ts";

export type BeltUpdateSkillAddition = {
  skill: SkillItem;
  location: "new-repository" | "new-folder";
};

export type BeltUpdateToolGroup = {
  server: ToolServerItem;
  location: "existing-server" | "new-server";
  tools: ToolServerItem["tools"];
};

export type BeltUpdateMemberDiff = {
  unchanged: { skills: number; tools: number };
  addedSkills: BeltUpdateSkillAddition[];
  addedTools: BeltUpdateToolGroup[];
  conflicts: string[];
};

function skillKey(item: SkillItem): string {
  return `${item.repo}\0${item.path}`;
}

/** Compare parsed original members with the complete proposed item list. */
export function beltUpdateMemberDiff(
  original: Belt,
  offeredItems: readonly BeltItem[],
  conflicts: readonly string[] = [],
): BeltUpdateMemberDiff {
  const originalSkills = original.items.filter(
    (item): item is SkillItem => item.kind === "skill",
  );
  const offeredSkills = offeredItems.filter(
    (item): item is SkillItem => item.kind === "skill",
  );
  const originalServers = original.items.filter(
    (item): item is ToolServerItem => item.kind === "tool",
  );
  const offeredServers = offeredItems.filter(
    (item): item is ToolServerItem => item.kind === "tool",
  );

  const originalSkillByKey = new Map(
    originalSkills.map((item) => [skillKey(item), item]),
  );
  const originalRepos = new Set(originalSkills.map((item) => item.repo));
  const addedSkills: BeltUpdateSkillAddition[] = [];
  let unchangedSkills = 0;
  for (const skill of offeredSkills) {
    const existing = originalSkillByKey.get(skillKey(skill));
    if (existing?.commit === skill.commit) unchangedSkills++;
    else if (!existing) {
      addedSkills.push({
        skill,
        location: originalRepos.has(skill.repo)
          ? "new-folder"
          : "new-repository",
      });
    }
  }

  const originalServerByName = new Map(
    originalServers.map((item) => [item.server, item]),
  );
  const addedTools: BeltUpdateToolGroup[] = [];
  let unchangedTools = 0;
  const allConflicts = [...conflicts];
  for (const server of offeredServers) {
    const originalServer = originalServerByName.get(server.server);
    if (
      originalServer &&
      (originalServer.package !== server.package ||
        originalServer.url !== server.url)
    ) {
      const labels =
        server.tools.length > 0
          ? server.tools.map((tool) => `${originalServer.server}/${tool.name}`)
          : [originalServer.server];
      for (const label of labels) {
        if (!allConflicts.includes(label)) allConflicts.push(label);
      }
      continue;
    }
    const existingTools = new Map(
      originalServer?.tools.map((tool) => [tool.name, tool]) ?? [],
    );
    const tools = server.tools.filter((tool) => {
      const existing = existingTools.get(tool.name);
      if (existing?.fingerprint === tool.fingerprint) {
        unchangedTools++;
        return false;
      }
      return !existing;
    });
    if (tools.length > 0) {
      addedTools.push({
        server,
        location: originalServer ? "existing-server" : "new-server",
        tools,
      });
    }
  }

  return {
    unchanged: { skills: unchangedSkills, tools: unchangedTools },
    addedSkills,
    addedTools,
    conflicts: allConflicts,
  };
}

import type { ViewElement } from "../../../picker/src/picker-view.ts";
import {
  retainedAnnouncement,
  retainedSection,
  findRetained,
  type NewSessionSupport,
  type RetainedItem,
} from "../../../picker/src/retained-items.ts";
import type { SessionState } from "../../../server/src/session-state.ts";
import { usedSkillsThatStay } from "./setup.ts";

export type RetainedSkillView = {
  items: RetainedItem[];
  section: ViewElement | null;
  announcement: string | null;
};

export function claudeRetainedSkillItems(
  state: SessionState,
  definitionAbsentKeys: readonly string[] = [],
): RetainedItem[] {
  const absentDefinitions = new Set(definitionAbsentKeys);
  const usedSkills = new Set(
    usedSkillsThatStay(state).map((skill) => skill.name),
  );
  const loaded = new Set<string>();
  for (const items of Object.values(state.loads)) {
    for (const item of items) {
      loaded.add(
        item.kind === "tool"
          ? `tool:${item.server}/${item.name}`
          : `skill:${item.name}`,
      );
    }
  }

  return findRetained(
    Object.entries(state.inContext)
      .filter(
        ([id, item]) =>
          item.kind === "tool" ||
          (item.kind === "skill" &&
            usedSkills.has(item.name) &&
            !loaded.has(id)),
      )
      .map(([id, item]) => ({
        id,
        kind: item.kind,
        name: item.name,
        tokens: item.tokens,
        loaded: loaded.has(id),
        inContext: true,
        ...(item.kind === "tool"
          ? { definitionInContext: !absentDefinitions.has(id) }
          : {}),
      })),
  );
}

export function buildClaudeRetainedSkillView(
  state: SessionState,
  newSession: NewSessionSupport,
  definitionAbsentKeys: readonly string[] = [],
): RetainedSkillView {
  const items = claudeRetainedSkillItems(state, definitionAbsentKeys);
  return {
    items,
    section: retainedSection(items, newSession),
    announcement: retainedAnnouncement(items),
  };
}

import type { ViewElement } from "../../../picker/src/picker-view.ts";
import {
  retainedAnnouncement,
  retainedSection,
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

export function claudeRetainedSkillItems(state: SessionState): RetainedItem[] {
  return usedSkillsThatStay(state).map((skill) => ({
    id: `skill:${skill.name}`,
    kind: "skill",
    name: skill.name,
    tokens: skill.tokens,
  }));
}

export function buildClaudeRetainedSkillView(
  state: SessionState,
  newSession: NewSessionSupport,
): RetainedSkillView {
  const items = claudeRetainedSkillItems(state);
  return {
    items,
    section: retainedSection(items, newSession),
    announcement: retainedAnnouncement(items),
  };
}

import { fixedTools } from "../../../server/src/mcp-server.ts";
import type { SessionState } from "../../../server/src/session-state.ts";

export const PROJECT_HINT =
  "When you lack a tool or know-how for a job, search the ct-toolbelts MCP server first.";

export type SetupOffer = {
  text: string;
  explanation: string;
  status: "offer" | "already-there";
};

export type StayingSkill = {
  name: string;
  tokens: number;
  used: true;
};

const SERVER_PREFIX = "mcp__ct-toolbelts__";
const PLUGIN_PREFIX = "mcp__plugin_ct-toolbelts_ct-toolbelts__";
const HINT_EXPLANATION =
  "Suggests searching the ct-toolbelts MCP server first when a tool or know-how is missing. Tool Belts does not write project files.";
const PERMISSION_EXPLANATION =
  "Allowing run_tool in Claude Code covers every belt tool there, and Tool Belts still asks for each belt tool itself.";

export function offerProjectHint(currentText: string | null): SetupOffer {
  const alreadyThere =
    currentText !== null &&
    currentText.split(/\r?\n/).some((line) => line.trim() === PROJECT_HINT);
  return {
    text: PROJECT_HINT,
    explanation: HINT_EXPLANATION,
    status: alreadyThere ? "already-there" : "offer",
  };
}

export function permissionRules(installedAs: "plugin" | "server"): string[] {
  const prefix = installedAs === "plugin" ? PLUGIN_PREFIX : SERVER_PREFIX;
  return fixedTools(false).map((tool) => `${prefix}${tool.name}`);
}

export function offerPermissionRules(
  current: readonly string[],
  installedAs: "plugin" | "server",
): { missing: string[]; explanation: string } {
  const existing = new Set(current);
  return {
    missing: permissionRules(installedAs).filter((rule) => !existing.has(rule)),
    explanation: PERMISSION_EXPLANATION,
  };
}

export function usedSkillsThatStay(state: SessionState): StayingSkill[] {
  const loadedSkills = new Set<string>();
  for (const items of Object.values(state.loads)) {
    for (const item of items) {
      if (item.kind === "skill") loadedSkills.add(item.name);
    }
  }

  const staying: StayingSkill[] = [];
  for (const item of Object.values(state.inContext)) {
    if (item.kind !== "skill" || loadedSkills.has(item.name)) continue;
    const parts = state.contextParts?.[`skill:${item.name}`];
    if (!parts) continue;
    const wasRead = Object.keys(parts).some(
      (key) => key === "instructions" || key.startsWith("file:"),
    );
    if (!wasRead) continue;
    staying.push({ name: item.name, tokens: item.tokens, used: true });
  }

  staying.sort((a, b) => {
    if (b.tokens !== a.tokens) return b.tokens - a.tokens;
    if (a.name < b.name) return -1;
    if (a.name > b.name) return 1;
    return 0;
  });

  return staying;
}

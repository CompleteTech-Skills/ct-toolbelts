import type { BeltTool, SkillItem, ToolServerItem } from "./belt-reader.ts";
import type { SaveCandidate } from "./save-question.ts";
import type { ItemRef } from "./session-events.ts";

export type IndividualSaveCandidatesResult = {
  candidates: SaveCandidate[];
  missing: ItemRef[];
  ambiguous: ItemRef[];
};

type ToolDefinition = {
  server: ToolServerItem;
  tool: BeltTool;
};

function isExactNonblank(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    value.trim() === value &&
    !/[\s\u0000-\u001f\u007f-\u009f]/u.test(value)
  );
}

function isValidIdentityPart(value: unknown): value is string {
  return isExactNonblank(value) && !value.includes("/");
}

function serverQualifiedToolId(id: string): string | undefined {
  const qualifiedId = id.startsWith("tool:") ? id.slice("tool:".length) : id;
  const parts = qualifiedId.split("/");
  if (parts.length !== 2) return undefined;
  if (!isValidIdentityPart(parts[0]) || !isValidIdentityPart(parts[1])) {
    return undefined;
  }
  return `${parts[0]}/${parts[1]}`;
}

/** Match eligible references and use events without rewriting form values. */
export function saveCandidateKey(ref: ItemRef): string {
  const id =
    ref.kind === "tool" ? (serverQualifiedToolId(ref.id) ?? ref.id) : ref.id;
  return `${ref.kind}\0${id}`;
}

function cloneRef(ref: ItemRef): ItemRef {
  return { kind: ref.kind, id: ref.id };
}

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

function cloneSingleToolServer(
  server: ToolServerItem,
  tool: BeltTool,
): ToolServerItem {
  const copy: ToolServerItem = {
    kind: "tool",
    server: server.server,
    tools: [{ name: tool.name, fingerprint: tool.fingerprint }],
  };
  if (server.package !== undefined) copy.package = server.package;
  if (server.url !== undefined) copy.url = server.url;
  return copy;
}

function isValidTool(value: unknown): value is BeltTool {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const tool = value as Record<string, unknown>;
  return isValidIdentityPart(tool.name) && isExactNonblank(tool.fingerprint);
}

/**
 * Prepare one SaveCandidate per eligible session reference when metadata may
 * supply grouped tool server entries.
 *
 * Each tool reference (`tool:server/name`, or the legacy `server/name` form)
 * resolves to exactly one tool definition while keeping its server origin and tool fingerprint.
 * The first eligible spelling wins; sibling tools are never added. Missing and
 * ambiguous references are reported separately without throwing.
 */
export function prepareIndividualSaveCandidates(
  eligible: readonly ItemRef[],
  metadata: readonly SaveCandidate[],
): IndividualSaveCandidatesResult {
  if (!Array.isArray(eligible)) {
    throw new TypeError("eligible must be an array of item references");
  }
  if (!Array.isArray(metadata)) {
    throw new TypeError("metadata must be an array of save candidates");
  }

  const skillsByKey = new Map<string, SkillItem[]>();
  const toolsById = new Map<string, ToolDefinition[]>();

  for (const entry of metadata) {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
      continue;
    }
    const { ref, item } = entry;
    if (
      ref === null ||
      typeof ref !== "object" ||
      item === null ||
      typeof item !== "object"
    ) {
      continue;
    }
    if (ref.kind !== item.kind) continue;

    if (item.kind === "skill") {
      if (typeof ref.id !== "string") continue;
      const key = saveCandidateKey(ref);
      const list = skillsByKey.get(key);
      if (list) list.push(item);
      else skillsByKey.set(key, [item]);
      continue;
    }

    if (item.kind === "tool") {
      if (!isValidIdentityPart(item.server) || !Array.isArray(item.tools)) {
        continue;
      }
      for (const tool of item.tools) {
        if (!isValidTool(tool)) continue;
        const toolId = `${item.server}/${tool.name}`;
        const definition: ToolDefinition = { server: item, tool };
        const list = toolsById.get(toolId);
        if (list) list.push(definition);
        else toolsById.set(toolId, [definition]);
      }
    }
  }

  const candidates: SaveCandidate[] = [];
  const missing: ItemRef[] = [];
  const ambiguous: ItemRef[] = [];
  const seen = new Set<string>();

  for (const ref of eligible) {
    if (
      ref === null ||
      typeof ref !== "object" ||
      typeof ref.kind !== "string" ||
      typeof ref.id !== "string"
    ) {
      continue;
    }
    const key = saveCandidateKey(ref);
    if (seen.has(key)) continue;
    seen.add(key);

    if (ref.kind === "skill") {
      const matches = skillsByKey.get(key) ?? [];
      if (matches.length === 0) {
        missing.push(cloneRef(ref));
      } else if (matches.length > 1) {
        ambiguous.push(cloneRef(ref));
      } else {
        candidates.push({
          ref: cloneRef(ref),
          item: cloneSkill(matches[0]),
        });
      }
      continue;
    }

    if (ref.kind === "tool") {
      const toolId = serverQualifiedToolId(ref.id);
      if (toolId === undefined) {
        missing.push(cloneRef(ref));
        continue;
      }
      const matches = toolsById.get(toolId) ?? [];
      if (matches.length === 0) {
        missing.push(cloneRef(ref));
      } else if (matches.length > 1) {
        ambiguous.push(cloneRef(ref));
      } else {
        const match = matches[0];
        candidates.push({
          ref: cloneRef(ref),
          item: cloneSingleToolServer(match.server, match.tool),
        });
      }
      continue;
    }

    missing.push(cloneRef(ref));
  }

  return { candidates, missing, ambiguous };
}

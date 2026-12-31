import type {
  Belt,
  BeltItem,
  SkillItem,
  ToolServerItem,
} from "../../core/src/belt-reader.ts";
import type { SessionEvent, ItemRef } from "../../core/src/session-events.ts";
import { addedItems } from "../../core/src/save-question-timing.ts";
import type {
  SessionBeltItem,
  UpdateFromSessionResult,
} from "../../core/src/update-from-session.ts";

export type UpdateOriginalGainOverlap = {
  offer:
    | {
        status: "offered";
        gained: string[];
        conflicts: string[];
        nextVersion: string;
      }
    | Exclude<UpdateFromSessionResult, { status: "offered" }>;
  extends: Array<{ label: string }>;
  repeats: Array<{ label: string }>;
  differentEvidence: Array<{
    label: string;
    original: string;
    candidate: string;
  }>;
  unresolved: ItemRef[];
};

function refKey(ref: ItemRef): string {
  return `${ref.kind}\0${ref.id}`;
}

function skillKey(item: SkillItem): string {
  return `${item.repo}\0${item.path}`;
}

function toolLabel(server: string, name: string): string {
  return `${server}/${name}`;
}

function serverOrigin(item: ToolServerItem): string | undefined {
  if (item.package !== undefined) return `package:${item.package}`;
  if (item.url !== undefined) return `url:${item.url}`;
  return undefined;
}

/** Explain session additions against the loaded belt while retaining core's offer decision. */
export function updateOriginalGainOverlap(o: {
  original: Belt;
  events: readonly SessionEvent[];
  beltItems: readonly ItemRef[];
  candidates: readonly SessionBeltItem[];
  result: UpdateFromSessionResult;
}): UpdateOriginalGainOverlap {
  const additions = addedItems(o.events, o.beltItems);
  const byRef = new Map<string, BeltItem>();
  const ambiguous = new Set<string>();
  for (const candidate of o.candidates) {
    const key = refKey(candidate.ref);
    if (candidate.ref.kind !== candidate.item.kind) continue;
    if (candidate.item.kind === "tool" && candidate.item.tools.length !== 1)
      continue;
    if (byRef.has(key)) ambiguous.add(key);
    else byRef.set(key, candidate.item);
  }

  const extensionItems: Array<{ label: string }> = [];
  const repeats: Array<{ label: string }> = [];
  const differentEvidence: UpdateOriginalGainOverlap["differentEvidence"] = [];
  const unresolved: ItemRef[] = [];
  const originalSkills = new Map<string, SkillItem>();
  const originalServers = new Map<string, ToolServerItem>();
  for (const item of o.original.items) {
    if (item.kind === "skill") originalSkills.set(skillKey(item), item);
    else originalServers.set(item.server, item);
  }

  for (const ref of additions) {
    const key = refKey(ref);
    const candidate = byRef.get(key);
    if (!candidate || ambiguous.has(key)) {
      unresolved.push(ref);
      continue;
    }
    if (candidate.kind === "skill") {
      const current = originalSkills.get(skillKey(candidate));
      if (!current) extensionItems.push({ label: candidate.name });
      else if (current.commit === candidate.commit)
        repeats.push({ label: current.name });
      else
        differentEvidence.push({
          label: current.name,
          original: current.commit,
          candidate: candidate.commit,
        });
      continue;
    }

    const currentServer = originalServers.get(candidate.server);
    for (const candidateTool of candidate.tools) {
      const label = toolLabel(candidate.server, candidateTool.name);
      if (!currentServer) {
        extensionItems.push({ label });
        continue;
      }
      const originalTool = currentServer.tools.find(
        (tool) => tool.name === candidateTool.name,
      );
      if (!originalTool) {
        const originalOrigin = serverOrigin(currentServer);
        const candidateOrigin = serverOrigin(candidate);
        if (originalOrigin === candidateOrigin) extensionItems.push({ label });
        else
          differentEvidence.push({
            label,
            original: originalOrigin ?? "unresolved server address",
            candidate: candidateOrigin ?? "unresolved server address",
          });
      } else if (
        originalTool.fingerprint === candidateTool.fingerprint &&
        serverOrigin(currentServer) === serverOrigin(candidate)
      ) {
        repeats.push({ label });
      } else {
        differentEvidence.push({
          label,
          original: `${serverOrigin(currentServer) ?? "unresolved server address"}; ${originalTool.fingerprint}`,
          candidate: `${serverOrigin(candidate) ?? "unresolved server address"}; ${candidateTool.fingerprint}`,
        });
      }
    }
  }

  const offer =
    o.result.status === "offered"
      ? {
          status: "offered" as const,
          gained: [...o.result.offer.gained],
          conflicts: [...o.result.offer.conflicts],
          nextVersion: o.result.offer.nextVersion,
        }
      : o.result;

  return {
    offer,
    extends: extensionItems,
    repeats,
    differentEvidence,
    unresolved,
  };
}

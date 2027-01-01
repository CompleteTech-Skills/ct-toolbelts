/** Reconcile supplied approval facts with the members of a mixed belt. */

import type { ApprovalEvidence } from "./approval-decisions.ts";
import {
  decideMixedBelt,
  type MixedBeltDecision,
  type MixedBeltDecisionInput,
  type MixedSkillFact,
  type MixedToolFact,
} from "./mixed-belt-decisions.ts";

function snapshotOperations(
  operations: ApprovalEvidence["operations"],
): ApprovalEvidence["operations"] {
  if (!Array.isArray(operations)) return operations;
  const copy = new Array(operations.length);
  for (let index = 0; index < operations.length; index += 1) {
    if (!Object.hasOwn(operations, index)) continue;
    copy[index] = operations[index];
  }
  return Object.freeze(copy);
}

function snapshotObservedVersions(
  versions: ApprovalEvidence["observedVersions"],
): ApprovalEvidence["observedVersions"] {
  if (!Array.isArray(versions)) return versions;
  const copy = new Array(versions.length);
  for (let index = 0; index < versions.length; index += 1) {
    if (!Object.hasOwn(versions, index)) continue;
    const entry = versions[index];
    copy[index] =
      entry && typeof entry === "object" ? Object.freeze({ ...entry }) : entry;
  }
  return Object.freeze(copy);
}

function snapshotEvidence(
  evidence: ApprovalEvidence | undefined,
): ApprovalEvidence | undefined {
  if (!evidence || typeof evidence !== "object") return evidence;
  return Object.freeze({
    valid: evidence.valid,
    scope: evidence.scope,
    scopeId: evidence.scopeId,
    setting: evidence.setting,
    operations: snapshotOperations(evidence.operations),
    ...(Object.hasOwn(evidence, "itemId") ? { itemId: evidence.itemId } : {}),
    ...(Object.hasOwn(evidence, "approvedVersion")
      ? { approvedVersion: evidence.approvedVersion }
      : {}),
    ...(Object.hasOwn(evidence, "observedVersions")
      ? {
          observedVersions: snapshotObservedVersions(evidence.observedVersions),
        }
      : {}),
  });
}

function snapshotSkillFact(fact: MixedSkillFact): MixedSkillFact {
  return Object.freeze({
    repo: fact.repo,
    path: fact.path,
    commit: fact.commit,
    ...(Object.hasOwn(fact, "isNewItem") ? { isNewItem: fact.isNewItem } : {}),
    ...(Object.hasOwn(fact, "scan") ? { scan: fact.scan } : {}),
    ...(Object.hasOwn(fact, "evidence")
      ? { evidence: snapshotEvidence(fact.evidence) }
      : {}),
  });
}

function snapshotToolFact(fact: MixedToolFact): MixedToolFact {
  return Object.freeze({
    server: fact.server,
    name: fact.name,
    fingerprint: fact.fingerprint,
    ...(Object.hasOwn(fact, "isNewItem") ? { isNewItem: fact.isNewItem } : {}),
    ...(Object.hasOwn(fact, "scan") ? { scan: fact.scan } : {}),
    ...(Object.hasOwn(fact, "evidence")
      ? { evidence: snapshotEvidence(fact.evidence) }
      : {}),
  });
}

export interface OrphanSkillFact {
  readonly kind: "skill";
  /** Position in the original skillFacts array. */
  readonly index: number;
  readonly fact: MixedSkillFact;
}

export interface OrphanToolFact {
  readonly kind: "tool";
  /** Position in the original toolFacts array. */
  readonly index: number;
  readonly fact: MixedToolFact;
}

export type OrphanApprovalFact = OrphanSkillFact | OrphanToolFact;

export interface MixedBeltFactReconciliation {
  readonly decisions: readonly MixedBeltDecision[];
  /** Facts whose member identity is absent from the current belt. */
  readonly orphanFacts: readonly OrphanApprovalFact[];
  /** Facts whose member exists, but only at a different version. */
  readonly versionMismatches: readonly OrphanApprovalFact[];
}

/**
 * Return the ordinary mixed-belt decisions and locate unused supplied facts.
 * Skill identity is repository plus path; tool identity is server plus name.
 */
export function reconcileMixedBeltFacts(
  input: MixedBeltDecisionInput,
): MixedBeltFactReconciliation {
  const decisions = decideMixedBelt(input);
  const skillMembers = new Map<string, Set<string>>();
  const toolMembers = new Map<string, Set<string>>();

  for (const item of input.belt.items) {
    if (!item || typeof item !== "object") continue;
    if (item.kind === "skill") {
      const identity = `${item.repo}\0${item.path}`;
      const versions = skillMembers.get(identity) ?? new Set<string>();
      versions.add(item.commit);
      skillMembers.set(identity, versions);
    } else if (item.kind === "tool" && Array.isArray(item.tools)) {
      for (const tool of item.tools) {
        if (!tool || typeof tool !== "object") continue;
        const identity = `${item.server}\0${tool.name}`;
        const versions = toolMembers.get(identity) ?? new Set<string>();
        versions.add(tool.fingerprint);
        toolMembers.set(identity, versions);
      }
    }
  }

  const orphanFacts: OrphanApprovalFact[] = [];
  const versionMismatches: OrphanApprovalFact[] = [];
  input.skillFacts.forEach((fact, index) => {
    const versions = skillMembers.get(`${fact.repo}\0${fact.path}`);
    if (!versions) {
      orphanFacts.push(
        Object.freeze({
          kind: "skill" as const,
          index,
          fact: snapshotSkillFact(fact),
        }),
      );
    } else if (!versions.has(fact.commit)) {
      versionMismatches.push(
        Object.freeze({
          kind: "skill" as const,
          index,
          fact: snapshotSkillFact(fact),
        }),
      );
    }
  });
  input.toolFacts.forEach((fact, index) => {
    const versions = toolMembers.get(`${fact.server}\0${fact.name}`);
    if (!versions) {
      orphanFacts.push(
        Object.freeze({
          kind: "tool" as const,
          index,
          fact: snapshotToolFact(fact),
        }),
      );
    } else if (!versions.has(fact.fingerprint)) {
      versionMismatches.push(
        Object.freeze({
          kind: "tool" as const,
          index,
          fact: snapshotToolFact(fact),
        }),
      );
    }
  });

  return Object.freeze({
    decisions,
    orphanFacts: Object.freeze(orphanFacts),
    versionMismatches: Object.freeze(versionMismatches),
  });
}

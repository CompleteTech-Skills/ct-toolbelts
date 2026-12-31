/** Reconcile supplied approval facts with the members of a mixed belt. */

import {
  decideMixedBelt,
  type MixedBeltDecision,
  type MixedBeltDecisionInput,
  type MixedSkillFact,
  type MixedToolFact,
} from "./mixed-belt-decisions.ts";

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
    const entry = Object.freeze({ kind: "skill" as const, index, fact });
    const versions = skillMembers.get(`${fact.repo}\0${fact.path}`);
    if (!versions) orphanFacts.push(entry);
    else if (!versions.has(fact.commit)) versionMismatches.push(entry);
  });
  input.toolFacts.forEach((fact, index) => {
    const entry = Object.freeze({ kind: "tool" as const, index, fact });
    const versions = toolMembers.get(`${fact.server}\0${fact.name}`);
    if (!versions) orphanFacts.push(entry);
    else if (!versions.has(fact.fingerprint)) versionMismatches.push(entry);
  });

  return Object.freeze({
    decisions,
    orphanFacts: Object.freeze(orphanFacts),
    versionMismatches: Object.freeze(versionMismatches),
  });
}

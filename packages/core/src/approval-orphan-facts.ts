/** Reconcile supplied approval facts with the members of a mixed belt. */

import {
  decideMixedBelt,
  type MixedBeltDecision,
  type MixedBeltDecisionInput,
  type MixedSkillFact,
  type MixedToolFact,
} from "./mixed-belt-decisions.ts";
import type { ApprovalEvidence } from "./approval-decisions.ts";

function detachArray<T>(
  values: readonly T[],
  cloneItem: (item: T) => T = (item) => item,
): readonly T[] {
  const copy = new Array<T>(values.length);
  for (let index = 0; index < values.length; index += 1) {
    if (Object.hasOwn(values, index)) {
      copy[index] = cloneItem(values[index]!);
    }
  }
  return Object.freeze(copy);
}

function detachEvidence(evidence: ApprovalEvidence): ApprovalEvidence {
  if (!evidence || typeof evidence !== "object") {
    return evidence;
  }
  const clone: Record<string, unknown> = { ...evidence };
  if (
    Object.hasOwn(evidence, "operations") &&
    Array.isArray(evidence.operations)
  ) {
    clone.operations = detachArray(evidence.operations);
  }
  if (
    Object.hasOwn(evidence, "observedVersions") &&
    Array.isArray(evidence.observedVersions)
  ) {
    clone.observedVersions = detachArray(evidence.observedVersions, (entry) =>
      entry && typeof entry === "object" ? Object.freeze({ ...entry }) : entry,
    );
  }
  return Object.freeze(clone) as unknown as ApprovalEvidence;
}

/** Return a frozen, detached snapshot of a caller-supplied approval fact. */
export function detachApprovalFact<T extends MixedSkillFact | MixedToolFact>(
  fact: T,
): T {
  if (!fact || typeof fact !== "object") {
    return fact;
  }
  const clone: Record<string, unknown> = { ...fact };
  if (Object.hasOwn(fact, "evidence") && fact.evidence !== undefined) {
    clone.evidence = detachEvidence(fact.evidence);
  }
  return Object.freeze(clone) as T;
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
  const skillFacts = Array.isArray(input.skillFacts)
    ? input.skillFacts.map((fact) => detachApprovalFact(fact))
    : input.skillFacts;
  const toolFacts = Array.isArray(input.toolFacts)
    ? input.toolFacts.map((fact) => detachApprovalFact(fact))
    : input.toolFacts;
  const decisions = decideMixedBelt({
    ...input,
    skillFacts,
    toolFacts,
  });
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
  skillFacts.forEach((fact, index) => {
    const entry = Object.freeze({ kind: "skill" as const, index, fact });
    const versions = skillMembers.get(`${fact.repo}\0${fact.path}`);
    if (!versions) orphanFacts.push(entry);
    else if (!versions.has(fact.commit)) versionMismatches.push(entry);
  });
  toolFacts.forEach((fact, index) => {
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

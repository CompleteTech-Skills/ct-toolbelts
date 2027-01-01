/** Pure review helper explaining why mixed belt members remained unverified. */

import type { ApprovalOutcome } from "./approval-decisions.ts";
import {
  decideMixedBelt,
  type MixedBeltDecision,
  type MixedBeltDecisionInput,
  type MixedSkillFact,
  type MixedToolFact,
} from "./mixed-belt-decisions.ts";

export type ApprovalEvidenceConflictCause =
  | "missing-evidence"
  | "conflicting-facts"
  | "identical-duplicate-facts"
  | "version-mismatch"
  | "unknown";

export type ApprovalEvidenceFactSource = "skillFacts" | "toolFacts" | null;

export interface ApprovalEvidenceConflictEntry {
  readonly kind: "skill" | "tool";
  readonly itemId: string;
  readonly name: string;
  readonly version: string;
  readonly repo: string | null;
  readonly path: string | null;
  readonly server: string | null;
  readonly outcome: ApprovalOutcome;
  readonly reason: string;
  readonly requiresHumanApproval: boolean;
  readonly cause: ApprovalEvidenceConflictCause;
  readonly factSource: ApprovalEvidenceFactSource;
  readonly factPositions: readonly number[];
  readonly competingFactCount: number;
  readonly disagreeingFields: readonly string[];
  readonly missingFields: readonly string[];
  readonly hasIdenticalRepeats: boolean;
  readonly hasContradiction: boolean;
  readonly identicalRepeatGroups: readonly (readonly number[])[];
}

export interface ApprovalEvidenceConflictCounts {
  readonly totalMembers: number;
  readonly unresolved: number;
  readonly missingEvidence: number;
  readonly conflictingFacts: number;
  readonly identicalDuplicateFacts: number;
  readonly versionMismatch: number;
  readonly unknown: number;
}

export interface ApprovalEvidenceConflictReview {
  readonly decisions: readonly MixedBeltDecision[];
  readonly unresolved: readonly ApprovalEvidenceConflictEntry[];
  readonly counts: ApprovalEvidenceConflictCounts;
}

interface PositionedFact<T> {
  readonly position: number;
  readonly fact: T;
}

function exactNonblank(value: unknown): value is string {
  return (
    typeof value === "string" && value.length > 0 && value.trim() === value
  );
}

function identityPart(value: unknown): value is string {
  return exactNonblank(value) && !value.includes("/");
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function valuesEqual(
  left: unknown,
  right: unknown,
  seen: WeakMap<object, WeakSet<object>>,
): boolean {
  if (Object.is(left, right)) return true;
  if (
    left === null ||
    right === null ||
    typeof left !== "object" ||
    typeof right !== "object"
  ) {
    return false;
  }

  let rightSeen = seen.get(left);
  if (rightSeen?.has(right)) return true;
  if (!rightSeen) {
    rightSeen = new WeakSet<object>();
    seen.set(left, rightSeen);
  }
  rightSeen.add(right);

  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right)) return false;
    if (left.length !== right.length) return false;
    for (let i = 0; i < left.length; i += 1) {
      if (!valuesEqual(left[i], right[i], seen)) return false;
    }
    return true;
  }

  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const leftKeys = Object.keys(leftRecord).sort(compareText);
  const rightKeys = Object.keys(rightRecord).sort(compareText);
  if (leftKeys.length !== rightKeys.length) return false;
  for (let i = 0; i < leftKeys.length; i += 1) {
    const key = leftKeys[i];
    if (key !== rightKeys[i]) return false;
    if (!valuesEqual(leftRecord[key], rightRecord[key], seen)) return false;
  }
  return true;
}

function fieldValueEqual(left: unknown, right: unknown): boolean {
  return valuesEqual(left, right, new WeakMap<object, WeakSet<object>>());
}

function hasDistinctValues(values: readonly unknown[]): boolean {
  if (values.length <= 1) return false;
  const first = values[0];
  for (let i = 1; i < values.length; i += 1) {
    if (!fieldValueEqual(first, values[i])) return true;
  }
  return false;
}

function evidencePresenceMatches(
  left: { readonly evidence?: unknown },
  right: { readonly evidence?: unknown },
): boolean {
  const leftHas = Object.hasOwn(left, "evidence");
  const rightHas = Object.hasOwn(right, "evidence");
  if (leftHas !== rightHas) return false;
  if (!leftHas) return true;
  return fieldValueEqual(left.evidence, right.evidence);
}

interface FactComparisonResult {
  readonly cause: "conflicting-facts" | "identical-duplicate-facts";
  readonly disagreeingFields: readonly string[];
  readonly hasIdenticalRepeats: boolean;
  readonly hasContradiction: boolean;
  readonly identicalRepeatGroups: readonly (readonly number[])[];
}

function compareSkillFactGroup(
  matches: readonly PositionedFact<MixedSkillFact>[],
): FactComparisonResult {
  const disagreeing: string[] = [];
  const fields: readonly (keyof Pick<
    MixedSkillFact,
    "repo" | "path" | "commit" | "isNewItem" | "scan"
  >)[] = ["repo", "path", "commit", "isNewItem", "scan"];

  for (const field of fields) {
    if (hasDistinctValues(matches.map((entry) => entry.fact[field]))) {
      disagreeing.push(field);
    }
  }

  let evidenceDiffers = false;
  const firstFact = matches[0].fact;
  for (let i = 1; i < matches.length; i += 1) {
    if (!evidencePresenceMatches(firstFact, matches[i].fact)) {
      evidenceDiffers = true;
      break;
    }
  }
  if (evidenceDiffers) {
    disagreeing.push("evidence");
  }

  disagreeing.sort(compareText);
  const groups = groupIdenticalFacts(matches, skillFactsIdentical);
  const hasContradiction = disagreeing.length > 0;
  return {
    cause: hasContradiction ? "conflicting-facts" : "identical-duplicate-facts",
    disagreeingFields: Object.freeze(disagreeing),
    hasIdenticalRepeats: groups.length > 0,
    hasContradiction,
    identicalRepeatGroups: groups,
  };
}

function skillFactsIdentical(
  left: MixedSkillFact,
  right: MixedSkillFact,
): boolean {
  return (
    fieldValueEqual(left.repo, right.repo) &&
    fieldValueEqual(left.path, right.path) &&
    fieldValueEqual(left.commit, right.commit) &&
    fieldValueEqual(left.isNewItem, right.isNewItem) &&
    fieldValueEqual(left.scan, right.scan) &&
    evidencePresenceMatches(left, right)
  );
}

function compareToolFactGroup(
  matches: readonly PositionedFact<MixedToolFact>[],
): FactComparisonResult {
  const disagreeing: string[] = [];
  const fields: readonly (keyof Pick<
    MixedToolFact,
    "server" | "name" | "fingerprint" | "isNewItem" | "scan"
  >)[] = ["server", "name", "fingerprint", "isNewItem", "scan"];

  for (const field of fields) {
    if (hasDistinctValues(matches.map((entry) => entry.fact[field]))) {
      disagreeing.push(field);
    }
  }

  let evidenceDiffers = false;
  const firstFact = matches[0].fact;
  for (let i = 1; i < matches.length; i += 1) {
    if (!evidencePresenceMatches(firstFact, matches[i].fact)) {
      evidenceDiffers = true;
      break;
    }
  }
  if (evidenceDiffers) {
    disagreeing.push("evidence");
  }

  disagreeing.sort(compareText);
  const groups = groupIdenticalFacts(matches, toolFactsIdentical);
  const hasContradiction = disagreeing.length > 0;
  return {
    cause: hasContradiction ? "conflicting-facts" : "identical-duplicate-facts",
    disagreeingFields: Object.freeze(disagreeing),
    hasIdenticalRepeats: groups.length > 0,
    hasContradiction,
    identicalRepeatGroups: groups,
  };
}

function toolFactsIdentical(
  left: MixedToolFact,
  right: MixedToolFact,
): boolean {
  return (
    fieldValueEqual(left.server, right.server) &&
    fieldValueEqual(left.name, right.name) &&
    fieldValueEqual(left.fingerprint, right.fingerprint) &&
    fieldValueEqual(left.isNewItem, right.isNewItem) &&
    fieldValueEqual(left.scan, right.scan) &&
    evidencePresenceMatches(left, right)
  );
}

function groupIdenticalFacts<T>(
  matches: readonly PositionedFact<T>[],
  same: (left: T, right: T) => boolean,
): readonly (readonly number[])[] {
  const assigned = new Set<number>();
  const groups: (readonly number[])[] = [];

  for (let i = 0; i < matches.length; i += 1) {
    if (assigned.has(i)) continue;
    const group: number[] = [matches[i].position];
    assigned.add(i);
    for (let j = i + 1; j < matches.length; j += 1) {
      if (assigned.has(j)) continue;
      if (same(matches[i].fact, matches[j].fact)) {
        group.push(matches[j].position);
        assigned.add(j);
      }
    }
    if (group.length > 1) {
      groups.push(Object.freeze(group));
    }
  }

  return Object.freeze(groups);
}

function buildEntry(
  decision: MixedBeltDecision,
  details: {
    readonly cause: ApprovalEvidenceConflictCause;
    readonly factSource: ApprovalEvidenceFactSource;
    readonly factPositions: readonly number[];
    readonly competingFactCount: number;
    readonly disagreeingFields: readonly string[];
    readonly missingFields: readonly string[];
    readonly hasIdenticalRepeats: boolean;
    readonly hasContradiction: boolean;
    readonly identicalRepeatGroups: readonly (readonly number[])[];
  },
): ApprovalEvidenceConflictEntry {
  return Object.freeze({
    kind: decision.kind,
    itemId: decision.itemId,
    name: decision.name,
    version: decision.version,
    repo: decision.repo,
    path: decision.path,
    server: decision.server,
    outcome: decision.outcome,
    reason: decision.reason,
    requiresHumanApproval: decision.requiresHumanApproval,
    cause: details.cause,
    factSource: details.factSource,
    factPositions: Object.freeze([...details.factPositions]),
    competingFactCount: details.competingFactCount,
    disagreeingFields: Object.freeze([...details.disagreeingFields]),
    missingFields: Object.freeze([...details.missingFields]),
    hasIdenticalRepeats: details.hasIdenticalRepeats,
    hasContradiction: details.hasContradiction,
    identicalRepeatGroups: details.identicalRepeatGroups,
  });
}

function analyzeSkillUnverified(
  decision: MixedBeltDecision,
  input: MixedBeltDecisionInput,
  commit: string,
  matches: readonly PositionedFact<MixedSkillFact>[],
): ApprovalEvidenceConflictEntry {
  const versioned =
    input.operation === "download" || input.operation === "load";

  if (input.operation === "search") {
    return buildEntry(decision, {
      cause: "unknown",
      factSource: null,
      factPositions: [],
      competingFactCount: 0,
      disagreeingFields: [],
      missingFields: [],
      hasIdenticalRepeats: false,
      hasContradiction: false,
      identicalRepeatGroups: Object.freeze([]),
    });
  }

  if (matches.length === 0) {
    return buildEntry(decision, {
      cause: "missing-evidence",
      factSource: "skillFacts",
      factPositions: [],
      competingFactCount: 0,
      disagreeingFields: [],
      missingFields: ["skillFact"],
      hasIdenticalRepeats: false,
      hasContradiction: false,
      identicalRepeatGroups: Object.freeze([]),
    });
  }

  if (matches.length > 1) {
    const compared = compareSkillFactGroup(matches);
    return buildEntry(decision, {
      cause: compared.cause,
      factSource: "skillFacts",
      factPositions: matches.map((entry) => entry.position),
      competingFactCount: matches.length,
      disagreeingFields: compared.disagreeingFields,
      missingFields: [],
      hasIdenticalRepeats: compared.hasIdenticalRepeats,
      hasContradiction: compared.hasContradiction,
      identicalRepeatGroups: compared.identicalRepeatGroups,
    });
  }

  const single = matches[0];
  if (single.fact.commit !== commit) {
    return buildEntry(decision, {
      cause: "version-mismatch",
      factSource: "skillFacts",
      factPositions: [single.position],
      competingFactCount: 1,
      disagreeingFields: ["commit"],
      missingFields: [],
      hasIdenticalRepeats: false,
      hasContradiction: false,
      identicalRepeatGroups: Object.freeze([]),
    });
  }

  const missingFields: string[] = [];
  if (typeof single.fact.isNewItem !== "boolean") {
    missingFields.push("isNewItem");
  }
  if (
    versioned &&
    (single.fact.scan === undefined ||
      (input.operation === "load" && single.fact.scan === "missing"))
  ) {
    missingFields.push("scan");
  }
  if (missingFields.length > 0) {
    missingFields.sort(compareText);
    return buildEntry(decision, {
      cause: "missing-evidence",
      factSource: "skillFacts",
      factPositions: [single.position],
      competingFactCount: 1,
      disagreeingFields: [],
      missingFields,
      hasIdenticalRepeats: false,
      hasContradiction: false,
      identicalRepeatGroups: Object.freeze([]),
    });
  }

  return buildEntry(decision, {
    cause: "unknown",
    factSource: "skillFacts",
    factPositions: [single.position],
    competingFactCount: 1,
    disagreeingFields: [],
    missingFields: [],
    hasIdenticalRepeats: false,
    hasContradiction: false,
    identicalRepeatGroups: Object.freeze([]),
  });
}

function analyzeToolUnverified(
  decision: MixedBeltDecision,
  input: MixedBeltDecisionInput,
  server: string,
  name: string,
  fingerprint: string,
  beltIdentityCount: number,
  matches: readonly PositionedFact<MixedToolFact>[],
): ApprovalEvidenceConflictEntry {
  const versioned =
    input.operation === "download" || input.operation === "load";

  if (
    !identityPart(server) ||
    !identityPart(name) ||
    !exactNonblank(fingerprint)
  ) {
    return buildEntry(decision, {
      cause: "unknown",
      factSource: null,
      factPositions: [],
      competingFactCount: 0,
      disagreeingFields: [],
      missingFields: [],
      hasIdenticalRepeats: false,
      hasContradiction: false,
      identicalRepeatGroups: Object.freeze([]),
    });
  }

  if (beltIdentityCount > 1) {
    return buildEntry(decision, {
      cause: "unknown",
      factSource: null,
      factPositions: [],
      competingFactCount: 0,
      disagreeingFields: [],
      missingFields: [],
      hasIdenticalRepeats: false,
      hasContradiction: false,
      identicalRepeatGroups: Object.freeze([]),
    });
  }

  if (input.operation === "search") {
    if (matches.length > 1) {
      const compared = compareToolFactGroup(matches);
      return buildEntry(decision, {
        cause: compared.cause,
        factSource: "toolFacts",
        factPositions: matches.map((entry) => entry.position),
        competingFactCount: matches.length,
        disagreeingFields: compared.disagreeingFields,
        missingFields: [],
        hasIdenticalRepeats: compared.hasIdenticalRepeats,
        hasContradiction: compared.hasContradiction,
        identicalRepeatGroups: compared.identicalRepeatGroups,
      });
    }
    return buildEntry(decision, {
      cause: "unknown",
      factSource: null,
      factPositions: [],
      competingFactCount: 0,
      disagreeingFields: [],
      missingFields: [],
      hasIdenticalRepeats: false,
      hasContradiction: false,
      identicalRepeatGroups: Object.freeze([]),
    });
  }

  if (!Array.isArray(input.toolFacts) || matches.length === 0) {
    return buildEntry(decision, {
      cause: "missing-evidence",
      factSource: "toolFacts",
      factPositions: [],
      competingFactCount: 0,
      disagreeingFields: [],
      missingFields: ["toolFact"],
      hasIdenticalRepeats: false,
      hasContradiction: false,
      identicalRepeatGroups: Object.freeze([]),
    });
  }

  if (matches.length > 1) {
    const compared = compareToolFactGroup(matches);
    return buildEntry(decision, {
      cause: compared.cause,
      factSource: "toolFacts",
      factPositions: matches.map((entry) => entry.position),
      competingFactCount: matches.length,
      disagreeingFields: compared.disagreeingFields,
      missingFields: [],
      hasIdenticalRepeats: compared.hasIdenticalRepeats,
      hasContradiction: compared.hasContradiction,
      identicalRepeatGroups: compared.identicalRepeatGroups,
    });
  }

  const single = matches[0];
  if (single.fact.fingerprint !== fingerprint) {
    return buildEntry(decision, {
      cause: "version-mismatch",
      factSource: "toolFacts",
      factPositions: [single.position],
      competingFactCount: 1,
      disagreeingFields: ["fingerprint"],
      missingFields: [],
      hasIdenticalRepeats: false,
      hasContradiction: false,
      identicalRepeatGroups: Object.freeze([]),
    });
  }

  const missingFields: string[] = [];
  if (typeof single.fact.isNewItem !== "boolean") {
    missingFields.push("isNewItem");
  }
  if (
    versioned &&
    (single.fact.scan === undefined ||
      (input.operation === "load" && single.fact.scan === "missing"))
  ) {
    missingFields.push("scan");
  }
  if (missingFields.length > 0) {
    missingFields.sort(compareText);
    return buildEntry(decision, {
      cause: "missing-evidence",
      factSource: "toolFacts",
      factPositions: [single.position],
      competingFactCount: 1,
      disagreeingFields: [],
      missingFields,
      hasIdenticalRepeats: false,
      hasContradiction: false,
      identicalRepeatGroups: Object.freeze([]),
    });
  }

  return buildEntry(decision, {
    cause: "unknown",
    factSource: "toolFacts",
    factPositions: [single.position],
    competingFactCount: 1,
    disagreeingFields: [],
    missingFields: [],
    hasIdenticalRepeats: false,
    hasContradiction: false,
    identicalRepeatGroups: Object.freeze([]),
  });
}

/**
 * Evaluate a mixed belt with decideMixedBelt and explain why any unresolved
 * member remained unverified without copying evidence, persisting permissions,
 * or resolving conflicts by choosing a grant.
 */
export function reviewApprovalEvidenceConflicts(
  input: MixedBeltDecisionInput,
): ApprovalEvidenceConflictReview {
  const decisions = decideMixedBelt(input);

  const skillFactsByIdentity = new Map<
    string,
    PositionedFact<MixedSkillFact>[]
  >();
  if (Array.isArray(input.skillFacts)) {
    for (let position = 0; position < input.skillFacts.length; position += 1) {
      const fact = input.skillFacts[position];
      if (
        !fact ||
        typeof fact !== "object" ||
        !exactNonblank(fact.repo) ||
        !exactNonblank(fact.path)
      ) {
        continue;
      }
      const key = `${fact.repo}\0${fact.path}`;
      const list = skillFactsByIdentity.get(key) ?? [];
      list.push({ position, fact });
      skillFactsByIdentity.set(key, list);
    }
  }

  const toolFactsByIdentity = new Map<
    string,
    PositionedFact<MixedToolFact>[]
  >();
  if (Array.isArray(input.toolFacts)) {
    for (let position = 0; position < input.toolFacts.length; position += 1) {
      const fact = input.toolFacts[position];
      if (
        !fact ||
        typeof fact !== "object" ||
        typeof fact.server !== "string" ||
        typeof fact.name !== "string"
      ) {
        continue;
      }
      const key = `${fact.server}\0${fact.name}`;
      const list = toolFactsByIdentity.get(key) ?? [];
      list.push({ position, fact });
      toolFactsByIdentity.set(key, list);
    }
  }

  const toolIdCounts = new Map<string, number>();
  for (const beltItem of input.belt.items) {
    if (
      !beltItem ||
      typeof beltItem !== "object" ||
      beltItem.kind !== "tool" ||
      !Array.isArray(beltItem.tools)
    ) {
      continue;
    }
    const server = typeof beltItem.server === "string" ? beltItem.server : "";
    for (const tool of beltItem.tools) {
      const name =
        tool && typeof tool === "object" && typeof tool.name === "string"
          ? tool.name
          : "";
      if (identityPart(server) && identityPart(name)) {
        const id = `${server}/${name}`;
        toolIdCounts.set(id, (toolIdCounts.get(id) ?? 0) + 1);
      }
    }
  }

  const unresolved: ApprovalEvidenceConflictEntry[] = [];
  let decisionIndex = 0;
  for (const beltItem of input.belt.items) {
    if (!beltItem || typeof beltItem !== "object") continue;
    if (beltItem.kind === "skill") {
      const decision = decisions[decisionIndex++];
      if (decision && decision.outcome === "unverified") {
        const key = `${beltItem.repo}\0${beltItem.path}`;
        const matches = skillFactsByIdentity.get(key) ?? [];
        unresolved.push(
          analyzeSkillUnverified(decision, input, beltItem.commit, matches),
        );
      }
      continue;
    }
    if (beltItem.kind === "tool") {
      if (!Array.isArray(beltItem.tools)) continue;
      const server = typeof beltItem.server === "string" ? beltItem.server : "";
      for (const tool of beltItem.tools) {
        const decision = decisions[decisionIndex++];
        if (decision && decision.outcome === "unverified") {
          const name =
            tool && typeof tool === "object" && typeof tool.name === "string"
              ? tool.name
              : "";
          const fingerprint =
            tool &&
            typeof tool === "object" &&
            typeof tool.fingerprint === "string"
              ? tool.fingerprint
              : "";
          const id =
            identityPart(server) && identityPart(name)
              ? `${server}/${name}`
              : "";
          const key = `${server}\0${name}`;
          const matches = toolFactsByIdentity.get(key) ?? [];
          unresolved.push(
            analyzeToolUnverified(
              decision,
              input,
              server,
              name,
              fingerprint,
              id ? (toolIdCounts.get(id) ?? 0) : 0,
              matches,
            ),
          );
        }
      }
    }
  }

  let missingEvidence = 0;
  let conflictingFacts = 0;
  let identicalDuplicateFacts = 0;
  let versionMismatch = 0;
  let unknown = 0;
  for (const entry of unresolved) {
    if (entry.cause === "missing-evidence") missingEvidence += 1;
    else if (entry.cause === "conflicting-facts") conflictingFacts += 1;
    else if (entry.cause === "identical-duplicate-facts") {
      identicalDuplicateFacts += 1;
    } else if (entry.cause === "version-mismatch") versionMismatch += 1;
    else unknown += 1;
  }

  return Object.freeze({
    decisions,
    unresolved: Object.freeze(unresolved),
    counts: Object.freeze({
      totalMembers: decisions.length,
      unresolved: unresolved.length,
      missingEvidence,
      conflictingFacts,
      identicalDuplicateFacts,
      versionMismatch,
      unknown,
    }),
  });
}

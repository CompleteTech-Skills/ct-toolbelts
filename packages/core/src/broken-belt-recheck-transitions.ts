import type { Belt } from "./belt-reader.ts";
import type { BeltHealth, BrokenItem } from "./broken-belts.ts";
import type { CommitMembership } from "./commit-membership.ts";

export type BrokenReason = BrokenItem["reason"];

export type ItemMembershipEvidence = {
  repo: string;
  path: string;
  commit: string;
  membership: CommitMembership;
};

export type UncertaintyCode =
  | "aggregate-unchecked"
  | "item-offline"
  | "item-rate-limited"
  | "item-invalid-response"
  | "conflicting-evidence"
  | "missing-context";

export type RepairEvidenceSource = "per-item" | "aggregate-complete";

export type ReplacementStatus = "member" | "broken" | "unchecked" | "unknown";

export type StillBrokenTransition = {
  status: "still-broken";
  repo: string;
  path: string;
  commit: string;
  previousName: string;
  currentName: string;
  renamed: boolean;
  previousReason: BrokenReason;
  currentReason: BrokenReason;
  needsAttention: true;
};

export type ReasonChangedTransition = {
  status: "reason-changed";
  repo: string;
  path: string;
  commit: string;
  previousName: string;
  currentName: string;
  renamed: boolean;
  previousReason: BrokenReason;
  currentReason: BrokenReason;
  needsAttention: true;
};

export type NewlyBrokenTransition = {
  status: "newly-broken";
  repo: string;
  path: string;
  commit: string;
  currentName: string;
  currentReason: BrokenReason;
  needsAttention: true;
};

export type ConfirmedRepairTransition = {
  status: "confirmed-repair";
  repo: string;
  path: string;
  commit: string;
  previousName: string;
  currentName: string;
  renamed: boolean;
  previousReason: BrokenReason;
  evidenceSource: RepairEvidenceSource;
  needsAttention: false;
};

export type RemovedTransition = {
  status: "removed";
  repo: string;
  path: string;
  commit: string;
  previousName: string;
  previousReason: BrokenReason;
  needsAttention: false;
};

export type PinChangedTransition = {
  status: "pin-changed";
  repo: string;
  path: string;
  commit: string;
  previousName: string;
  previousReason: BrokenReason;
  replacementCommits: string[];
  replacementStatus: ReplacementStatus;
  needsAttention: false;
};

export type InconclusiveTransition = {
  status: "inconclusive";
  repo: string;
  path: string;
  commit: string;
  previousName: string;
  currentName: string;
  renamed: boolean;
  previousReason: BrokenReason;
  uncertainty: UncertaintyCode;
  detail: string;
  needsAttention: true;
};

export type ReferenceTransition =
  | StillBrokenTransition
  | ReasonChangedTransition
  | NewlyBrokenTransition
  | ConfirmedRepairTransition
  | RemovedTransition
  | PinChangedTransition
  | InconclusiveTransition;

export type CurrentBrokenReason = {
  repo: string;
  path: string;
  commit: string;
  name: string;
  reason: BrokenReason;
  transition: "still-broken" | "reason-changed" | "newly-broken";
};

export type RecheckUncertainty = {
  repo: string;
  path: string;
  commit: string;
  name: string;
  code: UncertaintyCode;
  detail: string;
};

export type TransitionCounts = {
  stillBroken: number;
  reasonChanged: number;
  newlyBroken: number;
  confirmedRepair: number;
  removed: number;
  pinChanged: number;
  inconclusive: number;
};

export type BeltRecheckSummary = {
  belt: string;
  previousBrokenCount: number;
  currentBrokenCount: number;
  previousUnchecked: number;
  currentUnchecked: number;
  needsAttention: boolean;
  currentReasons: CurrentBrokenReason[];
  uncertainties: RecheckUncertainty[];
  transitions: ReferenceTransition[];
  counts: TransitionCounts;
};

export type CompareBeltHealthRecheckInput = {
  previous: BeltHealth;
  current: BeltHealth;
  previousBelt?: Belt;
  currentBelt?: Belt;
  currentEvidence?: readonly ItemMembershipEvidence[];
};

type SkillRef = {
  name: string;
  repo: string;
  path: string;
  commit: string;
};

type EvaluatedEvidence =
  | { kind: "none" }
  | { kind: "member" }
  | { kind: "conflict"; detail: string }
  | { kind: "unknown"; code: UncertaintyCode; detail: string };

const VALID_REASONS = new Set<string>(["not-found", "moved", "not-member"]);

function refKey(repo: string, path: string, commit: string): string {
  return JSON.stringify([repo, path, commit]);
}

function repoPathKey(repo: string, path: string): string {
  return JSON.stringify([repo, path]);
}

function compareText(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function compareByRef(
  a: { repo: string; path: string; commit: string },
  b: { repo: string; path: string; commit: string },
): number {
  return (
    compareText(a.repo, b.repo) ||
    compareText(a.path, b.path) ||
    compareText(a.commit, b.commit)
  );
}

function assertValidHealth(label: string, health: BeltHealth): void {
  if (typeof health.belt !== "string" || health.belt.length === 0) {
    throw new RangeError(`${label} belt name must be a non-empty string`);
  }
  if (!Number.isInteger(health.unchecked) || health.unchecked < 0) {
    throw new RangeError(
      `${label} unchecked count must be a non-negative integer`,
    );
  }
  for (const item of health.broken) {
    if (!VALID_REASONS.has(item.reason)) {
      throw new RangeError(
        `${label} broken item has invalid reason: ${String(item.reason)}`,
      );
    }
  }
}

function indexSkills(belt: Belt): {
  byRef: Map<string, SkillRef>;
  byRepoPath: Map<string, SkillRef[]>;
} {
  const byRef = new Map<string, SkillRef>();
  const byRepoPath = new Map<string, SkillRef[]>();

  for (const item of belt.items) {
    if (item.kind !== "skill") continue;
    const ref: SkillRef = {
      name: item.name,
      repo: item.repo,
      path: item.path,
      commit: item.commit,
    };
    const key = refKey(item.repo, item.path, item.commit);
    if (!byRef.has(key)) {
      byRef.set(key, ref);
    }
    const rpKey = repoPathKey(item.repo, item.path);
    const list = byRepoPath.get(rpKey);
    if (list) {
      list.push(ref);
    } else {
      byRepoPath.set(rpKey, [ref]);
    }
  }

  return { byRef, byRepoPath };
}

function indexBroken(items: readonly BrokenItem[]): Map<string, BrokenItem> {
  const map = new Map<string, BrokenItem>();
  for (const item of items) {
    const key = refKey(item.repo, item.path, item.commit);
    if (!map.has(key)) {
      map.set(key, item);
    }
  }
  return map;
}

function indexEvidence(
  entries: readonly ItemMembershipEvidence[] | undefined,
): Map<string, CommitMembership[]> {
  const map = new Map<string, CommitMembership[]>();
  if (!entries) return map;
  for (const entry of entries) {
    const key = refKey(entry.repo, entry.path, entry.commit);
    const list = map.get(key);
    if (list) {
      list.push(entry.membership);
    } else {
      map.set(key, [entry.membership]);
    }
  }
  return map;
}

function evaluateEvidence(
  evidence: readonly CommitMembership[] | undefined,
): EvaluatedEvidence {
  if (!evidence || evidence.length === 0) {
    return { kind: "none" };
  }

  let sawMember = false;
  let sawBroken = false;
  const unknownReasons: UncertaintyCode[] = [];

  for (const result of evidence) {
    if (result.status === "member") {
      sawMember = true;
      continue;
    }
    if (result.status === "not-member") {
      sawBroken = true;
      continue;
    }
    if (result.reason === "not-found" || result.reason === "moved") {
      sawBroken = true;
      continue;
    }
    if (result.reason === "offline") {
      unknownReasons.push("item-offline");
    } else if (result.reason === "rate-limited") {
      unknownReasons.push("item-rate-limited");
    } else {
      unknownReasons.push("item-invalid-response");
    }
  }

  if (sawBroken) {
    return {
      kind: "conflict",
      detail:
        "Per-item evidence reports a broken state while current.broken omits this reference.",
    };
  }

  if (sawMember && unknownReasons.length > 0) {
    return {
      kind: "conflict",
      detail:
        "Per-item evidence contains both member and unknown outcomes for this reference.",
    };
  }

  if (sawMember) {
    return { kind: "member" };
  }

  const code = unknownReasons[0] ?? "item-invalid-response";
  return {
    kind: "unknown",
    code,
    detail: `Per-item recheck remained inconclusive (${code}).`,
  };
}

function classifyReplacementStatus(
  candidates: readonly SkillRef[],
  currentBroken: ReadonlyMap<string, BrokenItem>,
  currentEvidence: ReadonlyMap<string, CommitMembership[]>,
  currentUnchecked: number,
): { status: ReplacementStatus; uncheckedRefs: SkillRef[] } {
  let hasBroken = false;
  let hasUnknown = false;
  const uncheckedRefs: SkillRef[] = [];

  for (const candidate of candidates) {
    const key = refKey(candidate.repo, candidate.path, candidate.commit);
    if (currentBroken.has(key)) {
      hasBroken = true;
      continue;
    }
    const evaluated = evaluateEvidence(currentEvidence.get(key));
    if (evaluated.kind === "member") {
      continue;
    }
    if (evaluated.kind === "unknown" || evaluated.kind === "conflict") {
      hasUnknown = true;
      uncheckedRefs.push(candidate);
      continue;
    }
    if (currentUnchecked > 0) {
      hasUnknown = true;
      uncheckedRefs.push(candidate);
    }
  }

  if (hasBroken) {
    return { status: "broken", uncheckedRefs };
  }
  if (hasUnknown) {
    return { status: "unchecked", uncheckedRefs };
  }
  return { status: "member", uncheckedRefs: [] };
}

export function compareBeltHealthRecheck(
  input: CompareBeltHealthRecheckInput,
): BeltRecheckSummary {
  const { previous, current, previousBelt, currentBelt, currentEvidence } =
    input;

  assertValidHealth("previous", previous);
  assertValidHealth("current", current);

  if (previous.belt !== current.belt) {
    throw new RangeError(
      `Cannot compare health results for different belts: "${previous.belt}" vs "${current.belt}"`,
    );
  }
  if (previousBelt && previousBelt.name !== previous.belt) {
    throw new RangeError(
      `previousBelt name mismatch: expected "${previous.belt}", got "${previousBelt.name}"`,
    );
  }
  if (currentBelt && currentBelt.name !== current.belt) {
    throw new RangeError(
      `currentBelt name mismatch: expected "${current.belt}", got "${currentBelt.name}"`,
    );
  }

  const prevBrokenMap = indexBroken(previous.broken);
  const currBrokenMap = indexBroken(current.broken);
  const evidenceMap = indexEvidence(currentEvidence);
  const currentSkills = currentBelt ? indexSkills(currentBelt) : null;

  const transitions: ReferenceTransition[] = [];
  const currentReasons: CurrentBrokenReason[] = [];
  const uncertainties: RecheckUncertainty[] = [];
  const seenUncertainties = new Set<string>();

  const addUncertainty = (entry: RecheckUncertainty): void => {
    const uKey = `${refKey(entry.repo, entry.path, entry.commit)}:${entry.code}`;
    if (seenUncertainties.has(uKey)) return;
    seenUncertainties.add(uKey);
    uncertainties.push(entry);
  };

  const counts: TransitionCounts = {
    stillBroken: 0,
    reasonChanged: 0,
    newlyBroken: 0,
    confirmedRepair: 0,
    removed: 0,
    pinChanged: 0,
    inconclusive: 0,
  };

  for (const [key, prevItem] of prevBrokenMap) {
    const currItem = currBrokenMap.get(key);
    if (currItem) {
      const renamed = prevItem.name !== currItem.name;
      if (prevItem.reason === currItem.reason) {
        counts.stillBroken += 1;
        transitions.push({
          status: "still-broken",
          repo: prevItem.repo,
          path: prevItem.path,
          commit: prevItem.commit,
          previousName: prevItem.name,
          currentName: currItem.name,
          renamed,
          previousReason: prevItem.reason,
          currentReason: currItem.reason,
          needsAttention: true,
        });
        currentReasons.push({
          repo: currItem.repo,
          path: currItem.path,
          commit: currItem.commit,
          name: currItem.name,
          reason: currItem.reason,
          transition: "still-broken",
        });
      } else {
        counts.reasonChanged += 1;
        transitions.push({
          status: "reason-changed",
          repo: prevItem.repo,
          path: prevItem.path,
          commit: prevItem.commit,
          previousName: prevItem.name,
          currentName: currItem.name,
          renamed,
          previousReason: prevItem.reason,
          currentReason: currItem.reason,
          needsAttention: true,
        });
        currentReasons.push({
          repo: currItem.repo,
          path: currItem.path,
          commit: currItem.commit,
          name: currItem.name,
          reason: currItem.reason,
          transition: "reason-changed",
        });
      }
      continue;
    }

    const currSkill = currentSkills?.byRef.get(key);

    if (currentSkills && !currSkill) {
      const rpKey = repoPathKey(prevItem.repo, prevItem.path);
      const samePathSkills = currentSkills.byRepoPath.get(rpKey) ?? [];
      const replacementCommits = Array.from(
        new Set(samePathSkills.map((s) => s.commit)),
      ).sort(compareText);

      if (replacementCommits.length > 0) {
        const replacement = classifyReplacementStatus(
          samePathSkills,
          currBrokenMap,
          evidenceMap,
          current.unchecked,
        );
        counts.pinChanged += 1;
        transitions.push({
          status: "pin-changed",
          repo: prevItem.repo,
          path: prevItem.path,
          commit: prevItem.commit,
          previousName: prevItem.name,
          previousReason: prevItem.reason,
          replacementCommits,
          replacementStatus: replacement.status,
          needsAttention: false,
        });
        for (const uncheckedRef of replacement.uncheckedRefs) {
          const ev = evaluateEvidence(
            evidenceMap.get(
              refKey(uncheckedRef.repo, uncheckedRef.path, uncheckedRef.commit),
            ),
          );
          const code: UncertaintyCode =
            ev.kind === "unknown"
              ? ev.code
              : ev.kind === "conflict"
                ? "conflicting-evidence"
                : "aggregate-unchecked";
          const detail =
            ev.kind === "unknown" || ev.kind === "conflict"
              ? ev.detail
              : `Replacement pin has no matching per-item evidence while ${current.unchecked} skill(s) were unchecked.`;
          addUncertainty({
            repo: uncheckedRef.repo,
            path: uncheckedRef.path,
            commit: uncheckedRef.commit,
            name: uncheckedRef.name,
            code,
            detail,
          });
        }
        continue;
      }

      counts.removed += 1;
      transitions.push({
        status: "removed",
        repo: prevItem.repo,
        path: prevItem.path,
        commit: prevItem.commit,
        previousName: prevItem.name,
        previousReason: prevItem.reason,
        needsAttention: false,
      });
      continue;
    }

    const currentName = currSkill?.name ?? prevItem.name;
    const renamed = prevItem.name !== currentName;
    const evaluated = evaluateEvidence(evidenceMap.get(key));

    if (evaluated.kind === "conflict") {
      counts.inconclusive += 1;
      transitions.push({
        status: "inconclusive",
        repo: prevItem.repo,
        path: prevItem.path,
        commit: prevItem.commit,
        previousName: prevItem.name,
        currentName,
        renamed,
        previousReason: prevItem.reason,
        uncertainty: "conflicting-evidence",
        detail: evaluated.detail,
        needsAttention: true,
      });
      addUncertainty({
        repo: prevItem.repo,
        path: prevItem.path,
        commit: prevItem.commit,
        name: currentName,
        code: "conflicting-evidence",
        detail: evaluated.detail,
      });
      continue;
    }

    if (evaluated.kind === "unknown") {
      counts.inconclusive += 1;
      transitions.push({
        status: "inconclusive",
        repo: prevItem.repo,
        path: prevItem.path,
        commit: prevItem.commit,
        previousName: prevItem.name,
        currentName,
        renamed,
        previousReason: prevItem.reason,
        uncertainty: evaluated.code,
        detail: evaluated.detail,
        needsAttention: true,
      });
      addUncertainty({
        repo: prevItem.repo,
        path: prevItem.path,
        commit: prevItem.commit,
        name: currentName,
        code: evaluated.code,
        detail: evaluated.detail,
      });
      continue;
    }

    if (evaluated.kind === "member") {
      counts.confirmedRepair += 1;
      transitions.push({
        status: "confirmed-repair",
        repo: prevItem.repo,
        path: prevItem.path,
        commit: prevItem.commit,
        previousName: prevItem.name,
        currentName,
        renamed,
        previousReason: prevItem.reason,
        evidenceSource: "per-item",
        needsAttention: false,
      });
      continue;
    }

    if (current.unchecked > 0) {
      const detail = `Aggregate unchecked count (${current.unchecked}) leaves this reference ambiguous without matching per-item evidence.`;
      counts.inconclusive += 1;
      transitions.push({
        status: "inconclusive",
        repo: prevItem.repo,
        path: prevItem.path,
        commit: prevItem.commit,
        previousName: prevItem.name,
        currentName,
        renamed,
        previousReason: prevItem.reason,
        uncertainty: "aggregate-unchecked",
        detail,
        needsAttention: true,
      });
      addUncertainty({
        repo: prevItem.repo,
        path: prevItem.path,
        commit: prevItem.commit,
        name: currentName,
        code: "aggregate-unchecked",
        detail,
      });
      continue;
    }

    if (currentSkills && currSkill) {
      counts.confirmedRepair += 1;
      transitions.push({
        status: "confirmed-repair",
        repo: prevItem.repo,
        path: prevItem.path,
        commit: prevItem.commit,
        previousName: prevItem.name,
        currentName,
        renamed,
        previousReason: prevItem.reason,
        evidenceSource: "aggregate-complete",
        needsAttention: false,
      });
      continue;
    }

    const detail =
      "Missing current belt manifest and per-item membership evidence; cannot distinguish repair, removal, or pin change.";
    counts.inconclusive += 1;
    transitions.push({
      status: "inconclusive",
      repo: prevItem.repo,
      path: prevItem.path,
      commit: prevItem.commit,
      previousName: prevItem.name,
      currentName,
      renamed,
      previousReason: prevItem.reason,
      uncertainty: "missing-context",
      detail,
      needsAttention: true,
    });
    addUncertainty({
      repo: prevItem.repo,
      path: prevItem.path,
      commit: prevItem.commit,
      name: currentName,
      code: "missing-context",
      detail,
    });
  }

  for (const [key, currItem] of currBrokenMap) {
    if (prevBrokenMap.has(key)) continue;
    counts.newlyBroken += 1;
    transitions.push({
      status: "newly-broken",
      repo: currItem.repo,
      path: currItem.path,
      commit: currItem.commit,
      currentName: currItem.name,
      currentReason: currItem.reason,
      needsAttention: true,
    });
    currentReasons.push({
      repo: currItem.repo,
      path: currItem.path,
      commit: currItem.commit,
      name: currItem.name,
      reason: currItem.reason,
      transition: "newly-broken",
    });
  }

  transitions.sort(compareByRef);
  currentReasons.sort(compareByRef);
  uncertainties.sort(compareByRef);

  const needsAttention =
    uncertainties.length > 0 || transitions.some((t) => t.needsAttention);

  return {
    belt: current.belt,
    previousBrokenCount: prevBrokenMap.size,
    currentBrokenCount: currBrokenMap.size,
    previousUnchecked: previous.unchecked,
    currentUnchecked: current.unchecked,
    needsAttention,
    currentReasons,
    uncertainties,
    transitions,
    counts,
  };
}

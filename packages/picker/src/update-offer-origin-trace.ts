/**
 * Read-only origin trace explaining where each proposed addition in a
 * BeltUpdateOffer came from based on the supplied SaveCandidate list.
 * Leaves version selection, library writes, and session handling unchanged.
 */

import {
  readBelt,
  type BeltItem,
  type BeltTool,
  type SkillItem,
  type ToolServerItem,
} from "../../core/src/belt-reader.ts";
import type { BeltUpdateOffer } from "../../core/src/belt-update-offer.ts";
import type { SaveCandidate } from "../../core/src/save-question.ts";
import type { ItemRef } from "../../core/src/session-events.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

export type UpdateOfferOriginMode = "update" | "save-as-new";

export type UpdateOfferOriginTraceOptions = {
  readonly mode?: UpdateOfferOriginMode;
  readonly proposedName?: string;
};

export type OriginReferenceObservation = {
  readonly ref: ItemRef;
  readonly observations: number;
};

export type OriginSkillIdentity = {
  readonly kind: "skill";
  readonly name: string;
  readonly repo: string;
  readonly path: string;
  readonly commit: string;
};

export type OriginToolIdentity = {
  readonly kind: "tool";
  readonly server: string;
  readonly toolName: string;
  readonly fingerprint: string;
  readonly package?: string;
  readonly url?: string;
};

export type OriginItemIdentity = OriginSkillIdentity | OriginToolIdentity;

export type GainOriginStatus =
  "single-reference" | "multiple-references" | "unresolved";

export type OriginUnresolvedReason =
  | "original-unreadable"
  | "no-matching-candidate"
  | "only-conflicting-candidates";

export type OriginConflictReason =
  | "different-commit"
  | "different-fingerprint"
  | "different-server-origin"
  | "different-fingerprint-and-server-origin";

export type OriginConflictRecord = {
  readonly ref: ItemRef;
  readonly observations: number;
  readonly reason: OriginConflictReason;
  readonly identity: OriginItemIdentity;
};

export type UpdateOfferGainTrace = {
  readonly key: string;
  readonly kind: "skill" | "tool";
  readonly label: string;
  readonly identity: OriginItemIdentity;
  readonly status: GainOriginStatus;
  readonly unresolvedReason: OriginUnresolvedReason | null;
  readonly contributingRefs: readonly OriginReferenceObservation[];
  readonly distinctRefCount: number;
  readonly totalObservations: number;
  readonly conflictingRefs: readonly OriginConflictRecord[];
  readonly hasConflicts: boolean;
};

export type OriginalItemEvidence = {
  readonly key: string;
  readonly kind: "skill" | "tool";
  readonly label: string;
  readonly identity: OriginItemIdentity;
  readonly matchingRefs: readonly OriginReferenceObservation[];
  readonly conflictingRefs: readonly OriginConflictRecord[];
  readonly relation: "exact-match" | "conflict" | "mixed";
};

export type UnmatchedCandidateReason =
  "kind-mismatch" | "empty-tool-list" | "not-in-offer";

export type UnmatchedCandidateRecord = {
  readonly ref: ItemRef;
  readonly observations: number;
  readonly reason: UnmatchedCandidateReason;
  readonly itemKind: BeltItem["kind"];
  readonly label: string;
};

export type UpdateOfferOriginSummary = {
  readonly mode: UpdateOfferOriginMode;
  readonly originalName: string;
  readonly originalVersion: string;
  readonly targetName: string;
  readonly targetVersion: string;
  readonly leavesOriginalUnchanged: boolean;
};

export type UpdateOfferOriginTrace = {
  readonly readOnly: true;
  readonly originalReadable: boolean;
  readonly summary: UpdateOfferOriginSummary;
  readonly gains: readonly UpdateOfferGainTrace[];
  readonly alreadyInOriginal: readonly OriginalItemEvidence[];
  readonly unmatchedCandidates: readonly UnmatchedCandidateRecord[];
  readonly unresolvedGains: readonly UpdateOfferGainTrace[];
};

function refKey(ref: ItemRef): string {
  return `${ref.kind}\0${ref.id}`;
}

function cloneRef(ref: ItemRef): ItemRef {
  return { kind: ref.kind, id: ref.id };
}

function skillKey(repo: string, path: string): string {
  return `skill\0${repo}\0${path}`;
}

function toolKey(server: string, toolName: string): string {
  return `tool\0${server}\0${toolName}`;
}

function skillIdentity(item: SkillItem): OriginSkillIdentity {
  return {
    kind: "skill",
    name: item.name,
    repo: item.repo,
    path: item.path,
    commit: item.commit,
  };
}

function toolIdentity(
  item: ToolServerItem,
  tool: BeltTool,
): OriginToolIdentity {
  return {
    kind: "tool",
    server: item.server,
    toolName: tool.name,
    fingerprint: tool.fingerprint,
    ...(item.package !== undefined ? { package: item.package } : {}),
    ...(item.url !== undefined ? { url: item.url } : {}),
  };
}

function sameServerOrigin(
  a: OriginToolIdentity,
  b: OriginToolIdentity,
): boolean {
  return a.package === b.package && a.url === b.url;
}

function conflictReason(
  expected: OriginItemIdentity,
  actual: OriginItemIdentity,
): OriginConflictReason | null {
  if (expected.kind === "skill" && actual.kind === "skill") {
    return expected.commit === actual.commit ? null : "different-commit";
  }
  if (expected.kind === "tool" && actual.kind === "tool") {
    const sameFp = expected.fingerprint === actual.fingerprint;
    const sameOrigin = sameServerOrigin(expected, actual);
    if (sameFp && sameOrigin) return null;
    if (!sameFp && !sameOrigin)
      return "different-fingerprint-and-server-origin";
    return sameFp ? "different-server-origin" : "different-fingerprint";
  }
  return null;
}

function identityFingerprintKey(identity: OriginItemIdentity): string {
  if (identity.kind === "skill") {
    return `skill\0${identity.repo}\0${identity.path}\0${identity.commit}`;
  }
  return `tool\0${identity.server}\0${identity.toolName}\0${identity.package ?? ""}\0${identity.url ?? ""}\0${identity.fingerprint}`;
}

function identityLabel(identity: OriginItemIdentity): string {
  return identity.kind === "skill"
    ? identity.name
    : `${identity.server}/${identity.toolName}`;
}

function addRefObservation(
  map: Map<string, { ref: ItemRef; observations: number }>,
  ref: ItemRef,
): void {
  const key = refKey(ref);
  const existing = map.get(key);
  if (existing) {
    existing.observations += 1;
    return;
  }
  map.set(key, { ref: cloneRef(ref), observations: 1 });
}

function addConflictObservation(
  map: Map<
    string,
    {
      ref: ItemRef;
      observations: number;
      reason: OriginConflictReason;
      identity: OriginItemIdentity;
    }
  >,
  ref: ItemRef,
  reason: OriginConflictReason,
  identity: OriginItemIdentity,
): void {
  const key = `${refKey(ref)}\0${reason}\0${identityFingerprintKey(identity)}`;
  const existing = map.get(key);
  if (existing) {
    existing.observations += 1;
    return;
  }
  map.set(key, {
    ref: cloneRef(ref),
    observations: 1,
    reason,
    identity,
  });
}

function addUnmatchedObservation(
  map: Map<
    string,
    {
      ref: ItemRef;
      observations: number;
      reason: UnmatchedCandidateReason;
      itemKind: BeltItem["kind"];
      label: string;
    }
  >,
  ref: ItemRef,
  reason: UnmatchedCandidateReason,
  itemKind: BeltItem["kind"],
  label: string,
): void {
  const key = `${refKey(ref)}\0${reason}\0${itemKind}\0${label}`;
  const existing = map.get(key);
  if (existing) {
    existing.observations += 1;
    return;
  }
  map.set(key, {
    ref: cloneRef(ref),
    observations: 1,
    reason,
    itemKind,
    label,
  });
}

type MutableGainBucket = {
  key: string;
  identity: OriginItemIdentity;
  label: string;
  matching: Map<string, { ref: ItemRef; observations: number }>;
  conflicting: Map<
    string,
    {
      ref: ItemRef;
      observations: number;
      reason: OriginConflictReason;
      identity: OriginItemIdentity;
    }
  >;
};

type MutableOriginalBucket = {
  key: string;
  identity: OriginItemIdentity;
  label: string;
  matching: Map<string, { ref: ItemRef; observations: number }>;
  conflicting: Map<
    string,
    {
      ref: ItemRef;
      observations: number;
      reason: OriginConflictReason;
      identity: OriginItemIdentity;
    }
  >;
};

function buildSummary(
  offer: BeltUpdateOffer,
  options: UpdateOfferOriginTraceOptions,
): UpdateOfferOriginSummary {
  const mode: UpdateOfferOriginMode = options.mode ?? "update";
  if (mode === "save-as-new") {
    return {
      mode,
      originalName: offer.entry.name,
      originalVersion: offer.entry.version,
      targetName: options.proposedName ?? "",
      targetVersion: "1.0.0",
      leavesOriginalUnchanged: true,
    };
  }
  return {
    mode,
    originalName: offer.entry.name,
    originalVersion: offer.entry.version,
    targetName: offer.entry.name,
    targetVersion: offer.nextVersion,
    leavesOriginalUnchanged: false,
  };
}

/**
 * Trace each proposed addition in an update offer back to the supplied
 * SaveCandidate references without mutating inputs or performing any writes.
 */
export function traceUpdateOfferOrigins(
  offer: BeltUpdateOffer,
  candidates: readonly SaveCandidate[],
  options: UpdateOfferOriginTraceOptions = {},
): UpdateOfferOriginTrace {
  const summary = buildSummary(offer, options);
  const originalRead = readBelt(
    offer.entry.text,
    offer.entry.origin === "imported" ? "portable" : "local",
  );

  const originalByKey = new Map<string, MutableOriginalBucket>();
  const gainsByKey = new Map<string, MutableGainBucket>();
  const unmatchedMap = new Map<
    string,
    {
      ref: ItemRef;
      observations: number;
      reason: UnmatchedCandidateReason;
      itemKind: BeltItem["kind"];
      label: string;
    }
  >();

  if (originalRead.ok) {
    for (const item of originalRead.belt.items) {
      if (item.kind === "skill") {
        const key = skillKey(item.repo, item.path);
        const identity = skillIdentity(item);
        originalByKey.set(key, {
          key,
          identity,
          label: identityLabel(identity),
          matching: new Map(),
          conflicting: new Map(),
        });
        continue;
      }
      for (const tool of item.tools) {
        const key = toolKey(item.server, tool.name);
        const identity = toolIdentity(item, tool);
        originalByKey.set(key, {
          key,
          identity,
          label: identityLabel(identity),
          matching: new Map(),
          conflicting: new Map(),
        });
      }
    }
  }

  for (const item of offer.items) {
    if (item.kind === "skill") {
      const key = skillKey(item.repo, item.path);
      if (originalRead.ok && originalByKey.has(key)) continue;
      if (!gainsByKey.has(key)) {
        const identity = skillIdentity(item);
        gainsByKey.set(key, {
          key,
          identity,
          label: identityLabel(identity),
          matching: new Map(),
          conflicting: new Map(),
        });
      }
      continue;
    }

    for (const tool of item.tools) {
      const key = toolKey(item.server, tool.name);
      if (originalRead.ok && originalByKey.has(key)) continue;
      if (!gainsByKey.has(key)) {
        const identity = toolIdentity(item, tool);
        gainsByKey.set(key, {
          key,
          identity,
          label: identityLabel(identity),
          matching: new Map(),
          conflicting: new Map(),
        });
      }
    }
  }

  for (const candidate of candidates) {
    if (candidate.ref.kind !== candidate.item.kind) {
      const label =
        candidate.item.kind === "skill"
          ? candidate.item.name
          : candidate.item.tools.length === 1
            ? `${candidate.item.server}/${candidate.item.tools[0]!.name}`
            : candidate.item.server;
      addUnmatchedObservation(
        unmatchedMap,
        candidate.ref,
        "kind-mismatch",
        candidate.item.kind,
        label,
      );
      continue;
    }

    if (candidate.item.kind === "skill") {
      const key = skillKey(candidate.item.repo, candidate.item.path);
      const identity = skillIdentity(candidate.item);
      const gainBucket = gainsByKey.get(key);
      if (gainBucket) {
        const conflict = conflictReason(gainBucket.identity, identity);
        if (conflict === null) {
          addRefObservation(gainBucket.matching, candidate.ref);
        } else {
          addConflictObservation(
            gainBucket.conflicting,
            candidate.ref,
            conflict,
            identity,
          );
        }
        continue;
      }

      const originalBucket = originalByKey.get(key);
      if (originalBucket) {
        const conflict = conflictReason(originalBucket.identity, identity);
        if (conflict === null) {
          addRefObservation(originalBucket.matching, candidate.ref);
        } else {
          addConflictObservation(
            originalBucket.conflicting,
            candidate.ref,
            conflict,
            identity,
          );
        }
        continue;
      }

      addUnmatchedObservation(
        unmatchedMap,
        candidate.ref,
        "not-in-offer",
        "skill",
        candidate.item.name,
      );
      continue;
    }

    if (candidate.item.tools.length === 0) {
      addUnmatchedObservation(
        unmatchedMap,
        candidate.ref,
        "empty-tool-list",
        "tool",
        candidate.item.server,
      );
      continue;
    }

    for (const tool of candidate.item.tools) {
      const key = toolKey(candidate.item.server, tool.name);
      const identity = toolIdentity(candidate.item, tool);
      const gainBucket = gainsByKey.get(key);
      if (gainBucket) {
        const conflict = conflictReason(gainBucket.identity, identity);
        if (conflict === null) {
          addRefObservation(gainBucket.matching, candidate.ref);
        } else {
          addConflictObservation(
            gainBucket.conflicting,
            candidate.ref,
            conflict,
            identity,
          );
        }
        continue;
      }

      const originalBucket = originalByKey.get(key);
      if (originalBucket) {
        const conflict = conflictReason(originalBucket.identity, identity);
        if (conflict === null) {
          addRefObservation(originalBucket.matching, candidate.ref);
        } else {
          addConflictObservation(
            originalBucket.conflicting,
            candidate.ref,
            conflict,
            identity,
          );
        }
        continue;
      }

      addUnmatchedObservation(
        unmatchedMap,
        candidate.ref,
        "not-in-offer",
        "tool",
        `${candidate.item.server}/${tool.name}`,
      );
    }
  }

  const gains: UpdateOfferGainTrace[] = [];
  for (const bucket of gainsByKey.values()) {
    const contributingRefs = [...bucket.matching.values()].map((entry) => ({
      ref: cloneRef(entry.ref),
      observations: entry.observations,
    }));
    const conflictingRefs = [...bucket.conflicting.values()].map((entry) => ({
      ref: cloneRef(entry.ref),
      observations: entry.observations,
      reason: entry.reason,
      identity: { ...entry.identity },
    }));
    const distinctRefCount = contributingRefs.length;
    const totalObservations = contributingRefs.reduce(
      (sum, entry) => sum + entry.observations,
      0,
    );

    let status: GainOriginStatus;
    let unresolvedReason: OriginUnresolvedReason | null;
    if (!originalRead.ok) {
      status = "unresolved";
      unresolvedReason = "original-unreadable";
    } else if (distinctRefCount === 0) {
      status = "unresolved";
      unresolvedReason =
        conflictingRefs.length > 0
          ? "only-conflicting-candidates"
          : "no-matching-candidate";
    } else if (distinctRefCount === 1) {
      status = "single-reference";
      unresolvedReason = null;
    } else {
      status = "multiple-references";
      unresolvedReason = null;
    }

    gains.push({
      key: bucket.key,
      kind: bucket.identity.kind,
      label: bucket.label,
      identity: { ...bucket.identity },
      status,
      unresolvedReason,
      contributingRefs,
      distinctRefCount,
      totalObservations,
      conflictingRefs,
      hasConflicts: conflictingRefs.length > 0,
    });
  }

  const alreadyInOriginal: OriginalItemEvidence[] = [];
  for (const bucket of originalByKey.values()) {
    if (bucket.matching.size === 0 && bucket.conflicting.size === 0) continue;
    const matchingRefs = [...bucket.matching.values()].map((entry) => ({
      ref: cloneRef(entry.ref),
      observations: entry.observations,
    }));
    const conflictingRefs = [...bucket.conflicting.values()].map((entry) => ({
      ref: cloneRef(entry.ref),
      observations: entry.observations,
      reason: entry.reason,
      identity: { ...entry.identity },
    }));
    const relation: OriginalItemEvidence["relation"] =
      matchingRefs.length > 0 && conflictingRefs.length > 0
        ? "mixed"
        : conflictingRefs.length > 0
          ? "conflict"
          : "exact-match";

    alreadyInOriginal.push({
      key: bucket.key,
      kind: bucket.identity.kind,
      label: bucket.label,
      identity: { ...bucket.identity },
      matchingRefs,
      conflictingRefs,
      relation,
    });
  }

  const unmatchedCandidates: UnmatchedCandidateRecord[] = [
    ...unmatchedMap.values(),
  ].map((entry) => ({
    ref: cloneRef(entry.ref),
    observations: entry.observations,
    reason: entry.reason,
    itemKind: entry.itemKind,
    label: entry.label,
  }));

  const unresolvedGains = gains.filter((gain) => gain.status === "unresolved");

  return {
    readOnly: true,
    originalReadable: originalRead.ok,
    summary,
    gains,
    alreadyInOriginal,
    unmatchedCandidates,
    unresolvedGains,
  };
}

function formatRef(entry: OriginReferenceObservation): string {
  const base = `${entry.ref.kind}:${entry.ref.id}`;
  return entry.observations > 1
    ? `${base} (${entry.observations} observations)`
    : base;
}

function formatIdentityNodes(identity: OriginItemIdentity): ViewNode[] {
  if (identity.kind === "skill") {
    return [
      el("strong", {}, identity.name),
      " — skill ",
      el("code", {}, identity.repo),
      " path ",
      el("code", {}, identity.path),
      ", commit ",
      el("code", {}, identity.commit),
    ];
  }
  return [
    el("strong", {}, `${identity.server}/${identity.toolName}`),
    " — tool server ",
    el("code", {}, identity.server),
    ...(identity.package
      ? [", package ", el("code", {}, identity.package)]
      : []),
    ...(identity.url ? [", address ", el("code", {}, identity.url)] : []),
    ", fingerprint ",
    el("code", {}, identity.fingerprint),
  ];
}

function formatConflictReason(reason: OriginConflictReason): string {
  if (reason === "different-commit") return "different commit";
  if (reason === "different-fingerprint") return "different fingerprint";
  if (reason === "different-server-origin") return "different server origin";
  return "different fingerprint and server origin";
}

function formatUnresolvedReason(reason: OriginUnresolvedReason): string {
  if (reason === "original-unreadable") {
    return "Original belt could not be read.";
  }
  if (reason === "only-conflicting-candidates") {
    return "Only conflicting candidate versions were supplied.";
  }
  return "No matching save candidate reference was supplied.";
}

function renderGainNode(gain: UpdateOfferGainTrace): ViewNode {
  const details: ViewNode[] = [];
  if (gain.status === "unresolved") {
    details.push(
      el(
        "p",
        {},
        "Origin unresolved: ",
        formatUnresolvedReason(
          gain.unresolvedReason ?? "no-matching-candidate",
        ),
      ),
    );
  } else {
    const label =
      gain.status === "multiple-references"
        ? `Matched ${gain.distinctRefCount} distinct references (${gain.totalObservations} total observations) to this exact addition:`
        : gain.totalObservations > 1
          ? `Matched 1 reference (${gain.totalObservations} repeated observations) to this exact addition:`
          : "Matched 1 reference to this exact addition:";
    details.push(
      el("p", {}, label),
      el(
        "ul",
        {},
        ...gain.contributingRefs.map((entry) =>
          el("li", {}, el("code", {}, formatRef(entry))),
        ),
      ),
    );
  }

  if (gain.conflictingRefs.length > 0) {
    details.push(
      el("p", {}, "Conflicting candidate versions:"),
      el(
        "ul",
        {},
        ...gain.conflictingRefs.map((conflict) =>
          el(
            "li",
            {},
            el(
              "code",
              {},
              formatRef({
                ref: conflict.ref,
                observations: conflict.observations,
              }),
            ),
            ` (${formatConflictReason(conflict.reason)}): `,
            ...formatIdentityNodes(conflict.identity),
          ),
        ),
      ),
    );
  }

  return el("li", {}, ...formatIdentityNodes(gain.identity), ...details);
}

/**
 * Render a read-only PickerView explaining the origin of each proposed
 * addition for either an in-place update or a proposed new copy.
 */
export function updateOfferOriginTraceView(
  offer: BeltUpdateOffer,
  candidates: readonly SaveCandidate[],
  options: UpdateOfferOriginTraceOptions = {},
): PickerView {
  const trace = traceUpdateOfferOrigins(offer, candidates, options);
  const { summary } = trace;
  const targetLabel =
    summary.mode === "save-as-new"
      ? summary.targetName.length > 0
        ? `${summary.targetName} (new copy, version ${summary.targetVersion}; original unchanged)`
        : `New copy (version ${summary.targetVersion}; original unchanged)`
      : `${summary.targetName} (version ${summary.targetVersion})`;

  const body: ViewNode[] = [
    el("h2", {}, "Proposed addition origins"),
    el(
      "dl",
      {},
      el("dt", {}, "Original belt"),
      el(
        "dd",
        {},
        `${summary.originalName} (version ${summary.originalVersion})`,
      ),
      el("dt", {}, "Proposed action"),
      el(
        "dd",
        {},
        summary.mode === "save-as-new" ? "Save as new copy" : "Update belt",
      ),
      el("dt", {}, "Target"),
      el("dd", {}, targetLabel),
    ),
    el(
      "section",
      {},
      el("h3", {}, "Added items"),
      trace.gains.length > 0
        ? el("ul", {}, ...trace.gains.map(renderGainNode))
        : el("p", {}, "No added items found."),
    ),
  ];

  if (trace.alreadyInOriginal.length > 0) {
    body.push(
      el(
        "section",
        {},
        el("h3", {}, "Already in original belt"),
        el(
          "ul",
          {},
          ...trace.alreadyInOriginal.map((entry) => {
            const notes: ViewNode[] = [];
            if (entry.matchingRefs.length > 0) {
              notes.push(
                el(
                  "p",
                  {},
                  "Exact match with original: ",
                  ...entry.matchingRefs.flatMap((ref, idx) => [
                    ...(idx > 0 ? [", "] : []),
                    el("code", {}, formatRef(ref)),
                  ]),
                ),
              );
            }
            if (entry.conflictingRefs.length > 0) {
              notes.push(
                el(
                  "p",
                  {},
                  "Conflicting version against original: ",
                  ...entry.conflictingRefs.flatMap((conflict, idx) => [
                    ...(idx > 0 ? [", "] : []),
                    el(
                      "code",
                      {},
                      formatRef({
                        ref: conflict.ref,
                        observations: conflict.observations,
                      }),
                    ),
                    ` (${formatConflictReason(conflict.reason)})`,
                  ]),
                ),
              );
            }
            return el(
              "li",
              {},
              ...formatIdentityNodes(entry.identity),
              ...notes,
            );
          }),
        ),
      ),
    );
  }

  if (trace.unmatchedCandidates.length > 0) {
    body.push(
      el(
        "section",
        {},
        el("h3", {}, "Unmatched candidate references"),
        el(
          "ul",
          {},
          ...trace.unmatchedCandidates.map((entry) =>
            el(
              "li",
              {},
              el(
                "code",
                {},
                formatRef({ ref: entry.ref, observations: entry.observations }),
              ),
              ` — ${entry.label} (${entry.reason})`,
            ),
          ),
        ),
      ),
    );
  }

  const announcement =
    trace.unresolvedGains.length > 0
      ? `${trace.gains.length} proposed additions traced; ${trace.unresolvedGains.length} unresolved.`
      : `${trace.gains.length} proposed additions traced with no unresolved origins.`;

  return {
    title: "Proposed addition origins",
    body,
    announcement,
  };
}

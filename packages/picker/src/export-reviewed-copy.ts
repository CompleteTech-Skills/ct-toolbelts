/**
 * Standalone picker action that connects portability preflight and revision
 * checks to produce a reviewed copy selection for a later exporter.
 *
 * Uses injected library reads and repository visibility facts only.
 * Never serializes belt content, writes files, reads credentials, chooses
 * filesystem paths, or contacts sharing services.
 */

import type { BeltOrigin, LibraryEntry } from "../../core/src/belt-library.ts";
import {
  readBelt,
  type Belt,
  type BeltProblem,
  type SkillItem,
  type ToolServerItem,
} from "../../core/src/belt-reader.ts";
import {
  reconcileLibraryRevisionSelection,
  type LibraryRevisionReader,
} from "../../core/src/library-revision-selection.ts";
import {
  cancelExportPortabilityReview,
  reviewExportPortability,
  verifyExportPreflightRevision,
  type ExportPortabilityCancelledReview,
  type ExportPortabilityPreflightResult,
  type ExportPortabilityReview,
  type ExportPortabilityWarning,
  type RepositoryVisibility,
  type RepositoryVisibilityFacts,
  type ReviewedServerEntry,
  type ReviewedSkillEntry,
  type SelectedLibraryEntry,
  type ServerOriginKind,
} from "./export-portability-preflight.ts";

export type VisibilityFactsSource =
  | RepositoryVisibilityFacts
  | (() => RepositoryVisibilityFacts | Promise<RepositoryVisibilityFacts>);

export type ReviewedCopyTarget = {
  readonly id: string;
  readonly origin: BeltOrigin;
};

export type ReviewedSkillPin = {
  readonly name: string;
  readonly repo: string;
  readonly path: string;
  readonly commit: string;
  readonly visibility: RepositoryVisibility;
};

export type ReviewedToolPin = {
  readonly name: string;
  readonly fingerprint: string;
};

export type ReviewedServerPin = {
  readonly server: string;
  readonly originKind: ServerOriginKind;
  readonly portableOrigin: boolean;
  readonly hasAddress: boolean;
  readonly tools: readonly ReviewedToolPin[];
};

export type ExportCopyChangeFlags = {
  readonly origin: boolean;
  readonly version: boolean;
  readonly text: boolean;
  readonly visibility: boolean;
  readonly revision: boolean;
};

export type ExportCopyReview = {
  readonly status: "ready";
  readonly entryId: string;
  readonly entryOrigin: BeltOrigin;
  readonly entryName: string;
  readonly entryVersion: string;
  readonly storedAt: string;
  readonly entryRevision: string;
  readonly preflight: ExportPortabilityReview;
  readonly skills: readonly ReviewedSkillPin[];
  readonly servers: readonly ReviewedServerPin[];
  readonly privateRepositories: readonly ReviewedSkillEntry[];
  readonly unknownRepositories: readonly ReviewedSkillEntry[];
  readonly addresslessServers: readonly ReviewedServerEntry[];
  readonly warnings: readonly ExportPortabilityWarning[];
  readonly hasWarnings: boolean;
  readonly displayLines: readonly string[];
  readonly exported: false;
};

export type ReviewedCopySelection = {
  readonly entryId: string;
  readonly entryOrigin: BeltOrigin;
  readonly entryName: string;
  readonly entryVersion: string;
  readonly storedAt: string;
  readonly entryRevision: string;
  readonly preflight: ExportPortabilityReview;
  readonly skills: readonly ReviewedSkillPin[];
  readonly servers: readonly ReviewedServerPin[];
  readonly warnings: readonly ExportPortabilityWarning[];
  readonly exported: false;
};

export type SelectionRecorder = (
  selection: ReviewedCopySelection,
) => void | Promise<void>;

export type StartReviewedCopyExportRequest = {
  readonly target: ReviewedCopyTarget;
  readonly library: LibraryRevisionReader;
  readonly repositoryVisibility?: VisibilityFactsSource;
  readonly signal?: AbortSignal;
};

export type StartReviewedCopyExportResult =
  | {
      readonly status: "review-required";
      readonly review: ExportCopyReview;
      readonly handedOff: false;
      readonly exported: false;
      readonly summary: string;
    }
  | {
      readonly status: "missing";
      readonly target: ReviewedCopyTarget;
      readonly handedOff: false;
      readonly exported: false;
      readonly summary: string;
    }
  | {
      readonly status: "incomplete";
      readonly reason:
        "read-failed" | "unreadable-records" | "visibility-read-failed";
      readonly unreadable: readonly string[];
      readonly retryable: true;
      readonly handedOff: false;
      readonly exported: false;
      readonly summary: string;
    }
  | {
      readonly status: "invalid";
      readonly problems: readonly BeltProblem[];
      readonly handedOff: false;
      readonly exported: false;
      readonly summary: string;
    }
  | {
      readonly status: "cancelled";
      readonly preflight: ExportPortabilityCancelledReview | null;
      readonly handedOff: false;
      readonly exported: false;
      readonly summary: string;
    };

export type ConfirmReviewedCopyExportRequest = {
  readonly review: ExportCopyReview;
  readonly library: LibraryRevisionReader;
  readonly repositoryVisibility?: VisibilityFactsSource;
  readonly onSelect: SelectionRecorder;
  readonly cancel?: boolean;
  readonly signal?: AbortSignal;
};

export type ConfirmReviewedCopyExportResult =
  | {
      readonly status: "handed-off";
      readonly handedOff: true;
      readonly exported: false;
      readonly selection: ReviewedCopySelection;
      readonly review: ExportCopyReview;
      readonly summary: string;
    }
  | {
      readonly status: "review-again";
      readonly handedOff: false;
      readonly exported: false;
      readonly selection: null;
      readonly previousReview: ExportCopyReview;
      readonly review: ExportCopyReview;
      readonly changes: ExportCopyChangeFlags;
      readonly summary: string;
    }
  | {
      readonly status: "alternative";
      readonly handedOff: false;
      readonly exported: false;
      readonly selection: null;
      readonly previousReview: ExportCopyReview;
      readonly alternativeId: string;
      readonly alternativeOrigin: BeltOrigin;
      readonly alternativeName: string;
      readonly alternativeVersion: string;
      readonly summary: string;
    }
  | {
      readonly status: "missing";
      readonly handedOff: false;
      readonly exported: false;
      readonly selection: null;
      readonly previousReview: ExportCopyReview;
      readonly summary: string;
    }
  | {
      readonly status: "incomplete";
      readonly reason:
        "read-failed" | "unreadable-records" | "visibility-read-failed";
      readonly unreadable: readonly string[];
      readonly retryable: true;
      readonly handedOff: false;
      readonly exported: false;
      readonly selection: null;
      readonly review: ExportCopyReview;
      readonly summary: string;
    }
  | {
      readonly status: "invalid";
      readonly problems: readonly BeltProblem[];
      readonly handedOff: false;
      readonly exported: false;
      readonly selection: null;
      readonly previousReview: ExportCopyReview;
      readonly summary: string;
    }
  | {
      readonly status: "unverified-review";
      readonly handedOff: false;
      readonly exported: false;
      readonly selection: null;
      readonly summary: string;
    }
  | {
      readonly status: "cancelled";
      readonly handedOff: false;
      readonly exported: false;
      readonly selection: null;
      readonly preflight: ExportPortabilityCancelledReview;
      readonly summary: string;
    };

type VisibilitySnapshot = Readonly<Record<string, RepositoryVisibility>>;

type ReviewToken = {
  readonly entry: Readonly<LibraryEntry>;
  readonly belt: Belt;
  readonly visibility: VisibilitySnapshot;
  readonly preflight: ExportPortabilityReview;
  cancelled: boolean;
};

// Keep review snapshots private so cloned or forged review objects cannot
// trigger handoff, and edits that keep the version still trigger re-review.
const reviewTokens = new WeakMap<ExportCopyReview, ReviewToken>();

function snapshotEntry({
  id,
  origin,
  name,
  version,
  storedAt,
  text,
}: LibraryEntry): Readonly<LibraryEntry> {
  return Object.freeze({ id, origin, name, version, storedAt, text });
}

function toSelectedLibraryEntry(
  entry: Readonly<LibraryEntry>,
  belt: Belt,
): SelectedLibraryEntry {
  return {
    id: entry.id,
    origin: entry.origin,
    name: entry.name,
    version: entry.version,
    storedAt: entry.storedAt,
    belt,
  };
}

function parseEntryBelt(entry: Readonly<LibraryEntry>) {
  const mode = entry.origin === "saved" ? "local" : "portable";
  return readBelt(entry.text, mode);
}

function normalizeVisibilityValue(raw: unknown): RepositoryVisibility {
  return raw === "public" || raw === "private" ? raw : "unknown";
}

function isVisibilityMap(
  facts: RepositoryVisibilityFacts,
): facts is ReadonlyMap<string, RepositoryVisibility> {
  return (
    typeof (facts as ReadonlyMap<string, RepositoryVisibility>).get ===
      "function" &&
    typeof (facts as ReadonlyMap<string, RepositoryVisibility>).has ===
      "function" &&
    typeof (facts as ReadonlyMap<string, RepositoryVisibility>).keys ===
      "function"
  );
}

function snapshotVisibilityFacts(
  facts: RepositoryVisibilityFacts | undefined,
): VisibilitySnapshot {
  if (!facts) return Object.freeze({});
  const normalized = new Map<string, RepositoryVisibility>();
  if (isVisibilityMap(facts)) {
    for (const key of facts.keys()) {
      if (typeof key !== "string") continue;
      const repo = key.trim().toLowerCase();
      if (normalized.has(repo)) continue;
      normalized.set(
        repo,
        normalizeVisibilityValue(facts.get(facts.has(repo) ? repo : key)),
      );
    }
  } else {
    const record = facts as Readonly<Record<string, unknown>>;
    for (const key of Object.getOwnPropertyNames(record)) {
      const repo = key.trim().toLowerCase();
      if (normalized.has(repo)) continue;
      if (Object.hasOwn(record, repo)) {
        normalized.set(repo, normalizeVisibilityValue(record[repo]));
      } else if (Object.prototype.propertyIsEnumerable.call(record, key)) {
        normalized.set(repo, normalizeVisibilityValue(record[key]));
      }
    }
  }
  return Object.freeze(Object.fromEntries(normalized));
}

function visibilitySnapshotsEqual(
  left: VisibilitySnapshot,
  right: VisibilitySnapshot,
): boolean {
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every(
      (key) => Object.hasOwn(right, key) && left[key] === right[key],
    )
  );
}

async function resolveVisibilityFacts(
  source: VisibilityFactsSource | undefined,
): Promise<
  | { readonly ok: true; readonly snapshot: VisibilitySnapshot }
  | { readonly ok: false }
> {
  if (!source) {
    return { ok: true, snapshot: Object.freeze({}) };
  }
  try {
    const resolved = typeof source === "function" ? await source() : source;
    return { ok: true, snapshot: snapshotVisibilityFacts(resolved) };
  } catch {
    return { ok: false };
  }
}

function buildSkillPins(
  belt: Belt,
  preflight: ExportPortabilityReview,
): readonly ReviewedSkillPin[] {
  const reviewedByKey = new Map<string, ReviewedSkillEntry>();
  for (const skill of preflight.skills) {
    reviewedByKey.set(JSON.stringify([skill.repo, skill.path]), skill);
  }
  const pins: ReviewedSkillPin[] = [];
  for (const item of belt.items) {
    if (item.kind !== "skill") continue;
    const skill: SkillItem = item;
    const reviewed = reviewedByKey.get(
      JSON.stringify([skill.repo, skill.path]),
    );
    pins.push(
      Object.freeze({
        name: skill.name,
        repo: skill.repo,
        path: skill.path,
        commit: skill.commit,
        visibility: reviewed?.visibility ?? "unknown",
      }),
    );
  }
  return Object.freeze(pins);
}

function buildServerPins(
  belt: Belt,
  preflight: ExportPortabilityReview,
): readonly ReviewedServerPin[] {
  const reviewedByServer = new Map<string, ReviewedServerEntry>();
  for (const server of preflight.servers) {
    reviewedByServer.set(server.server, server);
  }
  const pins: ReviewedServerPin[] = [];
  for (const item of belt.items) {
    if (item.kind !== "tool") continue;
    const serverItem: ToolServerItem = item;
    const reviewed = reviewedByServer.get(serverItem.server);
    const originKind: ServerOriginKind = reviewed?.originKind ?? "missing";
    const portableOrigin = reviewed?.portableOrigin ?? false;
    const tools: readonly ReviewedToolPin[] = Object.freeze(
      serverItem.tools.map((tool) =>
        Object.freeze({
          name: tool.name,
          fingerprint: tool.fingerprint,
        }),
      ),
    );
    pins.push(
      Object.freeze({
        server: serverItem.server,
        originKind,
        portableOrigin,
        hasAddress: originKind === "package" || originKind === "url",
        tools,
      }),
    );
  }
  return Object.freeze(pins);
}

function buildDisplayLines(
  preflight: ExportPortabilityReview,
): readonly string[] {
  const lines: string[] = [
    `Copy: ${preflight.entryName} (${preflight.entryVersion}, origin: ${preflight.entryOrigin}, id: ${preflight.entryId})`,
  ];
  for (const skill of preflight.privateSkills) {
    lines.push(
      `Private repository: ${skill.name} (${skill.repo}, path: ${skill.path}, commit: ${skill.commit})`,
    );
  }
  for (const skill of preflight.unknownVisibilitySkills) {
    lines.push(
      `Unknown repository visibility: ${skill.name} (${skill.repo}, path: ${skill.path}, commit: ${skill.commit})`,
    );
  }
  for (const server of preflight.nonPortableServers) {
    const tools =
      server.affectedTools.length > 0
        ? server.affectedTools.join(", ")
        : "(none)";
    const label =
      server.originKind === "conflicting"
        ? "Conflicting server origin"
        : "Addressless server";
    lines.push(`${label}: ${server.server} (affected tools: ${tools})`);
  }
  if (preflight.warnings.length === 0) {
    lines.push("No portability warnings.");
  }
  return Object.freeze(lines);
}

function createReview(
  entry: Readonly<LibraryEntry>,
  belt: Belt,
  visibility: VisibilitySnapshot,
  preflight: ExportPortabilityReview,
): ExportCopyReview {
  const review: ExportCopyReview = Object.freeze({
    status: "ready",
    entryId: entry.id,
    entryOrigin: entry.origin,
    entryName: entry.name,
    entryVersion: entry.version,
    storedAt: entry.storedAt,
    entryRevision: preflight.entryRevision,
    preflight,
    skills: buildSkillPins(belt, preflight),
    servers: buildServerPins(belt, preflight),
    privateRepositories: preflight.privateSkills,
    unknownRepositories: preflight.unknownVisibilitySkills,
    addresslessServers: preflight.nonPortableServers,
    warnings: preflight.warnings,
    hasWarnings: preflight.hasWarnings,
    displayLines: buildDisplayLines(preflight),
    exported: false,
  });
  reviewTokens.set(review, {
    entry,
    belt,
    visibility,
    preflight,
    cancelled: false,
  });
  return review;
}

function makeCancelledPreflight(
  preflight: ExportPortabilityPreflightResult,
): ExportPortabilityCancelledReview {
  return cancelExportPortabilityReview(preflight);
}

function describeChanges(changes: ExportCopyChangeFlags): string {
  const parts: string[] = [];
  if (changes.origin) parts.push("origin");
  if (changes.version) parts.push("version");
  if (changes.text) parts.push("content");
  if (changes.visibility) parts.push("repository visibility");
  if (changes.revision && parts.length === 0) parts.push("revision");
  return parts.length > 0 ? parts.join(", ") : "review state";
}

function buildReviewedCopySelection(
  review: ExportCopyReview,
): ReviewedCopySelection {
  return Object.freeze({
    entryId: review.entryId,
    entryOrigin: review.entryOrigin,
    entryName: review.entryName,
    entryVersion: review.entryVersion,
    storedAt: review.storedAt,
    entryRevision: review.entryRevision,
    preflight: review.preflight,
    skills: review.skills,
    servers: review.servers,
    warnings: review.warnings,
    exported: false,
  });
}

/**
 * Mark an open export review as cancelled so it can never be handed off.
 */
export function cancelReviewedCopyExport(
  review: ExportCopyReview,
): ExportPortabilityCancelledReview {
  const token = reviewTokens.get(review);
  if (token) {
    token.cancelled = true;
  }
  return makeCancelledPreflight(review.preflight);
}

/**
 * Start a portability review for one selected library copy identified by exact
 * id and origin. Displays named private repositories, unknown repositories, and
 * addressless servers before any handoff can occur.
 */
export async function startReviewedCopyExport(
  request: StartReviewedCopyExportRequest,
): Promise<StartReviewedCopyExportResult> {
  const { target, library, repositoryVisibility, signal } = request;
  if (signal?.aborted) {
    return Object.freeze({
      status: "cancelled",
      preflight: null,
      handedOff: false,
      exported: false,
      summary: "Export review was cancelled before reading the library.",
    });
  }

  let listing: Awaited<ReturnType<LibraryRevisionReader["list"]>>;
  try {
    listing = await library.list();
  } catch {
    return Object.freeze({
      status: "incomplete",
      reason: "read-failed",
      unreadable: Object.freeze([] as const),
      retryable: true,
      handedOff: false,
      exported: false,
      summary:
        "The library could not be read. Retry to review the selected copy.",
    });
  }

  if (signal?.aborted) {
    return Object.freeze({
      status: "cancelled",
      preflight: null,
      handedOff: false,
      exported: false,
      summary: "Export review was cancelled after reading the library.",
    });
  }

  if (listing.unreadable.length > 0) {
    return Object.freeze({
      status: "incomplete",
      reason: "unreadable-records",
      unreadable: Object.freeze([...listing.unreadable]),
      retryable: true,
      handedOff: false,
      exported: false,
      summary: `Some library records could not be read (${listing.unreadable.join(", ")}). Retry after fixing them.`,
    });
  }

  const found = listing.entries.find(
    (entry) => entry.id === target.id && entry.origin === target.origin,
  );
  if (!found) {
    return Object.freeze({
      status: "missing",
      target: Object.freeze({ id: target.id, origin: target.origin }),
      handedOff: false,
      exported: false,
      summary:
        "The selected library copy with that exact ID and origin was not found.",
    });
  }

  const entry = snapshotEntry(found);
  const parsed = parseEntryBelt(entry);
  if (!parsed.ok) {
    return Object.freeze({
      status: "invalid",
      problems: Object.freeze([...parsed.problems]),
      handedOff: false,
      exported: false,
      summary:
        "The selected library copy could not be parsed and cannot be reviewed for export.",
    });
  }

  const visibilityResult = await resolveVisibilityFacts(repositoryVisibility);
  if (signal?.aborted) {
    return Object.freeze({
      status: "cancelled",
      preflight: null,
      handedOff: false,
      exported: false,
      summary: "Export review was cancelled before completing review.",
    });
  }
  if (!visibilityResult.ok) {
    return Object.freeze({
      status: "incomplete",
      reason: "visibility-read-failed",
      unreadable: Object.freeze([] as const),
      retryable: true,
      handedOff: false,
      exported: false,
      summary:
        "Repository visibility facts could not be read. Retry to review the selected copy.",
    });
  }

  const preflight = reviewExportPortability({
    entry: toSelectedLibraryEntry(entry, parsed.belt),
    repositoryVisibility: visibilityResult.snapshot,
    signal,
  });
  if (preflight.status === "cancelled") {
    return Object.freeze({
      status: "cancelled",
      preflight,
      handedOff: false,
      exported: false,
      summary: preflight.summary,
    });
  }

  const review = createReview(
    entry,
    parsed.belt,
    visibilityResult.snapshot,
    preflight,
  );
  return Object.freeze({
    status: "review-required",
    review,
    handedOff: false,
    exported: false,
    summary: preflight.hasWarnings
      ? `Review the ${preflight.warnings.length} portability warning(s) before handing off "${review.entryName}".`
      : `Review "${review.entryName}" (${review.entryOrigin}) before handing off. No portability warnings were found.`,
  });
}

/**
 * Recheck the selected copy's origin, content, exact revision, and repository
 * visibility facts against injected reads before handing off the reviewed
 * selection to `onSelect`. Never serializes or writes a file.
 */
export async function confirmReviewedCopyExport(
  request: ConfirmReviewedCopyExportRequest,
): Promise<ConfirmReviewedCopyExportResult> {
  const { review, library, repositoryVisibility, onSelect, cancel, signal } =
    request;

  const token = reviewTokens.get(review);
  if (!token) {
    return Object.freeze({
      status: "unverified-review",
      handedOff: false,
      exported: false,
      selection: null,
      summary:
        "This review was not produced by this picker session. Start a fresh review before exporting.",
    });
  }

  if (cancel === true || signal?.aborted || token.cancelled) {
    token.cancelled = true;
    const cancelledPreflight = makeCancelledPreflight(token.preflight);
    return Object.freeze({
      status: "cancelled",
      handedOff: false,
      exported: false,
      selection: null,
      preflight: cancelledPreflight,
      summary:
        "Export review was cancelled. Nothing was handed off or exported.",
    });
  }

  const reconciliation = await reconcileLibraryRevisionSelection(
    token.entry,
    library,
  );

  if (signal?.aborted || token.cancelled) {
    token.cancelled = true;
    return Object.freeze({
      status: "cancelled",
      handedOff: false,
      exported: false,
      selection: null,
      preflight: makeCancelledPreflight(token.preflight),
      summary:
        "Export review was cancelled during library recheck. Nothing was handed off or exported.",
    });
  }

  if (reconciliation.status === "incomplete") {
    return Object.freeze({
      status: "incomplete",
      reason: reconciliation.reason,
      unreadable: Object.freeze([...reconciliation.unreadable]),
      retryable: true,
      handedOff: false,
      exported: false,
      selection: null,
      review,
      summary:
        reconciliation.reason === "read-failed"
          ? "The library could not be read during recheck. Retry to confirm the reviewed copy."
          : `Some library records could not be read (${reconciliation.unreadable.join(", ")}). Retry after fixing them.`,
    });
  }

  if (reconciliation.status === "missing") {
    return Object.freeze({
      status: "missing",
      handedOff: false,
      exported: false,
      selection: null,
      previousReview: review,
      summary:
        "The reviewed library copy is no longer present. Nothing was handed off.",
    });
  }

  if (reconciliation.status === "alternative") {
    const alt = reconciliation.alternative;
    return Object.freeze({
      status: "alternative",
      handedOff: false,
      exported: false,
      selection: null,
      previousReview: review,
      alternativeId: alt.id,
      alternativeOrigin: alt.origin,
      alternativeName: alt.name,
      alternativeVersion: alt.version,
      summary: `The reviewed ${token.entry.origin} copy is missing and a different ${alt.origin} copy "${alt.name}" exists. Nothing was handed off.`,
    });
  }

  const currentEntry = snapshotEntry(reconciliation.entry);
  const parsed = parseEntryBelt(currentEntry);
  if (!parsed.ok) {
    return Object.freeze({
      status: "invalid",
      problems: Object.freeze([...parsed.problems]),
      handedOff: false,
      exported: false,
      selection: null,
      previousReview: review,
      summary:
        "The current library copy could not be parsed during recheck. Nothing was handed off.",
    });
  }

  const visibilityResult =
    repositoryVisibility === undefined
      ? ({ ok: true, snapshot: token.visibility } as const)
      : await resolveVisibilityFacts(repositoryVisibility);

  if (signal?.aborted || token.cancelled) {
    token.cancelled = true;
    return Object.freeze({
      status: "cancelled",
      handedOff: false,
      exported: false,
      selection: null,
      preflight: makeCancelledPreflight(token.preflight),
      summary:
        "Export review was cancelled during visibility recheck. Nothing was handed off or exported.",
    });
  }

  if (!visibilityResult.ok) {
    return Object.freeze({
      status: "incomplete",
      reason: "visibility-read-failed",
      unreadable: Object.freeze([] as const),
      retryable: true,
      handedOff: false,
      exported: false,
      selection: null,
      review,
      summary:
        "Repository visibility facts could not be read during recheck. Retry to confirm the reviewed copy.",
    });
  }

  const currentVisibility = visibilityResult.snapshot;
  const revisionCheck = verifyExportPreflightRevision(
    token.preflight,
    toSelectedLibraryEntry(currentEntry, parsed.belt),
  );
  const visibilityChanged = !visibilitySnapshotsEqual(
    token.visibility,
    currentVisibility,
  );
  const originChanged = currentEntry.origin !== token.entry.origin;
  const versionChanged = currentEntry.version !== token.entry.version;
  const textChanged = currentEntry.text !== token.entry.text;
  const revisionChanged =
    !revisionCheck.ok ||
    currentEntry.id !== token.entry.id ||
    currentEntry.name !== token.entry.name ||
    currentEntry.storedAt !== token.entry.storedAt;

  if (
    originChanged ||
    versionChanged ||
    textChanged ||
    visibilityChanged ||
    revisionChanged
  ) {
    const nextPreflight = reviewExportPortability({
      entry: toSelectedLibraryEntry(currentEntry, parsed.belt),
      repositoryVisibility: currentVisibility,
      signal,
    });
    if (nextPreflight.status === "cancelled") {
      token.cancelled = true;
      return Object.freeze({
        status: "cancelled",
        handedOff: false,
        exported: false,
        selection: null,
        preflight: nextPreflight,
        summary: nextPreflight.summary,
      });
    }
    const changes: ExportCopyChangeFlags = Object.freeze({
      origin: originChanged,
      version: versionChanged,
      text: textChanged,
      visibility: visibilityChanged,
      revision: revisionChanged,
    });
    const nextReview = createReview(
      currentEntry,
      parsed.belt,
      currentVisibility,
      nextPreflight,
    );
    return Object.freeze({
      status: "review-again",
      handedOff: false,
      exported: false,
      selection: null,
      previousReview: review,
      review: nextReview,
      changes,
      summary: `The selected copy changed (${describeChanges(changes)}). Review the updated warnings before handing off.`,
    });
  }

  const selection = buildReviewedCopySelection(review);
  await onSelect(selection);
  return Object.freeze({
    status: "handed-off",
    handedOff: true,
    exported: false,
    selection,
    review,
    summary: `Handed off reviewed selection for "${selection.entryName}" (${selection.entryOrigin}, revision ${selection.entryRevision}). Nothing was exported.`,
  });
}

/** Read-only picker view that identifies returns to earlier versions across chronological soft notices. */

import type { UpdateNotice } from "../../core/src/update-notice.ts";
import { el, type ViewElement, type ViewNode } from "./picker-view.ts";

export type NoticeHistoryEntry = {
  readonly notice: UpdateNotice;
  readonly folder?: string | null;
  readonly repository?: string | null;
  readonly operation?: string | null;
};

export type NoticeHistoryInput = UpdateNotice | NoticeHistoryEntry;

export type VersionOccurrence = {
  readonly index: number;
  readonly step: number;
  readonly role: "previousVersion" | "currentVersion";
  readonly version: string;
  readonly notice: UpdateNotice;
};

export type RevertedHistoryStatus =
  "initial" | "new-version" | "returned-to-earlier-version" | "evidence-gap";

export type RevertedHistoryItem = {
  readonly index: number;
  readonly itemKey: string;
  readonly kind: "skill" | "tool";
  readonly name: string;
  readonly server: string | null;
  readonly repository: string | null;
  readonly folder: string | null;
  readonly notice: UpdateNotice;
  readonly previousVersion: string;
  readonly currentVersion: string;
  readonly changesUrl: string | null;
  readonly status: RevertedHistoryStatus;
  readonly stepInChain: number;
  readonly hasGapBefore: boolean;
  readonly gapPreviousCurrentVersion: string | null;
  readonly repeatedEdge: boolean;
  readonly previousMatchingEdgeIndex: number | null;
  readonly previousOccurrence: VersionOccurrence | null;
  readonly priorOccurrenceBeforeGap: VersionOccurrence | null;
  readonly historyNote: string;
};

export type RevertedVersionHistoryResult = {
  readonly entries: readonly RevertedHistoryItem[];
  readonly returnedCount: number;
  readonly gapCount: number;
  readonly repeatedEdgeCount: number;
};

export type RevertedVersionHistoryOptions = {
  readonly title?: string;
};

type NormalizedEntry = {
  readonly notice: UpdateNotice;
  readonly folder: string | null;
  readonly repository: string | null;
  readonly operation: string | null;
};

type ItemChainState = {
  lastCurrentVersion: string | null;
  lastStepInChain: number;
  segmentSeenVersions: Map<string, VersionOccurrence>;
  readonly allSeenVersions: Map<string, VersionOccurrence>;
  readonly seenEdges: Map<string, number>;
};

const comparePathPattern =
  /^\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)\/compare\/([0-9a-f]{40}|[0-9a-f]{64})\.\.\.([0-9a-f]{40}|[0-9a-f]{64})$/;
const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function safeText(value: string): string {
  return value.replace(unsafeTextPattern, " ");
}

function normalizeOptionalText(
  value: string | null | undefined,
): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  return safeText(trimmed);
}

function repositoryFromCompareUrl(changesUrl: string | null): string | null {
  if (changesUrl === null) return null;
  let url: URL;
  try {
    url = new URL(changesUrl);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.hostname !== "github.com") {
    return null;
  }
  if (url.search.length > 0 || url.hash.length > 0) return null;
  const match = url.pathname.match(comparePathPattern);
  if (match === null) return null;
  return `github.com/${match[1]}/${match[2]}`;
}

function normalizeInput(input: NoticeHistoryInput): NormalizedEntry {
  if ("notice" in input) {
    const repository =
      repositoryFromCompareUrl(input.notice.changesUrl) ??
      normalizeOptionalText(input.repository);
    return {
      notice: input.notice,
      folder: normalizeOptionalText(input.folder),
      repository,
      operation: normalizeOptionalText(input.operation),
    };
  }
  return {
    notice: input,
    folder: null,
    repository: repositoryFromCompareUrl(input.changesUrl),
    operation: null,
  };
}

function exactItemKey(entry: NormalizedEntry): string {
  const { notice } = entry;
  if (notice.kind === "skill") {
    return JSON.stringify([
      "skill",
      entry.repository,
      entry.folder,
      entry.operation,
      entry.operation === null ? safeText(notice.name) : null,
    ]);
  }
  return JSON.stringify([
    "tool",
    notice.server === null ? null : safeText(notice.server),
    safeText(notice.name),
  ]);
}

function occurrenceLabel(occurrence: VersionOccurrence): string {
  const roleLabel =
    occurrence.role === "previousVersion"
      ? "previous version"
      : "destination version";
  return `notice ${occurrence.index + 1} (${roleLabel})`;
}

function displayIdentity(item: RevertedHistoryItem): string {
  if (item.kind === "tool") {
    return item.server === null
      ? item.name
      : `${item.name} on server ${item.server}`;
  }
  const parts: string[] = [item.name];
  if (item.folder !== null) parts.push(`folder ${item.folder}`);
  if (item.repository !== null) parts.push(`in ${item.repository}`);
  return parts.join(" ");
}

function buildHistoryNote(
  status: RevertedHistoryStatus,
  previousVersion: string,
  currentVersion: string,
  gapPreviousCurrentVersion: string | null,
  previousOccurrence: VersionOccurrence | null,
  priorOccurrenceBeforeGap: VersionOccurrence | null,
  repeatedEdge: boolean,
  previousMatchingEdgeIndex: number | null,
): string {
  const parts: string[] = [];

  if (status === "initial") {
    parts.push(
      `First supplied notice for this exact item (${previousVersion} to ${currentVersion}).`,
    );
  } else if (status === "new-version") {
    parts.push(
      `Continues the chain to ${currentVersion}, not seen earlier in this continuous chain.`,
    );
  } else if (
    status === "returned-to-earlier-version" &&
    previousOccurrence !== null
  ) {
    parts.push(
      `Returns to earlier version ${currentVersion}, previously seen in this continuous chain at ${occurrenceLabel(previousOccurrence)}.`,
    );
  } else {
    parts.push(
      `Evidence gap before this notice: previous notice ended at ${gapPreviousCurrentVersion}, not ${previousVersion}. Intervening changes are not inferred.`,
    );
    if (priorOccurrenceBeforeGap !== null) {
      parts.push(
        `Version ${currentVersion} appeared before the gap at ${occurrenceLabel(priorOccurrenceBeforeGap)}, but continuity is broken so this is not confirmed as a continuous return.`,
      );
    }
  }

  if (repeatedEdge && previousMatchingEdgeIndex !== null) {
    parts.push(
      `Exact transition ${previousVersion} to ${currentVersion} also appeared at notice ${previousMatchingEdgeIndex + 1}.`,
    );
  }

  return parts.join(" ");
}

/**
 * Analyze chronological soft notices per exact item without clearing warnings
 * or modifying approval decisions. Uses full revision identities and detects
 * evidence gaps instead of inferring intervening transitions.
 */
export function analyzeRevertedVersionHistory(
  inputs: readonly NoticeHistoryInput[] | null | undefined,
): RevertedVersionHistoryResult {
  if (inputs === null || inputs === undefined || inputs.length === 0) {
    return Object.freeze({
      entries: Object.freeze([]),
      returnedCount: 0,
      gapCount: 0,
      repeatedEdgeCount: 0,
    });
  }

  const states = new Map<string, ItemChainState>();
  const entries: RevertedHistoryItem[] = [];
  let returnedCount = 0;
  let gapCount = 0;
  let repeatedEdgeCount = 0;

  for (let index = 0; index < inputs.length; index += 1) {
    const entry = normalizeInput(inputs[index]!);
    const { notice } = entry;
    const itemKey = exactItemKey(entry);
    const previousVersion = notice.previousVersion;
    const currentVersion = notice.currentVersion;
    const edgeKey = JSON.stringify([previousVersion, currentVersion]);

    let state = states.get(itemKey);
    if (state === undefined) {
      state = {
        lastCurrentVersion: null,
        lastStepInChain: 0,
        segmentSeenVersions: new Map<string, VersionOccurrence>(),
        allSeenVersions: new Map<string, VersionOccurrence>(),
        seenEdges: new Map<string, number>(),
      };
      states.set(itemKey, state);
    }

    const previousMatchingEdgeIndex = state.seenEdges.get(edgeKey) ?? null;
    const repeatedEdge = previousMatchingEdgeIndex !== null;

    let status: RevertedHistoryStatus;
    let stepInChain: number;
    let hasGapBefore = false;
    let gapPreviousCurrentVersion: string | null = null;
    let previousOccurrence: VersionOccurrence | null = null;
    let priorOccurrenceBeforeGap: VersionOccurrence | null = null;

    if (state.lastCurrentVersion === null) {
      status = "initial";
      stepInChain = 1;
    } else if (state.lastCurrentVersion !== previousVersion) {
      status = "evidence-gap";
      hasGapBefore = true;
      gapPreviousCurrentVersion = state.lastCurrentVersion;
      state.segmentSeenVersions = new Map<string, VersionOccurrence>();
      stepInChain = 1;
      priorOccurrenceBeforeGap =
        state.allSeenVersions.get(currentVersion) ?? null;
      gapCount += 1;
    } else {
      stepInChain = state.lastStepInChain + 1;
      previousOccurrence =
        state.segmentSeenVersions.get(currentVersion) ?? null;
      if (previousOccurrence !== null) {
        status = "returned-to-earlier-version";
        returnedCount += 1;
      } else {
        status = "new-version";
      }
    }

    if (repeatedEdge) repeatedEdgeCount += 1;

    const historyNote = buildHistoryNote(
      status,
      previousVersion,
      currentVersion,
      gapPreviousCurrentVersion,
      previousOccurrence,
      priorOccurrenceBeforeGap,
      repeatedEdge,
      previousMatchingEdgeIndex,
    );

    const item: RevertedHistoryItem = Object.freeze({
      index,
      itemKey,
      kind: notice.kind,
      name: safeText(notice.name),
      server: notice.server === null ? null : safeText(notice.server),
      repository: entry.repository,
      folder: entry.folder,
      notice,
      previousVersion,
      currentVersion,
      changesUrl: notice.changesUrl,
      status,
      stepInChain,
      hasGapBefore,
      gapPreviousCurrentVersion,
      repeatedEdge,
      previousMatchingEdgeIndex,
      previousOccurrence,
      priorOccurrenceBeforeGap,
      historyNote,
    });
    entries.push(item);

    const prevOccurrenceRecord: VersionOccurrence = Object.freeze({
      index,
      step: stepInChain,
      role: "previousVersion",
      version: previousVersion,
      notice,
    });
    if (!state.segmentSeenVersions.has(previousVersion)) {
      state.segmentSeenVersions.set(previousVersion, prevOccurrenceRecord);
    }
    if (!state.allSeenVersions.has(previousVersion)) {
      state.allSeenVersions.set(previousVersion, prevOccurrenceRecord);
    }

    const currOccurrenceRecord: VersionOccurrence = Object.freeze({
      index,
      step: stepInChain,
      role: "currentVersion",
      version: currentVersion,
      notice,
    });
    state.segmentSeenVersions.set(currentVersion, currOccurrenceRecord);
    state.allSeenVersions.set(currentVersion, currOccurrenceRecord);

    state.seenEdges.set(edgeKey, index);
    state.lastCurrentVersion = currentVersion;
    state.lastStepInChain = stepInChain;
  }

  return Object.freeze({
    entries: Object.freeze(entries),
    returnedCount,
    gapCount,
    repeatedEdgeCount,
  });
}

function renderHistoryRow(item: RevertedHistoryItem): ViewNode {
  const identity = displayIdentity(item);
  const children: ViewNode[] = [
    el("h3", {}, `Notice ${item.index + 1} (${item.kind}): ${identity}`),
    el("p", {}, safeText(item.notice.text)),
    el(
      "p",
      {},
      "Full versions: ",
      el("code", {}, item.previousVersion),
      " to ",
      el("code", {}, item.currentVersion),
      ".",
    ),
  ];

  if (item.changesUrl !== null) {
    children.push(
      el(
        "p",
        {},
        el(
          "a",
          {
            href: item.changesUrl,
            "aria-label": `Compare ${identity} from ${item.previousVersion} to ${item.currentVersion}`,
          },
          "Compare versions",
        ),
      ),
    );
  }

  children.push(el("p", {}, el("strong", {}, "History: "), item.historyNote));

  return el("li", {}, ...children);
}

/**
 * Render read-only version return history beside every existing notice.
 * Returns null when no notices are supplied.
 */
export function revertedVersionHistorySection(
  inputs: readonly NoticeHistoryInput[] | null | undefined,
  options: RevertedVersionHistoryOptions = {},
): ViewElement | null {
  const result = analyzeRevertedVersionHistory(inputs);
  if (result.entries.length === 0) return null;

  const title = safeText(options.title ?? "Version return history");
  return el(
    "section",
    {},
    el("h2", {}, title),
    el("ol", {}, ...result.entries.map((item) => renderHistoryRow(item))),
  );
}

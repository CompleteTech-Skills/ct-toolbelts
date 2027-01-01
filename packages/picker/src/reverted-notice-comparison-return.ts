/** Connect chronological version history to the unread comparison return flow. */

import {
  analyzeRevertedVersionHistory,
  type NoticeHistoryInput,
  type RevertedHistoryItem,
} from "./notice-reverted-version-history.ts";
import {
  refreshNoticeUnreadChanges,
  type NoticeUnreadChangeInput,
  type NoticeUnreadChangeReturnState,
  type ResolvedUnreadChange,
} from "./notice-unread-change-return.ts";

function historyItemKey(item: RevertedHistoryItem): string {
  return item.kind === "skill"
    ? JSON.stringify([
        "skill",
        normalizeRepository(item.repository),
        item.folder,
        item.name,
      ])
    : JSON.stringify(["tool", item.server, item.name]);
}

function unreadHistoryKey(entry: ResolvedUnreadChange): string {
  return entry.kind === "skill"
    ? JSON.stringify([
        "skill",
        normalizeRepository(entry.repository),
        entry.folder,
        entry.name,
      ])
    : JSON.stringify(["tool", entry.server, entry.name]);
}

function normalizeRepository(repository: string | null): string | null {
  if (repository === null) return null;
  const withoutPrefix = repository.replace(/^github\.com\//i, "");
  return withoutPrefix.toLowerCase();
}

function historyMatchesViewed(
  item: RevertedHistoryItem,
  state: NoticeUnreadChangeReturnState,
): boolean {
  const viewed = state.viewed;
  return (
    viewed !== null &&
    item.kind === viewed.kind &&
    item.name === viewed.name &&
    normalizeRepository(item.repository) ===
      normalizeRepository(viewed.repository) &&
    item.folder === viewed.folder &&
    item.server === viewed.server &&
    item.previousVersion === viewed.previousVersion &&
    item.currentVersion === viewed.currentVersion
  );
}

function immediateTransitionMessage(
  entry: ResolvedUnreadChange,
  index: number,
  total: number,
): string {
  const identity =
    entry.kind === "skill"
      ? `${entry.name} (${entry.folder ?? ""}) in ${entry.repository ?? ""}`
      : `${entry.name} on server ${entry.server ?? ""}`;
  return `The unread update for ${identity} now returns from ${entry.previousVersion} to ${entry.currentVersion}. Its comparison is at position ${index + 1} of ${total}.`;
}

/**
 * Refresh unread warnings using their chronological history. A repeated edge
 * is a new unread occurrence even when its version pair appeared earlier.
 */
export function refreshRevertedNoticeComparisonReturn(
  state: NoticeUnreadChangeReturnState,
  nextEntries: readonly NoticeUnreadChangeInput[],
  history: readonly NoticeHistoryInput[],
): NoticeUnreadChangeReturnState {
  const result = refreshNoticeUnreadChanges(state, nextEntries);
  if (state.mode !== "detail" || state.viewed === null) return result;
  const viewed = state.viewed;
  const historyLengthAtOpen = viewed.historyLengthAtOpen;
  if (historyLengthAtOpen === null) return result;

  const analyzed = analyzeRevertedVersionHistory(history);
  const latest = [...analyzed.entries]
    .reverse()
    .find(
      (item) =>
        historyMatchesViewed(item, state) && item.index >= historyLengthAtOpen,
    );
  if (latest?.repeatedEdge !== true) return result;

  const replacementIndex = result.entries.findIndex(
    (entry) =>
      unreadHistoryKey(entry) === historyItemKey(latest) &&
      entry.previousVersion === latest.previousVersion &&
      entry.currentVersion === latest.currentVersion,
  );
  if (replacementIndex === -1) return result;

  return Object.freeze({
    ...result,
    mode: "overview" as const,
    lastOutcome: "superseded" as const,
    activeIndex: null,
    replacementIndex,
    message: immediateTransitionMessage(
      result.entries[replacementIndex]!,
      replacementIndex,
      result.entries.length,
    ),
  });
}

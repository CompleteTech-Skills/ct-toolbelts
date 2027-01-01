/** Read-only history view for supplied skill update comparisons. */

import type { UpdateNotice } from "../../core/src/update-notice.ts";
import { el, type ViewElement, type ViewNode } from "./picker-view.ts";

export type NoticeRevisionChainInput = {
  readonly notice: UpdateNotice;
  readonly repository: string;
  readonly folder: string;
  readonly operation?: string;
};

export type NoticeRevisionChainEntry = {
  readonly index: number;
  readonly notice: UpdateNotice;
  readonly repository: string;
  readonly folder: string;
  readonly operation: string;
  readonly previousVersion: string;
  readonly currentVersion: string;
  readonly changesUrl: string | null;
  readonly hasGapBefore: boolean;
  readonly missingFromVersion: string | null;
  readonly startsAtVersion: string | null;
  readonly isRollback: boolean;
};

export type NoticeRevisionChainBreaksResult = {
  readonly entries: readonly NoticeRevisionChainEntry[];
  readonly gapCount: number;
};

type ChainState = {
  lastCurrentVersion: string;
  readonly seenVersions: Set<string>;
};

function scopeKey(input: NoticeRevisionChainInput): string {
  return JSON.stringify([
    input.repository,
    input.folder,
    input.operation ?? "",
  ]);
}

/**
 * Preserve every supplied skill notice and identify transitions that are not
 * evidenced by adjacent comparisons for the same repository, folder, and
 * operation. No comparison URL is constructed or inferred.
 */
export function analyzeNoticeRevisionChainBreaks(
  inputs: readonly NoticeRevisionChainInput[] | null | undefined,
): NoticeRevisionChainBreaksResult {
  const states = new Map<string, ChainState>();
  const entries: NoticeRevisionChainEntry[] = [];
  let gapCount = 0;

  for (const input of inputs ?? []) {
    if (
      input.notice.kind !== "skill" ||
      input.repository.trim().length === 0 ||
      input.folder.trim().length === 0
    ) {
      continue;
    }

    const key = scopeKey(input);
    let state = states.get(key);
    let hasGapBefore = false;
    let missingFromVersion: string | null = null;
    let startsAtVersion: string | null = null;
    let isRollback = false;

    if (state === undefined) {
      state = {
        lastCurrentVersion: input.notice.currentVersion,
        seenVersions: new Set([
          input.notice.previousVersion,
          input.notice.currentVersion,
        ]),
      };
      states.set(key, state);
    } else {
      if (state.lastCurrentVersion !== input.notice.previousVersion) {
        hasGapBefore = true;
        missingFromVersion = state.lastCurrentVersion;
        startsAtVersion = input.notice.previousVersion;
        gapCount += 1;
        state.seenVersions.clear();
      }
      isRollback =
        !hasGapBefore && state.seenVersions.has(input.notice.currentVersion);
      state.lastCurrentVersion = input.notice.currentVersion;
      state.seenVersions.add(input.notice.previousVersion);
      state.seenVersions.add(input.notice.currentVersion);
    }

    entries.push(
      Object.freeze({
        index: entries.length,
        notice: input.notice,
        repository: input.repository,
        folder: input.folder,
        operation: input.operation ?? "unspecified",
        previousVersion: input.notice.previousVersion,
        currentVersion: input.notice.currentVersion,
        changesUrl: input.notice.changesUrl,
        hasGapBefore,
        missingFromVersion,
        startsAtVersion,
        isRollback,
      }),
    );
  }

  return Object.freeze({ entries: Object.freeze(entries), gapCount });
}

function renderEntry(entry: NoticeRevisionChainEntry): ViewNode {
  const children: ViewNode[] = [
    el("h3", {}, `Notice ${entry.index + 1}: ${entry.notice.name}`),
    el(
      "p",
      {},
      "Repository: ",
      el("code", {}, entry.repository),
      "; folder: ",
      el("code", {}, entry.folder),
      "; operation: ",
      el("code", {}, entry.operation),
      ".",
    ),
    el(
      "p",
      {},
      "Full versions: ",
      el("code", {}, entry.previousVersion),
      " to ",
      el("code", {}, entry.currentVersion),
      ".",
    ),
  ];

  if (entry.hasGapBefore) {
    children.push(
      el(
        "p",
        {},
        el("strong", {}, "Missing transition evidence: "),
        "the earlier notice ended at ",
        el("code", {}, entry.missingFromVersion ?? ""),
        " and this notice starts at ",
        el("code", {}, entry.startsAtVersion ?? ""),
        ". No comparison for the intervening transition is available.",
      ),
    );
  } else if (entry.isRollback) {
    children.push(el("p", {}, "This notice returns to an earlier version."));
  }

  if (entry.changesUrl !== null) {
    children.push(
      el(
        "p",
        {},
        el("a", { href: entry.changesUrl }, "Compare supplied versions"),
      ),
    );
  }
  return el("li", {}, ...children);
}

/** Render supplied comparisons and explicit evidence gaps as a read-only section. */
export function noticeRevisionChainBreaksSection(
  inputs: readonly NoticeRevisionChainInput[] | null | undefined,
  title = "Skill revision history",
): ViewElement | null {
  const result = analyzeNoticeRevisionChainBreaks(inputs);
  if (result.entries.length === 0) return null;

  return el(
    "section",
    {},
    el("h2", {}, title),
    el("ol", {}, ...result.entries.map(renderEntry)),
  );
}

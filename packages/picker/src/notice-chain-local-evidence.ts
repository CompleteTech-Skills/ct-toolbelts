/** Read-only revision chain view enriched with already-cached skill folder comparisons. */

import type { UpdateNotice } from "../../core/src/update-notice.ts";
import {
  buildNoticeFolderChangeEvidence,
  noticeFolderChangeEvidenceView,
  type CompareCachedSkillFolderRevisionsFn,
} from "./notice-folder-change-evidence.ts";
import {
  analyzeNoticeRevisionChainBreaks,
  type NoticeRevisionChainInput,
} from "./notice-revision-chain-breaks.ts";
import { analyzeRevertedVersionHistory } from "./notice-reverted-version-history.ts";
import { el, type ViewElement, type ViewNode } from "./picker-view.ts";

export type NoticeChainLocalEvidenceInput = {
  readonly inputs: readonly NoticeRevisionChainInput[] | null | undefined;
  readonly cacheRoot: string;
  readonly compareRevisions?: CompareCachedSkillFolderRevisionsFn;
  readonly title?: string;
};

/**
 * Show supplied skill revision steps and cached folder evidence together.
 * Reads only the local cache and never follows supplied comparison links or
 * changes approval outcomes.
 */
export async function renderNoticeChainLocalEvidenceSection(
  input: NoticeChainLocalEvidenceInput,
): Promise<ViewElement | null> {
  const source = input.inputs ?? [];
  const chains = analyzeNoticeRevisionChainBreaks(source);
  if (chains.entries.length === 0) return null;

  const history = analyzeRevertedVersionHistory(
    chains.entries.map(({ notice, repository, folder, operation }) => ({
      notice,
      repository,
      folder,
      operation,
    })),
  );
  const historyByIndex = new Map(
    history.entries.map((entry) => [entry.index, entry]),
  );
  const stepByScope = new Map<string, number>();
  const rows: ViewNode[] = [];

  for (let index = 0; index < chains.entries.length; index += 1) {
    const entry = chains.entries[index]!;
    const key = JSON.stringify([
      entry.repository,
      entry.folder,
      entry.operation,
    ]);
    const step = entry.hasGapBefore ? 1 : (stepByScope.get(key) ?? 0) + 1;
    stepByScope.set(key, step);
    const parts: ViewNode[] = [
      el("h3", {}, `Step ${step}: ${entry.notice.name}`),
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
        "Old pin: ",
        el("code", {}, entry.previousVersion),
        "; new pin: ",
        el("code", {}, entry.currentVersion),
        ".",
      ),
      el("p", {}, entry.notice.text),
    ];

    if (entry.hasGapBefore) {
      parts.push(
        el(
          "p",
          {},
          el("strong", {}, "Missing transition evidence: "),
          "the prior supplied notice ended at ",
          el("code", {}, entry.missingFromVersion ?? ""),
          " and this one starts at ",
          el("code", {}, entry.startsAtVersion ?? ""),
          ". The intervening transition is unknown.",
        ),
      );
    }

    const historyItem = historyByIndex.get(index);
    if (historyItem?.status === "returned-to-earlier-version") {
      parts.push(
        el(
          "p",
          {},
          "This step returns to an earlier version. Matching starting and ending pins can conceal intervening edits that were later reverted.",
        ),
      );
    }

    const evidence = await buildNoticeFolderChangeEvidence({
      notice: entry.notice as UpdateNotice,
      repository: entry.repository,
      folder: entry.folder,
      cacheRoot: input.cacheRoot,
      compareRevisions: input.compareRevisions,
    });
    parts.push(noticeFolderChangeEvidenceView(evidence));
    rows.push(el("li", {}, ...parts));
  }

  return el(
    "section",
    {},
    el(
      "h2",
      {},
      input.title ?? "Skill revision chain and local folder evidence",
    ),
    el("ol", {}, ...rows),
  );
}

/** Read-only folder scope summaries for supplied soft-warning evidence. */

import type { NoticeFolderChangeEvidence } from "./notice-folder-change-evidence.ts";
import { el, type ViewElement, type ViewNode } from "./picker-view.ts";

type ComparisonGroup = {
  readonly changesUrl: string | null;
  readonly evidence: NoticeFolderChangeEvidence[];
};

function folderStatus(evidence: NoticeFolderChangeEvidence): string {
  if (evidence.status === "changed") {
    return "Folder has confirmed cached changes.";
  }
  if (evidence.status === "unchanged") {
    return "No changes in the cached folder snapshots.";
  }
  return "Cached folder evidence is unavailable.";
}

function folderLabel(folder: string): string {
  return folder === "." ? "Root folder (.)" : folder;
}

function comparisonGroupKey(
  evidence: NoticeFolderChangeEvidence,
  index: number,
): string {
  return evidence.changesUrl ?? `no-comparison-link:${index}`;
}

/**
 * Render per-warning cached folder evidence and summarize how many distinct
 * folders each supplied repository comparison link covers. Duplicate notices
 * remain separate rows because each row represents an operation.
 */
export function noticeFolderChangeScopeSection(
  evidence: readonly NoticeFolderChangeEvidence[] | null | undefined,
): ViewElement | null {
  if (evidence === null || evidence === undefined || evidence.length === 0) {
    return null;
  }

  const groups = new Map<string, ComparisonGroup>();
  evidence.forEach((item, index) => {
    const key = comparisonGroupKey(item, index);
    let group = groups.get(key);
    if (group === undefined) {
      group = {
        changesUrl: item.changesUrl,
        evidence: [],
      };
      groups.set(key, group);
    }
    group.evidence.push(item);
  });

  const sections: ViewNode[] = [...groups.values()].map((group, index) => {
    const distinctFolders = new Set(group.evidence.map((item) => item.folder));
    const link =
      group.changesUrl === null
        ? el("p", {}, "No repository comparison link is available.")
        : el(
            "p",
            {},
            el("a", { href: group.changesUrl }, "Open repository comparison"),
            " This comparison covers the entire revision range shown for each warning below.",
          );
    const warningRows = group.evidence.map((item) =>
      el(
        "li",
        {},
        el("h4", {}, `skill: ${item.name}`),
        el("p", {}, "Folder: ", el("code", {}, folderLabel(item.folder)), "."),
        el(
          "p",
          {},
          "Previous version: ",
          el("code", {}, item.previousVersion),
          "; current version: ",
          el("code", {}, item.currentVersion),
          ".",
        ),
        el("p", {}, folderStatus(item)),
        el("p", {}, item.warningText),
      ),
    );

    return el(
      "section",
      { id: `folder-comparison-${index}` },
      el("h3", {}, `Comparison ${index + 1}`),
      el(
        "p",
        {},
        `This comparison covers ${distinctFolders.size} distinct ${distinctFolders.size === 1 ? "folder" : "folders"} across ${group.evidence.length} ${group.evidence.length === 1 ? "warning" : "warnings"} in this comparison.`,
      ),
      link,
      el("ul", {}, ...warningRows),
    );
  });

  return el(
    "section",
    { "aria-label": "Update notice folder scope" },
    el("h2", {}, "Folder scope for update comparisons"),
    el(
      "p",
      {},
      "Cached folder results describe only the listed folders; an unchanged folder does not grant permission or change an approval.",
    ),
    ...sections,
  );
}

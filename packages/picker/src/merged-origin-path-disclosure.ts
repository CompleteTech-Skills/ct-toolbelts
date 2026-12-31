import type {
  MergeableListing,
  MergedListing,
} from "../../core/src/merge-listings.ts";
import {
  resolveMergedSkillOrigin,
  type MergedSkillOrigin,
} from "../../core/src/merged-skill-origin.ts";
import { el, type ViewNode } from "./picker-view.ts";

type UnresolvedReason = Extract<
  MergedSkillOrigin,
  { status: "unresolved" }
>["reason"];

type DisclosedEntry = {
  id: string;
  name: string;
  foundOn: string[];
  origin: MergedSkillOrigin;
  knownRepo: string | null;
};

type RepositoryGroup = {
  repo: string;
  entries: DisclosedEntry[];
};

const UNRESOLVED_REASON_LABELS: Record<UnresolvedReason, string> = {
  "no-original-repository": "Original repository unknown",
  "multiple-repositories": "Multiple original repositories",
  "no-explicit-folder": "Original folder unknown",
  "multiple-folders": "Multiple original folders",
  "unresolved-branch-path": "Original folder unresolved from branch path",
};

function plain(value: string): string {
  return value.replace(/[\r\n\t]+/g, " ").trim();
}

function formatFolder(path: string): string {
  const safePath = plain(path);
  return safePath === "." ? ". (repository root)" : safePath;
}

function formatFoundOn(foundOn: readonly string[]): string {
  const sites = foundOn.map(plain).filter((site) => site !== "");
  return sites.length > 0 ? sites.join(", ") : "none";
}

function toDisclosedEntry<L extends MergeableListing>(
  result: MergedListing<L>,
): DisclosedEntry {
  const origin = resolveMergedSkillOrigin(result);
  const knownRepo =
    origin.status === "resolved"
      ? origin.repo
      : origin.reason === "no-original-repository" ||
          origin.reason === "multiple-repositories"
        ? null
        : (result.origin?.repo ?? null);

  return {
    id: result.id,
    name: result.name,
    foundOn: [...origin.foundOn],
    origin,
    knownRepo,
  };
}

function groupEntries<L extends MergeableListing>(
  results: readonly MergedListing<L>[],
): { resolvedGroups: RepositoryGroup[]; unresolved: DisclosedEntry[] } {
  const groupMap = new Map<string, RepositoryGroup>();
  const unresolved: DisclosedEntry[] = [];

  for (const result of results) {
    const entry = toDisclosedEntry(result);
    if (entry.origin.status === "resolved") {
      const repo = entry.origin.repo;
      let group = groupMap.get(repo);
      if (group === undefined) {
        group = { repo, entries: [] };
        groupMap.set(repo, group);
      }
      group.entries.push(entry);
    } else {
      unresolved.push(entry);
    }
  }

  return {
    resolvedGroups: [...groupMap.values()],
    unresolved,
  };
}

function unresolvedLabel(reason: UnresolvedReason): string {
  return `Origin unresolved: ${UNRESOLVED_REASON_LABELS[reason]}`;
}

/**
 * Build a read-only picker section from mergeListings results showing each
 * choice's original repository and folder beside its listing sources.
 * Sibling paths from the same repository share one repository heading while
 * keeping each result's separate identity and foundOn list.
 */
export function mergedOriginPathDisclosure<L extends MergeableListing>(
  results: readonly MergedListing<L>[],
): ViewNode {
  const { resolvedGroups, unresolved } = groupEntries(results);
  const children: ViewNode[] = [el("h3", {}, "Original repository and folder")];

  if (resolvedGroups.length === 0 && unresolved.length === 0) {
    children.push(el("p", {}, "No merged skill results."));
    return el(
      "section",
      { "aria-label": "Original repository and folder" },
      ...children,
    );
  }

  for (const group of resolvedGroups) {
    children.push(
      el(
        "section",
        { "aria-label": `Repository ${plain(group.repo)}` },
        el("h4", {}, `Repository: ${plain(group.repo)}`),
        el(
          "ul",
          {},
          ...group.entries.map((entry) => {
            if (entry.origin.status !== "resolved") {
              throw new Error("Expected resolved origin inside repo group");
            }
            return el(
              "li",
              {
                "data-result-id": entry.id,
                "data-origin-status": "resolved",
              },
              el("strong", {}, plain(entry.name)),
              ` (id: ${plain(entry.id)})`,
              ` — Folder: ${formatFolder(entry.origin.path)}`,
              ` — Found on: ${formatFoundOn(entry.foundOn)}`,
            );
          }),
        ),
      ),
    );
  }

  if (unresolved.length > 0) {
    children.push(
      el(
        "section",
        { "aria-label": "Unresolved origins" },
        el("h4", {}, "Unresolved origins"),
        el(
          "ul",
          {},
          ...unresolved.map((entry) => {
            if (entry.origin.status !== "unresolved") {
              throw new Error("Expected unresolved origin");
            }
            const repoNote =
              entry.knownRepo !== null
                ? ` — Repository: ${plain(entry.knownRepo)}`
                : "";
            return el(
              "li",
              {
                "data-result-id": entry.id,
                "data-origin-status": "unresolved",
              },
              el("strong", {}, plain(entry.name)),
              ` (id: ${plain(entry.id)})`,
              repoNote,
              ` — ${unresolvedLabel(entry.origin.reason)}`,
              ` — Found on: ${formatFoundOn(entry.foundOn)}`,
            );
          }),
        ),
      ),
    );
  }

  return el(
    "section",
    { "aria-label": "Original repository and folder" },
    ...children,
  );
}

/**
 * Render the same origin and folder disclosure as plain text without HTML tags
 * or listing addresses presented as folders.
 */
export function renderMergedOriginPathDisclosureText<
  L extends MergeableListing,
>(results: readonly MergedListing<L>[]): string {
  const { resolvedGroups, unresolved } = groupEntries(results);
  const lines: string[] = ["Original repository and folder"];

  if (resolvedGroups.length === 0 && unresolved.length === 0) {
    lines.push("No merged skill results.");
    return lines.join("\n");
  }

  for (const group of resolvedGroups) {
    lines.push(`Repository: ${plain(group.repo)}`);
    for (const entry of group.entries) {
      if (entry.origin.status !== "resolved") {
        throw new Error("Expected resolved origin inside repo group");
      }
      lines.push(
        `- ${plain(entry.name)} (id: ${plain(entry.id)}) | Folder: ${formatFolder(entry.origin.path)} | Found on: ${formatFoundOn(entry.foundOn)}`,
      );
    }
  }

  if (unresolved.length > 0) {
    lines.push("Unresolved origins");
    for (const entry of unresolved) {
      if (entry.origin.status !== "unresolved") {
        throw new Error("Expected unresolved origin");
      }
      const repoPart =
        entry.knownRepo !== null
          ? ` | Repository: ${plain(entry.knownRepo)}`
          : "";
      lines.push(
        `- ${plain(entry.name)} (id: ${plain(entry.id)})${repoPart} | ${unresolvedLabel(entry.origin.reason)} | Found on: ${formatFoundOn(entry.foundOn)}`,
      );
    }
  }

  return lines.join("\n");
}

import type {
  MergeableListing,
  MergedListing,
} from "../../core/src/merge-listings.ts";
import { el, type ViewNode } from "./picker-view.ts";

type Witness = { key: string; source: string };
type Candidate<L extends MergeableListing> = {
  result: MergedListing<L>;
  sites: string[];
  ambiguous: boolean;
};

function clean(value: string): string {
  return value.replace(/[\r\n\t]+/g, " ").trim();
}

function witnessKey(listing: MergeableListing): string {
  // These fields survive enrichment with repository coordinates. Content and
  // display names intentionally do not identify a listing.
  return JSON.stringify([listing.source, listing.listingUrl]);
}

function witnesses<L extends MergeableListing>(
  original: MergedListing<L>,
): Witness[] {
  return original.listings.map((listing) => ({
    key: witnessKey(listing),
    source: listing.source,
  }));
}

function candidates<L extends MergeableListing>(
  original: MergedListing<L>,
  fresh: readonly MergedListing<L>[],
): { entries: Candidate<L>[]; disappeared: Witness[] } {
  const oldWitnesses = witnesses(original);
  const matches = fresh.map((result) => ({
    result,
    keys: new Set(result.listings.map(witnessKey)),
  }));
  const resultIndexesByWitness = new Map<string, number[]>();
  for (const [index, match] of matches.entries()) {
    for (const key of match.keys) {
      const indexes = resultIndexesByWitness.get(key) ?? [];
      indexes.push(index);
      resultIndexesByWitness.set(key, indexes);
    }
  }
  const entries = matches.flatMap((match, index) => {
    const found = oldWitnesses.filter((item) => match.keys.has(item.key));
    if (found.length === 0) return [];
    const sites = [...new Set(found.map((item) => item.source))].sort();
    const ambiguous = found.some(
      (item) => (resultIndexesByWitness.get(item.key)?.length ?? 0) > 1,
    );
    return [{ result: match.result, sites, ambiguous }];
  });
  const disappeared = oldWitnesses.filter(
    (item) => (resultIndexesByWitness.get(item.key)?.length ?? 0) === 0,
  );
  return { entries, disappeared };
}

function candidateLabel<L extends MergeableListing>(
  entry: Candidate<L>,
): string {
  const result = entry.result;
  const repo = result.origin?.repo ?? "repository unresolved";
  const folder = result.origin?.path ?? "folder unresolved";
  return `${clean(result.name)}; ${repo}; ${folder}; original sites ${entry.sites.join(", ")}; result ${result.id}`;
}

function formatCandidate<L extends MergeableListing>(
  entry: Candidate<L>,
): string {
  const result = entry.result;
  const origin = result.origin;
  const location =
    origin === null
      ? "Repository and folder unresolved"
      : `Repository: ${clean(origin.repo)}; Folder: ${clean(origin.path ?? "unresolved")}`;
  return `${clean(result.name)} (id: ${clean(result.id)}) — ${location} — Original sites: ${entry.sites.map(clean).join(", ")}${entry.ambiguous ? " — Ambiguous witness match" : ""}`;
}

/** Explain how one prior merged result maps to a fresh merge, without choosing. */
export function mergeResultSplitNavigation<L extends MergeableListing>(
  original: MergedListing<L>,
  fresh: readonly MergedListing<L>[],
): ViewNode {
  const { entries, disappeared } = candidates(original, fresh);
  const children: ViewNode[] = [
    el("h3", {}, "Updated repository and folder matches"),
    el("p", {}, "This explanation is read only. Choose a result separately."),
  ];
  if (entries.length === 0) {
    children.push(
      el("p", {}, "No original listing witnesses remain in the fresh results."),
    );
  } else {
    children.push(
      el(
        "p",
        {},
        `${entries.length} ${entries.length === 1 ? "result" : "results"} matched by preserved listing witnesses.`,
      ),
    );
    children.push(
      el(
        "ul",
        {},
        ...entries.map((entry) =>
          el(
            "li",
            {
              "aria-label": candidateLabel(entry),
              "data-result-id": entry.result.id,
            },
            formatCandidate(entry),
          ),
        ),
      ),
    );
  }
  if (disappeared.length > 0) {
    children.push(el("h4", {}, "Disappeared listing witnesses"));
    children.push(
      el(
        "ul",
        {},
        ...disappeared.map((item) =>
          el(
            "li",
            {},
            `Site: ${clean(item.source)} (listing no longer present)`,
          ),
        ),
      ),
    );
  }
  if (entries.some((entry) => entry.ambiguous)) {
    children.push(
      el(
        "p",
        { role: "note" },
        "Ambiguous matches are flagged because a preserved listing witness appears in more than one fresh result.",
      ),
    );
  }
  return el(
    "section",
    { "aria-label": "Explanation of refreshed merged results" },
    ...children,
  );
}

/** Render the picker explanation as plain text. */
export function renderMergeResultSplitNavigationText<
  L extends MergeableListing,
>(original: MergedListing<L>, fresh: readonly MergedListing<L>[]): string {
  const { entries, disappeared } = candidates(original, fresh);
  const lines = [
    "Updated repository and folder matches",
    "This explanation is read only. Choose a result separately.",
  ];
  if (entries.length === 0)
    lines.push("No original listing witnesses remain in the fresh results.");
  else {
    lines.push(
      `${entries.length} ${entries.length === 1 ? "result" : "results"} matched by preserved listing witnesses.`,
    );
    lines.push(...entries.map((entry) => `- ${formatCandidate(entry)}`));
  }
  if (disappeared.length > 0) {
    lines.push("Disappeared listing witnesses");
    lines.push(
      ...disappeared.map(
        (item) => `- Site: ${clean(item.source)} (listing no longer present)`,
      ),
    );
  }
  return lines.join("\n");
}

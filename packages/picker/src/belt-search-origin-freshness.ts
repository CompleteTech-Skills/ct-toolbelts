import type { BeltMatch } from "../../core/src/belt-search.ts";
import type {
  BeltDiscoveryResult,
  PublicDataFreshness,
} from "../../core/src/offline-belt-discovery.ts";
import { el, type ViewElement } from "./picker-view.ts";

const publicList = {
  download: "Downloaded public list",
  saved: "Cached public list",
  stale: "Stale cached public list",
  unavailable: "Public list is unavailable",
};

function publicSummary(data: PublicDataFreshness, hasMatches: boolean): string {
  const source = publicList[data.status] + ".";
  if (data.status === "unavailable") return source;

  const lines = [source];

  if (data.status === "stale") lines.push("The refresh failed.");
  const fetchedAt = Date.parse(data.fetchedAt);
  lines.push(
    Number.isFinite(fetchedAt)
      ? `Last retrieved ${new Date(fetchedAt).toISOString()}.`
      : "Retrieval date unknown.",
  );
  if (data.skipped > 0) {
    lines.push(
      `${data.skipped} public ${data.skipped === 1 ? "entry was" : "entries were"} skipped.`,
    );
  }
  if (!hasMatches) lines.push("No public matches in this list.");
  return lines.join(" ");
}

function matchTable(
  matches: readonly BeltMatch[],
  status: PublicDataFreshness["status"],
): ViewElement {
  // A saved index is still a public source, even for a personal namesake.
  const sources = {
    saved: "Saved belt, available directly from your personal library",
    imported: "Imported belt, available directly from your personal library",
    public: publicList[status],
  };
  const columns = [
    "Belt",
    "Source",
    "Coverage",
    "Matched tasks",
    "Missing tasks",
  ];
  const headers = columns.map((label) => el("th", { scope: "col" }, label));
  const rows = matches.map(({ candidate, covers, matched, missing }) =>
    el(
      "tr",
      {},
      el("th", { scope: "row" }, candidate.entry.name),
      el("td", {}, sources[candidate.source]),
      el("td", {}, covers ? "Full match" : "Partial match"),
      el("td", {}, matched.join(", ")),
      el("td", {}, missing.length ? missing.join(", ") : "None"),
    ),
  );
  return el(
    "table",
    {},
    el("thead", {}, el("tr", {}, ...headers)),
    el("tbody", {}, ...rows),
  );
}

/** Describe the discovery snapshot in rank order without looking up belts again. */
export function beltSearchOriginFreshnessView({
  matches,
  publicData,
  next,
}: Readonly<BeltDiscoveryResult>): ViewElement {
  const hasPublicMatches = matches.some(
    (match) => match.candidate.source === "public",
  );
  const heading = "Belt sources and task coverage";
  return el(
    "section",
    { "aria-label": heading },
    el("h2", {}, heading),
    el("p", {}, publicSummary(publicData, hasPublicMatches)),
    next === "single-items"
      ? el("p", {}, "No local matches found. Try single items next.")
      : matchTable(matches, publicData.status),
  );
}

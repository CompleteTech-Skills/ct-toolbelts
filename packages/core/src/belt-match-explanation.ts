import type { BeltDiscoveryResult } from "./offline-belt-discovery.ts";

export type FormattedBeltMatchExplanation = {
  offers: string[];
  availabilityNote: string;
};

function sourceLabel(source: "saved" | "imported" | "public"): string {
  switch (source) {
    case "saved":
      return "Saved";
    case "imported":
      return "Imported";
    case "public":
      return "Public";
  }
}

function formatOffer(match: BeltDiscoveryResult["matches"][number]): string {
  const label = `${sourceLabel(match.candidate.source)} belt "${match.candidate.entry.name}"`;
  if (match.covers) {
    return `${label} covers the job; matched: ${match.matched.join(", ")}.`;
  }
  return `${label} is a partial match; matched: ${match.matched.join(", ")}; missing: ${match.missing.join(", ")}.`;
}

function formatAvailability(result: BeltDiscoveryResult): string {
  const publicData = result.publicData;
  const freshness =
    publicData.status === "unavailable"
      ? "unavailable"
      : `${publicData.status} (last fetched ${publicData.fetchedAt})`;
  return `Public belt data: ${freshness}; unreadable personal belt records: ${result.unreadable.length}.`;
}

/** Format existing discovery results without searching, ranking, or resolving belts. */
export function formatBeltMatchExplanation(
  result: BeltDiscoveryResult,
): FormattedBeltMatchExplanation {
  const offers = result.matches.map(formatOffer);
  if (offers.length === 0 && result.next === "single-items") {
    offers.push("No matching belts; continue with single items.");
  }
  return { offers, availabilityNote: formatAvailability(result) };
}

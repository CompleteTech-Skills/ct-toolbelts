import type { ScanEvidence } from "./approval-decisions.ts";

export type SiteScoreInput = {
  source: string;
  listingUrl: string;
  scores: readonly { label: string; value: number | string; max?: number }[];
};

export type SiteScoreLine = {
  site: string;
  label: string;
  shown: string;
  tone: "plain" | "warning";
  text: string;
  url?: string;
};

export type SiteScoreView = { lines: SiteScoreLine[]; pauses: boolean };
export type PoorScoreLimits = {
  poorGrades: readonly string[];
  poorBelow: number;
};

export const DEFAULT_POOR_SCORES: PoorScoreLimits = {
  poorGrades: ["D", "E", "F"],
  poorBelow: 50,
};

function siteName(source: string): string {
  if (source === "skills-directory") return "Skills Directory";
  return source;
}

function shownValue(
  source: string,
  value: number | string,
  max: number | undefined,
): string | undefined {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return undefined;
    return max === undefined ? String(value) : `${value} of ${max}`;
  }
  if (typeof value !== "string") return undefined;
  if (source === "skills-directory" && /^[A-F]$/i.test(value)) {
    return value.toUpperCase();
  }
  return value;
}

/** Present published site scores without changing local scan evidence. */
export function siteScoreView(
  listings: readonly SiteScoreInput[],
  localScan: ScanEvidence,
  limits: PoorScoreLimits = DEFAULT_POOR_SCORES,
): SiteScoreView {
  const lines: SiteScoreLine[] = [];
  const pauses = localScan === "failed";

  for (const listing of listings) {
    const site = siteName(listing.source);
    for (const score of listing.scores) {
      const lowerLabel = score.label.toLowerCase();
      if (
        listing.source === "skills-directory" &&
        (lowerLabel.includes("security") || lowerLabel.includes("grade"))
      ) {
        const text =
          lowerLabel.includes("security") && lowerLabel.includes("score")
            ? "See the security score on Skills Directory"
            : "See the grade on Skills Directory";
        lines.push({
          site,
          label: score.label,
          shown: text,
          tone: "plain",
          text,
          url: listing.listingUrl,
        });
        continue;
      }

      const shown = shownValue(listing.source, score.value, score.max);
      if (shown === undefined) continue;

      if (listing.source === "skills-directory" && /^[A-F]$/i.test(shown)) {
        const text = "See the grade on Skills Directory";
        lines.push({
          site,
          label: score.label,
          shown: text,
          tone: "plain",
          text,
          url: listing.listingUrl,
        });
        continue;
      }

      const isGrade =
        /^[A-F]$/i.test(shown) &&
        (lowerLabel.includes("security") || lowerLabel.includes("grade"));

      const isAgentSecurityNumber =
        listing.source === "agentskill.sh" &&
        typeof score.value === "number" &&
        score.label.toLowerCase().includes("security");
      const isSecurity = isGrade || isAgentSecurityNumber;

      if (
        isAgentSecurityNumber &&
        (score.value as number) >= 0 &&
        (score.value as number) <= 100
      ) {
        // Valid security score; its published value remains numeric.
      } else if (isAgentSecurityNumber) {
        continue;
      }

      const poor =
        (isGrade &&
          limits.poorGrades.some(
            (grade) => grade.toUpperCase() === shown.toUpperCase(),
          )) ||
        (isAgentSecurityNumber && (score.value as number) < limits.poorBelow);
      const tone = poor ? "warning" : "plain";
      const text = poor
        ? `${site} reports ${shown} for ${score.label}.${
            isGrade
              ? " This grade is not a guarantee that a skill is safe."
              : ""
          }`
        : `${site} reports ${shown} for ${score.label}.${
            pauses && isSecurity ? " This does not clear the local scan." : ""
          }`;
      lines.push({ site, label: score.label, shown, tone, text });
    }
  }

  return { lines, pauses };
}

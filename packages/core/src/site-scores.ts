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

/** Return undefined for unrelated metrics and "invalid" for scores outside the site's scale. */
export function classifyNumericSecurityScore(
  source: string,
  { label, value }: SiteScoreInput["scores"][number],
  poorBelow = DEFAULT_POOR_SCORES.poorBelow,
): SiteScoreLine["tone"] | "invalid" | undefined {
  if (
    source !== "agentskill.sh" ||
    typeof value !== "number" ||
    !label.toLowerCase().includes("security")
  ) {
    return undefined;
  }
  if (!Number.isFinite(value) || value < 0 || value > 100) return "invalid";
  return value < poorBelow ? "warning" : "plain";
}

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

      const numericScore = classifyNumericSecurityScore(
        listing.source,
        score,
        limits.poorBelow,
      );
      if (numericScore === "invalid") continue;
      const isSecurity = isGrade || numericScore !== undefined;

      const poor =
        (isGrade &&
          limits.poorGrades.some(
            (grade) => grade.toUpperCase() === shown.toUpperCase(),
          )) ||
        numericScore === "warning";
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

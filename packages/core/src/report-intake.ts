import { createHash } from "node:crypto";

export type PrivateReport = {
  id: string;
  text: string;
  suggestedKind?: unknown;
};

export type ReportKind =
  | "harmful-belt"
  | "tool-belts-flaw"
  | "other-skill-flaw"
  | "not-security"
  | "unsorted";

export type KnownBelt = {
  name: string;
  version: string;
  skills: readonly { name: string; repo: string; path: string }[];
};

export type ReportCase = {
  key: string;
  kind: ReportKind;
  belt: string | null;
  version: string | null;
  skill: { repo: string; path: string } | null;
  reportIds: string[];
  needsPerson: true;
};

export const RECEIPT_TEXT: string =
  "We received your private report. We do not promise a response time. A person reviews every report and makes the final decision.";

const NON_BELT_KINDS = new Set<ReportKind>([
  "tool-belts-flaw",
  "other-skill-flaw",
  "not-security",
  "unsorted",
]);

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isTokenChar(ch: string | undefined): boolean {
  if (ch === undefined) return false;
  return /^[a-z0-9_/-]$/i.test(ch);
}

function isBoundaryBefore(haystack: string, index: number): boolean {
  if (index === 0) return true;
  const previous = haystack[index - 1];
  if (isTokenChar(previous)) return false;
  if (previous === "." && isTokenChar(haystack[index - 2])) return false;
  return true;
}

function isBoundaryAfter(haystack: string, endIndex: number): boolean {
  if (endIndex >= haystack.length) return true;
  const next = haystack[endIndex];
  if (isTokenChar(next)) return false;
  if (next === "." && isTokenChar(haystack[endIndex + 1])) return false;
  if (next === "+" && isTokenChar(haystack[endIndex + 1])) return false;
  return true;
}

function containsWholeValue(lowerText: string, value: string): boolean {
  const needle = value.trim().toLowerCase();
  if (needle.length === 0) return false;

  let start = 0;
  while (start <= lowerText.length - needle.length) {
    const index = lowerText.indexOf(needle, start);
    if (index === -1) return false;
    const end = index + needle.length;
    if (isBoundaryBefore(lowerText, index) && isBoundaryAfter(lowerText, end)) {
      return true;
    }
    start = index + 1;
  }
  return false;
}

function skillTarget(skill: { repo: string; path: string }): string {
  const repo = skill.repo.trim();
  const path = skill.path.trim();
  if (repo.length === 0 || path.length === 0) return "";
  return `${repo}/${path}`;
}

function hashKey(parts: readonly string[]): string {
  return createHash("sha256")
    .update(JSON.stringify(parts), "utf8")
    .digest("hex");
}

function pickSuggestedKind(value: unknown): ReportKind {
  if (typeof value === "string" && NON_BELT_KINDS.has(value as ReportKind)) {
    return value as ReportKind;
  }
  return "unsorted";
}

function classifyReport(
  report: PrivateReport,
  beltsByName: Map<string, KnownBelt[]>,
): Omit<ReportCase, "key" | "reportIds"> {
  const lowerText = report.text.toLowerCase();

  const matchedBeltNames: string[] = [];
  for (const [lowerName, entries] of beltsByName) {
    const name = entries[0]?.name ?? "";
    if (name.trim().length > 0 && containsWholeValue(lowerText, lowerName)) {
      matchedBeltNames.push(lowerName);
    }
  }

  if (matchedBeltNames.length > 1) {
    return {
      kind: "unsorted",
      belt: null,
      version: null,
      skill: null,
      needsPerson: true,
    };
  }

  if (matchedBeltNames.length === 0) {
    return {
      kind: pickSuggestedKind(report.suggestedKind),
      belt: null,
      version: null,
      skill: null,
      needsPerson: true,
    };
  }

  const entries = beltsByName.get(matchedBeltNames[0])!;
  const beltName = entries[0].name;

  const matchedVersions = new Map<string, string>();
  for (const entry of entries) {
    const ver = entry.version.trim();
    if (ver.length > 0 && containsWholeValue(lowerText, ver)) {
      const lowerVer = ver.toLowerCase();
      if (!matchedVersions.has(lowerVer)) {
        matchedVersions.set(lowerVer, entry.version);
      }
    }
  }
  const version =
    matchedVersions.size === 1 ? [...matchedVersions.values()][0] : null;

  const candidateEntries =
    version === null
      ? entries
      : entries.filter(
          (entry) =>
            entry.version.trim().toLowerCase() === version.trim().toLowerCase(),
        );

  const matchedSkills = new Map<string, { repo: string; path: string }>();
  for (const entry of candidateEntries) {
    for (const s of entry.skills) {
      const target = skillTarget(s);
      if (target.length > 0 && containsWholeValue(lowerText, target)) {
        const lowerTarget = target.toLowerCase();
        if (!matchedSkills.has(lowerTarget)) {
          matchedSkills.set(lowerTarget, { repo: s.repo, path: s.path });
        }
      }
    }
  }
  const skill =
    matchedSkills.size === 1 ? [...matchedSkills.values()][0] : null;

  return {
    kind: "harmful-belt",
    belt: beltName,
    version,
    skill,
    needsPerson: true,
  };
}

/**
 * Sort private reports against known belts and join only reports that identify
 * the exact same non-null belt, version and skill. Report text is treated as
 * untrusted data and is never copied into case keys.
 */
export function sortReports(
  reports: readonly PrivateReport[],
  belts: readonly KnownBelt[],
): ReportCase[] {
  const beltsByName = new Map<string, KnownBelt[]>();
  const sortedBelts = [...belts].sort((a, b) =>
    compareText(a.name.toLowerCase(), b.name.toLowerCase()),
  );
  for (const belt of sortedBelts) {
    const lowerName = belt.name.trim().toLowerCase();
    if (lowerName.length === 0) continue;
    const list = beltsByName.get(lowerName);
    if (list) {
      list.push(belt);
    } else {
      beltsByName.set(lowerName, [belt]);
    }
  }

  const uniqueReports = new Map<string, PrivateReport>();
  const sortedReports = [...reports].sort((a, b) => compareText(a.id, b.id));
  for (const report of sortedReports) {
    if (!uniqueReports.has(report.id)) {
      uniqueReports.set(report.id, report);
    }
  }

  const cases = new Map<string, ReportCase>();
  for (const report of uniqueReports.values()) {
    const classified = classifyReport(report, beltsByName);
    const canJoin =
      classified.belt !== null &&
      classified.version !== null &&
      classified.skill !== null;

    const key = canJoin
      ? `case-${hashKey([
          "case",
          classified.kind,
          classified.belt!.toLowerCase(),
          classified.version!.toLowerCase(),
          classified.skill!.repo.toLowerCase(),
          classified.skill!.path.toLowerCase(),
        ])}`
      : `report-${hashKey(["report", report.id])}`;

    const existing = cases.get(key);
    if (existing) {
      if (!existing.reportIds.includes(report.id)) {
        existing.reportIds.push(report.id);
      }
    } else {
      cases.set(key, {
        key,
        ...classified,
        reportIds: [report.id],
      });
    }
  }

  const result = [...cases.values()];
  for (const item of result) {
    item.reportIds.sort(compareText);
  }
  result.sort((a, b) => compareText(a.key, b.key));
  return result;
}

/**
 * Confirm receipt of a private report at most once per run.
 * Checks first; if checking or sending throws, returns "uncertain" without
 * retrying or logging.
 */
export async function confirmReport(
  id: string,
  o: {
    hasReceipt(id: string): Promise<boolean>;
    sendReceipt(id: string, text: string): Promise<void>;
  },
): Promise<"sent" | "already-sent" | "uncertain"> {
  let alreadySent: boolean;
  try {
    alreadySent = await o.hasReceipt(id);
  } catch {
    return "uncertain";
  }
  if (alreadySent) {
    return "already-sent";
  }
  try {
    await o.sendReceipt(id, RECEIPT_TEXT);
  } catch {
    return "uncertain";
  }
  return "sent";
}

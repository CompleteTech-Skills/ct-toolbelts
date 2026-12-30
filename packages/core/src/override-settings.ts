import { overrideKey, type ScanOverride } from "./scan-overrides.ts";

export type OverrideRow = {
  key: string;
  skill: string;
  covers: string;
  width: "one finding" | "one type";
  type: string;
  finding: { scanner: string; rule: string; file: string | null } | null;
  date: string;
};

const UNSAFE_TEXT_PATTERN =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(UNSAFE_TEXT_PATTERN, "");
}

function formatSkill(repository: string, path: string): string {
  return cleanText(path === "." ? repository : `${repository}/${path}`);
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareDatesNewestFirst(a: string, b: string): number {
  const timeA = Date.parse(a);
  const timeB = Date.parse(b);
  if (Number.isFinite(timeA) && Number.isFinite(timeB)) {
    if (timeA !== timeB) return timeB - timeA;
    return 0;
  }
  return compareStrings(b, a);
}

function toRow(entry: ScanOverride): OverrideRow {
  const key = overrideKey(entry);
  const type = cleanText(entry.type);

  if (entry.kind === "finding") {
    const scanner = cleanText(entry.identity.scanner);
    const rule = cleanText(entry.identity.rule);
    const file =
      entry.identity.file === null ? null : cleanText(entry.identity.file);
    const covers =
      file === null
        ? `Covers finding from ${scanner}, rule ${rule}; no file was named.`
        : `Covers finding from ${scanner}, rule ${rule}, in ${file}.`;

    return {
      key,
      skill: formatSkill(entry.identity.repository, entry.identity.path),
      covers,
      width: "one finding",
      type,
      finding: { scanner, rule, file },
      date: entry.createdAt,
    };
  }

  return {
    key,
    skill: formatSkill(entry.repository, entry.path),
    covers: `Covers every finding of type ${type} on this skill, including in later versions.`,
    width: "one type",
    type,
    finding: null,
    date: entry.createdAt,
  };
}

/** Build display rows for all saved overrides, newest first then by key. */
export function listOverrides(list: readonly ScanOverride[]): OverrideRow[] {
  return list
    .map(toRow)
    .sort(
      (a, b) =>
        compareDatesNewestFirst(a.date, b.date) || compareStrings(a.key, b.key),
    );
}

/** Remove every override with the given key when requested by the user. */
export function removeOverride(
  list: readonly ScanOverride[],
  key: string,
  actor: "user" | "agent",
): {
  status: "removed" | "not-found" | "refused";
  list: readonly ScanOverride[];
} {
  if (actor !== "user") {
    return { status: "refused", list };
  }
  const next = list.filter((entry) => overrideKey(entry) !== key);
  if (next.length === list.length) {
    return { status: "not-found", list };
  }
  return { status: "removed", list: Object.freeze(next) };
}

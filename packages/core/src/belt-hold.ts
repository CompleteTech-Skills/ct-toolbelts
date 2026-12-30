import type { Belt } from "./belt-reader.ts";
import type { ScanSeverity } from "./scan-runner.ts";
import { checkReportAction, HoldCapacity } from "./report-limits.ts";

export type HoldEvidence =
  | {
      kind: "finding";
      repo: string;
      path: string;
      commit: string;
      scanner: string;
      severity: ScanSeverity;
      key: string;
      observedAt: string;
    }
  | { kind: "repo-gone"; repo: string; observedAt: string }
  | {
      kind: "owner-changed";
      repo: string;
      previousOwnerId: number;
      currentOwnerId: number;
      observedAt: string;
    };

export type BeltHold = {
  belt: string;
  version: string;
  state: "on-hold";
  reason: string;
  at: string;
  evidence: HoldEvidence[];
  released: { by: string; at: string } | null;
};

export type HoldResult =
  | { status: "held"; holds: BeltHold[] }
  | { status: "already-held" }
  | { status: "ask-maintainer"; reason: string };

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]) {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return (
    actual.length === expected.length &&
    actual.every((key, i) => key === expected[i])
  );
}

function validTime(value: unknown, now: number): value is string {
  if (typeof value !== "string") return false;
  const match =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|[+-]\d{2}:\d{2})$/.exec(
      value,
    );
  if (!match) return false;
  const [
    ,
    yearText,
    monthText,
    dayText,
    hourText,
    minuteText,
    secondText,
    ,
    zone,
  ] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const second = Number(secondText);
  const daysInMonth = [
    31,
    year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28,
    31,
    30,
    31,
    30,
    31,
    31,
    30,
    31,
    30,
    31,
  ];
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > daysInMonth[month - 1]! ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  )
    return false;
  if (zone !== "Z") {
    const offsetHour = Number(zone.slice(1, 3));
    const offsetMinute = Number(zone.slice(4, 6));
    if (offsetHour > 23 || offsetMinute > 59) return false;
  }
  const time = Date.parse(value);
  return Number.isFinite(time) && time <= now;
}

function validName(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function skills(belt: Belt) {
  return belt.items.filter((item) => item.kind === "skill");
}

function checkedEvidence(
  raw: readonly unknown[],
  belt: Belt,
  knownKeys: readonly string[] | null,
  now: number,
): HoldEvidence[] {
  const result: HoldEvidence[] = [];
  const items = skills(belt);
  for (const value of raw) {
    if (!record(value)) continue;
    if (
      value.kind === "finding" &&
      exactKeys(value, [
        "kind",
        "repo",
        "path",
        "commit",
        "scanner",
        "severity",
        "key",
        "observedAt",
      ])
    ) {
      if (
        validName(value.repo) &&
        validName(value.path) &&
        validName(value.commit) &&
        validName(value.scanner) &&
        validName(value.key) &&
        validTime(value.observedAt, now) &&
        (value.severity === "high" || value.severity === "critical") &&
        knownKeys !== null &&
        !knownKeys.includes(value.key) &&
        items.some(
          (item) =>
            item.repo === value.repo &&
            item.path === value.path &&
            item.commit === value.commit,
        )
      )
        result.push(value as HoldEvidence);
      continue;
    }
    if (
      value.kind === "repo-gone" &&
      exactKeys(value, ["kind", "repo", "observedAt"])
    ) {
      if (
        validName(value.repo) &&
        validTime(value.observedAt, now) &&
        items.some((item) => item.repo === value.repo)
      )
        result.push(value as HoldEvidence);
      continue;
    }
    if (
      value.kind === "owner-changed" &&
      exactKeys(value, [
        "kind",
        "repo",
        "previousOwnerId",
        "currentOwnerId",
        "observedAt",
      ])
    ) {
      if (
        validName(value.repo) &&
        validTime(value.observedAt, now) &&
        Number.isSafeInteger(value.previousOwnerId) &&
        (value.previousOwnerId as number) > 0 &&
        Number.isSafeInteger(value.currentOwnerId) &&
        (value.currentOwnerId as number) > 0 &&
        value.previousOwnerId !== value.currentOwnerId &&
        items.some((item) => item.repo === value.repo)
      )
        result.push(value as HoldEvidence);
    }
  }
  return result;
}

function evidenceReason(evidence: readonly HoldEvidence[]): string {
  const names = evidence.map((item) => {
    if (item.kind === "finding")
      return `finding ${item.repo}/${item.path} (${item.scanner})`;
    if (item.kind === "repo-gone")
      return `repository unavailable: ${item.repo}`;
    return `repository owner changed: ${item.repo}`;
  });
  return `Checked evidence: ${[...new Set(names)].join("; ")}.`;
}

export function decideHold(o: {
  belt: Belt;
  evidence: readonly unknown[];
  knownFindingKeys: readonly string[] | null;
  holds: readonly BeltHold[];
  maxHoldsPerDay: number;
  now: Date;
}): HoldResult {
  const evidence = checkedEvidence(
    o.evidence,
    o.belt,
    o.knownFindingKeys,
    o.now.getTime(),
  );
  if (evidence.length === 0)
    return {
      status: "ask-maintainer",
      reason: "No checked evidence supports a hold.",
    };
  if (
    o.holds.some(
      (hold) =>
        hold.belt === o.belt.name &&
        hold.version === o.belt.version &&
        hold.released === null,
    )
  )
    return { status: "already-held" };

  const holdCapacity = new HoldCapacity();
  const releaseCapacity = holdCapacity.reserve(
    o.holds,
    o.now.getTime(),
    o.maxHoldsPerDay,
  );
  if (releaseCapacity === null)
    return { status: "ask-maintainer", reason: "daily-hold-limit" };

  const checked = checkReportAction(
    { type: "hold-belt", belt: o.belt.name, version: o.belt.version },
    {
      holds: o.holds,
      maxHoldsPerDay: o.maxHoldsPerDay,
      now: o.now,
      holdCapacity,
    },
  );
  if (!checked.allowed) {
    releaseCapacity();
    return { status: "ask-maintainer", reason: checked.reason };
  }

  return {
    status: "held",
    holds: [
      ...o.holds,
      {
        belt: o.belt.name,
        version: o.belt.version,
        state: "on-hold",
        reason: evidenceReason(evidence),
        at: o.now.toISOString(),
        evidence,
        released: null,
      },
    ],
  };
}

export async function releaseHold(o: {
  belt: string;
  version: string;
  login: string;
  isMaintainer(login: string): Promise<boolean>;
  holds: readonly BeltHold[];
  now: Date;
}): Promise<
  { status: "released"; holds: BeltHold[] } | { status: "refused" | "not-held" }
> {
  let maintainer = false;
  try {
    maintainer = (await o.isMaintainer(o.login)) === true;
  } catch {
    return { status: "refused" };
  }
  if (!maintainer) return { status: "refused" };
  const index = o.holds.findIndex(
    (hold) =>
      hold.belt === o.belt &&
      hold.version === o.version &&
      hold.released === null,
  );
  if (index < 0) return { status: "not-held" };
  const holds = o.holds.map((hold, i) =>
    i === index
      ? { ...hold, released: { by: o.login, at: o.now.toISOString() } }
      : { ...hold },
  );
  return { status: "released", holds };
}

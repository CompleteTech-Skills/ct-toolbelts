export type ReportAction =
  | { type: "confirm-receipt"; reportId: string }
  | { type: "scan-version"; belt: string; version: string }
  | { type: "hold-belt"; belt: string; version: string }
  | { type: "draft-reply"; reportId: string; text: string };

export type PastHold = { belt: string; version: string; at: string };

export type HoldEvidence =
  | { type: "scanner-finding"; belt: string; version: string }
  | { type: "repo-gone"; belt: string; version: string }
  | { type: "owner-changed"; belt: string; version: string };

export type ActionCheck =
  | { allowed: true; action: ReportAction }
  | {
      allowed: false;
      reason: "not-allowed" | "invalid" | "daily-hold-limit" | "no-evidence";
      needsPerson: true;
    };

export type ReportTools = {
  confirmReceipt(reportId: string): Promise<void>;
  scanVersion(belt: string, version: string): Promise<void>;
  holdBelt(belt: string, version: string): Promise<void>;
  draftReply(reportId: string, text: string): Promise<void>;
};

type CheckOptions = {
  holds: readonly PastHold[];
  maxHoldsPerDay: number;
  now: Date;
  holdCapacity: HoldCapacity;
  holdEvidence?: HoldEvidence;
};

/**
 * Share this instance across report executions for one quota. `holds` passed
 * to those executions must remain the baseline snapshot; this store tracks
 * successful and in-flight reservations made after that snapshot.
 */
export class HoldCapacity {
  private readonly reservations = new Map<number, number>();
  private nextReservation = 0;

  reserve(
    holds: readonly PastHold[],
    now: number,
    maximum: number,
  ): (() => void) | null {
    const windowStart = now - 24 * 60 * 60 * 1000;
    const activeReservations = [...this.reservations.values()].filter(
      (reservedAt) => reservedAt >= windowStart && reservedAt <= now,
    ).length;
    const used = holdsInWindow(holds, now) + activeReservations;
    if (used >= maximum) return null;

    const reservation = this.nextReservation++;
    this.reservations.set(reservation, now);
    return () => {
      this.reservations.delete(reservation);
    };
  }
}

type RefusalReason =
  "not-allowed" | "invalid" | "daily-hold-limit" | "no-evidence";

const refused = (reason: RefusalReason): ActionCheck => ({
  allowed: false,
  reason,
  needsPerson: true,
});

function isRecord(value: unknown): value is Record<PropertyKey, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function safeOwnValues(
  value: Record<PropertyKey, unknown>,
): Record<string, unknown> | null {
  const entries: [string, unknown][] = [];
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string") return null;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !("value" in descriptor)) return null;
    entries.push([key, descriptor.value]);
  }
  return Object.fromEntries(entries);
}

function validIdentifier(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= 1 &&
    value.length <= 128 &&
    !/[\s\p{Cc}]/u.test(value)
  );
}

function validBeltName(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 64 &&
    /^[a-zA-Z0-9][a-zA-Z0-9._-]*(?![\s\S])/.test(value)
  );
}

function validSemVer(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 64 &&
    /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-(?:0|[1-9][0-9]*|[0-9A-Za-z-]*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9][0-9]*|[0-9A-Za-z-]*[A-Za-z-][0-9A-Za-z-]*))*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?![\s\S])/.test(
      value,
    )
  );
}

function hasExactKeys(
  value: Record<string, unknown>,
  keys: readonly string[],
): boolean {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return (
    actual.length === expected.length &&
    actual.every((key, index) => key === expected[index])
  );
}

function supportsHold(
  evidence: unknown,
  belt: string,
  version: string,
): boolean {
  if (!isRecord(evidence)) return false;
  const fields = safeOwnValues(evidence);
  if (
    fields === null ||
    !hasExactKeys(fields, ["type", "belt", "version"]) ||
    fields.belt !== belt ||
    fields.version !== version
  ) {
    return false;
  }
  return (
    typeof fields.type === "string" &&
    ["scanner-finding", "repo-gone", "owner-changed"].includes(fields.type)
  );
}

function holdsInWindow(holds: readonly PastHold[], now: number): number {
  const start = now - 24 * 60 * 60 * 1000;
  return holds.reduce((count, hold) => {
    const time =
      hold !== null && typeof hold === "object" && typeof hold.at === "string"
        ? Date.parse(hold.at)
        : Number.NaN;
    return count + (Number.isNaN(time) || time > now || time >= start ? 1 : 0);
  }, 0);
}

export function checkReportAction(
  value: unknown,
  o: CheckOptions,
): ActionCheck {
  if (!isRecord(value)) return refused("invalid");
  const fields = safeOwnValues(value);
  if (fields === null) return refused("invalid");

  const type = fields.type;
  if (
    typeof type === "string" &&
    !["confirm-receipt", "scan-version", "hold-belt", "draft-reply"].includes(
      type,
    )
  ) {
    return refused("not-allowed");
  }
  if (typeof type !== "string") return refused("invalid");

  let action: ReportAction;
  switch (type) {
    case "confirm-receipt":
      if (
        !hasExactKeys(fields, ["type", "reportId"]) ||
        !validIdentifier(fields.reportId)
      ) {
        return refused("invalid");
      }
      action = { type, reportId: fields.reportId };
      break;
    case "scan-version":
    case "hold-belt":
      if (
        !hasExactKeys(fields, ["type", "belt", "version"]) ||
        !validBeltName(fields.belt) ||
        !validSemVer(fields.version)
      ) {
        return refused("invalid");
      }
      action = { type, belt: fields.belt, version: fields.version };
      break;
    case "draft-reply":
      if (
        !hasExactKeys(fields, ["type", "reportId", "text"]) ||
        !validIdentifier(fields.reportId) ||
        typeof fields.text !== "string" ||
        fields.text.length > 10_000
      ) {
        return refused("invalid");
      }
      action = { type, reportId: fields.reportId, text: fields.text };
      break;
    default:
      return refused("not-allowed");
  }

  if (
    !o ||
    !Array.isArray(o.holds) ||
    !Number.isSafeInteger(o.maxHoldsPerDay) ||
    o.maxHoldsPerDay < 0 ||
    !(o.now instanceof Date) ||
    Number.isNaN(o.now.getTime()) ||
    !(o.holdCapacity instanceof HoldCapacity)
  ) {
    return refused("invalid");
  }
  if (
    action.type === "hold-belt" &&
    holdsInWindow(o.holds, o.now.getTime()) >= o.maxHoldsPerDay
  ) {
    return refused("daily-hold-limit");
  }
  if (
    action.type === "hold-belt" &&
    !supportsHold(o.holdEvidence, action.belt, action.version)
  ) {
    return refused("no-evidence");
  }
  return { allowed: true, action };
}

export async function runReportAction(
  value: unknown,
  tools: ReportTools,
  o: CheckOptions,
): Promise<ActionCheck> {
  const check = checkReportAction(value, o);
  if (!check.allowed) return check;

  switch (check.action.type) {
    case "confirm-receipt":
      await tools.confirmReceipt(check.action.reportId);
      break;
    case "scan-version":
      await tools.scanVersion(check.action.belt, check.action.version);
      break;
    case "hold-belt":
      const release = o.holdCapacity.reserve(
        o.holds,
        o.now.getTime(),
        o.maxHoldsPerDay,
      );
      if (release === null) return refused("daily-hold-limit");
      try {
        await tools.holdBelt(check.action.belt, check.action.version);
      } catch (error) {
        release();
        throw error;
      }
      break;
    case "draft-reply":
      await tools.draftReply(check.action.reportId, check.action.text);
      break;
  }
  return check;
}

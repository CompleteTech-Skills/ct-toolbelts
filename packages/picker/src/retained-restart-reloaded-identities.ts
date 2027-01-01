import { el } from "./picker-view.ts";
import type { ViewElement } from "./picker-view.ts";
import { reconcileRetainedSessionClearance } from "./retained-session-clearance.ts";
import type {
  RetainedSessionClearanceOptions,
  RetainedSessionClearanceResult,
} from "./retained-session-clearance.ts";
import type { RetainedItem } from "./retained-items.ts";

export type ReloadedIdentityComparison = {
  readonly id: string;
  readonly kind: RetainedItem["kind"];
  readonly name: string;
  readonly previousTokens: number;
  readonly activeTokens: number;
  readonly difference: number;
};

export type ReloadedIdentitySubtotal = {
  readonly previousTokens: number;
  readonly activeTokens: number;
  readonly difference: number;
};

export type RetainedRestartReloadedIdentitiesResult = {
  readonly clearance: RetainedSessionClearanceResult;
  readonly matches: readonly ReloadedIdentityComparison[];
  readonly subtotal: ReloadedIdentitySubtotal | null;
  readonly body: readonly ViewElement[];
  readonly announcement: string | null;
};

type Decimal = {
  readonly units: bigint;
  readonly exponent: number;
};

// Interpret each finite input using its shortest decimal representation,
// matching the repository's decimal arithmetic convention.
function decimal(value: number): Decimal {
  const [mantissa, exponent = "0"] = value.toString().toLowerCase().split("e");
  const [whole, fraction = ""] = mantissa.split(".");
  return {
    units: BigInt(whole + fraction),
    exponent: Number(exponent) - fraction.length,
  };
}

function addDecimals(a: Decimal, b: Decimal): Decimal {
  const exponent = Math.min(a.exponent, b.exponent);
  const units =
    a.units * 10n ** BigInt(a.exponent - exponent) +
    b.units * 10n ** BigInt(b.exponent - exponent);
  return { units, exponent };
}

function subtractDecimals(a: Decimal, b: Decimal): Decimal {
  return addDecimals(a, { units: -b.units, exponent: b.exponent });
}

function decimalToNumber({ units, exponent }: Decimal): number {
  if (units === 0n) return 0;
  return Number(`${units}e${exponent}`);
}

function signed(value: number): string {
  return value > 0 ? `+${value}` : String(value);
}

/**
 * Explain which previously retained identities are active after a confirmed
 * session change. The comparison is read-only and never starts a session.
 */
export function composeRetainedRestartReloadedIdentities(
  options: RetainedSessionClearanceOptions,
): RetainedRestartReloadedIdentitiesResult {
  const clearance = reconcileRetainedSessionClearance(options);
  let matches: ReloadedIdentityComparison[] = [];
  let subtotal: ReloadedIdentitySubtotal | null = null;

  if (clearance.state === "reconciled" && options.observation !== null) {
    const observedById = new Map(
      options.observation.items.map((item) => [item.id, item]),
    );
    let previousTotal = decimal(0);
    let activeTotal = decimal(0);
    matches = clearance.active.flatMap((previous) => {
      const active = observedById.get(previous.id);
      if (active === undefined || active.kind !== previous.kind) return [];
      const previousDecimal = decimal(previous.tokens);
      const activeDecimal = decimal(active.tokens);
      previousTotal = addDecimals(previousTotal, previousDecimal);
      activeTotal = addDecimals(activeTotal, activeDecimal);
      return [
        {
          id: previous.id,
          kind: previous.kind,
          name: active.name,
          previousTokens: previous.tokens,
          activeTokens: active.tokens,
          difference: decimalToNumber(
            subtractDecimals(activeDecimal, previousDecimal),
          ),
        },
      ];
    });
    subtotal = {
      previousTokens: decimalToNumber(previousTotal),
      activeTokens: decimalToNumber(activeTotal),
      difference: decimalToNumber(subtractDecimals(activeTotal, previousTotal)),
    };
  }

  const body = [...clearance.body];
  let comparisonAnnouncement: string | null = null;
  if (matches.length > 0 && subtotal !== null) {
    const lines = matches.map(
      (match) =>
        `${match.kind} ${match.name} (${match.id}): previous retained ${match.previousTokens} tokens; active now ${match.activeTokens} tokens; difference ${signed(match.difference)} tokens.`,
    );
    lines.push(
      `Subtotal for reloaded matches: previous retained ${subtotal.previousTokens} tokens; active now ${subtotal.activeTokens} tokens; difference ${signed(subtotal.difference)} tokens.`,
    );
    const heading = "Reloaded matching identities";
    body.push(
      el(
        "section",
        { id: "reloaded-identities" },
        el("h2", {}, heading),
        el(
          "p",
          {},
          "These sizes compare previous retained text with currently loaded matching identities after the observed session change. They do not mean the previous text survived the restart.",
        ),
        ...lines.map((line) => el("p", {}, line)),
      ),
    );
    comparisonAnnouncement = `${heading}. ${lines.join(" ")} These sizes compare previous retained text with currently loaded matching identities after the observed session change; they do not mean the previous text survived the restart.`;
  }

  return {
    clearance,
    matches,
    subtotal,
    body,
    announcement:
      [clearance.announcement, comparisonAnnouncement]
        .filter((part): part is string => part !== null)
        .join(" ") || null,
  };
}

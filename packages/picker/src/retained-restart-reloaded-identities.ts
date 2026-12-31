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
    matches = clearance.active.flatMap((previous) => {
      const active = observedById.get(previous.id);
      if (active === undefined || active.kind !== previous.kind) return [];
      return [
        {
          id: previous.id,
          kind: previous.kind,
          name: active.name,
          previousTokens: previous.tokens,
          activeTokens: active.tokens,
          difference: active.tokens - previous.tokens,
        },
      ];
    });
    const previousTokens = matches.reduce(
      (total, match) => total + match.previousTokens,
      0,
    );
    const activeTokens = matches.reduce(
      (total, match) => total + match.activeTokens,
      0,
    );
    subtotal = {
      previousTokens,
      activeTokens,
      difference: activeTokens - previousTokens,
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

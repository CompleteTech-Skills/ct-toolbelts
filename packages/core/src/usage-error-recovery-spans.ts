import {
  replayUsageEstimate,
  type UsageEstimateMeasurement,
  type UsageIdentity,
  type UsageTokenMismatch,
} from "./usage-estimate-replay-cost.ts";
import type { SeenEvent } from "./estimated-usage.ts";

export type UsageDisagreementObservation = {
  afterEvent: number;
  kind: "estimated-only" | "reported-only" | "token-mismatch";
  estimatedTokens?: number;
  reportedTokens?: number;
};

export type UsageErrorRecoverySpan = {
  identity: UsageIdentity;
  episode: number;
  firstDisagreement: UsageDisagreementObservation;
  lastDisagreement: UsageDisagreementObservation;
  /** Null means no later supplied reading confirmed a match. */
  nextConfirmedMatch: number | null;
};

export type UsageErrorRecoverySummary = {
  spans: UsageErrorRecoverySpan[];
};

function identityKey(identity: UsageIdentity): string {
  return identity.kind === "tool"
    ? JSON.stringify([identity.kind, identity.serverId, identity.name])
    : JSON.stringify([identity.kind, identity.name]);
}

function copyIdentity(identity: UsageIdentity): UsageIdentity {
  return identity.kind === "tool"
    ? { kind: "tool", serverId: identity.serverId, name: identity.name }
    : { kind: "skill", name: identity.name };
}

/** Summarize observed per-item disagreement episodes across usage readings. */
export function summarizeUsageErrorRecoverySpans(input: {
  events: readonly SeenEvent[];
  measurements: readonly UsageEstimateMeasurement[];
}): UsageErrorRecoverySummary {
  const replay = replayUsageEstimate(input);
  const spans: UsageErrorRecoverySpan[] = [];
  const openByIdentity = new Map<string, UsageErrorRecoverySpan>();
  const episodeCountByIdentity = new Map<string, number>();

  for (const snapshot of replay.snapshots) {
    if (snapshot.status === "unknown") continue;

    if (snapshot.status === "match") {
      for (const [key, span] of openByIdentity) {
        span.nextConfirmedMatch = snapshot.afterEvent;
        openByIdentity.delete(key);
      }
      continue;
    }

    const observations: Array<{
      identity: UsageIdentity;
      observation: UsageDisagreementObservation;
    }> = [];
    for (const identity of snapshot.estimatedOnly) {
      observations.push({
        identity,
        observation: {
          afterEvent: snapshot.afterEvent,
          kind: "estimated-only",
        },
      });
    }
    for (const identity of snapshot.reportedOnly) {
      observations.push({
        identity,
        observation: { afterEvent: snapshot.afterEvent, kind: "reported-only" },
      });
    }
    for (const mismatch of snapshot.tokenMismatches) {
      observations.push({
        identity: mismatch.identity,
        observation: tokenObservation(snapshot.afterEvent, mismatch),
      });
    }

    const disagreeingKeys = new Set(
      observations.map(({ identity }) => identityKey(identity)),
    );
    for (const [key, span] of openByIdentity) {
      if (disagreeingKeys.has(key)) continue;
      span.nextConfirmedMatch = snapshot.afterEvent;
      openByIdentity.delete(key);
    }

    for (const { identity, observation } of observations) {
      const key = identityKey(identity);
      const open = openByIdentity.get(key);
      if (open !== undefined) {
        open.lastDisagreement = observation;
        continue;
      }
      const episode = (episodeCountByIdentity.get(key) ?? 0) + 1;
      episodeCountByIdentity.set(key, episode);
      const span: UsageErrorRecoverySpan = {
        identity: copyIdentity(identity),
        episode,
        firstDisagreement: observation,
        lastDisagreement: observation,
        nextConfirmedMatch: null,
      };
      spans.push(span);
      openByIdentity.set(key, span);
    }
  }

  return { spans };
}

function tokenObservation(
  afterEvent: number,
  mismatch: UsageTokenMismatch,
): UsageDisagreementObservation {
  return {
    afterEvent,
    kind: "token-mismatch",
    estimatedTokens: mismatch.estimatedTokens,
    reportedTokens: mismatch.reportedTokens,
  };
}

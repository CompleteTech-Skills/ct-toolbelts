/**
 * Read-only comparison of three consecutive offline organization membership
 * review snapshots. Shows which previously confirmed entries now lack a
 * current membership answer, distinguishes uninterrupted gaps from recovered
 * checks that failed again, and keeps never-checked entries, explicit negative
 * answers, and missing inventory rows distinct. Never signs in, checks real
 * membership, writes preferences, assigns trust, or alters approval decisions.
 */

import {
  noOrganizations,
  type Membership,
  type OwnOrganization,
} from "../../core/src/own-organization.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

export type OrganizationCheckOutcome = {
  readonly login: string;
  readonly membership: Membership;
};

export type OrganizationCheckReviewSnapshot = {
  readonly organizations?: readonly OwnOrganization[];
  readonly outcomes?: readonly OrganizationCheckOutcome[];
};

export type OrganizationCheckReviewSnapshots = {
  readonly first: OrganizationCheckReviewSnapshot;
  readonly second: OrganizationCheckReviewSnapshot;
  readonly third: OrganizationCheckReviewSnapshot;
};

export type OrganizationCheckReviewPosition = 1 | 2 | 3;

export type OrganizationCheckSnapshotState =
  "missing" | "confirmed" | "unavailable" | "not-member" | "unchecked";

export type OrganizationCheckRegressionStatus =
  | "uninterrupted-gap"
  | "recovered-then-failed-again"
  | "new-gap"
  | "reappeared-without-answer"
  | "gap-after-not-member"
  | "never-checked"
  | "never-confirmed"
  | "not-member"
  | "missing-from-inventory"
  | "confirmed";

export type OrganizationCheckRegressionEntry = {
  readonly login: string;
  readonly states: readonly [
    OrganizationCheckSnapshotState,
    OrganizationCheckSnapshotState,
    OrganizationCheckSnapshotState,
  ];
  readonly lastConfirmedPosition: OrganizationCheckReviewPosition | null;
  readonly removedAndReappeared: boolean;
  readonly status: OrganizationCheckRegressionStatus;
  readonly isRegression: boolean;
  readonly message: string;
};

export type OrganizationCheckRegressionReport = {
  readonly granted: false;
  readonly entries: readonly OrganizationCheckRegressionEntry[];
  readonly regressions: readonly OrganizationCheckRegressionEntry[];
  readonly uninterruptedGaps: readonly OrganizationCheckRegressionEntry[];
  readonly recoveredThenFailedAgain: readonly OrganizationCheckRegressionEntry[];
  readonly newGaps: readonly OrganizationCheckRegressionEntry[];
  readonly reappearedWithoutAnswer: readonly OrganizationCheckRegressionEntry[];
  readonly gapAfterNotMember: readonly OrganizationCheckRegressionEntry[];
  readonly neverChecked: readonly OrganizationCheckRegressionEntry[];
  readonly neverConfirmed: readonly OrganizationCheckRegressionEntry[];
  readonly notMember: readonly OrganizationCheckRegressionEntry[];
  readonly missingFromInventory: readonly OrganizationCheckRegressionEntry[];
  readonly confirmed: readonly OrganizationCheckRegressionEntry[];
  readonly view: PickerView;
};

function normalizedLogin(value: unknown): string | null {
  if (
    typeof value !== "string" ||
    value.length < 1 ||
    value.length > 39 ||
    !/^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/.test(value)
  ) {
    return null;
  }
  return value.toLowerCase();
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function resolveSnapshotStates(
  snapshot: OrganizationCheckReviewSnapshot,
): ReadonlyMap<string, OrganizationCheckSnapshotState> {
  const organizations = snapshot.organizations ?? noOrganizations;
  const outcomes = snapshot.outcomes ?? [];

  const present = new Set<string>();
  for (const organization of organizations) {
    const login = normalizedLogin(organization.login);
    if (login !== null) present.add(login);
  }

  const sawMember = new Set<string>();
  const sawUnavailable = new Set<string>();
  const sawNotMember = new Set<string>();
  for (const outcome of outcomes) {
    const login = normalizedLogin(outcome.login);
    if (login === null || !present.has(login)) continue;
    const state: unknown = outcome.membership;
    if (state === "not-member") {
      sawNotMember.add(login);
    } else if (state === "member") {
      sawMember.add(login);
    } else {
      sawUnavailable.add(login);
    }
  }

  const states = new Map<string, OrganizationCheckSnapshotState>();
  for (const login of present) {
    if (sawNotMember.has(login)) {
      states.set(login, "not-member");
    } else if (sawUnavailable.has(login)) {
      states.set(login, "unavailable");
    } else if (sawMember.has(login)) {
      states.set(login, "confirmed");
    } else {
      states.set(login, "unchecked");
    }
  }
  return states;
}

function lacksAnswer(state: OrganizationCheckSnapshotState): boolean {
  return state === "unavailable" || state === "unchecked";
}

function lastConfirmedOf(
  states: readonly [
    OrganizationCheckSnapshotState,
    OrganizationCheckSnapshotState,
    OrganizationCheckSnapshotState,
  ],
): OrganizationCheckReviewPosition | null {
  if (states[2] === "confirmed") return 3;
  if (states[1] === "confirmed") return 2;
  if (states[0] === "confirmed") return 1;
  return null;
}

function classify(
  states: readonly [
    OrganizationCheckSnapshotState,
    OrganizationCheckSnapshotState,
    OrganizationCheckSnapshotState,
  ],
  lastConfirmedPosition: OrganizationCheckReviewPosition | null,
): OrganizationCheckRegressionStatus {
  const [first, second, third] = states;

  if (third === "confirmed") return "confirmed";
  if (third === "missing") return "missing-from-inventory";
  if (third === "not-member") return "not-member";

  // third lacks a current membership answer ("unavailable" or "unchecked")
  if (lastConfirmedPosition === null) {
    const sawUnavailableOrNegative = states.some(
      (state) => state === "unavailable" || state === "not-member",
    );
    return sawUnavailableOrNegative ? "never-confirmed" : "never-checked";
  }

  if (lastConfirmedPosition === 2) {
    if (lacksAnswer(first) || first === "not-member") {
      return "recovered-then-failed-again";
    }
    return "new-gap";
  }

  // lastConfirmedPosition === 1
  if (second === "missing") return "reappeared-without-answer";
  if (second === "not-member") return "gap-after-not-member";
  return "uninterrupted-gap";
}

function statusLabel(status: OrganizationCheckRegressionStatus): string {
  switch (status) {
    case "uninterrupted-gap":
      return "uninterrupted gap";
    case "recovered-then-failed-again":
      return "recovered check that failed again";
    case "new-gap":
      return "new gap";
    case "reappeared-without-answer":
      return "removed and reappeared without a current answer";
    case "gap-after-not-member":
      return "gap after explicit negative answer";
    case "never-checked":
      return "never checked";
    case "never-confirmed":
      return "never confirmed";
    case "not-member":
      return "explicit negative answer (not a member)";
    case "missing-from-inventory":
      return "missing from current inventory";
    case "confirmed":
      return "confirmed in current review";
  }
}

function lastConfirmedLabel(
  position: OrganizationCheckReviewPosition | null,
): string {
  return position === null ? "never confirmed" : `review ${position}`;
}

function messageFor(
  login: string,
  status: OrganizationCheckRegressionStatus,
  lastConfirmedPosition: OrganizationCheckReviewPosition | null,
): string {
  const confirmed = lastConfirmedLabel(lastConfirmedPosition);
  const label = statusLabel(status);
  if (status === "confirmed") {
    return `${login}: ${label} (last confirmed: ${confirmed}).`;
  }
  return `${login}: ${label} (last confirmed: ${confirmed}). This read-only review does not claim current membership.`;
}

function isRegressionStatus(
  status: OrganizationCheckRegressionStatus,
): boolean {
  return (
    status === "uninterrupted-gap" ||
    status === "recovered-then-failed-again" ||
    status === "new-gap" ||
    status === "reappeared-without-answer" ||
    status === "gap-after-not-member"
  );
}

function buildView(
  entries: readonly OrganizationCheckRegressionEntry[],
  regressions: readonly OrganizationCheckRegressionEntry[],
): PickerView {
  const body: ViewNode[] = [
    el(
      "p",
      {},
      "This read-only review compares three consecutive offline organization membership snapshots. It does not sign in, check real membership, write preferences, assign trust, or alter decisions.",
    ),
  ];

  if (entries.length === 0) {
    const emptyMessage =
      "No organizations appear in the supplied offline reviews. No provider is automatically considered your own.";
    body.push(el("p", {}, emptyMessage));
    return Object.freeze({
      title: "Organization membership check regressions",
      body: Object.freeze(body),
      announcement: emptyMessage,
    });
  }

  body.push(
    el(
      "ul",
      {},
      ...entries.map((entry) =>
        el(
          "li",
          {},
          el("strong", {}, entry.login),
          ` — ${statusLabel(entry.status)}. Last confirmed: ${lastConfirmedLabel(entry.lastConfirmedPosition)}.`,
          entry.status === "confirmed"
            ? ""
            : " Does not claim current membership.",
        ),
      ),
    ),
  );

  const announcement =
    regressions.length === 0
      ? `Reviewed ${entries.length} ${entries.length === 1 ? "organization" : "organizations"}. No previously confirmed entries now lack a current membership answer.`
      : `Reviewed ${entries.length} ${entries.length === 1 ? "organization" : "organizations"}. ${regressions.length} previously confirmed ${regressions.length === 1 ? "entry now lacks" : "entries now lack"} a current membership answer.`;

  return Object.freeze({
    title: "Organization membership check regressions",
    body: Object.freeze(body),
    announcement,
  });
}

/**
 * Compare three consecutive offline organization review snapshots and return a
 * frozen, read-only regression report.
 */
export function compareOrganizationCheckRegressions(
  snapshots: OrganizationCheckReviewSnapshots,
): OrganizationCheckRegressionReport {
  const firstStates = resolveSnapshotStates(snapshots.first);
  const secondStates = resolveSnapshotStates(snapshots.second);
  const thirdStates = resolveSnapshotStates(snapshots.third);

  const logins = [
    ...new Set([
      ...firstStates.keys(),
      ...secondStates.keys(),
      ...thirdStates.keys(),
    ]),
  ].sort(compareText);

  const entries = Object.freeze(
    logins.map((login) => {
      const states = Object.freeze([
        firstStates.get(login) ?? "missing",
        secondStates.get(login) ?? "missing",
        thirdStates.get(login) ?? "missing",
      ] as const);
      const lastConfirmedPosition = lastConfirmedOf(states);
      const removedAndReappeared =
        states[0] !== "missing" &&
        states[1] === "missing" &&
        states[2] !== "missing";
      const status = classify(states, lastConfirmedPosition);
      const isRegression = isRegressionStatus(status);
      return Object.freeze({
        login,
        states,
        lastConfirmedPosition,
        removedAndReappeared,
        status,
        isRegression,
        message: messageFor(login, status, lastConfirmedPosition),
      });
    }),
  );

  const regressions = Object.freeze(
    entries.filter((entry) => entry.isRegression),
  );
  const uninterruptedGaps = Object.freeze(
    entries.filter((entry) => entry.status === "uninterrupted-gap"),
  );
  const recoveredThenFailedAgain = Object.freeze(
    entries.filter((entry) => entry.status === "recovered-then-failed-again"),
  );
  const newGaps = Object.freeze(
    entries.filter((entry) => entry.status === "new-gap"),
  );
  const reappearedWithoutAnswer = Object.freeze(
    entries.filter((entry) => entry.status === "reappeared-without-answer"),
  );
  const gapAfterNotMember = Object.freeze(
    entries.filter((entry) => entry.status === "gap-after-not-member"),
  );
  const neverChecked = Object.freeze(
    entries.filter((entry) => entry.status === "never-checked"),
  );
  const neverConfirmed = Object.freeze(
    entries.filter((entry) => entry.status === "never-confirmed"),
  );
  const notMember = Object.freeze(
    entries.filter((entry) => entry.status === "not-member"),
  );
  const missingFromInventory = Object.freeze(
    entries.filter((entry) => entry.status === "missing-from-inventory"),
  );
  const confirmed = Object.freeze(
    entries.filter((entry) => entry.status === "confirmed"),
  );

  return Object.freeze({
    granted: false,
    entries,
    regressions,
    uninterruptedGaps,
    recoveredThenFailedAgain,
    newGaps,
    reappearedWithoutAnswer,
    gapAfterNotMember,
    neverChecked,
    neverConfirmed,
    notMember,
    missingFromInventory,
    confirmed,
    view: buildView(entries, regressions),
  });
}

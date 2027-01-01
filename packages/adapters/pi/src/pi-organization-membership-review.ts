/** Read-only Pi view of saved organizations and supplied membership facts. */

import type {
  Membership,
  OwnOrganization,
} from "../../../core/src/own-organization.ts";
import {
  createScreen,
  type ScreenEvent,
  type ScreenRow,
  type ScreenView,
} from "./screen.ts";

export type PiOrganizationMembershipFact = {
  readonly login: string;
  readonly membership: Membership;
};

export type PiOrganizationMembershipIntent =
  { type: "return-to-organization"; login: string } | { type: "close" };

export type PiOrganizationMembershipReview = {
  render(width: number): string[];
  handleInput(data: string): void;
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

function latestMembership(
  facts: readonly PiOrganizationMembershipFact[],
  login: string,
): Membership {
  let sawMember = false;
  let sawUnavailable = false;
  for (const fact of facts) {
    if (normalizedLogin(fact.login) !== login) continue;
    if (fact.membership === "not-member") return "not-member";
    if (fact.membership === "member") sawMember = true;
    else sawUnavailable = true;
  }
  return sawMember && !sawUnavailable ? "member" : "unavailable";
}

function statusText(
  organization: OwnOrganization,
  membership: Membership,
): string {
  const previous = organization.membership === "confirmed";
  if (membership === "member") {
    return `Recorded: ${previous ? "confirmed" : "unchecked"}. Latest check: member.`;
  }
  if (membership === "not-member") {
    return `Recorded: ${previous ? "confirmed" : "unchecked"}. Latest check: not-member.`;
  }
  return `Recorded: ${previous ? "confirmed" : "unchecked"}. Latest check: unavailable.${previous ? " Previously confirmed; the saved status remains recorded." : ""}`;
}

function detailView(
  organization: OwnOrganization,
  membership: Membership,
): ScreenView {
  const login = organization.login;
  const unavailable = membership === "unavailable";
  const status = statusText(organization, membership);
  return {
    title: `Organization membership: ${login}`,
    query: "",
    notices: [
      status,
      unavailable
        ? "Membership could not be checked from the supplied facts. This does not establish membership."
        : membership === "not-member"
          ? "The supplied check reports that the user is not a member."
          : "The supplied check reports confirmed membership.",
      `Scope: if ${login} is marked, new downloads and updates from this organization can follow its organization approval choice.`,
      "Read-only information. No sign-in, GitHub query, mark, setting change, or permission grant occurs here.",
    ],
    rows: [],
    actions: [
      {
        id: "return-to-organization",
        label: `Return to ${login}`,
        enabled: true,
        confirm: false,
      },
    ],
  };
}

function listView(
  organizations: readonly OwnOrganization[],
  facts: readonly PiOrganizationMembershipFact[],
): ScreenView {
  const rows: ScreenRow[] = organizations.map((organization) => {
    const login = normalizedLogin(organization.login);
    const latest =
      login === null ? "unavailable" : latestMembership(facts, login);
    return {
      id: `organization:${login ?? organization.login}`,
      text: organization.login,
      detail: `recorded ${organization.membership}; latest check ${latest}`,
      selected: false,
    };
  });
  return {
    title: "Organization membership overview",
    query: "",
    notices:
      rows.length === 0
        ? [
            "No organizations are marked as yours. No provider is automatically considered your own.",
            "Membership facts do not create organization marks.",
          ]
        : [
            "Choose an organization to inspect its membership warning and approval scope.",
            "Recorded status and latest supplied check are shown separately.",
          ],
    rows,
    actions: [
      {
        id: "open-organization",
        label: "Inspect selected organization",
        enabled: rows.length > 0,
        confirm: false,
      },
    ],
  };
}

/** Create a keyboard-accessible, informational review over supplied snapshots. */
export function createPiOrganizationMembershipReview(
  organizations: readonly OwnOrganization[],
  facts: readonly PiOrganizationMembershipFact[],
  emit: (intent: PiOrganizationMembershipIntent) => void,
): PiOrganizationMembershipReview {
  let current: ReturnType<typeof createScreen>;

  function buildListScreen(): ReturnType<typeof createScreen> {
    return createScreen(listView(organizations, facts), (event) => {
      if (event.type === "close") {
        emit({ type: "close" });
        return;
      }
      if (event.type !== "action" || event.actionId !== "open-organization")
        return;
      const row = organizations.find(
        (entry) =>
          `organization:${normalizedLogin(entry.login) ?? entry.login}` ===
          event.rowId,
      );
      if (row === undefined) return;
      const login = normalizedLogin(row.login);
      if (login === null) return;
      current = createScreen(
        detailView(row, latestMembership(facts, login)),
        (detailEvent) => {
          if (detailEvent.type === "close") {
            current = buildListScreen();
          } else if (
            detailEvent.type === "action" &&
            detailEvent.actionId === "return-to-organization"
          ) {
            emit({ type: "return-to-organization", login: row.login });
          }
        },
      );
    });
  }

  current = buildListScreen();

  return {
    render: (width) => current.render(width),
    handleInput: (data) => current.handleInput(data),
  };
}

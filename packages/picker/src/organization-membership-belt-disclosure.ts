/** Read-only disclosure linking disagreeing membership facts to saved and imported belts. */

import type { BeltOrigin, LibraryEntry } from "../../core/src/belt-library.ts";
import { readBelt } from "../../core/src/belt-reader.ts";
import {
  noOrganizations,
  type Membership,
  type OwnOrganization,
} from "../../core/src/own-organization.ts";
import {
  organizationImpactByBelt,
  type BeltUnresolvedOwnerReason,
  type OrganizationImpactByBelt,
  type UnreadableBeltEntry,
} from "./organization-impact-by-belt.ts";
import {
  organizationReviewConflictingFacts,
  type OrganizationMembershipObservation,
} from "./organization-review-conflicting-facts.ts";
import type { RepositoryOwnerFact } from "./organization-unchecked-impact.ts";
import {
  el,
  type PickerView,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";

export type OrganizationMembershipBeltDisclosureInput = {
  readonly organizations?: readonly OwnOrganization[];
  readonly membershipFacts?: readonly OrganizationMembershipObservation[];
  readonly libraryEntries?: readonly LibraryEntry[];
  readonly ownerFacts?: readonly RepositoryOwnerFact[];
};

export type MembershipFactSummary = {
  readonly login: string;
  readonly normalizedLogin: string | null;
  readonly storedStatus: OwnOrganization["membership"];
  readonly latestMembership: Membership;
  readonly observations: readonly Membership[];
  readonly hasDisagreement: boolean;
  readonly explanation: string;
};

export type DisagreementAffectedFolder = {
  readonly name: string;
  readonly repository: string;
  readonly folder: string;
  readonly commits: readonly string[];
  readonly owner: string;
  readonly storedStatus: OwnOrganization["membership"];
  readonly latestMembership: Membership;
  readonly observations: readonly Membership[];
};

export type DisagreementAffectedBelt = {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly origin: BeltOrigin;
  readonly folders: readonly DisagreementAffectedFolder[];
};

export type UnresolvedOwnerFolder = {
  readonly name: string;
  readonly repository: string;
  readonly folder: string;
  readonly commits: readonly string[];
  readonly owner: null;
  readonly reason: BeltUnresolvedOwnerReason;
};

export type UnresolvedOwnerBelt = {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly origin: BeltOrigin;
  readonly folders: readonly UnresolvedOwnerFolder[];
};

export type OrganizationMembershipBeltDisclosure = {
  readonly notice: string;
  readonly organizations: readonly MembershipFactSummary[];
  readonly membershipDisagreements: readonly MembershipFactSummary[];
  readonly affectedBelts: readonly DisagreementAffectedBelt[];
  readonly unresolvedOwners: readonly UnresolvedOwnerBelt[];
  readonly unreadableBelts: readonly UnreadableBeltEntry[];
  readonly membershipView: PickerView;
  readonly impact: OrganizationImpactByBelt;
  readonly view: PickerView;
};

const DISCLOSURE_NOTICE =
  "This view is offline and read-only. It does not contact GitHub, change organization settings, or grant trust. Organization membership uncertainty is kept separate from repository ownership uncertainty.";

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

function folderKey(repository: string, folder: string): string {
  return `${repository.toLowerCase()}\0${folder}`;
}

function isViewElement(node: ViewNode): node is ViewElement {
  return typeof node !== "string";
}

function textOfElement(node: ViewNode): string {
  if (typeof node === "string") return node;
  return node.children.map(textOfElement).join("");
}

function parseMembership(value: string): Membership {
  if (value === "member" || value === "not-member") return value;
  return "unavailable";
}

function parseObservations(value: string): readonly Membership[] {
  if (value === "none" || value.length === 0) return [];
  return value.split(", ").map(parseMembership);
}

function readMembershipSummaries(
  membershipView: PickerView,
  organizations: readonly OwnOrganization[],
): readonly MembershipFactSummary[] {
  const sections = membershipView.body.filter(
    (node): node is ViewElement =>
      isViewElement(node) && node.tag === "section",
  );
  const summaries: MembershipFactSummary[] = [];

  for (let index = 0; index < organizations.length; index++) {
    const organization = organizations[index];
    const section = sections[index];
    const paragraphs = section
      ? section.children
          .filter(
            (node): node is ViewElement =>
              isViewElement(node) && node.tag === "p",
          )
          .map(textOfElement)
      : [];

    const storedText = paragraphs[0] ?? "";
    const latestText = paragraphs[1] ?? "";
    const observationsText = paragraphs[2] ?? "";
    const explanation = paragraphs[3] ?? "";

    const storedStatus: OwnOrganization["membership"] = storedText.includes(
      "confirmed",
    )
      ? "confirmed"
      : "unchecked";
    const latestMatch = latestText.match(
      /^Latest resolved membership: (member|not-member|unavailable)\.$/,
    );
    const latestMembership: Membership = latestMatch
      ? parseMembership(latestMatch[1])
      : "unavailable";
    const observationsMatch = observationsText.match(
      /^Supplied observations: (.+)\.$/,
    );
    const observations = observationsMatch
      ? parseObservations(observationsMatch[1])
      : [];
    const hasDisagreement = new Set(observations).size > 1;

    summaries.push({
      login: organization.login,
      normalizedLogin: normalizedLogin(organization.login),
      storedStatus,
      latestMembership,
      observations,
      hasDisagreement,
      explanation,
    });
  }

  return summaries;
}

function readCommitsByBelt(
  libraryEntries: readonly LibraryEntry[],
): Map<string, Map<string, readonly string[]>> {
  const commitsByBelt = new Map<string, Map<string, readonly string[]>>();

  for (const entry of libraryEntries) {
    const mode = entry.origin === "saved" ? "local" : "portable";
    const parsed = readBelt(entry.text, mode);
    if (!parsed.ok) continue;

    const byFolder = new Map<string, Set<string>>();
    for (const item of parsed.belt.items) {
      if (item.kind !== "skill") continue;
      const key = folderKey(item.repo, item.path);
      let commits = byFolder.get(key);
      if (commits === undefined) {
        commits = new Set<string>();
        byFolder.set(key, commits);
      }
      commits.add(item.commit);
    }

    const sortedByFolder = new Map<string, readonly string[]>();
    for (const [key, commits] of byFolder) {
      sortedByFolder.set(key, [...commits].sort(compareText));
    }
    commitsByBelt.set(entry.id, sortedByFolder);
  }

  return commitsByBelt;
}

function formatBeltHeading(belt: {
  readonly name: string;
  readonly origin: BeltOrigin;
  readonly version: string;
  readonly id: string;
}): string {
  return `${belt.name} (${belt.origin}, v${belt.version}, id: ${belt.id})`;
}

/**
 * Show which saved and imported belt copies are affected when supplied
 * membership observations disagree about an organization marked as mine.
 * Reuses organizationReviewConflictingFacts and organizationImpactByBelt,
 * keeping membership uncertainty separate from repository ownership uncertainty.
 */
export function organizationMembershipBeltDisclosure(
  input: OrganizationMembershipBeltDisclosureInput = {},
): OrganizationMembershipBeltDisclosure {
  const organizations = input.organizations ?? noOrganizations;
  const membershipFacts = input.membershipFacts ?? [];
  const libraryEntries = input.libraryEntries ?? [];
  const ownerFacts = input.ownerFacts ?? [];

  const membershipView = organizationReviewConflictingFacts(
    organizations,
    membershipFacts,
  );
  const impact = organizationImpactByBelt({
    libraryEntries,
    ownerFacts,
    organizations,
  });

  const organizationSummaries = readMembershipSummaries(
    membershipView,
    organizations,
  );
  const membershipDisagreements = organizationSummaries.filter(
    (entry) => entry.hasDisagreement,
  );

  const disagreementByLogin = new Map<string, MembershipFactSummary>();
  for (const entry of membershipDisagreements) {
    if (entry.normalizedLogin === null) continue;
    if (!disagreementByLogin.has(entry.normalizedLogin)) {
      disagreementByLogin.set(entry.normalizedLogin, entry);
    }
  }

  const commitsByBelt = readCommitsByBelt(libraryEntries);

  const affectedBelts: DisagreementAffectedBelt[] = [];
  const unresolvedOwners: UnresolvedOwnerBelt[] = [];

  for (const belt of impact.belts) {
    const beltCommits = commitsByBelt.get(belt.id);

    const affectedFolders: DisagreementAffectedFolder[] = [];
    for (const skill of belt.skills) {
      const ownerLogin = normalizedLogin(skill.owner);
      if (ownerLogin === null) continue;
      const disagreement = disagreementByLogin.get(ownerLogin);
      if (disagreement === undefined) continue;
      const commits =
        beltCommits?.get(folderKey(skill.repository, skill.folder)) ?? [];
      affectedFolders.push({
        name: skill.name,
        repository: skill.repository,
        folder: skill.folder,
        commits,
        owner: skill.owner,
        storedStatus: disagreement.storedStatus,
        latestMembership: disagreement.latestMembership,
        observations: [...disagreement.observations],
      });
    }

    if (affectedFolders.length > 0) {
      affectedBelts.push({
        id: belt.id,
        name: belt.name,
        version: belt.version,
        origin: belt.origin,
        folders: affectedFolders,
      });
    }

    if (belt.unresolvedOwners.length > 0) {
      unresolvedOwners.push({
        id: belt.id,
        name: belt.name,
        version: belt.version,
        origin: belt.origin,
        folders: belt.unresolvedOwners.map((skill) => ({
          name: skill.name,
          repository: skill.repository,
          folder: skill.folder,
          commits:
            beltCommits?.get(folderKey(skill.repository, skill.folder)) ?? [],
          owner: null,
          reason: skill.reason,
        })),
      });
    }
  }

  const body: ViewNode[] = [
    el("p", {}, DISCLOSURE_NOTICE),
    el(
      "section",
      {},
      el("h2", {}, "Organization membership observations"),
      ...membershipView.body,
    ),
  ];

  if (affectedBelts.length === 0) {
    body.push(
      el(
        "section",
        {},
        el("h2", {}, "Belts affected by membership disagreements"),
        el(
          "p",
          {},
          "No saved or imported belts are affected by membership disagreements.",
        ),
      ),
    );
  } else {
    body.push(
      el(
        "section",
        {},
        el("h2", {}, "Belts affected by membership disagreements"),
        ...affectedBelts.map((belt) =>
          el(
            "section",
            {},
            el("h3", {}, formatBeltHeading(belt)),
            el(
              "ul",
              {},
              ...belt.folders.map((folder) =>
                el(
                  "li",
                  {},
                  `${folder.name}: ${folder.repository}/${folder.folder} (pin: ${folder.commits.length > 0 ? folder.commits.join(", ") : "unknown"}; owner: ${folder.owner}; stored status: ${folder.storedStatus}; latest resolved membership: ${folder.latestMembership}; supplied observations: ${folder.observations.join(", ")})`,
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  if (unresolvedOwners.length > 0) {
    body.push(
      el(
        "section",
        {},
        el("h2", {}, "Unresolved repository owners"),
        el(
          "p",
          {},
          "Repository ownership uncertainty is separate from organization membership uncertainty. These folders remain unattributed.",
        ),
        ...unresolvedOwners.map((belt) =>
          el(
            "section",
            {},
            el("h3", {}, formatBeltHeading(belt)),
            el(
              "ul",
              {},
              ...belt.folders.map((folder) =>
                el(
                  "li",
                  {},
                  `${folder.name}: ${folder.repository}/${folder.folder} (pin: ${folder.commits.length > 0 ? folder.commits.join(", ") : "unknown"}; owner: unattributed; reason: ${folder.reason})`,
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  if (impact.unreadableBelts.length > 0) {
    body.push(
      el(
        "section",
        {},
        el("h2", {}, "Unreadable belts"),
        el(
          "p",
          {},
          "These library entries could not be read. No repository ownership is inferred from their labels.",
        ),
        el(
          "ul",
          {},
          ...impact.unreadableBelts.map((belt) =>
            el("li", {}, formatBeltHeading(belt)),
          ),
        ),
      ),
    );
  }

  const announcement =
    membershipDisagreements.length === 0
      ? "No membership disagreements for marked organizations."
      : `${membershipDisagreements.length} ${membershipDisagreements.length === 1 ? "organization has" : "organizations have"} disagreeing membership observations affecting ${affectedBelts.length} ${affectedBelts.length === 1 ? "belt copy" : "belt copies"}.`;

  return {
    notice: DISCLOSURE_NOTICE,
    organizations: organizationSummaries,
    membershipDisagreements,
    affectedBelts,
    unresolvedOwners,
    unreadableBelts: impact.unreadableBelts,
    membershipView,
    impact,
    view: {
      title: "Organization membership belt disclosure",
      body,
      announcement,
    },
  };
}

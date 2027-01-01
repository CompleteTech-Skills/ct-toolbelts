import type { LibraryEntry } from "../../core/src/belt-library.ts";
import type { OwnOrganization } from "../../core/src/own-organization.ts";
import { organizationImpactByBelt } from "./organization-impact-by-belt.ts";
import {
  organizationWarningSharedFolderCounts,
  type OrganizationWarningSharedFolderCountsInput,
} from "./organization-warning-shared-folder-counts.ts";
import { actionForm, el, type ViewNode } from "./picker-view.ts";

export type OrganizationAffectedCopiesInput = {
  readonly organization: string;
  readonly libraryEntries: readonly LibraryEntry[];
  readonly ownerFacts: OrganizationWarningSharedFolderCountsInput["ownerFacts"];
  readonly organizations: readonly OwnOrganization[];
};

function normalizedLogin(value: string): string | null {
  return /^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/.test(value) && value.length <= 39
    ? value.toLowerCase()
    : null;
}

/** Explain supplied local belt references without resolving unknown ownership. */
export function organizationAffectedCopies(
  input: OrganizationAffectedCopiesInput,
): ViewNode {
  const login = normalizedLogin(input.organization) ?? input.organization;
  // This panel inventories the selected owner even after its membership was
  // confirmed or the owner disappeared from the current marked list.
  const counts = organizationWarningSharedFolderCounts({
    ...input,
    organizations: [{ login, membership: "unchecked" }],
  });
  const owner = counts.owners.find((entry) => entry.login === login);
  const body: ViewNode[] = [
    el("h2", {}, `Saved and imported copies referencing ${login}`),
    el(
      "p",
      {},
      "This is a read-only explanation from the supplied local library and repository owner facts.",
    ),
  ];

  if (owner === undefined) {
    body.push(
      el(
        "p",
        {},
        `Affected copies: none found for ${login} in the supplied library data.`,
      ),
    );
  } else {
    const distinctBeltCopies = new Set(
      owner.references.flatMap((reference) =>
        reference.beltCopies.map((copy) => `${copy.origin}\0${copy.id}`),
      ),
    ).size;
    body.push(
      el(
        "p",
        {},
        `${distinctBeltCopies} distinct belt copies across ${owner.beltReferenceCount} belt references, ${owner.distinctRepositoryPathCount} repository folders, and ${owner.distinctPinnedVersionCount} exact commit pins reference ${login}.`,
      ),
      el(
        "ul",
        {},
        ...owner.references.map((reference) =>
          el(
            "li",
            {},
            `${reference.repository} / ${reference.path}; exact pins: ${reference.pinnedVersions.join(", ") || "none"}.`,
            el(
              "ul",
              {},
              ...reference.beltCopies.map((copy) =>
                el(
                  "li",
                  {},
                  `${copy.origin} belt “${copy.name}” (${copy.version}, ${copy.id}).`,
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  const unresolved = organizationImpactByBelt({
    libraryEntries: input.libraryEntries,
    ownerFacts: input.ownerFacts,
    organizations: input.organizations,
  }).belts.flatMap((belt) =>
    belt.unresolvedOwners.map((skill) => ({ belt, skill })),
  );
  if (unresolved.length > 0) {
    body.push(
      el("h3", {}, "Unresolved repository ownership"),
      el(
        "p",
        {},
        "Ownership is unresolved for these references because supplied owner facts are missing or conflicting. They are not attributed to an organization.",
      ),
      el(
        "ul",
        {},
        ...unresolved.map(({ belt, skill }) =>
          el(
            "li",
            {},
            `${belt.origin} belt “${belt.name}” — ${skill.repository} / ${skill.folder} (${skill.reason}).`,
          ),
        ),
      ),
    );
  }

  body.push(
    actionForm(
      "organization-check-page-review",
      { organization: login },
      el(
        "button",
        { type: "submit" },
        input.organizations.some(
          (entry) => normalizedLogin(entry.login) === login,
        )
          ? `Return to reviewing ${login}`
          : "Return to organization overview",
      ),
    ),
  );
  return el("section", {}, ...body);
}

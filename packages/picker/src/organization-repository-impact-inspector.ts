/** Read-only drilldown through the supplied organization removal preview. */
import type {
  ApprovalDecision,
  ApprovalEvidence,
} from "../../core/src/approval-decisions.ts";
import {
  previewOrganizationRemovalByRepo,
  type RemovalImpactItem,
  type RemovalImpactItemResult,
  type RepositoryRemovalImpactGroup,
} from "../../core/src/organization-removal-impact-by-repo.ts";
import type { OwnOrganization } from "../../core/src/own-organization.ts";
import {
  decideByTrust,
  type TrustedItem,
} from "../../core/src/trust-levels.ts";
import { organizationListView } from "./organization-list-view.ts";
import {
  createOrganizationLoginReview,
  type OrganizationLoginContextEntry,
} from "./organization-login-review.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export type OrganizationRepositoryImpactItem = RemovalImpactItem & {
  readonly label: string;
  readonly path: string;
  readonly source?: TrustedItem["source"];
  readonly publisher?: TrustedItem["publisher"];
  readonly commitOnDefaultBranch?: boolean;
};

export type OrganizationRepositoryImpactInput = {
  readonly organizations?: readonly OwnOrganization[];
  /** One row per supplied operation, with the item's stable approval identity. */
  readonly items: readonly OrganizationRepositoryImpactItem[];
  /** Independent skill, provider and source evidence for ordinary evaluation. */
  readonly grants?: readonly ApprovalEvidence[];
};

export const ORGANIZATION_REPOSITORY_IMPACT_ACTION =
  "organization-repository-impact";

function navigate(label: string, target: Record<string, string> = {}) {
  return actionForm(
    ORGANIZATION_REPOSITORY_IMPACT_ACTION,
    target,
    el("button", { type: "submit" }, label),
  );
}

function singleValue(values: ActionValues, key: string): string | null {
  const field = Object.hasOwn(values, key) ? values[key] : undefined;
  return Array.isArray(field) &&
    field.length === 1 &&
    typeof field[0] === "string"
    ? field[0]
    : null;
}

function page(
  title: string,
  announcement: string,
  body: readonly ViewNode[],
  notice = "",
): PickerView {
  return {
    title,
    announcement: [notice, announcement].filter(Boolean).join(" "),
    body: [
      el("p", {}, "Offline preview only. No settings or permissions change."),
      ...(notice ? [el("p", {}, notice)] : []),
      ...body,
    ],
  };
}

function membership(entry: OrganizationLoginContextEntry): string {
  return entry.warning ?? `GitHub membership for ${entry.login} was confirmed.`;
}

function organizationPage(
  entries: readonly OrganizationLoginContextEntry[],
  notice?: string,
): PickerView {
  const list = organizationListView(entries);
  const body =
    entries.length === 0
      ? list.body
      : [
          el(
            "p",
            {},
            "Choose a marked organization to see which downloads and loads would be affected.",
          ),
          el(
            "ul",
            {},
            ...entries.map((entry) =>
              el(
                "li",
                {},
                navigate(`Preview removal of ${entry.login}`, {
                  organization: entry.login,
                }),
                membership(entry),
              ),
            ),
          ),
        ];
  return page(
    list.title,
    list.announcement ?? list.title,
    [...body, navigate("Refresh organizations")],
    notice,
  );
}

function repositoryPage(
  entry: OrganizationLoginContextEntry,
  groups: readonly RepositoryRemovalImpactGroup[],
  notice?: string,
): PickerView {
  const organization = entry.login;
  const summary =
    groups.length === 0
      ? "No affected repositories in the supplied items."
      : `${groups.length} affected ${groups.length === 1 ? "repository" : "repositories"}.`;
  const body = [el("p", {}, membership(entry)), el("p", {}, summary)];
  for (const group of groups) {
    const downloads = group.download.length;
    const loads = group.load.length;
    body.push(
      el(
        "section",
        {},
        navigate(`Inspect ${group.repository}`, {
          organization,
          repository: group.repository,
        }),
        el(
          "p",
          {},
          `${downloads} download${downloads === 1 ? "" : "s"}, ${loads} load${loads === 1 ? "" : "s"}.`,
          group.hasFailedEvidence
            ? " A failed scan still pauses the item."
            : "",
        ),
      ),
    );
  }
  body.push(
    navigate("Refresh repositories", { organization }),
    navigate("Back to organizations"),
  );
  return page(
    `Preview removal of the mark for ${organization}`,
    `${summary} ${membership(entry)}`,
    body,
    notice,
  );
}

const outcomes: Record<ApprovalDecision["outcome"], string> = {
  allowed: "Allowed",
  "approval-required": "Approval required",
  "soft-warning": "Allowed with a soft warning",
  paused: "Paused",
  unverified: "Unverified",
};

function decisionText(decision: ApprovalDecision): string {
  return `${outcomes[decision.outcome]}. ${decision.reason}`;
}

function afterRemoval(
  result: RemovalImpactItemResult,
  item: OrganizationRepositoryImpactItem,
  grants: readonly ApprovalEvidence[],
): string {
  if (result.after !== null) return decisionText(result.after);
  const independent = decideByTrust(
    {
      itemId: result.itemId,
      version: result.version,
      operation: result.operation,
      isNewItem: result.isNewItem,
      scan: result.scan,
      source: item.source ?? null,
      publisher: item.publisher ?? { status: "unknown" },
      commitOnDefaultBranch: item.commitOnDefaultBranch === true,
    },
    grants,
  );
  if (independent === null) {
    return "Ordinary approval rules apply. No matching independent approval was supplied.";
  }
  if (independent.requiresHumanApproval) return decisionText(independent);
  return independent.outcome === "soft-warning"
    ? "Covered independently with a soft warning because the approved item changed."
    : `Covered independently. ${independent.reason}`;
}

function itemPage(
  entry: OrganizationLoginContextEntry,
  group: RepositoryRemovalImpactGroup,
  input: OrganizationRepositoryImpactInput,
): PickerView {
  const { repository } = group;
  const rows = (["download", "load"] as const).flatMap((operation) => {
    // The preview sorts repositories but preserves input order inside each
    // repository/operation bucket, including repeated observations of a path.
    const items = input.items.filter(
      (item) => item.repository === repository && item.operation === operation,
    );
    return group[operation].map((result, index) => {
      const item = items[index];
      return el(
        "tr",
        {},
        el(
          "th",
          { scope: "row" },
          item.label,
          el("br", {}),
          el("code", {}, item.path),
          el("br", {}),
          result.version,
        ),
        el(
          "td",
          {},
          operation === "download" ? "Download" : "Load",
          el("br", {}),
          `Scan ${result.scan}`,
        ),
        el(
          "td",
          {},
          result.before === null
            ? "No organization decision."
            : decisionText(result.before),
        ),
        el("td", {}, afterRemoval(result, item, input.grants ?? [])),
      );
    });
  });
  const organization = entry.login;
  return page(
    `Removal preview for ${repository}`,
    `${repository}. ${membership(entry)}`,
    [
      el("p", {}, membership(entry)),
      el(
        "p",
        {},
        `If you removed the mark for ${organization}, its approval rules would no longer apply to ${repository}. Other approvals and scan results would still apply.`,
      ),
      el(
        "table",
        { "aria-label": "Download and load decisions" },
        el(
          "thead",
          {},
          el(
            "tr",
            {},
            ...[
              "Item, path and version",
              "Operation",
              "Organization decision now",
              "After removal",
            ].map((heading) => el("th", { scope: "col" }, heading)),
          ),
        ),
        el("tbody", {}, ...rows),
      ),
      navigate("Refresh repository", { organization, repository }),
      navigate("Back to repositories", { organization }),
      navigate("Back to organizations"),
    ],
  );
}

/**
 * Pass the latest facts on every navigation or refresh. The form carries only
 * the destination. A missing mark or repository returns to its current parent.
 */
export function organizationRepositoryImpactInspector(
  input: OrganizationRepositoryImpactInput = { items: [] },
  values: ActionValues = {},
): PickerView {
  const { entries } = createOrganizationLoginReview({
    organizations: input.organizations,
  });
  const login = singleValue(values, "organization");
  if (
    singleValue(values, "action") !== ORGANIZATION_REPOSITORY_IMPACT_ACTION ||
    login === null
  ) {
    return organizationPage(entries);
  }
  const preview = previewOrganizationRemovalByRepo({
    organizations: entries,
    removeLogin: login,
    items: input.items,
  });
  const entry = entries.find(
    (candidate) => candidate.login === preview.removedMark?.login,
  );
  if (!entry) {
    return organizationPage(
      entries,
      "The selected organization is no longer marked. The list has been refreshed.",
    );
  }
  const groups = preview.affectedRepositories;
  if (!Object.hasOwn(values, "repository"))
    return repositoryPage(entry, groups);
  const repository = singleValue(values, "repository");
  const group = groups.find((candidate) => candidate.repository === repository);
  return group
    ? itemPage(entry, group, input)
    : repositoryPage(
        entry,
        groups,
        "The selected repository is no longer affected. The list has been refreshed.",
      );
}

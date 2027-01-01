/**
 * Read-only picker section combining organization membership retry review with
 * inventory arrival tracking. Distinguishes already reviewed repositories from
 * newly listed arrivals, departures, newly resolved owners, and transferred
 * repositories, without calling GitHub, signing in, changing settings, or
 * granting any trust or permission.
 */

import {
  reviewOrganizationCheckRetries,
  type OrganizationCheckRetryEntry,
  type OrganizationCheckRetryOutcome,
  type OrganizationCheckRetryReview,
  type OrganizationCheckRetryStatus,
} from "./organization-check-retry-review.ts";
import {
  compareOrganizationInventoryArrivals,
  type OrganizationInventoryArrival,
  type OrganizationInventoryArrivals,
  type OrganizationInventorySnapshot,
} from "./organization-inventory-arrivals.ts";
import {
  organizationOwnerTransitionReview,
  type OrganizationOwnerTransition,
} from "./organization-owner-transition-review.ts";
import {
  organizationUncheckedImpact,
  type OrganizationImpactEntry,
  type UnresolvedOrganizationOwner,
} from "./organization-unchecked-impact.ts";
import {
  el,
  type PickerView,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";

export type OrganizationRetryArrivalReviewInput = {
  readonly previous: OrganizationInventorySnapshot;
  readonly current: OrganizationInventorySnapshot;
  readonly outcomes?: readonly OrganizationCheckRetryOutcome[];
};

export type OrganizationRepositoryRef = {
  readonly name: string;
  readonly repository: string;
  readonly folder: string;
  readonly owner: string;
};

export type OrganizationRepositoryTransfer = {
  readonly name: string;
  readonly repository: string;
  readonly folder: string;
  readonly fromOwner: string;
  readonly toOwner: string;
};

export type OrganizationRetryArrivalOwnerEntry = {
  readonly owner: string;
  readonly recorded: "confirmed" | "unchecked" | "unmarked";
  readonly retryStatus: OrganizationCheckRetryStatus | "unmarked";
  readonly stillNeedsCheck: boolean;
  readonly outstandingEvidence: string | null;
  readonly alreadyReviewed: readonly OrganizationRepositoryRef[];
  readonly newArrivals: readonly OrganizationRepositoryRef[];
  readonly affectedNewRepositories: readonly string[];
  readonly newlyResolved: readonly OrganizationRepositoryRef[];
  readonly transferredIn: readonly OrganizationRepositoryTransfer[];
  readonly transferredOut: readonly OrganizationRepositoryTransfer[];
  readonly departed: readonly OrganizationRepositoryRef[];
};

export type OrganizationRetryArrivalReview = {
  readonly granted: false;
  readonly retryReview: OrganizationCheckRetryReview;
  readonly arrivals: OrganizationInventoryArrivals;
  readonly owners: readonly OrganizationRetryArrivalOwnerEntry[];
  readonly transfers: readonly OrganizationRepositoryTransfer[];
  readonly unresolvedOwners: readonly UnresolvedOrganizationOwner[];
  readonly view: PickerView;
  readonly section: ViewElement;
};

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function folderKey(repository: string, folder: string): string {
  return `${repository.toLowerCase()}\0${folder}`;
}

function compareRefs(
  a: { readonly repository: string; readonly folder: string },
  b: { readonly repository: string; readonly folder: string },
): number {
  return (
    compareText(a.repository, b.repository) || compareText(a.folder, b.folder)
  );
}

function toRef(
  entry:
    | OrganizationImpactEntry
    | (OrganizationInventoryArrival & { readonly owner: string }),
): OrganizationRepositoryRef {
  return Object.freeze({
    name: entry.name,
    repository: entry.repository,
    folder: entry.folder,
    owner: entry.owner,
  });
}

function uniqueSortedRepositories(
  entries: readonly OrganizationRepositoryRef[],
): readonly string[] {
  const seen = new Set<string>();
  const repos: string[] = [];
  for (const entry of entries) {
    const key = entry.repository.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    repos.push(entry.repository);
  }
  repos.sort(compareText);
  return Object.freeze(repos);
}

function toTransfer(
  transition: OrganizationOwnerTransition,
): OrganizationRepositoryTransfer | null {
  if (
    !transition.changes.includes("owner") ||
    transition.before.owner === null ||
    transition.after.owner === null
  ) {
    return null;
  }
  return Object.freeze({
    name: transition.name,
    repository: transition.repository,
    folder: transition.folder,
    fromOwner: transition.before.owner,
    toOwner: transition.after.owner,
  });
}

function recordedLabel(
  recorded: OrganizationRetryArrivalOwnerEntry["recorded"],
): string {
  return recorded;
}

function retryStatusLabel(
  status: OrganizationRetryArrivalOwnerEntry["retryStatus"],
): string {
  switch (status) {
    case "unavailable":
      return "unavailable again";
    case "not-member":
      return "not a member";
    case "confirmed":
      return "confirmed";
    case "not-retried":
      return "not retried";
    case "unmarked":
      return "unmarked";
  }
}

function evidenceForOwner(
  retryEntry: OrganizationCheckRetryEntry | undefined,
): string | null {
  if (retryEntry === undefined) {
    return "This organization is not marked as yours. No membership check was run and no automatic trust applies.";
  }
  return retryEntry.warning ?? null;
}

function renderRefList(
  heading: string,
  items: readonly OrganizationRepositoryRef[],
): ViewElement {
  return el(
    "div",
    {},
    el("p", {}, el("strong", {}, heading)),
    el(
      "ul",
      {},
      ...items.map((item) =>
        el("li", {}, `${item.repository} (${item.folder}) — ${item.name}`),
      ),
    ),
  );
}

function renderTransferList(
  heading: string,
  items: readonly OrganizationRepositoryTransfer[],
): ViewElement {
  return el(
    "div",
    {},
    el("p", {}, el("strong", {}, heading)),
    el(
      "ul",
      {},
      ...items.map((item) =>
        el(
          "li",
          {},
          `${item.repository} (${item.folder}) — ${item.name} (transferred from ${item.fromOwner} to ${item.toOwner})`,
        ),
      ),
    ),
  );
}

function buildSection(
  owners: readonly OrganizationRetryArrivalOwnerEntry[],
  unresolvedOwners: readonly UnresolvedOrganizationOwner[],
  retryReview: OrganizationCheckRetryReview,
): { readonly section: ViewElement; readonly announcement: string } {
  const children: ViewNode[] = [
    el("h2", {}, "Organization retry and arrival review"),
    el(
      "p",
      {},
      "This read-only review combines membership retry outcomes with inventory changes. It does not call GitHub, sign in, change settings, or grant any trust or permission.",
    ),
  ];

  if (owners.length === 0 && unresolvedOwners.length === 0) {
    const emptyMessage =
      "No organizations are marked as yours and no repositories are listed. No provider is automatically considered your own.";
    children.push(el("p", {}, emptyMessage));
    return {
      section: Object.freeze(el("section", {}, ...children)),
      announcement: emptyMessage,
    };
  }

  for (const entry of owners) {
    const ownerChildren: ViewNode[] = [
      el("h3", {}, entry.owner),
      el(
        "p",
        {},
        `Recorded: ${recordedLabel(entry.recorded)}; retry: ${retryStatusLabel(entry.retryStatus)}.`,
      ),
    ];

    if (entry.outstandingEvidence !== null) {
      ownerChildren.push(
        el("p", {}, `Outstanding evidence: ${entry.outstandingEvidence}`),
      );
    }

    if (entry.affectedNewRepositories.length > 0) {
      ownerChildren.push(
        el(
          "p",
          {},
          `Newly listed repositories affected by marking ${entry.owner}: ${entry.affectedNewRepositories.join(", ")}.`,
        ),
      );
    } else {
      ownerChildren.push(
        el(
          "p",
          {},
          `No newly listed repositories would be affected by marking ${entry.owner}.`,
        ),
      );
    }

    if (entry.alreadyReviewed.length > 0) {
      ownerChildren.push(
        renderRefList("Already reviewed", entry.alreadyReviewed),
      );
    }
    if (entry.newArrivals.length > 0) {
      ownerChildren.push(
        renderRefList("Added since previous review", entry.newArrivals),
      );
    }
    if (entry.newlyResolved.length > 0) {
      ownerChildren.push(
        renderRefList("Newly resolved owner", entry.newlyResolved),
      );
    }
    if (entry.transferredIn.length > 0) {
      ownerChildren.push(
        renderTransferList("Transferred in", entry.transferredIn),
      );
    }
    if (entry.transferredOut.length > 0) {
      ownerChildren.push(
        renderTransferList("Transferred out", entry.transferredOut),
      );
    }
    if (entry.departed.length > 0) {
      ownerChildren.push(
        renderRefList("Removed since previous review", entry.departed),
      );
    }

    children.push(Object.freeze(el("section", {}, ...ownerChildren)));
  }

  if (unresolvedOwners.length > 0) {
    children.push(
      el(
        "section",
        {},
        el("h3", {}, "Unresolved owners"),
        el(
          "p",
          {},
          "These listed repositories have missing or conflicting owner facts and are not grouped under any organization.",
        ),
        el(
          "ul",
          {},
          ...unresolvedOwners.map((item) =>
            el("li", {}, `${item.repository} (${item.folder}) — ${item.name}`),
          ),
        ),
      ),
    );
  }

  const stillNeedsCount = retryReview.stillNeedsCheck.length;
  const newArrivalCount = owners.reduce(
    (total, entry) => total + entry.newArrivals.length,
    0,
  );
  const announcement =
    `Reviewed ${owners.length} ${owners.length === 1 ? "owner" : "owners"}. ` +
    `${stillNeedsCount} still ${stillNeedsCount === 1 ? "needs" : "need"} a membership check. ` +
    `${newArrivalCount} newly added ${newArrivalCount === 1 ? "entry" : "entries"} listed.`;

  return {
    section: Object.freeze(el("section", {}, ...children)),
    announcement,
  };
}

/**
 * Combine read-only organization membership retry outcomes with inventory
 * arrivals, departures, newly resolved owners, and owner transfers.
 */
export function reviewOrganizationRetryArrivals(
  input: OrganizationRetryArrivalReviewInput,
): OrganizationRetryArrivalReview {
  const outcomes = input.outcomes ?? [];
  const retryReview = reviewOrganizationCheckRetries(
    input.current.organizations,
    outcomes,
  );
  const arrivals = compareOrganizationInventoryArrivals({
    previous: input.previous,
    current: input.current,
  });
  const previousImpact = organizationUncheckedImpact(input.previous);
  const currentImpact = organizationUncheckedImpact(input.current);
  const transitionReview = organizationOwnerTransitionReview({
    previous: previousImpact,
    current: currentImpact,
  });

  const retryByOwner = new Map<string, OrganizationCheckRetryEntry>(
    retryReview.entries.map((entry) => [entry.login, entry]),
  );

  const transfers: OrganizationRepositoryTransfer[] = [];
  const transferredKeys = new Set<string>();
  const transferredInByOwner = new Map<
    string,
    OrganizationRepositoryTransfer[]
  >();
  const transferredOutByOwner = new Map<
    string,
    OrganizationRepositoryTransfer[]
  >();

  for (const transition of transitionReview.transitions) {
    const transfer = toTransfer(transition);
    if (transfer === null) continue;
    transfers.push(transfer);
    transferredKeys.add(folderKey(transfer.repository, transfer.folder));
    const inList = transferredInByOwner.get(transfer.toOwner) ?? [];
    inList.push(transfer);
    transferredInByOwner.set(transfer.toOwner, inList);
    const outList = transferredOutByOwner.get(transfer.fromOwner) ?? [];
    outList.push(transfer);
    transferredOutByOwner.set(transfer.fromOwner, outList);
  }
  transfers.sort(compareRefs);

  const previousResolvedByKey = new Map<string, OrganizationImpactEntry>(
    previousImpact.entries.map((entry) => [
      folderKey(entry.repository, entry.folder),
      entry,
    ]),
  );
  const currentAllKeys = new Set<string>([
    ...currentImpact.entries.map((entry) =>
      folderKey(entry.repository, entry.folder),
    ),
    ...currentImpact.unresolvedOwners.map((entry) =>
      folderKey(entry.repository, entry.folder),
    ),
  ]);

  const ownerSet = new Set<string>();
  for (const entry of retryReview.entries) ownerSet.add(entry.login);
  for (const entry of previousImpact.entries) ownerSet.add(entry.owner);
  for (const entry of currentImpact.entries) ownerSet.add(entry.owner);

  const alreadyReviewedByOwner = new Map<string, OrganizationRepositoryRef[]>();
  const newArrivalsByOwner = new Map<string, OrganizationRepositoryRef[]>();
  const newlyResolvedByOwner = new Map<string, OrganizationRepositoryRef[]>();
  const departedByOwner = new Map<string, OrganizationRepositoryRef[]>();

  for (const entry of currentImpact.entries) {
    const key = folderKey(entry.repository, entry.folder);
    const prev = previousResolvedByKey.get(key);
    if (
      prev !== undefined &&
      prev.owner === entry.owner &&
      !transferredKeys.has(key)
    ) {
      const list = alreadyReviewedByOwner.get(entry.owner) ?? [];
      list.push(toRef(entry));
      alreadyReviewedByOwner.set(entry.owner, list);
    }
  }

  for (const arrival of arrivals.newFolders) {
    if (arrival.owner === null) continue;
    const list = newArrivalsByOwner.get(arrival.owner) ?? [];
    list.push(toRef({ ...arrival, owner: arrival.owner }));
    newArrivalsByOwner.set(arrival.owner, list);
  }

  for (const resolved of arrivals.newlyResolvedOwners) {
    const list = newlyResolvedByOwner.get(resolved.owner) ?? [];
    list.push(toRef(resolved));
    newlyResolvedByOwner.set(resolved.owner, list);
  }

  for (const prev of previousImpact.entries) {
    const key = folderKey(prev.repository, prev.folder);
    if (currentAllKeys.has(key)) continue;
    const list = departedByOwner.get(prev.owner) ?? [];
    list.push(toRef(prev));
    departedByOwner.set(prev.owner, list);
  }

  const sortedOwners = [...ownerSet].sort(compareText);
  const owners = Object.freeze(
    sortedOwners.map((owner) => {
      const retryEntry = retryByOwner.get(owner);
      const alreadyReviewed = Object.freeze(
        [...(alreadyReviewedByOwner.get(owner) ?? [])].sort(compareRefs),
      );
      const newArrivals = Object.freeze(
        [...(newArrivalsByOwner.get(owner) ?? [])].sort(compareRefs),
      );
      const newlyResolved = Object.freeze(
        [...(newlyResolvedByOwner.get(owner) ?? [])].sort(compareRefs),
      );
      const transferredIn = Object.freeze(
        [...(transferredInByOwner.get(owner) ?? [])].sort(compareRefs),
      );
      const transferredOut = Object.freeze(
        [...(transferredOutByOwner.get(owner) ?? [])].sort(compareRefs),
      );
      const departed = Object.freeze(
        [...(departedByOwner.get(owner) ?? [])].sort(compareRefs),
      );

      return Object.freeze({
        owner,
        recorded: retryEntry?.recorded ?? "unmarked",
        retryStatus: retryEntry?.status ?? "unmarked",
        stillNeedsCheck: retryEntry?.stillNeedsCheck ?? false,
        outstandingEvidence: evidenceForOwner(retryEntry),
        alreadyReviewed,
        newArrivals,
        affectedNewRepositories: uniqueSortedRepositories(newArrivals),
        newlyResolved,
        transferredIn,
        transferredOut,
        departed,
      });
    }),
  );

  const unresolvedOwners = Object.freeze(
    [...arrivals.unresolvedOwners].sort(compareRefs),
  );
  const { section, announcement } = buildSection(
    owners,
    unresolvedOwners,
    retryReview,
  );
  const view: PickerView = Object.freeze({
    title: "Organization retry and arrival review",
    body: Object.freeze([section]),
    announcement,
  });

  return Object.freeze({
    granted: false,
    retryReview,
    arrivals,
    owners,
    transfers: Object.freeze(transfers),
    unresolvedOwners,
    view,
    section,
  });
}

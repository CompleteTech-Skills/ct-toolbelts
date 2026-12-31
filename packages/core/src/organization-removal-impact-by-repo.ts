/**
 * Pure offline preview of which repositories would lose the own-organization
 * decision path if one mark were removed. Never queries membership, persists
 * marks, or grants permissions.
 */
import {
  decideForOwnOrganization,
  unmarkOrganization,
  type OwnOrganization,
} from "./own-organization.ts";
import type {
  ApprovalDecision,
  ApprovalEvidence,
  ApprovalSetting,
  ScanEvidence,
} from "./approval-decisions.ts";

export type RemovalImpactOperation = "download" | "load";

export type RemovalImpactItem = {
  readonly repository: string;
  readonly itemId: string;
  readonly version: string;
  readonly operation: RemovalImpactOperation;
  readonly isNewItem: boolean;
  readonly scan: ScanEvidence;
  readonly setting: ApprovalSetting;
  readonly evidence?: ApprovalEvidence;
};

export type OrganizationRemovalImpactInput = {
  readonly organizations: readonly OwnOrganization[];
  readonly removeLogin: string;
  readonly items: readonly RemovalImpactItem[];
};

export type RemovalImpactItemResult = {
  readonly repository: string;
  readonly itemId: string;
  readonly version: string;
  readonly operation: RemovalImpactOperation;
  readonly isNewItem: boolean;
  readonly scan: ScanEvidence;
  readonly setting: ApprovalSetting;
  readonly before: ApprovalDecision | null;
  readonly after: ApprovalDecision | null;
  readonly lostOwnOrganizationPath: boolean;
  readonly requiresOrdinaryEvaluation: boolean;
  readonly failedEvidenceVisible: boolean;
  readonly note: string;
};

export type RepositoryRemovalImpactGroup = {
  readonly repository: string;
  readonly lostOwnOrganizationPath: boolean;
  readonly hasFailedEvidence: boolean;
  readonly download: readonly RemovalImpactItemResult[];
  readonly load: readonly RemovalImpactItemResult[];
};

export type OrganizationRemovalImpactSummary = {
  readonly startingMarkCount: number;
  readonly remainingMarkCount: number;
  readonly coveredBeforeCount: number;
  readonly coveredAfterCount: number;
  readonly affectedItemCount: number;
  readonly affectedRepositoryCount: number;
  readonly failedEvidenceItemCount: number;
};

export type OrganizationRemovalImpactByRepo = {
  readonly removedLogin: string;
  readonly removedMark: OwnOrganization | null;
  readonly beforeOrganizations: readonly OwnOrganization[];
  readonly afterOrganizations: readonly OwnOrganization[];
  readonly affectedRepositories: readonly RepositoryRemovalImpactGroup[];
  readonly otherRepositories: readonly RepositoryRemovalImpactGroup[];
  readonly repositories: readonly RepositoryRemovalImpactGroup[];
  readonly summary: OrganizationRemovalImpactSummary;
};

function copyArray<T>(
  values: readonly T[],
  copyEntry: (value: T) => T,
): readonly T[] {
  const out = new Array<T>(values.length);
  for (let index = 0; index < values.length; index += 1) {
    if (Object.hasOwn(values, index)) {
      out[index] = copyEntry(values[index]!);
    }
  }
  return Object.freeze(out);
}

function copyOrganizations(
  list: readonly OwnOrganization[],
): readonly OwnOrganization[] {
  return Object.freeze(
    list.map((organization) =>
      Object.freeze({
        login: organization.login,
        membership: organization.membership,
      }),
    ),
  );
}

function copyEvidence(
  evidence: ApprovalEvidence | undefined,
): ApprovalEvidence | undefined {
  if (evidence === undefined) return undefined;
  const operations = Array.isArray(evidence.operations)
    ? copyArray(evidence.operations, (operation) => operation)
    : evidence.operations;
  const observedVersions = Array.isArray(evidence.observedVersions)
    ? copyArray(evidence.observedVersions, (entry) =>
        entry && typeof entry === "object"
          ? Object.freeze({ itemId: entry.itemId, version: entry.version })
          : entry,
      )
    : evidence.observedVersions;

  return Object.freeze({
    valid: evidence.valid,
    scope: evidence.scope,
    scopeId: evidence.scopeId,
    setting: evidence.setting,
    operations,
    ...(evidence.itemId === undefined ? {} : { itemId: evidence.itemId }),
    ...(evidence.approvedVersion === undefined
      ? {}
      : { approvedVersion: evidence.approvedVersion }),
    ...(evidence.observedVersions === undefined ? {} : { observedVersions }),
  });
}

function copyItem(item: RemovalImpactItem): RemovalImpactItem {
  return Object.freeze({
    repository: item.repository,
    itemId: item.itemId,
    version: item.version,
    operation: item.operation,
    isNewItem: item.isNewItem,
    scan: item.scan,
    setting: item.setting,
    ...(item.evidence === undefined
      ? {}
      : { evidence: copyEvidence(item.evidence) }),
  });
}

function findRemovedMark(
  before: readonly OwnOrganization[],
  after: readonly OwnOrganization[],
): OwnOrganization | null {
  if (after.length >= before.length) return null;
  const remaining = new Set(after.map((entry) => entry.login.toLowerCase()));
  const removed = before.find(
    (entry) => !remaining.has(entry.login.toLowerCase()),
  );
  return removed ?? null;
}

function buildNote(
  before: ApprovalDecision | null,
  after: ApprovalDecision | null,
  failedEvidenceVisible: boolean,
): string {
  if (before !== null && after === null) {
    return failedEvidenceVisible
      ? "Own-organization decision path removed; failed scan evidence remains visible. Caller must evaluate ordinary rules; no prediction is made about other grants."
      : "Own-organization decision path removed. Caller must evaluate ordinary rules; no prediction is made about other grants.";
  }
  if (before === null && after === null) {
    return failedEvidenceVisible
      ? "Not covered by an own-organization mark; failed scan evidence remains visible. Caller must evaluate ordinary rules; no prediction is made about other grants."
      : "Not covered by an own-organization mark. Caller must evaluate ordinary rules; no prediction is made about other grants.";
  }
  return failedEvidenceVisible
    ? "Own-organization decision path remains in place; failed scan evidence remains visible."
    : "Own-organization decision path remains in place.";
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * Compare decideForOwnOrganization results before and after unmarkOrganization
 * on copies of the supplied facts, grouped by repository with download and load
 * shown separately.
 */
export function previewOrganizationRemovalByRepo(
  input: OrganizationRemovalImpactInput,
): OrganizationRemovalImpactByRepo {
  const beforeOrganizations = copyOrganizations(input.organizations);
  const afterOrganizations = unmarkOrganization(
    beforeOrganizations,
    input.removeLogin,
  );
  const removedMark = findRemovedMark(beforeOrganizations, afterOrganizations);

  const grouped = new Map<
    string,
    {
      download: RemovalImpactItemResult[];
      load: RemovalImpactItemResult[];
      lostOwnOrganizationPath: boolean;
      hasFailedEvidence: boolean;
    }
  >();

  let coveredBeforeCount = 0;
  let coveredAfterCount = 0;
  let affectedItemCount = 0;
  let failedEvidenceItemCount = 0;

  for (const rawItem of input.items) {
    const item = copyItem(rawItem);
    const before = decideForOwnOrganization(beforeOrganizations, item);
    const after = decideForOwnOrganization(afterOrganizations, item);
    const lostOwnOrganizationPath = before !== null && after === null;
    const requiresOrdinaryEvaluation = after === null;
    const failedEvidenceVisible =
      item.scan === "failed" ||
      before?.outcome === "paused" ||
      after?.outcome === "paused";

    if (before !== null) coveredBeforeCount += 1;
    if (after !== null) coveredAfterCount += 1;
    if (lostOwnOrganizationPath) affectedItemCount += 1;
    if (failedEvidenceVisible) failedEvidenceItemCount += 1;

    const result: RemovalImpactItemResult = Object.freeze({
      repository: item.repository,
      itemId: item.itemId,
      version: item.version,
      operation: item.operation,
      isNewItem: item.isNewItem,
      scan: item.scan,
      setting: item.setting,
      before,
      after,
      lostOwnOrganizationPath,
      requiresOrdinaryEvaluation,
      failedEvidenceVisible,
      note: buildNote(before, after, failedEvidenceVisible),
    });

    let bucket = grouped.get(item.repository);
    if (!bucket) {
      bucket = {
        download: [],
        load: [],
        lostOwnOrganizationPath: false,
        hasFailedEvidence: false,
      };
      grouped.set(item.repository, bucket);
    }
    if (item.operation === "download") {
      bucket.download.push(result);
    } else {
      bucket.load.push(result);
    }
    if (lostOwnOrganizationPath) bucket.lostOwnOrganizationPath = true;
    if (failedEvidenceVisible) bucket.hasFailedEvidence = true;
  }

  const repositoryNames = [...grouped.keys()].sort(compareText);
  const repositories = Object.freeze(
    repositoryNames.map((repository) => {
      const bucket = grouped.get(repository)!;
      return Object.freeze({
        repository,
        lostOwnOrganizationPath: bucket.lostOwnOrganizationPath,
        hasFailedEvidence: bucket.hasFailedEvidence,
        download: Object.freeze(bucket.download),
        load: Object.freeze(bucket.load),
      });
    }),
  );

  const affectedRepositories = Object.freeze(
    repositories.filter((group) => group.lostOwnOrganizationPath),
  );
  const otherRepositories = Object.freeze(
    repositories.filter((group) => !group.lostOwnOrganizationPath),
  );

  const summary: OrganizationRemovalImpactSummary = Object.freeze({
    startingMarkCount: beforeOrganizations.length,
    remainingMarkCount: afterOrganizations.length,
    coveredBeforeCount,
    coveredAfterCount,
    affectedItemCount,
    affectedRepositoryCount: affectedRepositories.length,
    failedEvidenceItemCount,
  });

  return Object.freeze({
    removedLogin: input.removeLogin,
    removedMark,
    beforeOrganizations,
    afterOrganizations,
    affectedRepositories,
    otherRepositories,
    repositories,
    summary,
  });
}

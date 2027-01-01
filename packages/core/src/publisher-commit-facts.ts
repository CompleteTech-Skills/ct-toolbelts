import {
  KNOWN_PROVIDERS,
  resolvePublisher,
  type KnownProvider,
  type LookUpRepository,
  type PublisherVerdict,
} from "./publisher-identity.ts";
import type { CommitMembership } from "./commit-membership.ts";
import type { TrustedItem } from "./trust-levels.ts";

export type SkillRevision = {
  repo: string;
  commit: string;
  provider?: string;
  official?: { basis: string };
};

export type DefaultBranchEvidence = {
  repository: string;
  commit: string;
  membership: CommitMembership;
};

export type PublisherFacts = Readonly<
  Pick<TrustedItem, "publisher" | "commitOnDefaultBranch">
>;

export type MembershipUnknownCause =
  | "missing-evidence"
  | "invalid-commit"
  | "unresolved-repository"
  | "repository-mismatch"
  | "commit-mismatch"
  | "invalid-evidence"
  | "offline"
  | "rate-limited"
  | "not-found"
  | "moved"
  | "invalid-response";

export type MembershipVerdict =
  | {
      status: "verified";
      repository: string;
      commit: string;
      branch: string;
      tip: string;
    }
  | {
      status: "not-member";
      repository: string;
      commit: string;
      branch: string;
      tip: string;
      reason: string;
    }
  | {
      status: "unknown";
      repository: string | null;
      commit: string | null;
      cause: MembershipUnknownCause;
      reason: string;
      retryAt?: number;
    };

export type PublisherCommitFacts = {
  identity: PublisherVerdict;
  membership: MembershipVerdict;
  movedFrom: string | null;
  repository: string | null;
  commit: string | null;
  trustedItemFacts: PublisherFacts;
  reasons: readonly string[];
  grantsTrust: false;
};

const FULL_SHA = /^(?:[a-f\d]{40}|[a-f\d]{64})$/i;
const REPO_PATTERN =
  /^(?:github\.com\/)?([A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?)\/([A-Za-z0-9._-]+)$/;
const UNKNOWN_REASONS = new Set<
  Extract<CommitMembership, { status: "unknown" }>["reason"]
>(["offline", "rate-limited", "not-found", "moved", "invalid-response"]);

function asciiLower(value: string): string | null {
  let result = "";
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code > 0x7f) return null;
    result +=
      code >= 0x41 && code <= 0x5a
        ? String.fromCharCode(code + 0x20)
        : value[i];
  }
  return result;
}

function normalizeCanonicalRepo(value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0 || value.length > 200) {
    return null;
  }
  const match = REPO_PATTERN.exec(value);
  if (match === null) return null;
  const owner = match[1];
  const name = match[2];
  if (name === "." || name === "..") return null;
  const lowerOwner = asciiLower(owner);
  const lowerName = asciiLower(name);
  if (lowerOwner === null || lowerName === null) return null;
  return `github.com/${lowerOwner}/${lowerName}`;
}

function toTrustedPublisher(
  identity: PublisherVerdict,
): TrustedItem["publisher"] {
  if (identity.status === "official") {
    return Object.freeze({
      status: "official",
      providerId: identity.provider.id,
    });
  }
  return Object.freeze({ status: identity.status });
}

function describeUnknownMembership(
  reason: Extract<CommitMembership, { status: "unknown" }>["reason"],
  repository: string,
  commit: string,
): string {
  switch (reason) {
    case "offline":
      return `Default-branch membership check for "${repository}" at ${commit} is offline or unavailable.`;
    case "rate-limited":
      return `Default-branch membership check for "${repository}" at ${commit} was rate-limited.`;
    case "not-found":
      return `Default-branch membership check could not find "${repository}" or commit ${commit}.`;
    case "moved":
      return `Default-branch membership check reported that "${repository}" moved before verification completed.`;
    case "invalid-response":
      return `Default-branch membership check returned an invalid response for "${repository}" at ${commit}.`;
  }
}

function evaluateMembership(
  resolvedRepository: string | null,
  movedFrom: string | null,
  rawCommit: unknown,
  evidence: DefaultBranchEvidence | null | undefined,
): { commit: string | null; membership: MembershipVerdict } {
  if (typeof rawCommit !== "string" || !FULL_SHA.test(rawCommit)) {
    return {
      commit: null,
      membership: {
        status: "unknown",
        repository: resolvedRepository,
        commit: null,
        cause: "invalid-commit",
        reason:
          "Skill commit must be a full 40 or 64 character hexadecimal SHA.",
      },
    };
  }

  const commit = rawCommit.toLowerCase();

  if (resolvedRepository === null) {
    return {
      commit,
      membership: {
        status: "unknown",
        repository: null,
        commit,
        cause: "unresolved-repository",
        reason:
          "Repository identity could not be resolved, so default-branch membership cannot be verified.",
      },
    };
  }

  if (evidence === null || evidence === undefined) {
    return {
      commit,
      membership: {
        status: "unknown",
        repository: resolvedRepository,
        commit,
        cause: "missing-evidence",
        reason: `Default-branch evidence is unavailable for "${resolvedRepository}" at ${commit}.`,
      },
    };
  }

  if (typeof evidence !== "object" || Array.isArray(evidence)) {
    return {
      commit,
      membership: {
        status: "unknown",
        repository: resolvedRepository,
        commit,
        cause: "invalid-evidence",
        reason: "Default-branch evidence is malformed.",
      },
    };
  }

  const evidenceRepo = normalizeCanonicalRepo(evidence.repository);
  if (evidenceRepo === null) {
    return {
      commit,
      membership: {
        status: "unknown",
        repository: resolvedRepository,
        commit,
        cause: "invalid-evidence",
        reason:
          "Default-branch evidence has a missing or malformed repository.",
      },
    };
  }

  const normalizedResolvedRepo = normalizeCanonicalRepo(resolvedRepository);
  if (
    normalizedResolvedRepo === null ||
    evidenceRepo !== normalizedResolvedRepo
  ) {
    const reason =
      movedFrom !== null
        ? `Repository moved from "${movedFrom}" to "${resolvedRepository}", so default-branch evidence for "${evidenceRepo}" does not match the resolved repository.`
        : `Default-branch evidence is for "${evidenceRepo}", which does not match resolved repository "${resolvedRepository}".`;
    return {
      commit,
      membership: {
        status: "unknown",
        repository: resolvedRepository,
        commit,
        cause: "repository-mismatch",
        reason,
      },
    };
  }

  if (typeof evidence.commit !== "string" || !FULL_SHA.test(evidence.commit)) {
    return {
      commit,
      membership: {
        status: "unknown",
        repository: resolvedRepository,
        commit,
        cause: "invalid-evidence",
        reason:
          "Default-branch evidence has a missing or malformed commit SHA.",
      },
    };
  }

  const evidenceCommit = evidence.commit.toLowerCase();
  if (evidenceCommit !== commit) {
    return {
      commit,
      membership: {
        status: "unknown",
        repository: resolvedRepository,
        commit,
        cause: "commit-mismatch",
        reason: `Default-branch evidence is for commit ${evidenceCommit}, which does not match skill commit ${commit}.`,
      },
    };
  }

  const rawMembership = evidence.membership;
  if (
    typeof rawMembership !== "object" ||
    rawMembership === null ||
    Array.isArray(rawMembership)
  ) {
    return {
      commit,
      membership: {
        status: "unknown",
        repository: resolvedRepository,
        commit,
        cause: "invalid-evidence",
        reason: "Default-branch evidence membership payload is malformed.",
      },
    };
  }

  const value = rawMembership as Record<string, unknown>;
  if (value.status === "member") {
    if (
      typeof value.branch !== "string" ||
      value.branch.length === 0 ||
      typeof value.tip !== "string" ||
      !FULL_SHA.test(value.tip)
    ) {
      return {
        commit,
        membership: {
          status: "unknown",
          repository: resolvedRepository,
          commit,
          cause: "invalid-evidence",
          reason:
            "Default-branch member evidence is missing a valid branch or tip commit.",
        },
      };
    }
    return {
      commit,
      membership: {
        status: "verified",
        repository: resolvedRepository,
        commit,
        branch: value.branch,
        tip: value.tip.toLowerCase(),
      },
    };
  }

  if (value.status === "not-member") {
    if (
      typeof value.branch !== "string" ||
      value.branch.length === 0 ||
      typeof value.tip !== "string" ||
      !FULL_SHA.test(value.tip)
    ) {
      return {
        commit,
        membership: {
          status: "unknown",
          repository: resolvedRepository,
          commit,
          cause: "invalid-evidence",
          reason:
            "Default-branch not-member evidence is missing a valid branch or tip commit.",
        },
      };
    }
    return {
      commit,
      membership: {
        status: "not-member",
        repository: resolvedRepository,
        commit,
        branch: value.branch,
        tip: value.tip.toLowerCase(),
        reason: `Commit ${commit} is not on the default branch "${value.branch}" of "${resolvedRepository}".`,
      },
    };
  }

  if (
    value.status === "unknown" &&
    typeof value.reason === "string" &&
    UNKNOWN_REASONS.has(
      value.reason as Extract<
        CommitMembership,
        { status: "unknown" }
      >["reason"],
    )
  ) {
    const cause = value.reason as Extract<
      CommitMembership,
      { status: "unknown" }
    >["reason"];
    const base: Extract<MembershipVerdict, { status: "unknown" }> = {
      status: "unknown",
      repository: resolvedRepository,
      commit,
      cause,
      reason: describeUnknownMembership(cause, resolvedRepository, commit),
    };
    if (typeof value.retryAt === "number" && Number.isFinite(value.retryAt)) {
      base.retryAt = value.retryAt;
    }
    return { commit, membership: base };
  }

  return {
    commit,
    membership: {
      status: "unknown",
      repository: resolvedRepository,
      commit,
      cause: "invalid-evidence",
      reason: "Default-branch evidence has an unrecognized membership status.",
    },
  };
}

export async function resolvePublisherCommitFacts(
  skill: SkillRevision,
  lookUp: LookUpRepository,
  evidence: DefaultBranchEvidence | null | undefined,
  providers: readonly KnownProvider[] = KNOWN_PROVIDERS,
): Promise<PublisherCommitFacts> {
  const skillSnapshot: SkillRevision = {
    repo: skill.repo,
    commit: skill.commit,
    ...(skill.provider === undefined ? {} : { provider: skill.provider }),
    ...(skill.official === undefined
      ? {}
      : { official: { basis: skill.official.basis } }),
  };
  const evidenceSnapshot: DefaultBranchEvidence | null | undefined =
    evidence == null
      ? evidence
      : {
          repository: evidence.repository,
          commit: evidence.commit,
          membership:
            evidence.membership.status === "member" ||
            evidence.membership.status === "not-member"
              ? {
                  status: evidence.membership.status,
                  branch: evidence.membership.branch,
                  tip: evidence.membership.tip,
                }
              : {
                  status: evidence.membership.status,
                  reason: evidence.membership.reason,
                  ...(evidence.membership.retryAt === undefined
                    ? {}
                    : { retryAt: evidence.membership.retryAt }),
                },
        };
  const providerSnapshot = providers.map((provider) => ({
    id: provider.id,
    name: provider.name,
    organization: provider.organization,
    organizationId: provider.organizationId,
  }));

  const identity = await resolvePublisher(
    {
      repo: skillSnapshot.repo,
      provider: skillSnapshot.provider,
      official: skillSnapshot.official,
    },
    lookUp,
    providerSnapshot,
  );

  const repository = identity.status === "unknown" ? null : identity.repository;
  const movedFrom = identity.status === "unknown" ? null : identity.movedFrom;

  const { commit, membership } = evaluateMembership(
    repository,
    movedFrom,
    skillSnapshot.commit,
    evidenceSnapshot,
  );

  const trustedItemFacts: PublisherFacts = Object.freeze({
    publisher: toTrustedPublisher(identity),
    commitOnDefaultBranch: membership.status === "verified",
  });

  const reasons: string[] = [];
  if (identity.status === "unofficial" || identity.status === "unknown") {
    reasons.push(identity.reason);
  }
  if (movedFrom !== null && repository !== null) {
    reasons.push(`Repository moved from "${movedFrom}" to "${repository}".`);
  }
  if (membership.status === "not-member" || membership.status === "unknown") {
    reasons.push(membership.reason);
  }

  return {
    identity,
    membership,
    movedFrom,
    repository,
    commit,
    trustedItemFacts,
    reasons: Object.freeze(reasons),
    grantsTrust: false,
  };
}

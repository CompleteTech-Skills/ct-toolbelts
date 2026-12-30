import type { ApprovalDecision } from "../../core/src/approval-decisions.ts";
import type { ApprovalItem, ApprovalRequest } from "./belt-approval.ts";

export type ProviderEvidenceMember = {
  readonly id: string;
  readonly kind: ApprovalItem["kind"];
  readonly name: string;
  readonly version: string;
  readonly trust: string;
  readonly flags: readonly string[];
  readonly outcome: ApprovalDecision["outcome"];
  readonly reason: string;
  readonly requiresHumanApproval: boolean;
};

export type ProviderRepositoryEvidence = {
  readonly repository: string;
  readonly folders: readonly ProviderFolderEvidence[];
};

export type ProviderFolderEvidence = {
  readonly path: string;
  readonly skills: readonly ProviderEvidenceMember[];
};

export type ProviderServerEvidence = {
  readonly server: string;
  readonly tools: readonly ProviderEvidenceMember[];
};

export type ProviderReviewEvidence = {
  readonly provider: string | null;
  readonly label: string;
  readonly repositories: readonly ProviderRepositoryEvidence[];
  readonly servers: readonly ProviderServerEvidence[];
  readonly unknownOrigins: readonly ProviderEvidenceMember[];
  readonly questions: readonly ProviderEvidenceMember[];
};

export type BeltReviewProviderEvidence = {
  readonly requestId: string;
  readonly belt: string;
  readonly providers: readonly ProviderReviewEvidence[];
  readonly questions: readonly ProviderEvidenceMember[];
};

type MutableProviderGroup = {
  provider: string | null;
  repositories: Map<string, Map<string, ProviderEvidenceMember[]>>;
  servers: Map<string, ProviderEvidenceMember[]>;
  unknownOrigins: ProviderEvidenceMember[];
  questions: ProviderEvidenceMember[];
};

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function providerKey(provider: string | null): string {
  return provider === null ? "unknown-provider" : `provider:${provider}`;
}

function memberFor(item: ApprovalItem): ProviderEvidenceMember {
  return {
    id: item.id,
    kind: item.kind,
    name: item.name,
    version: item.version,
    trust: item.trust,
    flags: [...item.flags],
    outcome: item.decision.outcome,
    reason: item.decision.reason,
    requiresHumanApproval: item.decision.requiresHumanApproval,
  };
}

function sortedMembers(
  members: readonly ProviderEvidenceMember[],
): ProviderEvidenceMember[] {
  return [...members].sort(
    (left, right) =>
      compareCodeUnits(left.name, right.name) ||
      compareCodeUnits(left.id, right.id),
  );
}

function originMatchesItem(item: ApprovalItem): boolean {
  if (item.kind === "skill") return item.origin?.kind === "skill";
  return item.origin?.kind === "tool";
}

/** Derive a stable, read-only origin breakdown from a prepared approval request. */
export function beltReviewProviderEvidence(
  request: ApprovalRequest,
): BeltReviewProviderEvidence {
  const groups = new Map<string, MutableProviderGroup>();
  const allQuestions: ProviderEvidenceMember[] = [];

  function groupFor(provider: string | null): MutableProviderGroup {
    const key = providerKey(provider);
    let group = groups.get(key);
    if (group === undefined) {
      group = {
        provider,
        repositories: new Map(),
        servers: new Map(),
        unknownOrigins: [],
        questions: [],
      };
      groups.set(key, group);
    }
    return group;
  }

  for (const item of request.items) {
    const group = groupFor(item.provider);
    const member = memberFor(item);
    if (item.decision.outcome === "approval-required") {
      group.questions.push(member);
      allQuestions.push(member);
    }

    if (!originMatchesItem(item)) {
      group.unknownOrigins.push(member);
    } else if (item.origin?.kind === "skill") {
      const folders = group.repositories.get(item.origin.repo) ?? new Map();
      const skills = folders.get(item.origin.path) ?? [];
      skills.push(member);
      folders.set(item.origin.path, skills);
      group.repositories.set(item.origin.repo, folders);
    } else if (item.origin?.kind === "tool") {
      const tools = group.servers.get(item.origin.server) ?? [];
      tools.push(member);
      group.servers.set(item.origin.server, tools);
    }
  }

  const providers = [...groups.values()]
    .sort((left, right) => {
      if (left.provider === null) return right.provider === null ? 0 : 1;
      if (right.provider === null) return -1;
      return compareCodeUnits(left.provider, right.provider);
    })
    .map((group): ProviderReviewEvidence => ({
      provider: group.provider,
      label: group.provider ?? "Provider not known",
      repositories: [...group.repositories]
        .sort(([left], [right]) => compareCodeUnits(left, right))
        .map(([repository, folders]) => ({
          repository,
          folders: [...folders]
            .sort(([left], [right]) => compareCodeUnits(left, right))
            .map(([path, skills]) => ({
              path,
              skills: sortedMembers(skills),
            })),
        })),
      servers: [...group.servers]
        .sort(([left], [right]) => compareCodeUnits(left, right))
        .map(([server, tools]) => ({
          server,
          tools: sortedMembers(tools),
        })),
      unknownOrigins: sortedMembers(group.unknownOrigins),
      questions: sortedMembers(group.questions),
    }));

  return {
    requestId: request.requestId,
    belt: request.belt,
    providers,
    questions: sortedMembers(allQuestions),
  };
}

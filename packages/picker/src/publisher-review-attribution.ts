import type { PublisherCommitFacts } from "../../core/src/publisher-commit-facts.ts";

export type PublisherReviewEntry = {
  path: string;
  facts: PublisherCommitFacts;
};

function plain(value: string): string {
  return value.replace(/[\r\n\t]+/g, " ").trim();
}

function repositoryOwner(repository: string | null): string | null {
  if (repository === null) return null;
  const parts = repository.split("/");
  return parts.length === 3 ? parts[1] : null;
}

function publisherSummary(facts: PublisherCommitFacts): string {
  if (facts.identity.status === "official") {
    return `known provider ${facts.identity.provider.name}`;
  }
  if (facts.identity.status === "unofficial") {
    return "not a known provider";
  }
  return "unknown";
}

function membershipSummary(facts: PublisherCommitFacts): string {
  const membership = facts.membership;
  if (membership.status === "verified") {
    return `verified on default branch "${plain(membership.branch)}"`;
  }
  if (membership.status === "not-member") {
    return `not on default branch "${plain(membership.branch)}"`;
  }
  return `unknown (${plain(membership.reason)})`;
}

/** Render repository ownership and exact-commit evidence as read-only picker text. */
export function renderPublisherReviewAttribution(
  entries: readonly PublisherReviewEntry[],
): string {
  return entries
    .map(({ path, facts }) => {
      const lines = [`Path: ${plain(path)}`];
      const owner = repositoryOwner(facts.repository);
      if (facts.repository === null) {
        lines.push("Resolved repository owner: unknown.");
      } else {
        lines.push(
          `Resolved repository: ${plain(facts.repository)}; owner: ${plain(owner ?? "unknown")} (${publisherSummary(facts)}).`,
        );
      }

      if (facts.movedFrom !== null) {
        lines.push(`Previous location: ${plain(facts.movedFrom)}.`);
      }

      if (facts.commit === null) {
        lines.push(
          "Exact commit: unknown; default-branch membership: unknown.",
        );
      } else {
        lines.push(
          `Exact commit ${plain(facts.commit)}; default-branch membership: ${membershipSummary(facts)}.`,
        );
      }

      for (const reason of facts.reasons) {
        lines.push(`Review note: ${plain(reason)}`);
      }
      if (
        facts.membership.status === "unknown" &&
        facts.membership.retryAt !== undefined
      ) {
        const retryDate = new Date(facts.membership.retryAt);
        if (Number.isFinite(retryDate.getTime())) {
          lines.push(`Retry date: ${retryDate.toISOString()}.`);
        }
      }
      return lines.join("\n");
    })
    .join("\n\n");
}

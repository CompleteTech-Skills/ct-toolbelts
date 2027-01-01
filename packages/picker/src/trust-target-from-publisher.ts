/** Build a proposal-only trust review target from listing and publisher evidence. */

import type { PublisherCommitFacts } from "../../core/src/publisher-commit-facts.ts";
import type { TrustScopeReviewTarget } from "./trust-scope-review.ts";

export type TrustTargetListing = {
  readonly source: string;
  readonly repo: string;
  readonly path: string;
  readonly commit: string;
  readonly facts: PublisherCommitFacts;
};

export type TrustTargetFromPublisherInput = {
  readonly reviewId: string;
  readonly skillId: string;
  readonly skillName: string;
  readonly listings: readonly TrustTargetListing[];
};

function assertText(value: unknown, field: string): asserts value is string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new TypeError(`Trust target ${field} must be a non-empty string`);
  }
}

function normalizeIdentity(value: string): string | null {
  for (let i = 0; i < value.length; i += 1) {
    if (value.charCodeAt(i) > 0x7f) return null;
  }
  return value.toLowerCase();
}

function assertListing(listing: TrustTargetListing): void {
  if (
    listing === null ||
    typeof listing !== "object" ||
    Array.isArray(listing)
  ) {
    throw new TypeError("Trust target listing must be an object");
  }
  assertText(listing.source, "source");
  assertText(listing.repo, "repository");
  assertText(listing.path, "path");
  assertText(listing.commit, "commit");
  if (
    /[^\x00-\x7f]/.test(listing.repo) ||
    /[^\x00-\x7f]/.test(listing.commit)
  ) {
    throw new TypeError(
      "Trust target listings must identify the same repository, path, and revision",
    );
  }
  if (
    listing.facts === null ||
    typeof listing.facts !== "object" ||
    Array.isArray(listing.facts)
  ) {
    throw new TypeError("Trust target publisher facts must be an object");
  }
}

/** Create one exact skill review target, retaining sources only for matching identity and revision. */
export function trustTargetFromPublisher(
  input: TrustTargetFromPublisherInput,
): TrustScopeReviewTarget {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("Trust target input must be an object");
  }
  assertText(input.reviewId, "reviewId");
  assertText(input.skillId, "skillId");
  assertText(input.skillName, "skillName");
  if (!Array.isArray(input.listings) || input.listings.length === 0) {
    throw new TypeError("Trust target needs at least one listing");
  }

  const first = input.listings[0]!;
  assertListing(first);
  const firstRepository = normalizeIdentity(first.repo);
  const firstCommit = normalizeIdentity(first.commit);
  const sources: string[] = [];
  const seenSources = new Set<string>();
  let provider: TrustScopeReviewTarget["provider"] = { status: "unknown" };
  let providerAgrees = true;

  for (const listing of input.listings) {
    assertListing(listing);
    if (
      normalizeIdentity(listing.repo) !== firstRepository ||
      listing.path !== first.path ||
      normalizeIdentity(listing.commit) !== firstCommit
    ) {
      throw new TypeError(
        "Trust target listings must identify the same repository, path, and revision",
      );
    }
    if (seenSources.has(listing.source)) {
      throw new TypeError("Trust target listing sources must be distinct");
    }
    seenSources.add(listing.source);
    const facts = listing.facts;
    const listingRepository = normalizeIdentity(listing.repo);
    const listingCommit = normalizeIdentity(listing.commit);
    const listingAgrees =
      normalizeIdentity(facts.repository ?? "") === listingRepository &&
      normalizeIdentity(facts.commit ?? "") === listingCommit &&
      facts.movedFrom === null &&
      facts.membership.status === "verified" &&
      normalizeIdentity(facts.membership.repository ?? "") ===
        listingRepository &&
      normalizeIdentity(facts.membership.commit ?? "") === listingCommit;
    if (!listingAgrees) {
      providerAgrees = false;
      continue;
    }

    sources.push(listing.source);
    if (
      facts.identity.status !== "official" ||
      normalizeIdentity(facts.identity.repository ?? "") !==
        listingRepository ||
      facts.identity.movedFrom !== null
    ) {
      providerAgrees = false;
      continue;
    }

    const candidate = {
      status: "verified" as const,
      id: facts.identity.provider.id,
      name: facts.identity.provider.name,
    };
    if (provider.status === "unknown") provider = candidate;
    else if (provider.id !== candidate.id || provider.name !== candidate.name)
      providerAgrees = false;
  }

  return Object.freeze({
    reviewId: input.reviewId,
    skillId: input.skillId,
    skillName: input.skillName,
    repo: firstRepository ?? first.repo,
    path: first.path,
    provider:
      providerAgrees && provider.status === "verified"
        ? provider
        : { status: "unknown" as const },
    sources: Object.freeze(sources),
  });
}

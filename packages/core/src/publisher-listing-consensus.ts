import {
  resolvePublisher,
  type KnownProvider,
  type LookUpRepository,
  type PublisherVerdict,
} from "./publisher-identity.ts";

type PublisherListing = {
  source: string;
  repo?: string;
  provider?: string;
  official?: { basis: string };
  listingUrl?: string;
};

type VerifiedOwner =
  | {
      status: "official";
      providerId: string;
      providerName: string;
      repository: string;
    }
  | { status: "unknown"; reason: string };

type ListingComparison = {
  source: string;
  listingUrl: string | null;
  comparison: "agrees" | "disagrees" | "unknown";
  verdict: PublisherVerdict;
  officialMarker: { basis: string } | null;
};

export type PublisherListingConsensus = {
  verifiedOwner: VerifiedOwner;
  listings: ListingComparison[];
};

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function verifiedOwnerFrom(verdict: PublisherVerdict): VerifiedOwner {
  return verdict.status === "official"
    ? {
        status: "official",
        providerId: verdict.provider.id,
        providerName: verdict.provider.name,
        repository: verdict.repository,
      }
    : { status: "unknown", reason: verdict.reason };
}

/** Compare original source listings with independently resolved owner evidence. */
export async function comparePublisherListings(
  verifiedRepository: string,
  listings: readonly PublisherListing[],
  lookUp: LookUpRepository,
  providers?: readonly KnownProvider[],
): Promise<PublisherListingConsensus> {
  const verifiedVerdict = await resolvePublisher(
    { repo: verifiedRepository },
    lookUp,
    providers,
  );
  const verifiedOwner = verifiedOwnerFrom(verifiedVerdict);
  const comparisons = await Promise.all(
    listings.map(async (listing): Promise<ListingComparison> => {
      const verdict = await resolvePublisher(listing, lookUp, providers);
      const comparison =
        verifiedOwner.status !== "official" || verdict.status === "unknown"
          ? "unknown"
          : verdict.status === "official" &&
              verdict.provider.id === verifiedOwner.providerId
            ? "agrees"
            : "disagrees";
      return {
        source: listing.source,
        listingUrl: listing.listingUrl ?? null,
        comparison,
        verdict,
        officialMarker:
          listing.official === undefined
            ? null
            : { basis: listing.official.basis },
      };
    }),
  );
  comparisons.sort(
    (left, right) =>
      compareText(left.source, right.source) ||
      compareText(left.listingUrl ?? "", right.listingUrl ?? "") ||
      compareText(JSON.stringify(left), JSON.stringify(right)),
  );
  return { verifiedOwner, listings: comparisons };
}

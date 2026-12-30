export type RepositoryOwner =
  | {
      status: "found";
      fullName: string;
      owner: string;
      ownerId: number;
      ownerKind: "organization" | "user";
    }
  | { status: "not-found" | "unavailable" };

export type LookUpRepository = (repo: string) => Promise<RepositoryOwner>;

export type KnownProvider = {
  id: string;
  name: string;
  organization: string;
  organizationId: number;
};

export const KNOWN_PROVIDERS: readonly KnownProvider[] = Object.freeze([
  Object.freeze({
    id: "anthropic",
    name: "Anthropic",
    organization: "anthropics",
    organizationId: 76263028,
  }),
  Object.freeze({
    id: "openai",
    name: "OpenAI",
    organization: "openai",
    organizationId: 14957082,
  }),
  Object.freeze({
    id: "github",
    name: "GitHub",
    organization: "github",
    organizationId: 9919,
  }),
  Object.freeze({
    id: "microsoft",
    name: "Microsoft",
    organization: "microsoft",
    organizationId: 6154722,
  }),
  Object.freeze({
    id: "vercel",
    name: "Vercel",
    organization: "vercel",
    organizationId: 14985020,
  }),
  Object.freeze({
    id: "supabase",
    name: "Supabase",
    organization: "supabase",
    organizationId: 54469796,
  }),
  Object.freeze({
    id: "hugging-face",
    name: "Hugging Face",
    organization: "huggingface",
    organizationId: 25720743,
  }),
]);

export type PublisherVerdict =
  | {
      status: "official";
      provider: KnownProvider;
      repository: string;
      movedFrom: string | null;
    }
  | {
      status: "unofficial";
      organization: string | null;
      repository: string;
      movedFrom: string | null;
      reason: string;
    }
  | { status: "unknown"; reason: string };

const REPO_PATTERN =
  /^github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?)\/([A-Za-z0-9._-]+)$/;

function parseRepo(repo: unknown): { owner: string; repo: string } | null {
  if (typeof repo !== "string" || repo.length > 200) return null;
  const match = REPO_PATTERN.exec(repo);
  if (!match) return null;
  const name = match[2];
  if (name === "." || name === "..") return null;
  return { owner: match[1], repo };
}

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

function asciiEqualsIgnoreCase(a: string, b: string): boolean {
  const lowerA = asciiLower(a);
  const lowerB = asciiLower(b);
  return lowerA !== null && lowerB !== null && lowerA === lowerB;
}

function matchesProviderClaim(
  claimed: string,
  provider: KnownProvider,
): boolean {
  return (
    asciiEqualsIgnoreCase(claimed, provider.id) ||
    asciiEqualsIgnoreCase(claimed, provider.name) ||
    asciiEqualsIgnoreCase(claimed, provider.organization)
  );
}

function toCanonicalRepo(fullName: string): string {
  return fullName.startsWith("github.com/")
    ? fullName
    : `github.com/${fullName}`;
}

export async function resolvePublisher(
  listing: {
    repo?: string;
    provider?: string;
    official?: { basis: string };
  },
  lookUp: LookUpRepository,
  providers: readonly KnownProvider[] = KNOWN_PROVIDERS,
): Promise<PublisherVerdict> {
  const parsed = parseRepo(listing.repo);
  if (parsed === null) {
    return {
      status: "unknown",
      reason:
        listing.repo === undefined
          ? "Listing has no repository."
          : "Listing repository is malformed.",
    };
  }

  let ownerResult: RepositoryOwner;
  try {
    ownerResult = await lookUp(parsed.repo);
  } catch {
    return { status: "unknown", reason: "Repository lookup failed." };
  }

  if (ownerResult === null || typeof ownerResult !== "object") {
    return {
      status: "unknown",
      reason: "Repository lookup returned an invalid result.",
    };
  }
  if (ownerResult.status === "not-found") {
    return { status: "unknown", reason: "Repository was not found." };
  }
  if (ownerResult.status === "unavailable") {
    return { status: "unknown", reason: "Repository lookup is unavailable." };
  }
  if (ownerResult.status !== "found") {
    return {
      status: "unknown",
      reason: "Repository lookup returned an unrecognized status.",
    };
  }

  if (
    typeof ownerResult.fullName !== "string" ||
    ownerResult.fullName.length === 0 ||
    typeof ownerResult.owner !== "string" ||
    ownerResult.owner.length === 0 ||
    typeof ownerResult.ownerId !== "number" ||
    !Number.isSafeInteger(ownerResult.ownerId) ||
    ownerResult.ownerId <= 0 ||
    (ownerResult.ownerKind !== "organization" &&
      ownerResult.ownerKind !== "user")
  ) {
    return {
      status: "unknown",
      reason: "Repository lookup returned incomplete owner details.",
    };
  }

  const repository = toCanonicalRepo(ownerResult.fullName);
  const movedFrom = asciiEqualsIgnoreCase(repository, parsed.repo)
    ? null
    : parsed.repo;

  const claimedProvider =
    typeof listing.provider === "string" && listing.provider.trim().length > 0
      ? listing.provider
      : null;

  if (ownerResult.ownerKind === "organization") {
    const matched = providers.find(
      (provider) =>
        asciiEqualsIgnoreCase(ownerResult.owner, provider.organization) &&
        ownerResult.ownerId === provider.organizationId,
    );

    if (matched !== undefined) {
      if (
        claimedProvider !== null &&
        !matchesProviderClaim(claimedProvider, matched)
      ) {
        return {
          status: "unofficial",
          organization: ownerResult.owner,
          repository,
          movedFrom,
          reason: `Listing provider "${claimedProvider}" disagrees with repository owner "${ownerResult.owner}" (${matched.name}).`,
        };
      }
      return {
        status: "official",
        provider: Object.freeze({
          id: matched.id,
          name: matched.name,
          organization: matched.organization,
          organizationId: matched.organizationId,
        }),
        repository,
        movedFrom,
      };
    }
  }

  const organization =
    ownerResult.ownerKind === "organization" ? ownerResult.owner : null;
  const nameMatch =
    ownerResult.ownerKind === "organization"
      ? providers.find((provider) =>
          asciiEqualsIgnoreCase(ownerResult.owner, provider.organization),
        )
      : undefined;
  const previousKnown =
    movedFrom !== null
      ? providers.find((provider) =>
          asciiEqualsIgnoreCase(parsed.owner, provider.organization),
        )
      : undefined;

  let reason: string;
  if (previousKnown !== undefined) {
    reason = `Repository moved out of known provider organization "${previousKnown.organization}" (${movedFrom}) to "${ownerResult.owner}".`;
  } else if (ownerResult.ownerKind === "user") {
    reason = `Repository is owned by GitHub user "${ownerResult.owner}", not a known provider organization.`;
  } else if (nameMatch !== undefined) {
    reason = `Organization "${ownerResult.owner}" has ID ${ownerResult.ownerId}, which does not match known provider ${nameMatch.name} (ID ${nameMatch.organizationId}).`;
  } else {
    reason = `Repository owner "${ownerResult.owner}" is not a known provider organization.`;
  }

  if (claimedProvider !== null) {
    reason += ` Listing provider "${claimedProvider}" disagrees with repository owner "${ownerResult.owner}".`;
  }
  if (listing.official !== undefined) {
    reason += ` Listing official marker (${listing.official.basis}) disagrees with repository owner "${ownerResult.owner}".`;
  }

  return {
    status: "unofficial",
    organization,
    repository,
    movedFrom,
    reason,
  };
}

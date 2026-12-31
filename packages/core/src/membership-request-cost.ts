export type MembershipRequestKind = "repository" | "branch" | "comparison";

export type MembershipRequestCounts = Record<MembershipRequestKind, number> & {
  total: number;
};

export type CountedMembershipTransport = {
  fetch: typeof fetch;
  counts: MembershipRequestCounts;
};

/** Wrap a fixture transport and count calls by the endpoint used by the checker. */
export function countMembershipRequests(
  transport: typeof fetch,
): CountedMembershipTransport {
  const counts: MembershipRequestCounts = {
    repository: 0,
    branch: 0,
    comparison: 0,
    total: 0,
  };

  return {
    counts,
    fetch: async (input, init) => {
      const url = String(input);
      let kind: MembershipRequestKind;
      if (/\/repos\/[^/]+\/[^/]+$/.test(new URL(url).pathname)) {
        kind = "repository";
      } else if (new URL(url).pathname.includes("/branches/")) {
        kind = "branch";
      } else if (new URL(url).pathname.includes("/compare/")) {
        kind = "comparison";
      } else {
        throw new TypeError("Unrecognized membership request URL");
      }
      counts[kind] += 1;
      counts.total += 1;
      return transport(input, init);
    },
  };
}

import { sortForApproval } from "./belt-approval.ts";
import type { ApprovalItem, ApprovalRequest } from "./belt-approval.ts";

export type BeltReviewPartition = "ask" | "covered" | "blocked";

export type TrustVariationItem = {
  readonly id: string;
  readonly kind: ApprovalItem["kind"];
  readonly name: string;
  readonly version: string;
  readonly partition: BeltReviewPartition;
  readonly flags: readonly string[];
};

export type ProviderTrustVariation = {
  /** Null means the request has no provider for these items. */
  readonly provider: string | null;
  readonly label: string;
  readonly trustLabels: readonly {
    readonly trust: string;
    readonly items: readonly TrustVariationItem[];
  }[];
};

export type BeltReviewTrustVariation = {
  readonly requestId: string;
  readonly belt: string;
  readonly providers: readonly ProviderTrustVariation[];
};

const UNKNOWN_PROVIDER_LABEL = "Provider not known";

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Build a read-only view of the current trust labels and review partitions. */
export function beltReviewTrustVariation(
  request: ApprovalRequest,
): BeltReviewTrustVariation {
  const partitions = sortForApproval(request.items);
  const providers = new Map<
    string,
    {
      provider: string | null;
      trustLabels: Map<string, TrustVariationItem[]>;
    }
  >();

  function add(item: ApprovalItem, partition: BeltReviewPartition): void {
    const providerKey =
      item.provider === null ? "unknown-provider" : `provider:${item.provider}`;
    let provider = providers.get(providerKey);
    if (provider === undefined) {
      provider = { provider: item.provider, trustLabels: new Map() };
      providers.set(providerKey, provider);
    }
    const items = provider.trustLabels.get(item.trust) ?? [];
    items.push({
      id: item.id,
      kind: item.kind,
      name: item.name,
      version: item.version,
      partition,
      flags: [...item.flags],
    });
    provider.trustLabels.set(item.trust, items);
  }

  for (const item of partitions.ask) add(item, "ask");
  for (const item of partitions.covered) add(item, "covered");
  for (const item of partitions.blocked) add(item, "blocked");

  return {
    requestId: request.requestId,
    belt: request.belt,
    providers: [...providers.values()]
      .sort((left, right) => {
        if (left.provider === null) return right.provider === null ? 0 : 1;
        if (right.provider === null) return -1;
        return compareCodeUnits(left.provider, right.provider);
      })
      .map(({ provider, trustLabels }) => ({
        provider,
        label: provider ?? UNKNOWN_PROVIDER_LABEL,
        trustLabels: [...trustLabels.entries()]
          .sort(([left], [right]) => compareCodeUnits(left, right))
          .map(([trust, items]) => ({
            trust,
            items: items.sort(
              (left, right) =>
                compareCodeUnits(left.name, right.name) ||
                compareCodeUnits(left.version, right.version) ||
                compareCodeUnits(left.id, right.id),
            ),
          })),
      })),
  };
}

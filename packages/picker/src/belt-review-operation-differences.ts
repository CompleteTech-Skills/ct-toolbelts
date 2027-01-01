import type { Belt } from "../../core/src/belt-reader.ts";
import type { ApprovalItem, ApprovalRequest } from "./belt-approval.ts";
import { beltReviewRequest } from "./belt-review-rows.ts";
import type { BeltReviewFact } from "./belt-review-rows.ts";

export type BeltReviewOperationPair = {
  readonly id: string;
  readonly download: ApprovalItem;
  readonly load: ApprovalItem;
};

export type BeltReviewOperationDifferences = {
  readonly readOnly: true;
  readonly requestId: string;
  readonly belt: string;
  readonly downloadOnly: readonly ApprovalItem[];
  readonly loadOnly: readonly ApprovalItem[];
  readonly both: readonly BeltReviewOperationPair[];
};

function attentionItems(request: ApprovalRequest): Map<string, ApprovalItem> {
  return new Map(
    request.items
      .filter((item) => item.decision.requiresHumanApproval)
      .map((item) => [item.id, item]),
  );
}

/** Compare read only attention rows built from separate download and load facts. */
export function compareBeltReviewOperationDifferences(
  belt: Belt,
  requestId: string,
  downloadFacts: readonly BeltReviewFact[],
  loadFacts: readonly BeltReviewFact[],
): BeltReviewOperationDifferences {
  const download = attentionItems(
    beltReviewRequest(belt, `${requestId}:download`, downloadFacts),
  );
  const load = attentionItems(
    beltReviewRequest(belt, `${requestId}:load`, loadFacts),
  );
  const downloadOnly: ApprovalItem[] = [];
  const loadOnly: ApprovalItem[] = [];
  const both: BeltReviewOperationPair[] = [];

  for (const [id, item] of download) {
    const loadItem = load.get(id);
    if (loadItem === undefined) downloadOnly.push(item);
    else both.push({ id, download: item, load: loadItem });
  }
  for (const [id, item] of load) {
    if (!download.has(id)) loadOnly.push(item);
  }

  return {
    readOnly: true,
    requestId,
    belt: belt.name,
    downloadOnly,
    loadOnly,
    both,
  };
}

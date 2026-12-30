/** Pure adapter from ToolReview change details to a plain-text update notice. */

import type { ApprovalDecision } from "./approval-decisions.ts";
import type { ToolFieldChange, ToolReview } from "./tool-update.ts";
import { createUpdateNotice, type UpdateNotice } from "./update-notice.ts";

const fingerprintPattern = /^sha256:[0-9a-f]{64}$/;
const allowedFields: ReadonlySet<string> = new Set<ToolFieldChange["field"]>([
  "description",
  "inputSchema",
  "outputSchema",
  "annotations",
]);

function changedFieldNames(
  changes: readonly ToolFieldChange[],
): readonly string[] {
  if (!Array.isArray(changes)) return [];
  const seen = new Set<string>();
  const names: string[] = [];
  for (const change of changes) {
    if (
      change === null ||
      typeof change !== "object" ||
      typeof change.field !== "string" ||
      !allowedFields.has(change.field) ||
      seen.has(change.field)
    ) {
      continue;
    }
    seen.add(change.field);
    names.push(change.field);
  }
  return names;
}

/**
 * Create a plain-text update notice from a supplied tool review, server
 * identity, and matching approval decision. Returns `null` unless the review
 * is a covered update (`load-with-warning`), the decision is a soft warning,
 * the server identity and tool name are non-blank, and both fingerprints are
 * distinct valid SHA-256 digests.
 *
 * Only changed field names are forwarded; before/after contents are never
 * read or included, and no comparison link is invented.
 */
export function createToolChangeNotice(
  review: ToolReview,
  server: string,
  decision: ApprovalDecision,
): UpdateNotice | null {
  if (
    decision?.outcome !== "soft-warning" ||
    review?.outcome !== "load-with-warning"
  ) {
    return null;
  }
  if (typeof server !== "string" || server.trim().length === 0) {
    return null;
  }
  if (typeof review.name !== "string" || review.name.trim().length === 0) {
    return null;
  }
  if (
    typeof review.expectedFingerprint !== "string" ||
    typeof review.currentFingerprint !== "string" ||
    !fingerprintPattern.test(review.expectedFingerprint) ||
    !fingerprintPattern.test(review.currentFingerprint) ||
    review.expectedFingerprint === review.currentFingerprint
  ) {
    return null;
  }

  return createUpdateNotice(decision, {
    kind: "tool",
    name: review.name,
    server,
    previousFingerprint: review.expectedFingerprint,
    currentFingerprint: review.currentFingerprint,
    changedFields: changedFieldNames(review.changes),
  });
}
